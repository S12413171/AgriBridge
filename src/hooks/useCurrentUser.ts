'use client'

import { useCallback, useEffect, useState } from 'react'
import { useAuth } from './useAuth'

interface FarmerProfileData {
  id: string
  name: string
  type: 'individual' | 'fpo'
  fpo_name: string
  verification_status: 'pending' | 'verified' | 'rejected'
  location_lat: number | null
  location_lng: number | null
  address: string
  district: string
  state: string
  pincode: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const FARMER_PROFILE_UPDATED_EVENT = 'agribridge:farmer-profile-updated'

export function useCurrentUser() {
  const { user } = useAuth()

  return {
    userId: user?.id ?? null,
    email: user?.email ?? null,
    role: user?.role ?? null,
    isAuthenticated: Boolean(user),
  }
}

export function useFarmerId() {
  const { user } = useAuth()
  return user?.role === 'farmer' ? user.id : null
}

export function useFarmerProfile() {
  const { user, loading: authLoading } = useAuth()
  const [profile, setProfile] = useState<FarmerProfileData | null>(null)
  const [profileLoading, setProfileLoading] = useState(true)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    if (!user || user.role !== 'farmer') {
      setProfile(null)
      setProfileLoading(false)
      return
    }

    setProfileLoading(true)
    try {
      const response = await fetch('/api/profile/farmer', { cache: 'no-store' })
      const body: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const message = isRecord(body) && typeof body.error === 'string'
          ? body.error
          : 'Unable to load your farmer profile.'
        throw new Error(message)
      }
      if (!isRecord(body) || typeof body.id !== 'string' || typeof body.name !== 'string'
        || (body.type !== 'individual' && body.type !== 'fpo')) {
        throw new Error('Farmer profile response was invalid.')
      }
      setProfile({
        id: body.id,
        name: body.name,
        type: body.type,
        fpo_name: typeof body.fpo_name === 'string' ? body.fpo_name : '',
        verification_status: body.verification_status === 'verified' || body.verification_status === 'rejected'
          ? body.verification_status
          : 'pending',
        location_lat: typeof body.location_lat === 'number' ? body.location_lat : null,
        location_lng: typeof body.location_lng === 'number' ? body.location_lng : null,
        address: typeof body.address === 'string' ? body.address : '',
        district: typeof body.district === 'string' ? body.district : '',
        state: typeof body.state === 'string' ? body.state : '',
        pincode: typeof body.pincode === 'string' ? body.pincode : '',
      })
      setError('')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load your farmer profile.')
    } finally {
      setProfileLoading(false)
    }
  }, [user])

  useEffect(() => {
    if (authLoading) return
    void Promise.resolve().then(refresh)
    window.addEventListener(FARMER_PROFILE_UPDATED_EVENT, refresh)
    return () => window.removeEventListener(FARMER_PROFILE_UPDATED_EVENT, refresh)
  }, [authLoading, refresh])

  return {
    id: profile?.id ?? '',
    name: profile?.name ?? '',
    email: user?.email ?? '',
    role: 'farmer' as const,
    type: profile?.type ?? 'individual',
    fpo_name: profile?.fpo_name ?? '',
    verification_status: profile?.verification_status ?? 'pending',
    location_lat: profile?.location_lat ?? null,
    location_lng: profile?.location_lng ?? null,
    address: profile?.address ?? '',
    district: profile?.district ?? '',
    state: profile?.state ?? '',
    pincode: profile?.pincode ?? '',
    loading: authLoading || profileLoading,
    error,
    refresh,
  }
}
