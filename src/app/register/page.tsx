'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { useRouter } from 'next/navigation'
import { Button, Input, Select, Alert } from '@/components/ui'
import { UserPlus } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import { useAuth } from '@/hooks/useAuth'
import { roleDashboardPath } from '@/lib/auth/paths'

export default function RegisterPage() {
  const { t } = useLanguage()
  const router = useRouter()
  const { user, loading: authLoading } = useAuth()
  const [formData, setFormData] = useState({
    email: '',
    password: '',
    confirmPassword: '',
    role: 'farmer',
    phone: '',
  })
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [isLoading, setIsLoading] = useState(false)

  useEffect(() => {
    if (!authLoading && user) router.replace(roleDashboardPath(user.role))
  }, [authLoading, router, user])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setSuccess('')

    if (formData.password !== formData.confirmPassword) {
      setError(t('auth.passwords_mismatch'))
      return
    }

    if (formData.password.length < 6) {
      setError(t('auth.password_min'))
      return
    }

    setIsLoading(true)

    try {
      const response = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: formData.email,
          password: formData.password,
          role: formData.role,
          phone: formData.phone,
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Registration failed')
      setSuccess(data.message || 'Account created. Check your email to confirm the address before signing in.')
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Registration failed. Please try again.')
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4 py-8">
      <div className="max-w-md w-full">
        {/* Brand */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-14 h-14 bg-white overflow-hidden rounded-2xl shadow-lg mb-4 ring-1 ring-neutral-200">
            <Image src="/images/agribridge-logo.png" alt="" width={56} height={56} className="w-full h-full object-cover" />
          </div>
          <p className="text-sm font-semibold text-foreground">AgriBridge</p>
          <p className="text-xs text-muted-foreground mt-1">{t('nav.subtitle')}</p>
          <h1 className="text-3xl font-bold text-foreground">{t('auth.register_title')}</h1>
          <p className="text-muted-foreground mt-2">{t('auth.register_desc')}</p>
        </div>

        <div className="bg-card-bg rounded-2xl shadow-xl border border-border p-8">
          <div className="text-center mb-6">
            <h2 className="text-lg font-semibold text-foreground">{t('auth.register_get_started')}</h2>
          </div>

          {error && (
            <Alert type="error" onClose={() => setError('')} className="mb-4">
              {error}
            </Alert>
          )}
          {success && (
            <Alert type="success" className="mb-4">
              {success}
            </Alert>
          )}

          <form onSubmit={handleSubmit} className="space-y-6">
            <Input
              label={t('auth.email')}
              type="email"
              value={formData.email}
              onChange={(e) => setFormData({ ...formData, email: e.target.value })}
              placeholder="you@example.com"
              required
            />
            <Input
              label={t('auth.phone_optional')}
              type="tel"
              value={formData.phone}
              onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
              placeholder="+91 9876543210"
            />
            <Select
              label={t('auth.role_label')}
              value={formData.role}
              onChange={(e) => setFormData({ ...formData, role: e.target.value as 'farmer' | 'buyer' })}
              options={[
                { value: 'farmer', label: t('auth.role_farmer_option') },
                { value: 'buyer', label: t('auth.role_buyer_option') },
              ]}
              required
            />
            <Input
              label={t('auth.password')}
              type="password"
              value={formData.password}
              onChange={(e) => setFormData({ ...formData, password: e.target.value })}
              placeholder="••••••••"
              required
              minLength={6}
            />
            <Input
              label={t('auth.confirm_password')}
              type="password"
              value={formData.confirmPassword}
              onChange={(e) => setFormData({ ...formData, confirmPassword: e.target.value })}
              placeholder="••••••••"
              required
              minLength={6}
            />
            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="w-full font-semibold"
              isLoading={isLoading}
              leftIcon={<UserPlus className="w-4 h-4" />}
            >
              {t('auth.btn_create_account')}
            </Button>
          </form>

          <div className="mt-6 text-center">
            <p className="text-muted-foreground text-sm">
              {t('auth.already_account')}{' '}
              <Link href="/login" className="text-primary dark:text-[#8FBF2E] font-semibold hover:underline">
                {t('auth.signin_link')}
              </Link>
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}