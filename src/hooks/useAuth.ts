'use client'

import { useState, useEffect, useCallback } from 'react'
import { getSupabaseBrowserClient } from '@/lib/supabase/client'
import type { AuthChangeEvent, Session, User } from '@supabase/supabase-js'
import type { TrustedRole } from '@/lib/auth/server'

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

      setUser({
        id: userId,
        email: emailStr || '',
        role: data.role as 'farmer' | 'buyer' | 'admin',
        is_verified: data.is_verified,
      })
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
    // Get initial session
    const initSession = async () => {
      try {
        const supabase = getSupabaseBrowserClient()
        const { data: { session }, error } = await supabase.auth.getSession()
        if (error) throw error
        
        if (session?.user) {
          setSupabaseUser(session.user)
          await fetchUserRole(session.user.id, session.user.email)
        } else {
          setUser(null)
          setLoading(false)
        }
      } catch (error) {
        console.error('Error checking authentication session:', error)
        setUser(null)
        setLoading(false)
      }
    }
    
    initSession()

    // Listen for auth changes
    let subscription: { unsubscribe: () => void } | null = null
    try {
      const supabase = getSupabaseBrowserClient()
      subscription = supabase.auth.onAuthStateChange((_event: AuthChangeEvent, session: Session | null) => {
        if (session?.user) {
          setSupabaseUser(session.user)
          fetchUserRole(session.user.id, session.user.email)
        } else {
          setSupabaseUser(null)
          setUser(null)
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
    const { error } = await getSupabaseBrowserClient().auth.signOut()
    if (error) throw error
    setUser(null)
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