'use client'

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription, Input, Button, Alert, Badge } from '@/components/ui'
import { User, MapPin, Landmark, Check, Info } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { useFarmerProfile } from '@/hooks/useCurrentUser'
import { Reveal } from '@/components/motion'
import { useStoredJson } from '@/hooks/useStoredJson'

interface FarmerProfile {
  name: string
  email: string
  type: 'individual' | 'fpo'
  fpo_name: string
  location_lat: string
  location_lng: string
  address: string
  district: string
  state: string
  pincode: string
}

export default function FarmerProfilePage() {
  const { t } = useLanguage()
  const farmerProfile = useFarmerProfile()
  const storageKey = `farmer_profile_${farmerProfile.id || 'farmer1'}`
  const storedProfile = useStoredJson<FarmerProfile>(storageKey)
  const defaultProfile = useMemo<FarmerProfile>(() => ({
    name: farmerProfile.name,
    email: farmerProfile.email,
    type: farmerProfile.type,
    fpo_name: farmerProfile.type === 'fpo' ? 'Nashik Farmers Cooperative' : '',
    location_lat: '',
    location_lng: '',
    address: '',
    district: '',
    state: '',
    pincode: '',
  }), [farmerProfile])

  const [saving, setSaving] = useState(false)
  const [locating, setLocating] = useState(false)
  const [locationLoading, setLocationLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [profileDraft, setProfileDraft] = useState<FarmerProfile | null>(null)
  const [serverLocation, setServerLocation] = useState<Partial<FarmerProfile> | null>(null)
  const profile = useMemo(
    () => ({
      ...defaultProfile,
      ...storedProfile,
      location_lat: '',
      location_lng: '',
      address: '',
      district: '',
      state: '',
      pincode: '',
      ...serverLocation,
      ...profileDraft,
    }),
    [defaultProfile, storedProfile, serverLocation, profileDraft]
  )
  const setProfile = useCallback((nextProfile: FarmerProfile) => {
    setProfileDraft(nextProfile)
  }, [])

  const useCurrentLocation = () => {
    setError('')
    if (!navigator.geolocation) {
      setError('This browser does not support location access. Enter coordinates manually.')
      return
    }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setProfile({
          ...profile,
          location_lat: String(coords.latitude),
          location_lng: String(coords.longitude),
        })
        setLocating(false)
      },
      (locationError) => {
        setError(locationError.code === locationError.PERMISSION_DENIED
          ? 'Location permission was denied. Allow access or enter coordinates manually.'
          : locationError.code === locationError.TIMEOUT
            ? 'Location lookup timed out. Try again or enter coordinates manually.'
            : 'Unable to determine your location. Enter coordinates manually.')
        setLocating(false)
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    )
  }

  useEffect(() => {
    let active = true
    const loadLocation = async () => {
      try {
        const response = await fetch('/api/profile/location', { cache: 'no-store' })
        const data = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(data.error || 'Unable to load saved pickup location.')
        if (!active) return
        setServerLocation({
          location_lat: data.latitude == null ? '' : String(data.latitude),
          location_lng: data.longitude == null ? '' : String(data.longitude),
          address: typeof data.address === 'string' ? data.address : '',
          district: typeof data.district === 'string' ? data.district : '',
          state: typeof data.state === 'string' ? data.state : '',
          pincode: typeof data.pincode === 'string' ? data.pincode : '',
        })
      } catch (loadError) {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Unable to load saved pickup location.')
      } finally {
        if (active) setLocationLoading(false)
      }
    }
    void loadLocation()
    return () => {
      active = false
    }
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setSaving(true)

    try {
      const latitude = profile.location_lat.trim() === '' ? null : Number(profile.location_lat)
      const longitude = profile.location_lng.trim() === '' ? null : Number(profile.location_lng)
      if ((latitude === null) !== (longitude === null)
        || (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90))
        || (longitude !== null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180))) {
        throw new Error('Enter a valid latitude and longitude pair, or leave both blank.')
      }

      const response = await fetch('/api/profile/location', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          latitude,
          longitude,
          address: profile.address,
          district: profile.district,
          state: profile.state,
          pincode: profile.pincode,
        }),
      })
      const location = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(location.error || 'Unable to save pickup location.')
      setServerLocation({
        location_lat: location.latitude == null ? '' : String(location.latitude),
        location_lng: location.longitude == null ? '' : String(location.longitude),
        address: typeof location.address === 'string' ? location.address : '',
        district: typeof location.district === 'string' ? location.district : '',
        state: typeof location.state === 'string' ? location.state : '',
        pincode: typeof location.pincode === 'string' ? location.pincode : '',
      })
      localStorage.setItem(storageKey, JSON.stringify(profile))
      setSuccess(t('profile.update_success'))
      setTimeout(() => setSuccess(''), 3500)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('profile.update_fail'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Header Context */}
      <Reveal>
        <div className="border-b border-border pb-4">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/10 dark:bg-primary-950/70 border border-primary/20 dark:border-primary-800 text-xs font-semibold text-primary dark:text-[#8FBF2E] mb-1.5">
            <User className="w-3.5 h-3.5" />
            <span>Producer Operations</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold font-display tracking-tight text-foreground">
            {t('profile.farmer_title')}
          </h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
            {t('profile.farmer_subtitle')}
          </p>
        </div>
      </Reveal>

      {error && (
        <Alert type="error" onClose={() => setError('')}>
          {error}
        </Alert>
      )}

      {success && (
        <Alert type="success" onClose={() => setSuccess('')}>
          {success}
        </Alert>
      )}

      {/* Main Profile Form */}
      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Section 1: Producer Identity */}
        <Reveal delay={0.05}>
          <Card className="border border-border bg-card-bg shadow-xs">
            <CardHeader className="p-5 border-b border-border pb-3">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-base font-bold font-display text-foreground">
                    {t('profile.basic_info')}
                  </CardTitle>
                  <CardDescription className="text-xs text-muted-foreground">
                    Verified producer credentials for market allocation
                  </CardDescription>
                </div>
                <Badge variant="success" size="sm">
                  {t('farmer.profile.status_verified')}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Input
                  label={t('profile.full_name')}
                  value={profile.name}
                  onChange={(e) => setProfile({ ...profile, name: e.target.value })}
                  placeholder={t('profile.name_placeholder')}
                />

                <Input
                  label={t('profile.email')}
                  value={profile.email}
                  disabled
                  className="bg-neutral-100 dark:bg-card-bg cursor-not-allowed opacity-80"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-foreground mb-1.5">
                  {t('profile.farmer_type')}
                </label>
                <select
                  value={profile.type}
                  onChange={(e) => setProfile({ ...profile, type: e.target.value as 'individual' | 'fpo' })}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground text-xs focus:outline-none focus:ring-1 focus:ring-primary"
                  required
                >
                  <option value="individual">{t('profile.type_individual_farmer')}</option>
                  <option value="fpo">{t('profile.type_fpo')}</option>
                </select>
              </div>

              {profile.type === 'fpo' && (
                <Input
                  label={t('profile.fpo_name')}
                  value={profile.fpo_name}
                  onChange={(e) => setProfile({ ...profile, fpo_name: e.target.value })}
                  placeholder={t('profile.fpo_placeholder')}
                />
              )}
            </CardContent>
          </Card>
        </Reveal>

        {/* Section 2: Farmgate Dispatch Location & Demo Coordinates */}
        <Reveal delay={0.1}>
          <Card className="border border-border bg-card-bg shadow-xs">
            <CardHeader className="p-5 border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <MapPin className="w-4 h-4 text-primary" />
                <CardTitle className="text-base font-bold font-display text-foreground">
                  Farmgate Dispatch Point
                </CardTitle>
              </div>
              <CardDescription className="text-xs text-muted-foreground">
                Designated collection address used by the route optimization engine
              </CardDescription>
            </CardHeader>
            <CardContent className="p-5 space-y-4">
              <Input
                label={t('profile.address')}
                value={profile.address}
                onChange={(e) => setProfile({ ...profile, address: e.target.value })}
                placeholder={t('profile.address_placeholder')}
                required
              />

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Input
                  label={t('profile.district')}
                  value={profile.district}
                  onChange={(e) => setProfile({ ...profile, district: e.target.value })}
                  placeholder="District"
                />
                <Input
                  label={t('profile.state')}
                  value={profile.state}
                  onChange={(e) => setProfile({ ...profile, state: e.target.value })}
                  placeholder="State"
                />
                <Input
                  label={t('profile.pincode')}
                  value={profile.pincode}
                  onChange={(e) => setProfile({ ...profile, pincode: e.target.value })}
                  placeholder="Pincode"
                  pattern="[0-9]{6}"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                <Input
                  label={t('profile.latitude')}
                  type="number"
                  step="any"
                  min="-90"
                  max="90"
                  value={profile.location_lat}
                  onChange={(e) => setProfile({ ...profile, location_lat: e.target.value })}
                  placeholder="Farm latitude"
                />
                <Input
                  label={t('profile.longitude')}
                  type="number"
                  step="any"
                  min="-180"
                  max="180"
                  value={profile.location_lng}
                  onChange={(e) => setProfile({ ...profile, location_lng: e.target.value })}
                  placeholder="Farm longitude"
                />
              </div>
              <Button type="button" variant="outline" size="sm" onClick={useCurrentLocation} isLoading={locating} disabled={locationLoading}>
                <MapPin className="mr-1.5 h-4 w-4" />
                Use current location
              </Button>

              <div className="p-3 rounded-lg bg-surface-elevated/70 dark:bg-card-bg/60 border border-border flex items-center gap-2 text-xs font-mono text-muted-foreground">
                <Info className="w-4 h-4 text-primary shrink-0" />
                <span>
                  Save the actual farm pickup coordinates. Routing is unavailable until a valid coordinate pair is saved; no sample location is substituted.
                </span>
              </div>
            </CardContent>
          </Card>
        </Reveal>

        {/* Section 3: Truthful Farmgate Settlement Account */}
        <Reveal delay={0.15}>
          <Card className="border border-border bg-card-bg shadow-xs">
            <CardHeader className="p-5 border-b border-border pb-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Landmark className="w-4 h-4 text-primary" />
                  <CardTitle className="text-base font-bold font-display text-foreground">
                    {t('farmer.profile.settlement_title')}
                  </CardTitle>
                </div>
                <Badge variant="default" className="font-mono text-[10px]">
                  {t('farmer.profile.settlement_mode')}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="p-5 space-y-3 text-xs">
              <p className="text-muted-foreground leading-relaxed">
                {t('farmer.profile.settlement_note')}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-lg bg-neutral-50/70 dark:bg-card-bg/50 border border-border font-mono text-xs">
                <div>
                  <span className="text-muted-foreground text-[10px] block">Settlement Beneficiary:</span>
                  <strong className="text-foreground">{profile.name}</strong>
                </div>
                <div>
                  <span className="text-muted-foreground text-[10px] block">Producer Node Identifier:</span>
                  <strong className="text-primary dark:text-[#8FBF2E]">PROD-NSK-{farmerProfile.id.toUpperCase()}</strong>
                </div>
              </div>
            </CardContent>
          </Card>
        </Reveal>

        {/* Save Action */}
        <Reveal delay={0.2}>
          <div className="flex items-center justify-end">
            <Button
              type="submit"
              variant="primary"
              size="md"
              isLoading={saving}
              disabled={locationLoading}
              className="text-xs font-semibold shadow-xs"
            >
              <Check className="w-4 h-4 mr-1.5" />
              {t('farmer.profile.btn_save')}
            </Button>
          </div>
        </Reveal>
      </form>
    </div>
  )
}