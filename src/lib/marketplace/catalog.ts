import type { ProductQualityAssessment, QualityDetection } from '@/types/quality'

export interface MarketplaceSupplier {
  name: string | null
  rating: number | null
  location_lat: number | null
  location_lng: number | null
}

export interface MarketplaceProduct {
  id: string
  farmer_id: string
  name: string
  category: string | null
  variety: string | null
  quantity: number
  unit: string
  price_per_unit: number
  harvest_date: string | null
  availability_date: string
  is_available: boolean
  quality_grade: string | null
  description: string | null
  image_url: string | null
  min_order_quantity: number
  supplier: MarketplaceSupplier | null
  quality_assessment: ProductQualityAssessment | null
}

export type ProductAvailability = 'available' | 'depleted' | 'unavailable' | 'below_minimum'

export interface MarketplaceFilters {
  query: string
  category: string
  commodity: string
  supplierId: string
  availability: 'all' | 'available' | 'depleted' | 'unavailable'
  minimumQuantity: number | null
  maximumPrice: number | null
  qualityGrade: string
  sortBy: 'default' | 'price_asc' | 'price_desc' | 'quantity_desc'
}

export interface MarketplaceStats {
  productCount: number
  supplierCount: number
  availableQuantityByUnit: Record<string, number>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function nullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function parseQualityDetection(value: unknown): QualityDetection | null {
  if (
    !isRecord(value) ||
    typeof value.class_id !== 'number' ||
    !Number.isInteger(value.class_id) ||
    typeof value.class_name !== 'string' ||
    typeof value.vegetable !== 'string' ||
    (value.condition !== 'fresh' && value.condition !== 'defective') ||
    typeof value.confidence !== 'number' ||
    !Number.isFinite(value.confidence) ||
    value.confidence < 0 ||
    value.confidence > 1 ||
    !isRecord(value.bounding_box)
  ) return null
  const { x1, y1, x2, y2 } = value.bounding_box
  const box = [nullableNumber(x1), nullableNumber(y1), nullableNumber(x2), nullableNumber(y2)] as const
  const [boxX1, boxY1, boxX2, boxY2] = box
  if (boxX1 === null || boxY1 === null || boxX2 === null || boxY2 === null) return null
  return {
    class_id: value.class_id,
    class_name: value.class_name,
    vegetable: value.vegetable,
    condition: value.condition,
    confidence: value.confidence,
    bounding_box: { x1: boxX1, y1: boxY1, x2: boxX2, y2: boxY2 },
  }
}

function parseProductQualityAssessment(value: unknown): ProductQualityAssessment | null {
  if (
    !isRecord(value) ||
    typeof value.detected_count !== 'number' ||
    !Number.isInteger(value.detected_count) ||
    value.detected_count < 0 ||
    typeof value.fresh_count !== 'number' ||
    !Number.isInteger(value.fresh_count) ||
    value.fresh_count < 0 ||
    typeof value.defective_count !== 'number' ||
    !Number.isInteger(value.defective_count) ||
    value.defective_count < 0 ||
    (value.visible_freshness_percentage !== null &&
      (typeof value.visible_freshness_percentage !== 'number' ||
        !Number.isFinite(value.visible_freshness_percentage) ||
        value.visible_freshness_percentage < 0 ||
        value.visible_freshness_percentage > 100)) ||
    !Array.isArray(value.detections) ||
    typeof value.model_version !== 'string' ||
    typeof value.assessed_at !== 'string'
  ) return null
  if (value.fresh_count + value.defective_count !== value.detected_count) return null
  if ((value.detected_count === 0) !== (value.visible_freshness_percentage === null)) return null
  const detections: QualityDetection[] = []
  for (const candidate of value.detections) {
    const detection = parseQualityDetection(candidate)
    if (!detection) return null
    detections.push(detection)
  }
  return {
    detected_count: value.detected_count,
    fresh_count: value.fresh_count,
    defective_count: value.defective_count,
    visible_freshness_percentage: value.visible_freshness_percentage,
    detections,
    model_version: value.model_version,
    assessed_at: value.assessed_at,
  }
}

export function parseMarketplaceProducts(value: unknown): MarketplaceProduct[] {
  if (!Array.isArray(value)) {
    throw new Error('Inventory response must be an array.')
  }

  return value.map((entry, index) => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      typeof entry.farmer_id !== 'string' ||
      typeof entry.name !== 'string' ||
      typeof entry.quantity !== 'number' ||
      !Number.isFinite(entry.quantity) ||
      typeof entry.unit !== 'string' ||
      typeof entry.price_per_unit !== 'number' ||
      !Number.isFinite(entry.price_per_unit) ||
      typeof entry.availability_date !== 'string' ||
      typeof entry.is_available !== 'boolean' ||
      typeof entry.min_order_quantity !== 'number' ||
      !Number.isFinite(entry.min_order_quantity)
    ) {
      throw new Error(`Inventory record ${index + 1} has an invalid shape.`)
    }

    const supplier = isRecord(entry.supplier)
      ? {
          name: nullableString(entry.supplier.name),
          rating: nullableNumber(entry.supplier.rating),
          location_lat: nullableNumber(entry.supplier.location_lat),
          location_lng: nullableNumber(entry.supplier.location_lng),
        }
      : null
    const assessment = parseProductQualityAssessment(entry.quality_assessment)

    return {
      id: entry.id,
      farmer_id: entry.farmer_id,
      name: entry.name,
      category: nullableString(entry.category),
      variety: nullableString(entry.variety),
      quantity: entry.quantity,
      unit: entry.unit,
      price_per_unit: entry.price_per_unit,
      harvest_date: nullableString(entry.harvest_date),
      availability_date: entry.availability_date,
      is_available: entry.is_available,
      quality_grade: nullableString(entry.quality_grade),
      description: nullableString(entry.description),
      image_url: nullableString(entry.image_url),
      min_order_quantity: entry.min_order_quantity,
      supplier,
      quality_assessment: assessment,
    }
  })
}

export function getProductCategory(product: MarketplaceProduct): string {
  return product.category?.trim() || 'Uncategorized'
}

export function getProductAvailability(product: MarketplaceProduct): ProductAvailability {
  if (!product.is_available) return 'unavailable'
  if (product.quantity <= 0) return 'depleted'
  if (product.quantity < product.min_order_quantity) return 'below_minimum'
  return 'available'
}

export function canOrderQuantity(product: MarketplaceProduct, quantity: number): boolean {
  return (
    getProductAvailability(product) === 'available' &&
    Number.isSafeInteger(quantity) &&
    quantity >= product.min_order_quantity &&
    quantity <= product.quantity
  )
}

export function getMarketplaceImageUrl(imageValue: string | null | undefined, fallback: string): string {
  const imageUrl = imageValue?.trim()
  if (!imageUrl) return fallback
  if (imageUrl.startsWith('/') && !imageUrl.startsWith('//')) return imageUrl

  try {
    const parsedUrl = new URL(imageUrl)
    return parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:'
      ? imageUrl
      : fallback
  } catch {
    return fallback
  }
}

export function filterMarketplaceProducts(
  products: MarketplaceProduct[],
  filters: MarketplaceFilters
): MarketplaceProduct[] {
  const query = filters.query.trim().toLowerCase()
  const filtered = products.filter(product => {
    const searchableText = [
      product.name,
      product.variety ?? '',
      getProductCategory(product),
      product.supplier?.name ?? '',
    ].join(' ').toLowerCase()
    const matchesAvailability =
      filters.availability === 'all' ||
      (filters.availability === 'available' && product.is_available && product.quantity > 0) ||
      (filters.availability === 'depleted' && product.is_available && product.quantity <= 0) ||
      (filters.availability === 'unavailable' && !product.is_available)

    return (
      (!query || searchableText.includes(query)) &&
      (filters.category === 'all' || getProductCategory(product) === filters.category) &&
      (filters.commodity === 'all' || product.name === filters.commodity) &&
      (filters.supplierId === 'all' || product.farmer_id === filters.supplierId) &&
      matchesAvailability &&
      (filters.minimumQuantity === null || product.quantity >= filters.minimumQuantity) &&
      (filters.maximumPrice === null || product.price_per_unit <= filters.maximumPrice) &&
      (filters.qualityGrade === 'all' || product.quality_grade === filters.qualityGrade)
    )
  })

  if (filters.sortBy === 'price_asc') {
    filtered.sort((a, b) => a.price_per_unit - b.price_per_unit)
  } else if (filters.sortBy === 'price_desc') {
    filtered.sort((a, b) => b.price_per_unit - a.price_per_unit)
  } else if (filters.sortBy === 'quantity_desc') {
    filtered.sort((a, b) => b.quantity - a.quantity)
  }

  return filtered
}

export function getMarketplaceStats(products: MarketplaceProduct[]): MarketplaceStats {
  const availableQuantityByUnit: Record<string, number> = {}
  const supplierIds = new Set<string>()

  for (const product of products) {
    supplierIds.add(product.farmer_id)
    if (product.is_available && product.quantity > 0) {
      availableQuantityByUnit[product.unit] =
        (availableQuantityByUnit[product.unit] ?? 0) + product.quantity
    }
  }

  return {
    productCount: products.length,
    supplierCount: supplierIds.size,
    availableQuantityByUnit,
  }
}

