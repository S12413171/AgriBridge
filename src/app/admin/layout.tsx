'use client'

import { useEffect } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import Link from 'next/link'
import { LayoutDashboard, MapPinned, Truck } from 'lucide-react'
import { PortalHeader } from '@/components/shared/portal-header'
import { useAuth } from '@/hooks/useAuth'
import { useLanguage } from '@/contexts/LanguageContext'
import { AssistantPanel } from '@/components/assistant/assistant-panel'

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const { t } = useLanguage()
  const router = useRouter()
  const pathname = usePathname()
  const { user, loading } = useAuth()

  useEffect(() => {
    if (loading) return
    if (!user) router.replace(`/login?next=${encodeURIComponent(pathname || '/admin/dashboard')}`)
    else if (user.role !== 'admin') router.replace(user.role === 'farmer' ? '/farmer/dashboard' : '/buyer/dashboard')
  }, [loading, pathname, router, user])

  if (loading) return <main className="min-h-screen bg-background p-8 text-foreground">Loading administrator account...</main>
  if (!user || user.role !== 'admin') return null

  const navItems = [
    { href: '/admin/dashboard', label: 'Overview', icon: LayoutDashboard },
    { href: '/admin/dispatch', label: 'Orders & dispatch', icon: Truck },
    { href: '/admin/verification-points', label: 'Verification points', icon: MapPinned },
  ]

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col transition-colors">
      <PortalHeader
        portalName={t('portal.admin_title')}
        portalHref="/admin/dashboard"
        pageTitle={t('admin.title')}
        badge="Operations Admin"
      />
      <nav aria-label="Administrator workspace" className="border-b border-border bg-card-bg">
        <div className="mx-auto flex w-full max-w-7xl gap-2 overflow-x-auto px-4 py-2 sm:px-6 lg:px-8">
          {navItems.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              aria-current={pathname === href ? 'page' : undefined}
              className={`inline-flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-sm font-semibold ${
                pathname === href
                  ? 'bg-primary text-white'
                  : 'text-muted-foreground hover:bg-surface-elevated hover:text-foreground'
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </Link>
          ))}
        </div>
      </nav>
      <main className="flex-1 w-full max-w-7xl xl:max-w-[1440px] 2xl:max-w-[1680px] mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {children}
      </main>
      <AssistantPanel role="admin" />
    </div>
  )
}
