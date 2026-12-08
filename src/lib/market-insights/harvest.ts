import { z } from 'zod'

export const ACRES_PER_HECTARE = 2.471053814671653

const isCalendarDate = (value: string) => {
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

const harvestInputSchema = z.object({
  crop: z.string().trim().min(1).max(80),
  variety: z.string().trim().max(80),
  area: z.number().finite().positive().max(1_000_000),
  areaUnit: z.enum(['acre', 'hectare']),
  sowingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate),
  harvestMethod: z.enum(['duration', 'date']),
  expectedDurationDays: z.number().finite().int().min(1).max(2000).optional(),
  expectedHarvestDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate).optional(),
  yieldAmount: z.number().finite().positive().max(1_000_000_000),
  yieldUnit: z.enum(['kg/acre', 'kg/hectare']),
  cropLossPercent: z.number().finite().min(0).max(100),
  sellingPricePerKg: z.number().finite().positive().max(1_000_000).optional(),
}).superRefine((input, context) => {
  if (input.harvestMethod === 'duration' && input.expectedDurationDays === undefined) {
    context.addIssue({ code: 'custom', path: ['expectedDurationDays'], message: 'Enter an expected crop duration.' })
  }
  if (input.harvestMethod === 'date' && !input.expectedHarvestDate) {
    context.addIssue({ code: 'custom', path: ['expectedHarvestDate'], message: 'Enter an expected harvest date.' })
  }
  if (input.harvestMethod === 'date' && input.expectedHarvestDate && input.expectedHarvestDate <= input.sowingDate) {
    context.addIssue({ code: 'custom', path: ['expectedHarvestDate'], message: 'Harvest must be after sowing.' })
  }
})

export type HarvestEstimateInput = z.infer<typeof harvestInputSchema>
export type HarvestEstimate = {
  crop: string
  variety: string
  areaAcres: number
  areaHectares: number
  expectedDurationDays: number
  expectedHarvestDate: string
  grossHarvestKg: number
  estimatedLossKg: number
  saleableHarvestKg: number
  estimatedRevenue: number | null
  yieldSource: 'user-entered'
  priceSource: 'user-entered' | null
}

function roundQuantity(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

export function calculateHarvestEstimate(value: unknown): HarvestEstimate {
  const input = harvestInputSchema.parse(value)
  const areaAcres = input.areaUnit === 'acre' ? input.area : input.area * ACRES_PER_HECTARE
  const areaHectares = input.areaUnit === 'hectare' ? input.area : input.area / ACRES_PER_HECTARE
  const grossHarvestKg = input.yieldUnit === 'kg/acre'
    ? areaAcres * input.yieldAmount
    : areaHectares * input.yieldAmount
  const expectedHarvestDate = input.harvestMethod === 'date' ? input.expectedHarvestDate : undefined
  const expectedDurationDays = input.harvestMethod === 'duration'
    ? input.expectedDurationDays
    : expectedHarvestDate
      ? Math.round((Date.parse(`${expectedHarvestDate}T00:00:00.000Z`) - Date.parse(`${input.sowingDate}T00:00:00.000Z`)) / 86_400_000)
      : undefined
  if (expectedDurationDays === undefined) throw new Error('Harvest timing validation failed.')
  const harvestDate = expectedHarvestDate
    ?? new Date(Date.parse(`${input.sowingDate}T00:00:00.000Z`) + expectedDurationDays * 86_400_000).toISOString().slice(0, 10)
  const estimatedLossKg = grossHarvestKg * input.cropLossPercent / 100
  const saleableHarvestKg = grossHarvestKg - estimatedLossKg

  return {
    crop: input.crop,
    variety: input.variety,
    areaAcres: roundQuantity(areaAcres),
    areaHectares: roundQuantity(areaHectares),
    expectedDurationDays,
    expectedHarvestDate: harvestDate,
    grossHarvestKg: roundQuantity(grossHarvestKg),
    estimatedLossKg: roundQuantity(estimatedLossKg),
    saleableHarvestKg: roundQuantity(saleableHarvestKg),
    estimatedRevenue: input.sellingPricePerKg === undefined
      ? null
      : roundQuantity(saleableHarvestKg * input.sellingPricePerKg),
    yieldSource: 'user-entered',
    priceSource: input.sellingPricePerKg === undefined ? null : 'user-entered',
  }
}
