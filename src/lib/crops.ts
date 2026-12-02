const VEGETABLE_OPTIONS: Record<string, string> = {
  tomato: 'Tomatoes',
  tomatoes: 'Tomatoes',
  onion: 'Onions',
  onions: 'Onions',
  potato: 'Potatoes',
  potatoes: 'Potatoes',
  capsicum: 'Capsicum',
  brinjal: 'Brinjal',
  'bitter gourd': 'Bitter Gourd',
  'pointed gourd': 'Pointed Gourd',
}

export function normalizeCropName(value: string): string {
  const normalized = value.normalize('NFKC').trim().replace(/\s+/g, ' ')
  if (!normalized || normalized.length > 100 || /[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new Error('Enter a crop name between 1 and 100 characters.')
  }
  return normalized.replace(/(^|[\s'-])\p{L}/gu, (letter) => letter.toLocaleUpperCase())
}

export function mapDetectedVegetableToCrop(value: string): string | null {
  return VEGETABLE_OPTIONS[value.trim().toLocaleLowerCase()] ?? null
}

export function normalizeAssessmentCropName(value: string): string {
  return value.trim().replace(/_/g, ' ').replace(/\s+/g, ' ').toLocaleLowerCase()
}

export function assessmentCropMatches(cropName: string, detectedVegetable: string): boolean {
  const crop = normalizeAssessmentCropName(cropName)
  const detected = normalizeAssessmentCropName(detectedVegetable)
  if (crop === detected) return true
  const aliases: Record<string, string[]> = {
    tomato: ['tomatoes'],
    onion: ['onions'],
    potato: ['potatoes'],
  }
  return aliases[detected]?.includes(crop) ?? false
}
