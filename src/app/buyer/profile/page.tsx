'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import {
  Building2,
  Check,
  Contact,
  MapPin,
  User,
} from 'lucide-react'
import { Alert, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from '@/components/ui'
import { Reveal } from '@/components/motion'
import { useAuth } from '@/hooks/useAuth'
import { useLanguage } from '@/contexts/LanguageContext'
import type { RouteCoordinates } from '@/lib/logistics/route'
import type { GeocodedLocation } from '@/lib/geocoding/nominatim'

const LocationPicker = dynamic(
  () => import('@/components/logistics/location-picker').then((module) => module.LocationPicker),
  { ssr: false, loading: () => <div className="h-[320px] animate-pulse rounded-lg bg-surface-elevated" /> },
)

interface BuyerProfile {
  name: string
  type: 'individual' | 'retailer' | 'wholesaler' | 'institution'
  business_name: string
  location_lat: string
  location_lng: string
  address: string
  district: string
  state: string
  pincode: string
}

export default function BuyerProfilePage() {
  const { t } = useLanguage()
  const { user } = useAuth()
  const defaultProfile = useMemo<BuyerProfile>(() => ({
    name: '',
    type: 'individual',
    business_name: '',
    location_lat: '',
    location_lng: '',
    address: '',
    district: '',
    state: '',
    pincode: '',
  }), [])
  const [saving, setSaving] = useState(false)
  const [locationLoading, setLocationLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [locationNeedsConfirmation, setLocationNeedsConfirmation] = useState(false)
  const [locationMessage, setLocationMessage] = useState('')
  const [profileDraft, setProfileDraft] = useState<BuyerProfile | null>(null)
  const profile = useMemo(
    () => ({ ...defaultProfile, ...profileDraft }),
    [defaultProfile, profileDraft],
  )

  const updateProfile = useCallback((patch: Partial<BuyerProfile>) => {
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
    setLocationMessage('Delivery location changed. Review the address, complete missing fields and confirm before saving.')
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
      : 'Address details found. Review them and confirm the delivery location before saving.')
  }, [updateProfile])

  const confirmLocation = () => {
    const missing = [
      !profile.address.trim() && 'address',
      !profile.district.trim() && 'district',
      !profile.state.trim() && 'state',
      !/^\d{6}$/.test(profile.pincode.trim()) && 'six-digit pincode',
    ].filter(Boolean)
    if (!selectedCoordinates) {
      setLocationMessage('Select a valid latitude and longitude before confirming.')
      return
    }
    if (missing.length) {
      setLocationMessage(`Complete the missing ${missing.join(', ')} manually before confirming this location.`)
      return
    }
    setLocationNeedsConfirmation(false)
    setLocationMessage('Location confirmed. Save Changes to update your delivery address.')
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

  useEffect(() => {
    let active = true
    const loadProfile = async () => {
      try {
        const response = await fetch('/api/profile/buyer', { cache: 'no-store' })
        const data = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(data.error || 'Unable to load buyer profile.')
        if (!active) return
        setProfileDraft({
          name: typeof data.name === 'string' ? data.name : '',
          type: data.type === 'retailer' || data.type === 'wholesaler' || data.type === 'institution'
            ? data.type
            : 'individual',
          business_name: typeof data.business_name === 'string' ? data.business_name : '',
          location_lat: data.location_lat == null ? '' : String(data.location_lat),
          location_lng: data.location_lng == null ? '' : String(data.location_lng),
          address: typeof data.address === 'string' ? data.address : '',
          district: typeof data.district === 'string' ? data.district : '',
          state: typeof data.state === 'string' ? data.state : '',
          pincode: typeof data.pincode === 'string' ? data.pincode : '',
        })
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Unable to load buyer profile.')
        }
      } finally {
        if (active) setLocationLoading(false)
      }
    }
    void loadProfile()
    return () => {
      active = false
    }
  }, [])

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    setSuccess('')
    if (locationNeedsConfirmation) {
      setError('Confirm the selected delivery location and complete its address before saving.')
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

      const response = await fetch('/api/profile/buyer', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: profile.name,
          type: profile.type,
          business_name: profile.business_name,
          location_lat: latitude,
          location_lng: longitude,
          address: profile.address,
          district: profile.district,
          state: profile.state,
          pincode: profile.pincode,
        }),
      })
      const savedProfile = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(savedProfile.error || 'Unable to save buyer profile.')
      setProfileDraft({
        name: savedProfile.name,
        type: savedProfile.type,
        business_name: savedProfile.business_name ?? '',
        location_lat: savedProfile.location_lat == null ? '' : String(savedProfile.location_lat),
        location_lng: savedProfile.location_lng == null ? '' : String(savedProfile.location_lng),
        address: savedProfile.address ?? '',
        district: savedProfile.district ?? '',
        state: savedProfile.state ?? '',
        pincode: savedProfile.pincode ?? '',
      })
      setSuccess(t('profile.update_success'))
      window.setTimeout(() => setSuccess(''), 3500)
    } catch (saveError: unknown) {
      setError(saveError instanceof Error ? saveError.message : t('profile.update_fail'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="max-w-4xl space-y-6">
      <Reveal>
        <div className="border-b border-border pb-4">
          <div className="mb-1.5 inline-flex items-center gap-1.5 rounded-full border border-secondary/20 bg-secondary/10 px-3 py-1 text-xs font-semibold text-secondary">
            <User className="h-3.5 w-3.5" />
            <span>Buyer Operations</span>
          </div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            {t('profile.buyer_title')}
          </h1>
          <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
            {t('profile.buyer_subtitle')}
          </p>
        </div>
      </Reveal>

      {error && <Alert type="error" onClose={() => setError('')}>{error}</Alert>}
      {success && <Alert type="success" onClose={() => setSuccess('')}>{success}</Alert>}

      <form onSubmit={handleSubmit} className="space-y-6">
        <Reveal delay={0.05}>
          <Card className="border border-border bg-card-bg shadow-xs">
            <CardHeader className="border-b border-border p-5 pb-3">
              <div className="flex items-center gap-2">
                <Contact className="h-4 w-4 text-primary" />
                <CardTitle className="font-display text-base font-bold text-foreground">
                  {t('profile.basic_info')}
                </CardTitle>
              </div>
              <CardDescription className="text-xs text-muted-foreground">
                Buyer and organization details used for marketplace orders
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 p-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Input
                  label={t('profile.full_name')}
                  value={profile.name}
                  onChange={(event) => updateProfile({ name: event.target.value })}
                  placeholder={t('profile.name_placeholder')}
                  required
                />
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-foreground">
                    {t('profile.buyer_type')}
                  </label>
                  <select
                    value={profile.type}
                    onChange={(event) => updateProfile({
                      type: event.target.value as BuyerProfile['type'],
                    })}
                    className="w-full rounded-lg border border-border bg-card-bg px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                    required
                  >
                    <option value="individual">{t('profile.type_individual_buyer')}</option>
                    <option value="retailer">{t('profile.type_retailer')}</option>
                    <option value="wholesaler">{t('profile.type_wholesaler')}</option>
                    <option value="institution">{t('profile.type_institution')}</option>
                  </select>
                </div>
              </div>
              {profile.type !== 'individual' && (
                <Input
                  label={t('profile.business_name')}
                  value={profile.business_name}
                  onChange={(event) => updateProfile({ business_name: event.target.value })}
                  placeholder={t('profile.business_placeholder')}
                />
              )}
            </CardContent>
          </Card>
        </Reveal>

        <Reveal delay={0.1}>
          <Card className="border border-border bg-card-bg shadow-xs">
            <CardHeader className="border-b border-border p-5 pb-3">
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-primary" />
                <CardTitle className="font-display text-base font-bold text-foreground">
                  Delivery Location
                </CardTitle>
              </div>
              <CardDescription className="text-xs text-muted-foreground">
                Select the exact delivery point used for future route calculations
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 p-5">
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
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Input
                  label={t('profile.address')}
                  value={profile.address}
                  onChange={(event) => updateProfile({ address: event.target.value })}
                  placeholder={t('profile.address_placeholder')}
                  required={locationNeedsConfirmation}
                />
                <Input
                  label={t('profile.district')}
                  value={profile.district}
                  onChange={(event) => updateProfile({ district: event.target.value })}
                  placeholder="District or local administrative area"
                  required={locationNeedsConfirmation}
                />
                <Input
                  label={t('profile.state')}
                  value={profile.state}
                  onChange={(event) => updateProfile({ state: event.target.value })}
                  placeholder="State"
                  required={locationNeedsConfirmation}
                />
                <Input
                  label={t('profile.pincode')}
                  value={profile.pincode}
                  onChange={(event) => updateProfile({ pincode: event.target.value })}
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
                    onChange={(event) => handleManualCoordinateChange('latitude', event.target.value)}
                    placeholder="Delivery latitude"
                  />
                  <Input
                    label={t('profile.longitude')}
                    type="number"
                    step="any"
                    min="-180"
                    max="180"
                    value={profile.location_lng}
                    onChange={(event) => handleManualCoordinateChange('longitude', event.target.value)}
                    placeholder="Delivery longitude"
                  />
                </div>
              </details>
              <div className="rounded-lg border border-border bg-surface-elevated/70 p-3 text-xs text-muted-foreground">
                Save a confirmed address and coordinate pair together. Existing profile details are not changed until you select, confirm and save a new location.
              </div>
            </CardContent>
          </Card>
        </Reveal>

        <Reveal delay={0.15}>
          <Card className="border border-border bg-card-bg shadow-xs">
            <CardHeader className="border-b border-border p-5 pb-3">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-primary" />
                <CardTitle className="font-display text-base font-bold text-foreground">
                  {t('profile.account_info')}
                </CardTitle>
              </div>
              <CardDescription className="text-xs text-muted-foreground">
                Sign-in and account role details
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
              <div>
                <span className="mb-1 block text-xs font-semibold text-muted-foreground">{t('profile.email')}</span>
                <p className="text-sm font-medium text-foreground">{user?.email || 'Not available'}</p>
              </div>
              <div>
                <span className="mb-1 block text-xs font-semibold text-muted-foreground">{t('profile.account_type')}</span>
                <p className="text-sm font-medium text-foreground">{t('profile.role_buyer')}</p>
              </div>
            </CardContent>
          </Card>
        </Reveal>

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
              <Check className="mr-1.5 h-4 w-4" />
              {t('profile.save_changes')}
            </Button>
          </div>
        </Reveal>
      </form>
    </div>
  )
}
