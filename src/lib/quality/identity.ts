import { mapDetectedVegetableToCrop } from '@/lib/crops'

export const supportedVegetableLabels = {
  potato: 'Potato',
  bitter_gourd: 'Bitter Gourd',
  brinjal: 'Brinjal',
  capsicum: 'Capsicum',
  onion: 'Onion',
  pointed_gourd: 'Pointed Gourd',
  tomato: 'Tomato',
} as const

export type SupportedVegetableKey = keyof typeof supportedVegetableLabels
export type SupportedVegetable = (typeof supportedVegetableLabels)[SupportedVegetableKey]

const vegetableIdentityAliases: Record<string, SupportedVegetableKey> = {
  potato: 'potato',
  potatoes: 'potato',
  bittergourd: 'bitter_gourd',
  karela: 'bitter_gourd',
  brinjal: 'brinjal',
  eggplant: 'brinjal',
  aubergine: 'brinjal',
  capsicum: 'capsicum',
  bellpepper: 'capsicum',
  sweetpepper: 'capsicum',
  onion: 'onion',
  onions: 'onion',
  pointedgourd: 'pointed_gourd',
  parwal: 'pointed_gourd',
  tomato: 'tomato',
  tomatoes: 'tomato',
}

export function canonicalSupportedVegetableKey(value: string): SupportedVegetableKey | null {
  const key = value.toLocaleLowerCase().replace(/[^a-z]/g, '')
  return vegetableIdentityAliases[key] ?? null
}

export function normalizeCommodityText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

export function matchesExpectedCommodity(observed: string, expected: string): boolean {
  const observedKey = canonicalSupportedVegetableKey(observed)
  const expectedKey = canonicalSupportedVegetableKey(expected)
  if (observedKey !== null || expectedKey !== null) {
    return observedKey !== null && observedKey === expectedKey
  }
  const normalizedObserved = normalizeCommodityText(observed)
  return normalizedObserved.length > 0 && normalizedObserved === normalizeCommodityText(expected)
}

export function getDetectedCropForConfirmation(
  identityOutcome: string,
  geminiVegetables: string[],
): string | null {
  if (identityOutcome !== 'models_agree_different_crop' || geminiVegetables.length !== 1) return null
  return mapDetectedVegetableToCrop(geminiVegetables[0])
}
