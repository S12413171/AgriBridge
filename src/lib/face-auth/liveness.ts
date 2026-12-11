export interface EyeBlinkScore {
  eyeBlinkLeft: number
  eyeBlinkRight: number
}

export const ADMIN_FACE_PENDING_SESSION_MAX_AGE_MS = 10 * 60 * 1_000

const OPEN_THRESHOLD = 0.35
const CLOSED_THRESHOLD = 0.5

export function hasOpenClosedOpenSequence(scores: readonly EyeBlinkScore[]) {
  let openBefore = false
  let closedAfterOpen = false

  for (const score of scores) {
    const eyesOpen = score.eyeBlinkLeft <= OPEN_THRESHOLD && score.eyeBlinkRight <= OPEN_THRESHOLD
    const eyesClosed = score.eyeBlinkLeft >= CLOSED_THRESHOLD && score.eyeBlinkRight >= CLOSED_THRESHOLD
    if (eyesOpen && closedAfterOpen) return true
    if (eyesClosed && openBefore) closedAfterOpen = true
    else if (eyesOpen && !closedAfterOpen) openBefore = true
  }
  return false
}
