import { createHash } from 'node:crypto'

export function hashAdminAuthorizationToken(token: string) {
  return createHash('sha256').update(token.toLowerCase()).digest('hex')
}
