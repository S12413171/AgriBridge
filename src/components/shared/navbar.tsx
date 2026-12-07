'use client'

import React, { useState, useEffect, useCallback } from 'react'
import { useRouter, usePathname } from 'next/navigation'
import Link from 'next/link'
import { motion, AnimatePresence, useReducedMotion } from 'motion/react'
import { Button } from '../ui'
import { useAuth } from '@/hooks/useAuth'
import { NotificationPanel, NotificationBadge } from '../notifications'
import { Menu, X, Bell, LogOut, Sun, Moon, Globe, ArrowRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import { useTheme } from '@/contexts/ThemeContext'
import { AnimatedTopDock } from './animated-top-dock'

export const Navbar: React.FC = () => {
  const { user, supabaseUser, signOut, loading } = useAuth()
  const { language, setLanguage, t } = useLanguage()
  const { theme, toggleTheme } = useTheme()
  const [showNotifications, setShowNotifications] = useState(false)
  const [unreadCount, setUnreadCount] = useState(0)
  const [showMobileMenu, setShowMobileMenu] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const pathname = usePathname()
  const shouldReduceMotion = useReducedMotion()

  const router = useRouter()
  const isAuthenticated = Boolean(
    !loading && user?.id && supabaseUser?.id === user.id
  )

  // Detect scroll for navbar background
  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 16)
    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => window.removeEventListener('scroll', handleScroll)
  }, [])

  const handleLogout = async () => {
    try {
      await signOut()
      router.push('/')
    } catch (error) {
      console.error('Logout error:', error)
    }
  }

  const fetchUnreadCount = useCallback(async (signal: AbortSignal) => {
    if (!isAuthenticated) return

    try {
      const response = await fetch('/api/notifications', { signal })
      if (response.status === 401) {
        setUnreadCount(0)
        return
      }
      if (!response.ok) return

      const data = await response.json()
      setUnreadCount(data.filter((n: { is_read: boolean }) => !n.is_read).length)
    } catch (error) {
      if (!signal.aborted) {
        console.error('Error fetching unread count:', error)
      }
    }
  }, [isAuthenticated])

  useEffect(() => {
    if (!isAuthenticated) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setUnreadCount(0)
      return
    }

    let controller: AbortController | null = null
    const pollUnreadCount = () => {
      controller?.abort()
      controller = new AbortController()
      void fetchUnreadCount(controller.signal)
    }

    pollUnreadCount()
    const interval = window.setInterval(pollUnreadCount, 30000)
    return () => {
      window.clearInterval(interval)
      controller?.abort()
    }
  }, [fetchUnreadCount, isAuthenticated])

  // Don't show top navbar inside dashboard layouts (they have their own sidebar)
  const isDashboard = pathname?.startsWith('/buyer') || pathname?.startsWith('/farmer') || pathname?.startsWith('/admin')

  if (isDashboard) return null

  return (
    <>
      <header className={cn(
        'sticky top-0 z-50 transition-all duration-300',
        scrolled
          ? 'border-b border-neutral-200/80 dark:border-border bg-white/95 dark:bg-[#111713]/95 backdrop-blur-md shadow-xs'
          : 'border-b border-neutral-200/40 dark:border-border/40 bg-white/90 dark:bg-[#111713]/90 backdrop-blur-md'
      )}>
        <div className="w-full max-w-7xl xl:max-w-[1440px] 2xl:max-w-[1680px] mx-auto px-3 sm:px-6 lg:px-8 xl:px-12">
          <AnimatedTopDock
            className={pathname === '/marketplace' ? 'atd-marketplace' : ''}
            actions={
            <div className="flex items-center gap-1 sm:gap-2">
                {/* Language Selector */}
                <label className="relative flex items-center">
                  <Globe className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-neutral-500" />
                  <span className="sr-only">Language</span>
                  <select
                    value={language}
                    onChange={(event) => setLanguage(event.target.value as 'en' | 'hi' | 'mr')}
                    aria-label="Select language"
                    className="h-9 min-w-[92px] rounded-custom border border-neutral-200 bg-transparent pl-7 pr-2 text-[11px] font-semibold text-neutral-700 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-card-hover"
                  >
                    <option value="en">English</option>
                    <option value="hi">हिन्दी</option>
                    <option value="mr">मराठी</option>
                  </select>
                </label>

                {/* Dark/Light Theme Toggle */}
                <button
                  onClick={toggleTheme}
                  aria-label={t('nav.theme_toggle')}
                  className="p-2 rounded-custom border border-neutral-200 dark:border-neutral-600 hover:bg-neutral-100 dark:hover:bg-card-hover text-neutral-600 dark:text-neutral-400 transition duration-150 active:scale-[0.98]"
                >
                  {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
                </button>

                {/* Notifications */}
                {isAuthenticated && user && (
                  <div className="relative">
                    <button
                      onClick={() => setShowNotifications(!showNotifications)}
                      aria-label={`Notifications, ${unreadCount} unread`}
                      aria-expanded={showNotifications}
                      className="p-2 rounded-custom border border-neutral-200 dark:border-neutral-600 hover:bg-neutral-100 dark:hover:bg-card-hover text-neutral-600 dark:text-neutral-400 transition duration-150 relative active:scale-[0.98]"
                    >
                      <Bell className="w-4 h-4" />
                      <NotificationBadge count={unreadCount} />
                    </button>
                    {showNotifications && (
                      <NotificationPanel
                        onClose={() => setShowNotifications(false)}
                      />
                    )}
                  </div>
                )}

                {/* Auth / CTA */}
                {user ? (
                  <div className="hidden sm:flex items-center gap-2">
                    <Link href={user.role === 'farmer' ? '/farmer/dashboard' : user.role === 'admin' ? '/admin/dashboard' : '/buyer/dashboard'}>
                      <Button variant="outline" size="sm" className="text-xs font-semibold">
                        {t('nav.dashboard')}
                        <ArrowRight className="w-3.5 h-3.5 ml-1" />
                      </Button>
                    </Link>
                    <button
                      onClick={handleLogout}
                      aria-label={t('nav.signout')}
                      className="p-2 rounded-custom border border-neutral-200 dark:border-neutral-600 hover:text-danger hover:bg-red-50 dark:hover:bg-red-950/30 transition duration-150 text-neutral-500 active:scale-[0.98]"
                      title={t('nav.signout')}
                    >
                      <LogOut className="w-4 h-4" />
                    </button>
                  </div>
                )                 : (
                  <Link
                    href="/login"
                    className="hidden xl:flex items-center text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:text-neutral-900 dark:hover:text-white px-2.5 py-1.5 rounded-custom border border-transparent hover:border-neutral-200 dark:hover:border-border transition duration-150 active:scale-[0.98]"
                  >
                    {t('nav.account')}
                  </Link>
                )}

                {/* Mobile Menu Toggle */}
                <button
                  onClick={() => setShowMobileMenu(!showMobileMenu)}
                  className="lg:hidden atd-mobile-toggle p-2 rounded-custom border border-neutral-200 dark:border-neutral-600 text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-card-hover transition duration-150 active:scale-[0.98]"
                  aria-label="Toggle menu"
                  aria-expanded={showMobileMenu}
                  aria-controls="public-navigation-menu"
                >
                  {showMobileMenu ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
                </button>
              </div>
            }
          />
        </div>

        {/* Mobile Drawer with AnimatePresence */}
        <AnimatePresence>
          {showMobileMenu && (
            <motion.div
              initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
              transition={{ duration: shouldReduceMotion ? 0 : 0.22, ease: [0.21, 0.47, 0.32, 0.98] }}
              className="lg:hidden atd-mobile-drawer border-t border-neutral-200 dark:border-border bg-white/95 dark:bg-[#111713]/95 backdrop-blur-md overflow-hidden"
            >
              <nav id="public-navigation-menu" aria-label="Public navigation" className="px-4 py-4 space-y-1">
                <Link
                  href="/"
                  onClick={() => setShowMobileMenu(false)}
                  className="block px-4 py-2.5 rounded-custom text-sm font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-card-hover transition-colors"
                >
                  {t('nav.home')}
                </Link>
                <Link
                  href="/marketplace"
                  onClick={() => setShowMobileMenu(false)}
                  className="block px-4 py-2.5 rounded-custom text-sm font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-card-hover transition-colors"
                >
                  {t('nav.marketplace')}
                </Link>
                <Link
                  href="/market-insights"
                  onClick={() => setShowMobileMenu(false)}
                  className="block px-4 py-2.5 rounded-custom text-sm font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-card-hover transition-colors"
                >
                  {t('nav.market_insights')}
                </Link>
                <Link
                  href="/#for-farmers"
                  onClick={() => setShowMobileMenu(false)}
                  className="block px-4 py-2.5 rounded-custom text-sm font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-card-hover transition-colors"
                >
                  {t('nav.for_farmers')}
                </Link>
                <Link
                  href="/#how-it-works"
                  onClick={() => setShowMobileMenu(false)}
                  className="block px-4 py-2.5 rounded-custom text-sm font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-card-hover transition-colors"
                >
                  {t('nav.how_it_works')}
                </Link>
                <Link
                  href="/#about-us"
                  onClick={() => setShowMobileMenu(false)}
                  className="block px-4 py-2.5 rounded-custom text-sm font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-card-hover transition-colors"
                >
                  {t('nav.about_us')}
                </Link>

                <div className="border-t border-neutral-200 dark:border-border my-3" />

                {user ? (
                  <>
                    <Link
                      href={user.role === 'farmer' ? '/farmer/dashboard' : user.role === 'admin' ? '/admin/dashboard' : '/buyer/dashboard'}
                      onClick={() => setShowMobileMenu(false)}
                      className="block px-4 py-2.5 rounded-custom text-sm font-medium text-foreground hover:bg-neutral-100 dark:hover:bg-card-hover transition-colors"
                    >
                      {t('nav.dashboard')} →
                    </Link>
                    <button
                      onClick={() => { handleLogout(); setShowMobileMenu(false) }}
                      className="w-full text-left px-4 py-2.5 rounded-custom text-sm font-medium text-danger hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                    >
                      {t('nav.signout')}
                    </button>
                  </>
                ) : (
                  <div className="flex flex-col gap-2 pt-2">
                    <Link href="/login" className="w-full" onClick={() => setShowMobileMenu(false)}>
                      <Button variant="outline" size="sm" className="w-full text-xs rounded-custom">{t('nav.account')}</Button>
                    </Link>
                  </div>
                )}

                {/* Language in mobile */}
                <div className="pt-2 flex items-center justify-between px-4 text-xs text-neutral-500">
                  <span>{t('nav.lang_label')}</span>
                  <button
                    onClick={() => setLanguage(language === 'en' ? 'hi' : 'en')}
                    className="font-mono font-semibold text-forest-900 dark:text-[#8FBF2E] hover:underline"
                  >
                    {t('nav.switch_lang_btn')}
                  </button>
                </div>
              </nav>
            </motion.div>
          )}
        </AnimatePresence>
      </header>
    </>
  )
}
