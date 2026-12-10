'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { getSupabaseBrowserClient } from '@/lib/supabase/client'
import type { AuthChangeEvent, Session, User } from '@supabase/supabase-js'
import type { TrustedRole } from '@/lib/auth/server'
import { shouldRefreshAuthProfile } from '@/lib/auth/session-events'
import { clearUserDrafts } from '@/lib/storage/user-drafts'

interface AuthUser {
  id: string
  email: string
  role: TrustedRole
  is_verified: boolean
}

export function useAuth() {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(true)
  const [supabaseUser, setSupabaseUser] = useState<User | null>(null)
  const currentUserIdRef = useRef<string | null>(null)

  const fetchUserRole = useCallback(async (userId: string, emailStr?: string) => {
    try {
      const { data, error } = await getSupabaseBrowserClient()
        .from('users')
        .select('role, is_verified')
        .eq('id', userId)
        .single()

      if (error) {
        console.error('Profile retrieval failed after authentication:', {
          code: error.code,
          message: error.message,
          details: error.details,
          hint: error.hint,
        })
        setUser(null)
        return
      }

      const nextUser: AuthUser = {
        id: userId,
        email: emailStr || '',
        role: data.role as 'farmer' | 'buyer' | 'admin',
        is_verified: data.is_verified,
      }
      currentUserIdRef.current = userId
      setUser((current) => current?.id === nextUser.id
        && current.email === nextUser.email
        && current.role === nextUser.role
        && current.is_verified === nextUser.is_verified
        ? current
        : nextUser)
    } catch (error) {
      console.error('Unexpected error retrieving the authenticated user profile:', {
        message: error instanceof Error ? error.message : 'Unknown profile retrieval error',
      })
      setUser(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let subscription: { unsubscribe: () => void } | null = null
    try {
      const supabase = getSupabaseBrowserClient()
      subscription = supabase.auth.onAuthStateChange((event: AuthChangeEvent, session: Session | null) => {
        const nextUserId = session?.user.id ?? null
        const previousUserId = currentUserIdRef.current
        if (previousUserId && previousUserId !== nextUserId) {
          clearUserDrafts(previousUserId)
        }
        if (event === 'SIGNED_OUT') {
          if (previousUserId) clearUserDrafts(previousUserId)
          setSupabaseUser(null)
          setUser(null)
          currentUserIdRef.current = null
          setLoading(false)
          return
        }
        if (session?.user) {
          setSupabaseUser(session.user)
          if (shouldRefreshAuthProfile(event, previousUserId, nextUserId)) {
            currentUserIdRef.current = nextUserId
            void fetchUserRole(session.user.id, session.user.email)
          } else if (event === 'INITIAL_SESSION') {
            setLoading(false)
          }
        } else {
          setSupabaseUser(null)
          setUser(null)
          currentUserIdRef.current = null
          setLoading(false)
        }
      }).data.subscription
    } catch (error) {
      console.error('Supabase authentication is not configured:', error)
    }

    return () => subscription?.unsubscribe()
  }, [fetchUserRole])

  const signIn = async (email: string, password: string) => {
    const supabase = getSupabaseBrowserClient()
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) throw error
    if (!data.user) throw new Error('Authentication did not return a user.')

    const { data: profile, error: profileError } = await supabase
      .from('users')
      .select('role,is_verified')
      .eq('id', data.user.id)
      .single()
    if (profileError || !profile || !['farmer', 'buyer', 'admin'].includes(profile.role)) {
      await supabase.auth.signOut()
      throw new Error('Unable to verify your account role. Please contact support.')
    }

    setSupabaseUser(data.user)
    currentUserIdRef.current = data.user.id
    setUser({
      id: data.user.id,
      email: data.user.email || email,
      role: profile.role,
      is_verified: profile.is_verified,
    })
    return profile.role as TrustedRole
  }

  const signUp = async (email: string, password: string, role: 'farmer' | 'buyer', phone?: string) => {
    const response = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, role, phone }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error || 'Registration failed')
    return data
  }

  const signOut = async () => {
    const signedOutUserId = user?.id
    const { error } = await getSupabaseBrowserClient().auth.signOut()
    if (error) throw error
    if (signedOutUserId) clearUserDrafts(signedOutUserId)
    setUser(null)
    currentUserIdRef.current = null
  }

  return {
    user,
    supabaseUser,
    loading,
    signIn,
    signUp,
    signOut,
  }
}