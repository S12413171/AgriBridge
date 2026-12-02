export function normalizeRelation<T>(value: T | T[] | null | undefined): T[] {
  if (value === null || value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

export function normalizeCoordinate(value: unknown, min: number, max: number): number | null {
  const parsed = typeof value === 'number' ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value)
      : Number.NaN
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : null
}
