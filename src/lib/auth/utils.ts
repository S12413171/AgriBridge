import { getSupabaseBrowserClient } from '@/lib/supabase/client'

export async function signUp(email: string, password: string, role: 'farmer' | 'buyer', phone?: string) {
  const response = await fetch('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, role, phone }),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || 'Registration failed')
  return data
}

export async function signIn(email: string, password: string) {
  const { data, error } = await getSupabaseBrowserClient().auth.signInWithPassword({
    email,
    password,
  })

  if (error) throw error
  return data
}

export async function signOut() {
  const { error } = await getSupabaseBrowserClient().auth.signOut()
  if (error) throw error
}

export async function getCurrentUser() {
  const { data: { user }, error } = await getSupabaseBrowserClient().auth.getUser()
  if (error) throw error
  return user
}

export async function getUserRole(userId: string) {
  const { data, error } = await getSupabaseBrowserClient()
    .from('users')
    .select('role')
    .eq('id', userId)
    .single()

  if (error) throw error
  return data?.role
}