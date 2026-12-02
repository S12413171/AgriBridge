'use client'

import { useCallback, useMemo, useSyncExternalStore } from 'react'

const subscribeToStorage = (onChange: () => void) => {
  window.addEventListener('storage', onChange)
  return () => window.removeEventListener('storage', onChange)
}

const getServerSnapshot = () => null

export function useStoredJson<T extends object>(key: string): Partial<T> | null {
  const getSnapshot = useCallback(() => window.localStorage.getItem(key), [key])
  const storedValue = useSyncExternalStore(subscribeToStorage, getSnapshot, getServerSnapshot)

  return useMemo(() => {
    if (!storedValue) return null

    try {
      const parsed: unknown = JSON.parse(storedValue)
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? parsed as Partial<T>
        : null
    } catch (error) {
      console.debug('Failed to parse saved profile data:', error)
      return null
    }
  }, [storedValue])
}
