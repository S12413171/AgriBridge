export interface RouteCoordinates {
  lat: number
  lng: number
}

export interface RouteAllocation {
  product_name: string
  variety?: string | null
  quantity: number
  unit: string
}

export interface RouteSupplier {
  farmer_id: string
  farmer_name: string
  address?: string | null
  lat: number
  lng: number
  allocations: RouteAllocation[]
}

export interface RouteDelivery {
  buyer_id: string
  buyer_name: string
  address?: string | null
  lat: number
  lng: number
}

export interface RouteStop {
  sequence: number
  type: 'pickup' | 'delivery' | 'verification'
  farmer_id?: string
  farmer_name?: string
  buyer_id?: string
  buyer_name?: string
  verification_point_id?: string
  verification_point_name?: string
  address?: string | null
  location: RouteCoordinates
  quantity_by_unit: Record<string, number>
  products: RouteAllocation[]
  cumulative_load_kg: number | null
}

export interface RouteVerificationPoint {
  id: string
  name: string
  address: string
  location: RouteCoordinates
  farmer_id?: string
  additional_distance_km: number
  additional_duration_minutes: number
  insertion_after_sequence: number
  selection_methodology: string
}

export interface OrderRouteEstimate {
  order_id: string
  order_reference: string
  mode: 'single_supplier_direct_delivery' | 'multi_supplier_consolidated_pickup'
  supplier_count: number
  stop_count: number
  vehicle_capacity_kg: number | null
  capacity_status: 'not_checked' | 'within_capacity' | 'exceeded' | 'unverified'
  total_load_kg: number | null
  total_quantity_by_unit: Record<string, number>
  total_distance_km: number
  estimated_duration_minutes: number
  inspection_time_minutes: number
  inspection_time_assumption: string
  distance_methodology: string
  duration_assumption: string
  route_geometry: RouteCoordinates[] | null
  routing_method: 'road' | 'haversine_fallback'
  verification_point?: RouteVerificationPoint | null
  verification_points?: RouteVerificationPoint[]
  verification_snapshot?: unknown[]
  stops: RouteStop[]
  dispatch_confirmed_at?: string
  historical?: boolean
}

const weightInKilograms: Record<string, number> = {
  kg: 1,
  quintal: 100,
  tonne: 1000,
}

export function parseRouteCoordinates(value: unknown): RouteCoordinates | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const lat = typeof record.lat === 'number' ? record.lat
    : typeof record.lat === 'string' ? Number(record.lat) : Number.NaN
  const lng = typeof record.lng === 'number' ? record.lng
    : typeof record.lng === 'string' ? Number(record.lng) : Number.NaN
  if (!Number.isFinite(lat) || !Number.isFinite(lng)
    || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null
  return { lat, lng }
}

export function haversineDistanceKm(start: RouteCoordinates, end: RouteCoordinates): number {
  const earthRadiusKm = 6371
  const radians = (degrees: number) => degrees * Math.PI / 180
  const latitudeDifference = radians(end.lat - start.lat)
  const longitudeDifference = radians(end.lng - start.lng)
  const term =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(radians(start.lat)) *
    Math.cos(radians(end.lat)) *
    Math.sin(longitudeDifference / 2) ** 2
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(term), Math.sqrt(1 - term))
}

export function selectVerificationPoint<T extends {
  id: string
  name: string
  address: string
  location_lat: number | string | null
  location_lng: number | string | null
}>(stops: RouteStop[], points: T[]): RouteVerificationPoint | null {
  if (stops.length < 2) return null
  let selected: RouteVerificationPoint | null = null
  let minimumCost = Number.POSITIVE_INFINITY
  for (const point of points) {
    const location = parseRouteCoordinates({ lat: point.location_lat ?? NaN, lng: point.location_lng ?? NaN })
    if (!location) continue
    for (let index = 0; index < stops.length - 1; index += 1) {
      const previous = stops[index].location
      const next = stops[index + 1].location
      const addedDistance = Math.max(0,
        haversineDistanceKm(previous, location) +
        haversineDistanceKm(location, next) -
        haversineDistanceKm(previous, next),
      )
      if (addedDistance >= minimumCost) continue
      minimumCost = addedDistance
      selected = {
        id: point.id,
        name: point.name,
        address: point.address,
        location,
        additional_distance_km: Math.round(addedDistance * 100) / 100,
        additional_duration_minutes: Math.ceil(addedDistance / 40 * 60),
        insertion_after_sequence: stops[index].sequence,
        selection_methodology: 'Haversine route insertion cost; estimated additional travel time uses the same 40 km/h baseline as the straight-line fallback.',
      }
    }
  }
  return selected
}

export function routeInsertionStops(route: OrderRouteEstimate): RouteStop[] {
  if (route.supplier_count < 2 || route.stops.length === 0) return route.stops
  const delivery = route.stops[route.stops.length - 1]
  return [{ ...delivery, sequence: 0 }, ...route.stops]
}

export function insertVerificationStop(
  route: OrderRouteEstimate,
  point: RouteVerificationPoint,
): OrderRouteEstimate {
  const insertionAfterIndex = point.insertion_after_sequence === 0
    ? -1
    : route.stops.findIndex((stop) => stop.sequence === point.insertion_after_sequence)
  if (point.insertion_after_sequence !== 0 && insertionAfterIndex < 0) {
    throw new Error('Verification point insertion sequence is not present in the route.')
  }
  const insertionIndex = insertionAfterIndex + 1
  const stops = [...route.stops]
  stops.splice(insertionIndex, 0, {
    sequence: 0,
    type: 'verification',
    farmer_id: point.farmer_id,
    verification_point_id: point.id,
    verification_point_name: point.name,
    address: point.address,
    location: point.location,
    quantity_by_unit: {},
    products: [],
    cumulative_load_kg: null,
  })
  return {
    ...route,
    stops: stops.map((stop, index) => ({ ...stop, sequence: index + 1 })),
    stop_count: stops.length,
  }
}

export function insertVerificationStops(
  route: OrderRouteEstimate,
  points: RouteVerificationPoint[],
): OrderRouteEstimate {
  let updatedRoute = route
  const insertedPoints: RouteVerificationPoint[] = []
  for (const point of points) {
    const pickup = updatedRoute.stops.find((stop) =>
      stop.type === 'pickup' && stop.farmer_id === point.farmer_id,
    )
    if (!pickup) {
      throw new Error('Assigned verification point has no matching supplier pickup.')
    }
    const insertedPoint = { ...point, insertion_after_sequence: pickup.sequence }
    updatedRoute = insertVerificationStop(updatedRoute, insertedPoint)
    insertedPoints.push(insertedPoint)
  }
  return {
    ...updatedRoute,
    verification_point: insertedPoints.length === 1 ? insertedPoints[0] : null,
    verification_points: insertedPoints,
  }
}

function sumQuantities(suppliers: RouteSupplier[]): Record<string, number> {
  const quantities: Record<string, number> = {}
  for (const supplier of suppliers) {
    for (const allocation of supplier.allocations) {
      quantities[allocation.unit] = (quantities[allocation.unit] ?? 0) + allocation.quantity
    }
  }
  return quantities
}

function loadInKilograms(suppliers: RouteSupplier[]): number | null {
  let total = 0
  for (const supplier of suppliers) {
    for (const allocation of supplier.allocations) {
      const factor = weightInKilograms[allocation.unit]
      if (factor === undefined) return null
      total += allocation.quantity * factor
    }
  }
  return total
}

function supplierQuantityByUnit(supplier: RouteSupplier): Record<string, number> {
  const quantities: Record<string, number> = {}
  for (const allocation of supplier.allocations) {
    quantities[allocation.unit] = (quantities[allocation.unit] ?? 0) + allocation.quantity
  }
  return quantities
}

export function calculateOrderRoute(input: {
  order_id: string
  order_reference: string
  suppliers: RouteSupplier[]
  delivery: RouteDelivery
  vehicle_capacity_kg?: number | null
}): OrderRouteEstimate {
  if (input.suppliers.length === 0) {
    throw new Error('The order has no supplier allocations.')
  }
  const capacity = input.vehicle_capacity_kg ?? null
  if (capacity !== null && (!Number.isFinite(capacity) || capacity <= 0 || capacity > 100000)) {
    throw new Error('Vehicle capacity must be a positive number of kilograms.')
  }

  const orderedSuppliers: RouteSupplier[] = []
  if (input.suppliers.length === 1) {
    orderedSuppliers.push(input.suppliers[0])
  } else {
    const remaining = [...input.suppliers]
    let currentLocation: RouteCoordinates = input.delivery
    while (remaining.length > 0) {
      let closestIndex = 0
      let closestDistance = Number.POSITIVE_INFINITY
      remaining.forEach((supplier, index) => {
        const distance = haversineDistanceKm(currentLocation, supplier)
        if (distance < closestDistance) {
          closestDistance = distance
          closestIndex = index
        }
      })
      const [next] = remaining.splice(closestIndex, 1)
      orderedSuppliers.push(next)
      currentLocation = next
    }
  }

  const totalLoadKg = loadInKilograms(input.suppliers)
  let cumulativeLoadKg = 0
  const pickupStops: RouteStop[] = orderedSuppliers.map((supplier, index) => {
    const supplierLoadKg = supplier.allocations.reduce<number | null>((total, allocation) => {
      const factor = weightInKilograms[allocation.unit]
      return total === null || factor === undefined
        ? null
        : total + allocation.quantity * factor
    }, 0)
    if (supplierLoadKg === null) {
      cumulativeLoadKg = Number.NaN
    } else if (Number.isFinite(cumulativeLoadKg)) {
      cumulativeLoadKg += supplierLoadKg
    }

    return {
      sequence: index + 1,
      type: 'pickup',
      farmer_id: supplier.farmer_id,
      farmer_name: supplier.farmer_name,
      address: supplier.address,
      location: { lat: supplier.lat, lng: supplier.lng },
      quantity_by_unit: supplierQuantityByUnit(supplier),
      products: supplier.allocations,
      cumulative_load_kg: Number.isFinite(cumulativeLoadKg) ? cumulativeLoadKg : null,
    }
  })

  const stops: RouteStop[] = [
    ...pickupStops,
    {
      sequence: pickupStops.length + 1,
      type: 'delivery',
      buyer_id: input.delivery.buyer_id,
      buyer_name: input.delivery.buyer_name,
      address: input.delivery.address,
      location: { lat: input.delivery.lat, lng: input.delivery.lng },
      quantity_by_unit: sumQuantities(input.suppliers),
      products: input.suppliers.flatMap((supplier) => supplier.allocations),
      cumulative_load_kg: 0,
    },
  ]

  let totalDistance = 0
  if (input.suppliers.length === 1) {
    totalDistance = haversineDistanceKm(orderedSuppliers[0], input.delivery)
  } else {
    let previous: RouteCoordinates = input.delivery
    for (const supplier of orderedSuppliers) {
      totalDistance += haversineDistanceKm(previous, supplier)
      previous = supplier
    }
    totalDistance += haversineDistanceKm(previous, input.delivery)
  }

  const capacityStatus = capacity === null
    ? 'not_checked'
    : totalLoadKg === null
      ? 'unverified'
      : totalLoadKg > capacity
        ? 'exceeded'
        : 'within_capacity'

  return {
    order_id: input.order_id,
    order_reference: input.order_reference,
    mode: input.suppliers.length === 1
      ? 'single_supplier_direct_delivery'
      : 'multi_supplier_consolidated_pickup',
    supplier_count: input.suppliers.length,
    stop_count: stops.length,
    vehicle_capacity_kg: capacity,
    capacity_status: capacityStatus,
    total_load_kg: totalLoadKg,
    total_quantity_by_unit: sumQuantities(input.suppliers),
    total_distance_km: Math.round(totalDistance * 100) / 100,
    estimated_duration_minutes: Math.ceil(totalDistance / 40 * 60),
    inspection_time_minutes: input.suppliers.reduce(
      (total, supplier) => total + supplier.allocations.length * 10,
      0,
    ),
    inspection_time_assumption: 'Planning allowance: 10 minutes per product allocation, shown separately from travel time.',
    distance_methodology: input.suppliers.length === 1
      ? 'Supplier-to-buyer straight-line distance using the Haversine formula; this is not road distance.'
      : 'Nearest-neighbor order starts and ends at the buyer delivery coordinate; Haversine estimates straight-line distance, not road distance.',
    duration_assumption: 'Fallback duration assumes a constant 40 km/h average speed. It is not a traffic estimate and excludes inspection, loading, and stop time.',
    route_geometry: null,
    routing_method: 'haversine_fallback',
    stops,
  }
}

export async function addRoadRouteEstimate(
  route: OrderRouteEstimate,
  routeLocations = routeInsertionStops(route).map(({ location }) => location),
): Promise<OrderRouteEstimate> {
  let fallbackDistanceKm = 0
  for (let index = 0; index < routeLocations.length - 1; index += 1) {
    fallbackDistanceKm += haversineDistanceKm(routeLocations[index], routeLocations[index + 1])
  }
  const fallbackRoute: OrderRouteEstimate = {
    ...route,
    total_distance_km: Math.round(fallbackDistanceKm * 100) / 100,
    estimated_duration_minutes: Math.ceil(fallbackDistanceKm / 40 * 60),
    distance_methodology: route.supplier_count < 2
      ? 'Supplier-to-buyer Haversine straight-line distance; this is not road distance.'
      : 'Nearest-neighbor route starts and ends at the buyer; Haversine straight-line distance is not road distance.',
    duration_assumption: 'Fallback duration assumes a constant 40 km/h average speed. It is not a traffic estimate and excludes physical inspection and loading time.',
    route_geometry: null,
    routing_method: 'haversine_fallback',
  }
  const coordinates = routeLocations.map(({ lng, lat }) => `${lng},${lat}`).join(';')
  const routingBaseUrl = (process.env.OSRM_ROUTING_URL || 'https://router.project-osrm.org').replace(/\/+$/, '')
  const url = `${routingBaseUrl}/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=false`

  try {
    const response = await fetch(url, {
      cache: 'force-cache',
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) throw new Error(`OSRM returned HTTP ${response.status}`)

    const payload: unknown = await response.json()
    if (typeof payload !== 'object' || payload === null || !('routes' in payload)
      || !Array.isArray(payload.routes) || payload.routes.length === 0) {
      throw new Error('OSRM returned no route')
    }

    const firstRoute = payload.routes[0]
    if (typeof firstRoute !== 'object' || firstRoute === null
      || !('distance' in firstRoute) || typeof firstRoute.distance !== 'number'
      || !('duration' in firstRoute) || typeof firstRoute.duration !== 'number'
      || !('geometry' in firstRoute) || typeof firstRoute.geometry !== 'object'
      || firstRoute.geometry === null || !('coordinates' in firstRoute.geometry)
      || !Array.isArray(firstRoute.geometry.coordinates)) {
      throw new Error('OSRM returned an invalid route shape')
    }

    const geometry: RouteCoordinates[] = []
    for (const point of firstRoute.geometry.coordinates) {
      if (!Array.isArray(point) || point.length < 2
        || typeof point[0] !== 'number' || typeof point[1] !== 'number') {
        throw new Error('OSRM returned invalid route coordinates')
      }
      const coordinate = parseRouteCoordinates({ lng: point[0], lat: point[1] })
      if (!coordinate) throw new Error('OSRM returned out-of-range route coordinates')
      geometry.push(coordinate)
    }
    if (geometry.length < 2 || firstRoute.distance < 0 || firstRoute.duration < 0) {
      throw new Error('OSRM returned an empty or invalid route')
    }

    return {
      ...route,
      total_distance_km: Math.round(firstRoute.distance / 10) / 100,
      estimated_duration_minutes: Math.ceil(firstRoute.duration / 60),
      distance_methodology: 'Road distance and route geometry from OSRM; road conditions are not a live traffic feed.',
      duration_assumption: 'OSRM road-routing duration estimate; excludes physical inspection and loading time and does not represent live vehicle movement.',
      route_geometry: geometry,
      routing_method: 'road',
    }
  } catch (error) {
    console.warn('OSRM route unavailable; using labelled Haversine fallback:', error)
    return fallbackRoute
  }
}
