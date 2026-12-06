'use client'

import React, { useCallback, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import { Card, CardContent, CardHeader, CardTitle, CardDescription, Input, Button, Alert, Badge } from '@/components/ui'
import { User, MapPin, Landmark, Check, Info } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { FARMER_PROFILE_UPDATED_EVENT, useFarmerProfile } from '@/hooks/useCurrentUser'
import { Reveal } from '@/components/motion'
import type { RouteCoordinates } from '@/lib/logistics/route'
import type { GeocodedLocation } from '@/lib/geocoding/nominatim'

const LocationPicker = dynamic(
  () => import('@/components/logistics/location-picker').then((module) => module.LocationPicker),
  { ssr: false, loading: () => <div className="h-[320px] animate-pulse rounded-lg bg-surface-elevated" /> },
)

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
  const defaultProfile = useMemo<FarmerProfile>(() => ({
    name: farmerProfile.name,
    email: farmerProfile.email,
    type: farmerProfile.type,
    fpo_name: farmerProfile.fpo_name,
    location_lat: farmerProfile.location_lat == null ? '' : String(farmerProfile.location_lat),
    location_lng: farmerProfile.location_lng == null ? '' : String(farmerProfile.location_lng),
    address: farmerProfile.address,
    district: farmerProfile.district,
    state: farmerProfile.state,
    pincode: farmerProfile.pincode,
  }), [
    farmerProfile.name,
    farmerProfile.email,
    farmerProfile.type,
    farmerProfile.fpo_name,
    farmerProfile.location_lat,
    farmerProfile.location_lng,
    farmerProfile.address,
    farmerProfile.district,
    farmerProfile.state,
    farmerProfile.pincode,
  ])

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [locationNeedsConfirmation, setLocationNeedsConfirmation] = useState(false)
  const [locationMessage, setLocationMessage] = useState('')
  const [profileDraft, setProfileDraft] = useState<FarmerProfile | null>(null)
  const profile = useMemo(
    () => ({ ...defaultProfile, ...profileDraft }),
    [defaultProfile, profileDraft]
  )
  const locationLoading = farmerProfile.loading
  const setProfile = useCallback((nextProfile: FarmerProfile) => {
    setProfileDraft(nextProfile)
  }, [])

  const updateProfile = useCallback((patch: Partial<FarmerProfile>) => {
    setProfileDraft((previous) => ({ ...defaultProfile, ...previous, ...patch }))
  }, [defaultProfile])

  const selectedCoordinates = useMemo<RouteCoordinates | null>(() => {
    const lat = Number(profile.location_lat)
    const lng = Number(profile.location_lng)
    return profile.location_lat.trim() && profile.location_lng.trim()
      && Number.isFinite(lat) && lat >= -90 && lat <= 90
      && Number.isFinite(lng) && lng >= -180 && lng <= 180
      ? { lat, lng }
      : null
  }, [profile.location_lat, profile.location_lng])

  const handleLocationChange = useCallback((coordinates: RouteCoordinates) => {
    updateProfile({
      location_lat: String(coordinates.lat),
      location_lng: String(coordinates.lng),
      address: '',
      district: '',
      state: '',
      pincode: '',
    })
    setLocationNeedsConfirmation(true)
    setLocationMessage('Location changed. Review the suggested address, complete any missing fields and confirm before saving.')
  }, [updateProfile])

  const handleLocationSuggestion = useCallback((location: GeocodedLocation) => {
    updateProfile({
      location_lat: String(location.lat),
      location_lng: String(location.lng),
      address: location.address,
      district: location.district,
      state: location.state,
      pincode: location.pincode,
    })
    const missing = [
      !location.address && 'address',
      !location.district && 'district',
      !location.state && 'state',
      !location.pincode && 'pincode',
    ].filter(Boolean)
    setLocationMessage(missing.length
      ? `Address lookup left ${missing.join(', ')} blank. Complete those fields manually, then confirm the location.`
      : 'Address details found. Review them and confirm the location before saving.')
  }, [updateProfile])

  const confirmLocation = () => {
    const missing = [
      !profile.address.trim() && 'address',
      !profile.district.trim() && 'district',
      !profile.state.trim() && 'state',
      !profile.pincode.trim() && 'pincode',
    ].filter(Boolean)
    if (!selectedCoordinates) {
      setLocationMessage('Select a valid latitude and longitude before confirming.')
      return
    }
    if (missing.length) {
      setLocationMessage(`Complete the missing ${Array.from(new Set(missing)).join(', ')} manually before confirming this location.`)
      return
    }
    setLocationNeedsConfirmation(false)
    setLocationMessage('Location confirmed. Save Changes to update your farmgate dispatch point.')
  }

  const handleManualCoordinateChange = (field: 'latitude' | 'longitude', value: string) => {
    updateProfile({
      location_lat: field === 'latitude' ? value : profile.location_lat,
      location_lng: field === 'longitude' ? value : profile.location_lng,
      address: '',
      district: '',
      state: '',
      pincode: '',
    })
    setLocationNeedsConfirmation(true)
    setLocationMessage('Manual coordinates changed. Confirm them on the map and complete the address before saving.')
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (locationNeedsConfirmation) {
      setError('Confirm the selected farmgate location and complete its address before saving.')
      return
    }
    setSaving(true)

    try {
      const latitude = profile.location_lat.trim() === '' ? null : Number(profile.location_lat)
      const longitude = profile.location_lng.trim() === '' ? null : Number(profile.location_lng)
      if ((latitude === null) !== (longitude === null)
        || (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90))
        || (longitude !== null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180))) {
        throw new Error('Enter a valid latitude and longitude pair, or leave both blank.')
      }

      const response = await fetch('/api/profile/farmer', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: profile.name,
          type: profile.type,
          fpo_name: profile.fpo_name,
          location_lat: latitude,
          location_lng: longitude,
          address: profile.address,
          district: profile.district,
          state: profile.state,
          pincode: profile.pincode,
        }),
      })
      const savedProfile = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(savedProfile.error || 'Unable to save farmer profile.')
      setProfileDraft({
        name: savedProfile.name,
        email: farmerProfile.email,
        type: savedProfile.type,
        fpo_name: savedProfile.fpo_name ?? '',
        location_lat: savedProfile.location_lat == null ? '' : String(savedProfile.location_lat),
        location_lng: savedProfile.location_lng == null ? '' : String(savedProfile.location_lng),
        address: savedProfile.address ?? '',
        district: savedProfile.district ?? '',
        state: savedProfile.state ?? '',
        pincode: savedProfile.pincode ?? '',
      })
      window.dispatchEvent(new Event(FARMER_PROFILE_UPDATED_EVENT))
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

      {(error || farmerProfile.error) && (
        <Alert type="error" onClose={() => setError('')}>
          {error || farmerProfile.error}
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
                <Badge variant={farmerProfile.verification_status === 'verified' ? 'success' : 'warning'} size="sm">
                  {farmerProfile.verification_status === 'verified'
                    ? t('farmer.profile.status_verified')
                    : farmerProfile.verification_status === 'rejected' ? 'Verification rejected' : 'Verification pending'}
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
              <LocationPicker
                value={selectedCoordinates}
                onChange={handleLocationChange}
                onLocationSuggestion={handleLocationSuggestion}
                onConfirmLocation={confirmLocation}
              />

              {locationMessage && (
                <p role="status" className={`text-xs ${locationNeedsConfirmation ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`}>
                  {locationMessage}
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Input
                  label={t('profile.address')}
                  value={profile.address}
                  onChange={(e) => updateProfile({ address: e.target.value })}
                  placeholder={t('profile.address_placeholder')}
                  required
                />
                <Input
                  label={t('profile.district')}
                  value={profile.district}
                  onChange={(e) => updateProfile({ district: e.target.value })}
                  placeholder="District or local administrative area"
                  required={locationNeedsConfirmation}
                />
                <Input
                  label={t('profile.state')}
                  value={profile.state}
                  onChange={(e) => updateProfile({ state: e.target.value })}
                  placeholder="State"
                  required={locationNeedsConfirmation}
                />
                <Input
                  label={t('profile.pincode')}
                  value={profile.pincode}
                  onChange={(e) => updateProfile({ pincode: e.target.value })}
                  placeholder="6-digit pincode"
                  pattern="[0-9]{6}"
                  required={locationNeedsConfirmation}
                />
              </div>

              <details className="rounded-lg border border-border p-3">
                <summary className="cursor-pointer text-xs font-semibold text-foreground">
                  Advanced Location Settings — enter coordinates manually
                </summary>
                <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Input
                    label={t('profile.latitude')}
                    type="number"
                    step="any"
                    min="-90"
                    max="90"
                    value={profile.location_lat}
                    onChange={(e) => handleManualCoordinateChange('latitude', e.target.value)}
                    placeholder="Farm latitude"
                  />
                  <Input
                    label={t('profile.longitude')}
                    type="number"
                    step="any"
                    min="-180"
                    max="180"
                    value={profile.location_lng}
                    onChange={(e) => handleManualCoordinateChange('longitude', e.target.value)}
                    placeholder="Farm longitude"
                  />
                </div>
              </details>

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
                  <strong className="text-primary dark:text-[#8FBF2E]">PROD-{farmerProfile.id.slice(0, 8).toUpperCase()}</strong>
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
              disabled={locationLoading || locationNeedsConfirmation}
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