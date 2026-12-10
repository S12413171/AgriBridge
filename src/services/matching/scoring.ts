export type ProcurementStrategy =
  | 'balanced'
  | 'lowest_cost'
  | 'nearest'
  | 'fewest_suppliers'

export interface MatchingCriteria {
  product_name: string
  unit: string
  required_quantity: number
  variety?: string
  max_price?: number
  buyer_location?: {
    lat: number
    lng: number
  }
  availability_date?: string
  quality_preference?: 'A' | 'B' | 'C' | 'any'
  max_distance?: number
  strategy?: ProcurementStrategy
}

export interface ScoreBreakdown {
  quantity_match: number
  price_competitiveness: number
  proximity: number
  quality_match: number
  availability: number
  farmer_reliability: number
}

export interface SupplierCandidate {
  farmer_id: string
  farmer_name: string
  location_lat: number | null
  location_lng: number | null
  farmer_rating: number | null
  product_id: string
  product_name: string
  category: string | null
  variety?: string | null
  available_quantity: number
  unit: string
  price_per_unit: number
  quality_grade: string | null
  image_url: string | null
  min_order_quantity: number
  harvest_date: string | null
  availability_date: string
  is_available: boolean
  quality_assessment_available?: boolean
}

export interface SupplierMatch {
  farmer_id: string
  farmer_name: string
  farmer_location: {
    lat: number
    lng: number
  } | null
  farmer_rating: number | null
  product_id: string
  product_name: string
  category: string | null
  product_variety?: string | null
  available_quantity: number
  allocated_quantity: number
  unit: string
  price_per_unit: number
  quality_grade: string | null
  quality_assessment_available: boolean
  image_url: string | null
  min_order_quantity: number
  harvest_date: string | null
  availability_date: string
  distance: number | null
  distance_method: 'haversine_straight_line' | 'unavailable'
  match_score: number
  score_breakdown: ScoreBreakdown
  match_reasons: string[]
  total_cost: number
  can_fulfill: boolean
}

export interface MatchingResult {
  criteria: MatchingCriteria
  matches: SupplierMatch[]
  optimal_combination: SupplierMatch[]
  total_cost: number
  total_quantity: number
  remaining_quantity: number
  fulfilment_percentage: number
  weighted_average_unit_price: number
  is_complete: boolean
  strategy: ProcurementStrategy
  recommendation_method: 'deterministic_heuristic'
  recommendations: string[]
  excluded_missing_coordinates: number
}

export interface AllocationSummary {
  allocated_quantity: number
  remaining_quantity: number
  fulfilment_percentage: number
  selected_supplier_count: number
  produce_subtotal: number
  weighted_average_unit_price: number
  is_complete: boolean
  is_overallocated: boolean
  has_invalid_allocation: boolean
}

const STRATEGIES: ProcurementStrategy[] = [
  'balanced',
  'lowest_cost',
  'nearest',
  'fewest_suppliers',
]

function normalized(value: string): string {
  return value.trim().normalize('NFKC').toLocaleLowerCase()
}

function calculateDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const earthRadiusKm = 6371
  const latitudeDifference = (lat2 - lat1) * Math.PI / 180
  const longitudeDifference = (lon2 - lon1) * Math.PI / 180
  const a =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) *
      Math.cos(lat2 * Math.PI / 180) *
      Math.sin(longitudeDifference / 2) ** 2
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function calculateMatchScore(
  supplier: SupplierCandidate,
  criteria: MatchingCriteria,
): { score: number; breakdown: ScoreBreakdown; reasons: string[] } {
  const breakdown: ScoreBreakdown = {
    quantity_match: 0,
    price_competitiveness: 0,
    proximity: 0,
    quality_match: 0,
    availability: 0,
    farmer_reliability: 0,
  }
  const reasons: string[] = []

  const quantityRatio = supplier.available_quantity / criteria.required_quantity
  if (quantityRatio >= 1) {
    breakdown.quantity_match = 20
    reasons.push(`Can fulfill ${Math.round(quantityRatio * 100)}% of the required quantity`)
  } else if (quantityRatio >= 0.5) {
    breakdown.quantity_match = 15
    reasons.push(`Can fulfill ${Math.round(quantityRatio * 100)}% of the required quantity`)
  } else {
    breakdown.quantity_match = 5
    reasons.push(`Limited quantity available (${Math.round(quantityRatio * 100)}% of the requirement)`)
  }

  if (criteria.max_price !== undefined) {
    if (supplier.price_per_unit <= criteria.max_price) {
      breakdown.price_competitiveness = supplier.price_per_unit <= criteria.max_price * 0.85 ? 20 : 15
      reasons.push('Unit price is within the buyer maximum')
    } else {
      breakdown.price_competitiveness = 5
      reasons.push('Unit price exceeds the buyer maximum')
    }
  } else {
    breakdown.price_competitiveness = 15
    reasons.push('Unit price is included in the live listing')
  }

  const distance =
    criteria.buyer_location &&
    supplier.location_lat !== null &&
    supplier.location_lng !== null
      ? calculateDistance(
          criteria.buyer_location.lat,
          criteria.buyer_location.lng,
          supplier.location_lat,
          supplier.location_lng,
        )
      : null
  if (distance === null) {
    reasons.push('Distance was not scored because coordinates are unavailable')
  } else if (distance <= 20) {
    breakdown.proximity = 20
    reasons.push(`Approximately ${Math.round(distance)} km straight-line distance`)
  } else if (distance <= 50) {
    breakdown.proximity = 15
    reasons.push(`Approximately ${Math.round(distance)} km straight-line distance`)
  } else if (distance <= 100) {
    breakdown.proximity = 10
    reasons.push(`Approximately ${Math.round(distance)} km straight-line distance`)
  } else {
    breakdown.proximity = 5
    reasons.push(`Approximately ${Math.round(distance)} km straight-line distance`)
  }

  const qualityScores: Record<string, number> = { A: 15, B: 10, C: 5 }
  if (!supplier.quality_grade) {
    reasons.push('Quality grade is unavailable')
  } else if (!criteria.quality_preference || criteria.quality_preference === 'any') {
    breakdown.quality_match = qualityScores[supplier.quality_grade] ?? 10
    reasons.push(`Listing grade is ${supplier.quality_grade}`)
  } else if (supplier.quality_grade === criteria.quality_preference) {
    breakdown.quality_match = 15
    reasons.push(`Exact requested grade match (${supplier.quality_grade})`)
  } else {
    breakdown.quality_match = 5
    reasons.push(`Listing grade ${supplier.quality_grade} does not match the requested grade`)
  }

  const availabilityDate = new Date(`${supplier.availability_date}T00:00:00Z`)
  const requestedDate = criteria.availability_date
    ? new Date(`${criteria.availability_date}T00:00:00Z`)
    : new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`)
  const daysDifference = Math.ceil((availabilityDate.getTime() - requestedDate.getTime()) / 86_400_000)
  if (daysDifference <= 0) {
    breakdown.availability = 15
    reasons.push('Listing is available by the requested date')
  } else if (daysDifference <= 3) {
    breakdown.availability = 12
    reasons.push(`Listing is available in ${daysDifference} days`)
  } else if (daysDifference <= 7) {
    breakdown.availability = 8
    reasons.push(`Listing is available in ${daysDifference} days`)
  } else {
    breakdown.availability = 4
    reasons.push(`Listing is available in ${daysDifference} days`)
  }

  if (supplier.farmer_rating === null) {
    reasons.push('Farmer rating is unavailable')
  } else {
    breakdown.farmer_reliability = (supplier.farmer_rating / 5) * 10
    reasons.push(`Farmer rating is ${supplier.farmer_rating}/5`)
  }

  return {
    score: Object.values(breakdown).reduce((sum, value) => sum + value, 0),
    breakdown,
    reasons,
  }
}

function compareStable(a: SupplierMatch, b: SupplierMatch): number {
  return b.match_score - a.match_score ||
    a.price_per_unit - b.price_per_unit ||
    (a.distance ?? Number.POSITIVE_INFINITY) - (b.distance ?? Number.POSITIVE_INFINITY) ||
    a.product_id.localeCompare(b.product_id)
}

function strategySort(strategy: ProcurementStrategy): (a: SupplierMatch, b: SupplierMatch) => number {
  if (strategy === 'lowest_cost') {
    return (a, b) =>
      a.price_per_unit - b.price_per_unit ||
      compareStable(a, b)
  }
  if (strategy === 'nearest') {
    return (a, b) =>
      (a.distance ?? Number.POSITIVE_INFINITY) - (b.distance ?? Number.POSITIVE_INFINITY) ||
      a.price_per_unit - b.price_per_unit ||
      compareStable(a, b)
  }
  return compareStable
}

function allocationForSubset(
  candidates: SupplierMatch[],
  targetQuantity: number,
  strategy: ProcurementStrategy,
): SupplierMatch[] | null {
  const minimum = candidates.reduce(
    (sum, candidate) => sum + Math.ceil(candidate.min_order_quantity),
    0,
  )
  const capacity = candidates.reduce((sum, candidate) => sum + candidate.available_quantity, 0)
  if (targetQuantity < minimum || targetQuantity > capacity) return null

  const allocations = candidates.map(candidate => ({
    ...candidate,
    allocated_quantity: Math.ceil(candidate.min_order_quantity),
    total_cost: Math.ceil(candidate.min_order_quantity) * candidate.price_per_unit,
  }))
  let remaining = targetQuantity - minimum
  const ordered = [...allocations].sort(strategySort(strategy))

  for (const candidate of ordered) {
    if (remaining <= 0) break
    const allocation = allocations.find(item => item.product_id === candidate.product_id)
    if (!allocation) continue
    const additional = Math.min(
      remaining,
      allocation.available_quantity - allocation.allocated_quantity,
    )
    allocation.allocated_quantity += additional
    allocation.total_cost = allocation.allocated_quantity * allocation.price_per_unit
    remaining -= additional
  }

  if (remaining > 0) return null
  return allocations.sort((a, b) => a.product_id.localeCompare(b.product_id))
}

function objectiveScore(
  allocation: SupplierMatch[],
  strategy: ProcurementStrategy,
): number {
  const quantity = allocation.reduce((sum, item) => sum + item.allocated_quantity, 0)
  const cost = allocation.reduce((sum, item) => sum + item.total_cost, 0)
  const weightedScore = allocation.reduce(
    (sum, item) => sum + item.match_score * item.allocated_quantity,
    0,
  ) / Math.max(quantity, 1)
  const weightedDistance = allocation.reduce(
    (sum, item) => sum + (item.distance ?? 20_000) * item.allocated_quantity,
    0,
  ) / Math.max(quantity, 1)

  if (strategy === 'lowest_cost') return cost
  if (strategy === 'nearest') return weightedDistance
  if (strategy === 'fewest_suppliers') return allocation.length * 1_000_000_000 + cost
  return cost - weightedScore * 1000 + allocation.length * 100
}

function combinations<T>(values: T[], size: number): T[][] {
  if (size === 1) return values.map(value => [value])
  const output: T[][] = []
  const visit = (start: number, selected: T[]) => {
    if (selected.length === size) {
      output.push([...selected])
      return
    }
    for (let index = start; index <= values.length - (size - selected.length); index += 1) {
      selected.push(values[index])
      visit(index + 1, selected)
      selected.pop()
    }
  }
  visit(0, [])
  return output
}

function allocateSuppliers(
  matches: SupplierMatch[],
  requiredQuantity: number,
  strategy: ProcurementStrategy,
): SupplierMatch[] {
  if (matches.length === 0 || requiredQuantity <= 0) return []

  const candidates = [...matches].sort(strategySort(strategy))
  const totalCapacity = candidates.reduce((sum, match) => sum + match.available_quantity, 0)
  const targetQuantity = Math.min(requiredQuantity, totalCapacity)

  if (candidates.length <= 12) {
    let best: SupplierMatch[] | null = null
    let bestObjective = Number.POSITIVE_INFINITY
    const maximumSubsetSize = strategy === 'fewest_suppliers'
      ? candidates.length
      : Math.min(candidates.length, 8)

    for (let size = 1; size <= maximumSubsetSize; size += 1) {
      for (const subset of combinations(candidates, size)) {
        const allocation = allocationForSubset(subset, targetQuantity, strategy)
        if (!allocation) continue
        const objective = objectiveScore(allocation, strategy)
        if (
          objective < bestObjective ||
          (objective === bestObjective &&
            allocation.map(item => item.product_id).join('|') <
              (best?.map(item => item.product_id).join('|') ?? ''))
        ) {
          best = allocation
          bestObjective = objective
        }
      }
      if (strategy === 'fewest_suppliers' && best) break
    }
    if (best) return best
  }

  const fallback: SupplierMatch[] = []
  let remaining = targetQuantity
  for (const match of candidates) {
    if (remaining <= 0) break
    const minimumOrder = Math.ceil(match.min_order_quantity)
    if (match.available_quantity < minimumOrder) continue
    if (remaining < minimumOrder) continue
    const allocatedQuantity = Math.min(match.available_quantity, remaining)
    fallback.push({
      ...match,
      allocated_quantity: allocatedQuantity,
      total_cost: allocatedQuantity * match.price_per_unit,
    })
    remaining -= allocatedQuantity
  }
  return fallback
}

function getAllocationSummary(
  allocations: SupplierMatch[],
  requiredQuantity: number,
): AllocationSummary {
  const allocatedQuantity = allocations.reduce(
    (sum, allocation) => sum + allocation.allocated_quantity,
    0,
  )
  const produceSubtotal = allocations.reduce(
    (sum, allocation) => sum + allocation.allocated_quantity * allocation.price_per_unit,
    0,
  )
  const hasInvalidAllocation = allocations.some(allocation =>
    !Number.isFinite(allocation.allocated_quantity) ||
    !Number.isSafeInteger(allocation.allocated_quantity) ||
    allocation.allocated_quantity < allocation.min_order_quantity ||
    allocation.allocated_quantity > allocation.available_quantity,
  )
  return {
    allocated_quantity: allocatedQuantity,
    remaining_quantity: Math.max(0, requiredQuantity - allocatedQuantity),
    fulfilment_percentage: requiredQuantity > 0
      ? Math.min(100, Math.round((allocatedQuantity / requiredQuantity) * 100))
      : 0,
    selected_supplier_count: allocations.length,
    produce_subtotal: produceSubtotal,
    weighted_average_unit_price: allocatedQuantity > 0
      ? produceSubtotal / allocatedQuantity
      : 0,
    is_complete: allocatedQuantity === requiredQuantity && !hasInvalidAllocation,
    is_overallocated: allocatedQuantity > requiredQuantity,
    has_invalid_allocation: hasInvalidAllocation,
  }
}

export function findMatchingSuppliers(
  suppliers: SupplierCandidate[],
  criteria: MatchingCriteria,
): MatchingResult {
  const strategy = STRATEGIES.includes(criteria.strategy ?? 'balanced')
    ? criteria.strategy ?? 'balanced'
    : 'balanced'
  const otherwiseEligible = suppliers.filter(supplier => {
    const nameMatches = normalized(supplier.product_name) === normalized(criteria.product_name)
    const unitMatches = normalized(supplier.unit) === normalized(criteria.unit)
    const varietyMatches =
      !criteria.variety ||
      normalized(criteria.variety) === 'any' ||
      (supplier.variety !== null && supplier.variety !== undefined &&
        normalized(supplier.variety) === normalized(criteria.variety))
    const quantityMatches =
      supplier.available_quantity >= Math.ceil(supplier.min_order_quantity) &&
      supplier.min_order_quantity > 0 &&
      supplier.available_quantity > 0
    const priceMatches =
      criteria.max_price === undefined || supplier.price_per_unit <= criteria.max_price
    const qualityMatches =
      !criteria.quality_preference ||
      criteria.quality_preference === 'any' ||
      supplier.quality_grade === criteria.quality_preference
    return nameMatches && unitMatches && varietyMatches &&
      supplier.is_available && quantityMatches && priceMatches && qualityMatches
  })

  const excludedMissingCoordinates = criteria.max_distance === undefined
    ? 0
    : otherwiseEligible.filter(supplier =>
        !criteria.buyer_location ||
        supplier.location_lat === null ||
        supplier.location_lng === null,
      ).length

  const eligible = otherwiseEligible.filter(supplier => {
    if (criteria.max_distance === undefined) return true
    if (!criteria.buyer_location ||
      supplier.location_lat === null ||
      supplier.location_lng === null) return false
    return calculateDistance(
      criteria.buyer_location.lat,
      criteria.buyer_location.lng,
      supplier.location_lat,
      supplier.location_lng,
    ) <= criteria.max_distance
  })

  const matches: SupplierMatch[] = eligible.map<SupplierMatch>(supplier => {
    const distance =
      criteria.buyer_location &&
      supplier.location_lat !== null &&
      supplier.location_lng !== null
        ? calculateDistance(
            criteria.buyer_location.lat,
            criteria.buyer_location.lng,
            supplier.location_lat,
            supplier.location_lng,
          )
        : null
    const score = calculateMatchScore(supplier, criteria)
    return {
      farmer_id: supplier.farmer_id,
      farmer_name: supplier.farmer_name,
      farmer_location:
        supplier.location_lat === null || supplier.location_lng === null
          ? null
          : { lat: supplier.location_lat, lng: supplier.location_lng },
      farmer_rating: supplier.farmer_rating,
      product_id: supplier.product_id,
      product_name: supplier.product_name,
      category: supplier.category,
      product_variety: supplier.variety,
      available_quantity: supplier.available_quantity,
      allocated_quantity: 0,
      unit: supplier.unit,
      price_per_unit: supplier.price_per_unit,
      quality_grade: supplier.quality_grade,
      quality_assessment_available: supplier.quality_assessment_available === true,
      image_url: supplier.image_url,
      min_order_quantity: supplier.min_order_quantity,
      harvest_date: supplier.harvest_date,
      availability_date: supplier.availability_date,
      distance,
      distance_method: distance === null ? 'unavailable' : 'haversine_straight_line',
      match_score: score.score,
      score_breakdown: score.breakdown,
      match_reasons: score.reasons,
      total_cost: 0,
      can_fulfill:
        supplier.available_quantity >= criteria.required_quantity &&
        supplier.min_order_quantity <= criteria.required_quantity,
    }
  }).sort(compareStable)

  const optimalCombination = allocateSuppliers(matches, criteria.required_quantity, strategy)
  const summary = getAllocationSummary(optimalCombination, criteria.required_quantity)
  const recommendations: string[] = []

  if (matches.length === 0) {
    recommendations.push('No eligible live listings matched the procurement requirements.')
  } else if (!summary.is_complete) {
    recommendations.push(
      `Available suppliers can cover ${summary.allocated_quantity} of ${criteria.required_quantity} ${criteria.unit}; ${summary.remaining_quantity} remains unfilled.`,
    )
  } else if (optimalCombination.length === 1) {
    recommendations.push(`One eligible listing fulfills the requirement using the ${strategy} strategy.`)
  } else {
    recommendations.push(
      `${optimalCombination.length} eligible listings fulfill the requirement using the ${strategy} strategy.`,
    )
  }
  if (excludedMissingCoordinates > 0) {
    recommendations.push(
      `${excludedMissingCoordinates} otherwise eligible listing(s) were excluded because valid coordinates are missing for the distance filter.`,
    )
  }

  return {
    criteria: { ...criteria, strategy },
    matches,
    optimal_combination: optimalCombination,
    total_cost: summary.produce_subtotal,
    total_quantity: summary.allocated_quantity,
    remaining_quantity: summary.remaining_quantity,
    fulfilment_percentage: summary.fulfilment_percentage,
    weighted_average_unit_price: summary.weighted_average_unit_price,
    is_complete: summary.is_complete,
    strategy,
    recommendation_method: 'deterministic_heuristic',
    recommendations,
    excluded_missing_coordinates: excludedMissingCoordinates,
  }
}

export { getAllocationSummary }
