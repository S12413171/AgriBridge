import { z } from 'zod'

export type HarvestFormState = {
  crop: string
  variety: string
  area: string
  areaUnit: 'acre' | 'hectare'
  sowingDate: string
  harvestMethod: 'duration' | 'date'
  expectedDurationDays: string
  expectedHarvestDate: string
  yieldAmount: string
  yieldUnit: 'kg/acre' | 'kg/hectare'
  cropLossPercent: string
  sellingPricePerKg: string
}

export const HARVEST_CROPS = [
  'Tomato',
  'Onion',
  'Potato',
  'Brinjal',
  'Capsicum',
  'Bitter Gourd',
  'Pointed Gourd',
  'Carrot',
  'Cabbage',
  'Cauliflower',
] as const

export const HARVEST_AREA_QUICK_OPTIONS = ['0.5', '1', '2', '5', '10'] as const
export const HARVEST_DURATION_QUICK_OPTIONS = [30, 45, 60, 75, 90, 120] as const

const isCalendarDate = (value: string) => {
  if (value === '') return true
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function numericText(minimum: number, maximum: number, integer = false) {
  return z.string().max(50).refine(value => {
    if (value === '') return true
    const number = Number(value)
    return Number.isFinite(number) &&
      number >= minimum &&
      number <= maximum &&
      (!integer || Number.isInteger(number))
  })
}

const formSchema = z.object({
  crop: z.string().max(80),
  variety: z.string().max(80),
  area: numericText(0.0001, 1_000_000),
  areaUnit: z.enum(['acre', 'hectare']),
  sowingDate: z.string().refine(isCalendarDate),
  harvestMethod: z.enum(['duration', 'date']),
  expectedDurationDays: numericText(1, 2000, true),
  expectedHarvestDate: z.string().refine(isCalendarDate),
  yieldAmount: numericText(0.0001, 1_000_000_000),
  yieldUnit: z.enum(['kg/acre', 'kg/hectare']),
  cropLossPercent: numericText(0, 100),
  sellingPricePerKg: numericText(0.01, 1_000_000),
}).strict()

const preferencesSchema = z.object({
  version: z.literal(1),
  form: formSchema,
  priceSource: z.enum(['manual', 'marketplace']).nullable(),
}).strict().superRefine((saved, context) => {
  if (saved.form.sellingPricePerKg === '' && saved.priceSource !== null) {
    context.addIssue({
      code: 'custom',
      path: ['priceSource'],
      message: 'A price source requires a saved selling price.',
    })
  }
})

export type HarvestPriceSource = 'manual' | 'marketplace' | null

export function parseHarvestPreferences(value: unknown): {
  form: HarvestFormState
  priceSource: HarvestPriceSource
} | null {
  const result = preferencesSchema.safeParse(value)
  return result.success
    ? { form: result.data.form, priceSource: result.data.priceSource }
    : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function positiveFinite(value: unknown): number | null {
  const parsed = typeof value === 'number' || typeof value === 'string'
    ? Number(value)
    : Number.NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function normalizedName(value: string) {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase()
}

function canonicalCropName(value: string) {
  const normalized = normalizedName(value)
  const aliases: Record<string, string> = {
    tomatoes: 'tomato',
    onions: 'onion',
    potatoes: 'potato',
  }
  return aliases[normalized] ?? normalized
}

export function getMarketplaceCropReferences(products: unknown, crop: string) {
  if (!Array.isArray(products) || !products.every(isRecord)) {
    throw new Error('Marketplace listings returned an invalid response.')
  }

  const matchingProducts = products.filter(product =>
    typeof product.name === 'string' &&
    canonicalCropName(product.name) === canonicalCropName(crop) &&
    product.is_available === true &&
    (positiveFinite(product.quantity) ?? 0) > 0
  )

  const varieties = [...new Set(matchingProducts
    .map(product => typeof product.variety === 'string' ? product.variety.trim() : '')
    .filter(variety => variety.length > 0 && variety.length <= 80))]
    .sort((left, right) => left.localeCompare(right))

  const pricesPerKg = matchingProducts
    .filter(product => product.unit === 'kg')
    .map(product => positiveFinite(product.price_per_unit))
    .filter((price): price is number => price !== null && price <= 1_000_000)

  return {
    varieties,
    referencePricePerKg: pricesPerKg.length > 0
      ? pricesPerKg.reduce((total, price) => total + price, 0) / pricesPerKg.length
      : null,
    priceListingCount: pricesPerKg.length,
  }
}
