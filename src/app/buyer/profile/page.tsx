'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle, Input, Button, Alert } from '@/components/ui'
import { useAuth } from '@/hooks/useAuth'
import { useLanguage } from '@/contexts/LanguageContext'
import { Reveal } from '@/components/motion'
import { useStoredJson } from '@/hooks/useStoredJson'
import { MapPin } from 'lucide-react'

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
  const storageKey = `buyer_profile_${user?.id || 'buyer1'}`
  const storedProfile = useStoredJson<BuyerProfile>(storageKey)
  const defaultProfile = useMemo<BuyerProfile>(() => ({
    name: 'Amit Sharma',
    type: 'wholesaler',
    business_name: 'Sharma Traders',
    location_lat: '',
    location_lng: '',
    address: '',
    district: '',
    state: '',
    pincode: '',
  }), [])

  const [saving, setSaving] = useState(false)
  const [locating, setLocating] = useState(false)
  const [locationLoading, setLocationLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [profileDraft, setProfileDraft] = useState<BuyerProfile | null>(null)
  const [serverLocation, setServerLocation] = useState<Partial<BuyerProfile> | null>(null)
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
  const setProfile = useCallback((nextProfile: BuyerProfile) => {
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
        if (!response.ok) throw new Error(data.error || 'Unable to load saved delivery location.')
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
        if (active) setError(loadError instanceof Error ? loadError.message : 'Unable to load saved delivery location.')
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
      if (!response.ok) throw new Error(location.error || 'Unable to save delivery location.')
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
      setTimeout(() => setSuccess(''), 3000)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('profile.update_fail'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <Reveal>
        <div>
          <h2 className="text-2xl font-bold text-foreground">{t('profile.buyer_title')}</h2>
          <p className="text-muted-foreground">{t('profile.buyer_subtitle')}</p>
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

      {/* Profile Form */}
      <Reveal delay={0.05}>
        <Card className="border border-border bg-card-bg">
          <CardHeader>
            <CardTitle className="text-foreground">{t('profile.basic_info')}</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-6">
              <Input
                label={t('profile.full_name')}
                value={profile.name}
                onChange={(e) => setProfile({ ...profile, name: e.target.value })}
                placeholder={t('profile.name_placeholder')}
                required
              />

              <div>
                <label className="block text-sm font-medium text-foreground/90 mb-2">
                  {t('profile.buyer_type')}
                </label>
                <select
                  value={profile.type}
                  onChange={(e) => setProfile({
                    ...profile,
                    type: e.target.value as BuyerProfile['type'],
                  })}
                  className="w-full px-4 py-2 border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-secondary bg-card-bg text-foreground"
                  required
                >
                  <option value="individual">{t('profile.type_individual_buyer')}</option>
                  <option value="retailer">{t('profile.type_retailer')}</option>
                  <option value="wholesaler">{t('profile.type_wholesaler')}</option>
                  <option value="institution">{t('profile.type_institution')}</option>
                </select>
              </div>

              {['retailer', 'wholesaler', 'institution'].includes(profile.type) && (
                <Input
                  label={t('profile.business_name')}
                  value={profile.business_name}
                  onChange={(e) => setProfile({ ...profile, business_name: e.target.value })}
                  placeholder={t('profile.business_placeholder')}
                />
              )}

              <div className="grid grid-cols-2 gap-4">
                <Input
                  label={t('profile.district')}
                  value={profile.district}
                  onChange={(e) => setProfile({ ...profile, district: e.target.value })}
                  placeholder="e.g., Thane"
                />
                <Input
                  label={t('profile.state')}
                  value={profile.state}
                  onChange={(e) => setProfile({ ...profile, state: e.target.value })}
                  placeholder="e.g., Maharashtra"
                />
              </div>

              <Input
                label={t('profile.address')}
                value={profile.address}
                onChange={(e) => setProfile({ ...profile, address: e.target.value })}
                placeholder={t('profile.address_placeholder')}
              />

              <Input
                label={t('profile.pincode')}
                value={profile.pincode}
                onChange={(e) => setProfile({ ...profile, pincode: e.target.value })}
                placeholder="400601"
                pattern="[0-9]{6}"
              />

              <div className="grid grid-cols-2 gap-4">
                <Input
                  label={t('profile.latitude')}
                  type="number"
                  step="any"
                  min="-90"
                  max="90"
                  placeholder="Latitude (-90 to 90)"
                  value={profile.location_lat}
                  onChange={(e) => setProfile({ ...profile, location_lat: e.target.value })}
                />
                <Input
                  label={t('profile.longitude')}
                  type="number"
                  step="any"
                  min="-180"
                  max="180"
                  placeholder="Longitude (-180 to 180)"
                  value={profile.location_lng}
                  onChange={(e) => setProfile({ ...profile, location_lng: e.target.value })}
                />
              </div>
              <Button type="button" variant="outline" onClick={useCurrentLocation} isLoading={locating} disabled={locationLoading}>
                <MapPin className="mr-2 h-4 w-4" />
                Use current location
              </Button>

              <div className="pt-4">
                <p className="text-xs text-muted-foreground mb-3">
                  Enter the actual delivery address coordinates. Routes remain unavailable until a valid pair is saved; no sample location is substituted.
                </p>
                <Button type="submit" variant="secondary" isLoading={saving} disabled={locationLoading}>
                  {t('profile.save_changes')}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </Reveal>

      {/* Account Information */}
      <Reveal delay={0.1}>
        <Card className="border border-border bg-card-bg">
          <CardHeader>
            <CardTitle className="text-foreground">{t('profile.account_info')}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-foreground/80 mb-1">{t('profile.email')}</label>
                <p className="text-foreground font-medium">{user?.email || 'buyer1@demo.com'}</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-foreground/80 mb-1">{t('profile.account_type')}</label>
                <p className="text-foreground font-medium">{t('profile.role_buyer')}</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-foreground/80 mb-1">{t('profile.member_since')}</label>
                <p className="text-foreground font-medium">{t('profile.member_date')}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </Reveal>
    </div>
  )
}