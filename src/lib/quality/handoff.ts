import type { QualityAssessmentResult } from '@/types/quality'

const DATABASE_NAME = 'agribridge-quality-handoff'
const STORE_NAME = 'assessments'
const HANDOFF_KEY = 'qualityAssessmentId'

export interface QualityHandoff {
  file: Blob
  fileName: string
  mimeType: string
  assessment: QualityAssessmentResult
  proof: string
}

function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Unable to access browser storage'))
  })
}

export async function saveQualityHandoff(handoff: QualityHandoff): Promise<string> {
  const database = await openStore()
  const key = crypto.randomUUID()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      transaction.objectStore(STORE_NAME).put(handoff, key)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to save the assessment'))
      transaction.onabort = () => reject(transaction.error ?? new Error('Unable to save the assessment'))
    })
    sessionStorage.setItem(HANDOFF_KEY, key)
    return key
  } finally {
    database.close()
  }
}

export async function takeQualityHandoff(): Promise<QualityHandoff | null> {
  const key = sessionStorage.getItem(HANDOFF_KEY)
  if (!key) return null
  sessionStorage.removeItem(HANDOFF_KEY)
  const database = await openStore()
  try {
    return await new Promise<QualityHandoff | null>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      const store = transaction.objectStore(STORE_NAME)
      const request = store.get(key)
      request.onsuccess = () => {
        store.delete(key)
        resolve((request.result as QualityHandoff | undefined) ?? null)
      }
      request.onerror = () => reject(request.error ?? new Error('Unable to restore the assessment'))
    })
  } finally {
    database.close()
  }
}
