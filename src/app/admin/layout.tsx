'use client'

'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { PortalHeader } from '@/components/shared/portal-header'
import { useAuth } from '@/hooks/useAuth'
import { useLanguage } from '@/contexts/LanguageContext'

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const { t } = useLanguage()
  const router = useRouter()
  const { user, loading } = useAuth()

  useEffect(() => {
    if (loading) return
    if (!user) router.replace('/login')
    else if (user.role !== 'admin') router.replace(user.role === 'farmer' ? '/farmer/dashboard' : '/buyer/dashboard')
  }, [loading, router, user])

  if (loading) return <main className="min-h-screen bg-background p-8 text-foreground">Loading administrator account...</main>
  if (!user || user.role !== 'admin') return null

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col transition-colors">
      <PortalHeader
        portalName={t('portal.admin_title')}
        portalHref="/admin/dashboard"
        pageTitle={t('admin.title')}
        badge="Operations Admin"
      />
      <main className="flex-1 w-full max-w-7xl xl:max-w-[1440px] 2xl:max-w-[1680px] mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {children}
      </main>
    </div>
  )
}
