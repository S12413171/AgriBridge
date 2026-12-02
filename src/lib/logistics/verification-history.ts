export type VerificationHistoryRow = Record<string, unknown>

export type VerificationHistoryResult =
  | { status: 'pending'; rows: [] }
  | { status: 'available'; rows: VerificationHistoryRow[] }
  | { status: 'failed'; rows: []; code: string; message: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function normalizeVerificationHistory(
  data: unknown,
  error: unknown,
): VerificationHistoryResult {
  if (error !== null && error !== undefined) {
    const record = isRecord(error) ? error : {}
    return {
      status: 'failed',
      rows: [],
      code: typeof record.code === 'string' && record.code ? record.code : 'UNKNOWN',
      message: typeof record.message === 'string' && record.message
        ? record.message
        : 'Supabase returned an unspecified verification-history error.',
    }
  }

  if (!Array.isArray(data) || data.some((row) => !isRecord(row))) {
    return {
      status: 'failed',
      rows: [],
      code: 'INVALID_RESPONSE',
      message: 'Verification history query returned an invalid response shape.',
    }
  }

  const rows = data.filter(isRecord)
  return rows.length === 0
    ? { status: 'pending', rows: [] }
    : { status: 'available', rows }
}
