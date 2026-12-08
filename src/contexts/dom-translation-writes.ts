export interface TrackedTranslationValue {
  original: string
  lastWritten: string
}

export function trackTranslationOrigin(
  currentValue: string,
  tracked: TrackedTranslationValue | undefined
): TrackedTranslationValue {
  if (tracked?.lastWritten === currentValue) return tracked
  return { original: currentValue, lastWritten: currentValue }
}

export function setTextContentIfChanged(
  node: Pick<Text, 'textContent'>,
  value: string,
  beforeWrite?: () => void
): boolean {
  if (node.textContent === value) return false
  beforeWrite?.()
  node.textContent = value
  return true
}

export function setAttributeIfChanged(
  element: Pick<Element, 'getAttribute' | 'setAttribute'>,
  attribute: string,
  value: string
): boolean {
  if (element.getAttribute(attribute) === value) return false
  element.setAttribute(attribute, value)
  return true
}
