'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Camera, CheckCircle2, RotateCcw, X } from 'lucide-react'
import { Alert, Button } from '@/components/ui'
import { useLanguage } from '@/contexts/LanguageContext'
import {
  ADMIN_FACE_PENDING_SESSION_MAX_AGE_MS,
  hasOpenClosedOpenSequence,
} from '@/lib/face-auth/liveness'
import { stopMediaTracks } from '@/lib/face-auth/camera'
import { getSupabaseBrowserClient } from '@/lib/supabase/client'

export interface AdminFaceChallenge {
  id: string
  purpose: 'verify'
  expiresAt: string
}

interface AdminFaceCaptureProps {
  initialChallenge?: AdminFaceChallenge | null
  onSuccess: () => void
}

interface FaceObservation {
  eyeBlinkLeft: number
  eyeBlinkRight: number
  faceBox: [number, number, number, number]
  brightness: number
  sharpness: number
}

const OBSERVATION_FRAME_COUNT = 16
const FRAME_INTERVAL_MS = 70
const ANALYSIS_INTERVAL_MS = 1_000

function captureErrorKey(detail: string) {
  const normalized = detail.toLowerCase()
  if (normalized.includes('no_face') || normalized.includes('no usable face')) return 'face.state.no_face'
  if (normalized.includes('multiple_faces') || normalized.includes('exactly one face')) return 'face.state.multiple_faces'
  if (normalized.includes('blink_not_detected')) return 'face.state.waiting_blink'
  if (normalized.includes('face_changed')) return 'face.state.face_changed'
  if (normalized.includes('lighting') || normalized.includes('brightness')) return 'face.state.lighting'
  if (normalized.includes('blurry')) return 'face.state.hold_still'
  return 'face.state.position_circle'
}

function cameraErrorKey(error: unknown) {
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return 'face.state.camera_denied'
  }
  return 'face.camera_error'
}

function facePositionInstruction(observation: FaceObservation) {
  const [left, top, right, bottom] = observation.faceBox
  const faceWidth = right - left
  const centerX = (left + right) / 2
  const centerY = (top + bottom) / 2
  if (faceWidth < 0.2) return 'face.state.move_closer'
  if (centerX < 0.34 || centerX > 0.66 || centerY < 0.2 || centerY > 0.8) {
    return 'face.state.position_circle'
  }
  return null
}

export function AdminFaceCapture({
  initialChallenge,
  onSuccess,
}: AdminFaceCaptureProps) {
  const { t } = useLanguage()
  const router = useRouter()
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const requestAbortRef = useRef<AbortController | null>(null)
  const challengeRequestRef = useRef<Promise<boolean> | null>(null)
  const captureRunRef = useRef(0)
  const cameraActiveRef = useRef(false)
  const challengeRef = useRef<AdminFaceChallenge | null>(initialChallenge ?? null)
  const [challenge, setChallenge] = useState<AdminFaceChallenge | null>(initialChallenge ?? null)
  const [cameraActive, setCameraActive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [instruction, setInstruction] = useState('face.state.camera_permission')
  const [error, setError] = useState('')
  const [challengeExpired, setChallengeExpired] = useState(false)

  const stopCamera = useCallback(() => {
    captureRunRef.current += 1
    requestAbortRef.current?.abort()
    requestAbortRef.current = null
    cameraActiveRef.current = false
    stopMediaTracks(streamRef.current)
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    setCameraActive(false)
  }, [])

  const expirePendingSession = useCallback(async () => {
    stopCamera()
    challengeRef.current = null
    setChallenge(null)
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 5_000)
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST', signal: controller.signal })
      if (!response.ok) throw new Error('Pending administrator session logout failed.')
    } catch (logoutError) {
      console.error('Unable to complete pending administrator session logout.', logoutError)
    } finally {
      window.clearTimeout(timeout)
      try {
        const { error: signOutError } = await getSupabaseBrowserClient().auth.signOut()
        if (signOutError) console.error('Unable to clear the expired administrator session.')
      } catch (signOutError) {
        console.error('Unable to clear the expired administrator session.', signOutError)
      }
      router.replace('/login')
    }
  }, [router, stopCamera])

  useEffect(() => () => {
    captureRunRef.current += 1
    requestAbortRef.current?.abort()
    stopMediaTracks(streamRef.current)
    streamRef.current = null
  }, [])

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      void expirePendingSession()
    }, ADMIN_FACE_PENDING_SESSION_MAX_AGE_MS)
    return () => window.clearTimeout(timeout)
  }, [expirePendingSession])

  const issueChallenge = useCallback(async (keepCamera = false) => {
    if (challengeRequestRef.current) return challengeRequestRef.current

    const pending = (async () => {
      if (!keepCamera) {
        setBusy(true)
      }
      setError('')
      try {
        const response = await fetch('/api/face-auth/challenge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ purpose: 'verify' }),
        })
        const data = await response.json().catch(() => ({}))
        if (response.status === 401) {
          await expirePendingSession()
          return false
        }
        if (!response.ok) {
          if (response.status === 503) throw new Error(t('face.state.service_unavailable'))
          if (response.status === 409) throw new Error(t('face.state.template_missing'))
          if (response.status === 429) throw new Error(t('face.state.challenge_rate_limited'))
          throw new Error(data.error || t('face.state.challenge_error'))
        }
        challengeRef.current = data as AdminFaceChallenge
        setChallenge(challengeRef.current)
        setChallengeExpired(false)
        if (!cameraActiveRef.current) setInstruction('face.state.position_circle')
        return true
      } catch (challengeError) {
        const message = challengeError instanceof Error ? challengeError.message : t('face.state.challenge_error')
        setError(message)
        setChallengeExpired(true)
        if (cameraActiveRef.current) stopCamera()
        return false
      } finally {
        if (!keepCamera) setBusy(false)
      }
    })()
    challengeRequestRef.current = pending
    try {
      return await pending
    } finally {
      if (challengeRequestRef.current === pending) challengeRequestRef.current = null
    }
  }, [expirePendingSession, stopCamera, t])

  useEffect(() => {
    if (!challenge) return
    const delay = Math.max(0, new Date(challenge.expiresAt).getTime() - Date.now())
    const timeout = window.setTimeout(() => {
      if (cameraActiveRef.current) {
        void issueChallenge(true)
      } else {
        setChallengeExpired(true)
      }
    }, delay)
    return () => window.clearTimeout(timeout)
  }, [challenge, issueChallenge])

  const captureFrame = useCallback(() => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      throw new Error('The camera preview is not ready.')
    }
    const width = Math.min(640, video.videoWidth)
    const height = Math.round(width * video.videoHeight / video.videoWidth)
    if (!width || !height) throw new Error('The camera preview is not ready.')

    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('The camera preview is not ready.')
    context.drawImage(video, 0, 0, width, height)
    return canvas.toDataURL('image/jpeg', 0.72)
  }, [])

  const refreshAfterRejectedCapture = useCallback(async (detail: string) => {
    setInstruction(captureErrorKey(detail))
    await issueChallenge(true)
  }, [issueChallenge])

  const verifyFrames = useCallback(async (
    runId: number,
    activeChallenge: AdminFaceChallenge,
    frames: string[],
  ) => {
    setBusy(true)
    setInstruction('face.state.verifying')
    const controller = new AbortController()
    requestAbortRef.current = controller
    try {
      const response = await fetch('/api/face-auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId: activeChallenge.id, frames }),
        signal: controller.signal,
      })
      const data = await response.json().catch(() => ({}))
      if (captureRunRef.current !== runId) return

      if (response.ok && data.matched === true) {
        setInstruction('face.state.success')
        stopCamera()
        onSuccess()
        return
      }
      if (response.status === 401) {
        await expirePendingSession()
        return
      }
      if (response.status === 403 && !data.code) {
        await issueChallenge(true)
        return
      }
      if (data.code === 'FACE_CAPTURE_REJECTED') {
        await refreshAfterRejectedCapture(String(data.detail || ''))
        return
      }
      if (response.ok && data.matched === false) {
        setInstruction('face.state.mismatch')
        await issueChallenge(true)
        return
      }
      if (response.status === 503 || response.status === 429) {
        setInstruction('face.state.service_unavailable')
        await issueChallenge(true)
        return
      }
      throw new Error(data.error || t('face.state.submit_error'))
    } catch {
      if (controller.signal.aborted || captureRunRef.current !== runId) return
      setInstruction('face.state.service_unavailable')
      await issueChallenge(true)
    } finally {
      if (requestAbortRef.current === controller) requestAbortRef.current = null
      setBusy(false)
    }
  }, [expirePendingSession, issueChallenge, onSuccess, refreshAfterRejectedCapture, stopCamera, t])

  const analyzeFrames = useCallback(async (
    runId: number,
    activeChallenge: AdminFaceChallenge,
    frames: string[],
  ) => {
    const controller = new AbortController()
    requestAbortRef.current = controller
    try {
      const response = await fetch('/api/face-auth/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId: activeChallenge.id, frames }),
        signal: controller.signal,
      })
      const data = await response.json().catch(() => ({}))
      if (captureRunRef.current !== runId || challengeRef.current?.id !== activeChallenge.id) return

      if (response.status === 401) {
        await expirePendingSession()
        return
      }
      if (response.status === 403) {
        await issueChallenge(true)
        return
      }
      if (response.status === 422 && data.code === 'FACE_CAPTURE_REJECTED') {
        setInstruction(captureErrorKey(String(data.detail || '')))
        return
      }
      if (response.status === 429) {
        await issueChallenge(true)
        return
      }
      if (response.status === 503) {
        setInstruction('face.state.service_unavailable')
        await new Promise((resolve) => window.setTimeout(resolve, 2_000))
        return
      }
      if (!response.ok || !Array.isArray(data.frames) || data.frames.length !== frames.length) {
        throw new Error(data.error || t('face.state.submit_error'))
      }

      const observations = data.frames as FaceObservation[]
      const positionInstruction = facePositionInstruction(observations[observations.length - 1])
      if (positionInstruction) {
        setInstruction(positionInstruction)
        return
      }
      setInstruction('face.state.waiting_blink')
      if (hasOpenClosedOpenSequence(observations)) {
        await verifyFrames(runId, activeChallenge, frames)
      }
    } catch {
      if (controller.signal.aborted || captureRunRef.current !== runId) return
      setInstruction('face.state.service_unavailable')
      await new Promise((resolve) => window.setTimeout(resolve, 2_000))
    } finally {
      if (requestAbortRef.current === controller) requestAbortRef.current = null
    }
  }, [expirePendingSession, issueChallenge, t, verifyFrames])

  const detectContinuously = useCallback(async (runId: number) => {
    const frames: string[] = []
    let activeChallengeId = challengeRef.current?.id
    let lastAnalysisAt = 0

    const captureInterval = window.setInterval(() => {
      if (captureRunRef.current !== runId || !cameraActiveRef.current) return
      try {
        frames.push(captureFrame())
        if (frames.length > OBSERVATION_FRAME_COUNT) frames.shift()
      } catch {
        setInstruction('face.state.camera_stabilizing')
      }
    }, FRAME_INTERVAL_MS)

    try {
      while (captureRunRef.current === runId && cameraActiveRef.current) {
        const activeChallenge = challengeRef.current
        if (!activeChallenge) {
          await new Promise((resolve) => window.setTimeout(resolve, FRAME_INTERVAL_MS))
          continue
        }
        if (activeChallenge.id !== activeChallengeId) {
          frames.length = 0
          activeChallengeId = activeChallenge.id
          lastAnalysisAt = 0
        }
        if (
          frames.length === OBSERVATION_FRAME_COUNT
          && Date.now() - lastAnalysisAt >= ANALYSIS_INTERVAL_MS
        ) {
          const sample = [...frames]
          lastAnalysisAt = Date.now()
          await analyzeFrames(runId, activeChallenge, sample)
        }
        await new Promise((resolve) => window.setTimeout(resolve, FRAME_INTERVAL_MS))
      }
    } finally {
      window.clearInterval(captureInterval)
    }
  }, [analyzeFrames, captureFrame])

  const startCamera = async () => {
    setError('')
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(t('face.camera_unsupported'))
      return
    }
    if (!challengeRef.current || challengeExpired) {
      setError(t('face.state.challenge_expired'))
      return
    }
    const startRunId = ++captureRunRef.current
    setBusy(true)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
      })
      if (captureRunRef.current !== startRunId) {
        stopMediaTracks(stream)
        return
      }
      streamRef.current = stream
      if (!videoRef.current) {
        stopMediaTracks(stream)
        streamRef.current = null
        throw new Error(t('face.camera_error'))
      }
      videoRef.current.srcObject = stream
      await videoRef.current.play()
      if (captureRunRef.current !== startRunId) {
        stopMediaTracks(stream)
        streamRef.current = null
        return
      }
      cameraActiveRef.current = true
      setCameraActive(true)
      setInstruction('face.state.position_circle')
      void detectContinuously(startRunId)
    } catch (cameraError) {
      stopCamera()
      setError(t(cameraErrorKey(cameraError)))
    } finally {
      setBusy(false)
    }
  }

  const cancel = () => {
    stopCamera()
    challengeRef.current = null
    setChallenge(null)
    setChallengeExpired(false)
    setInstruction('face.state.camera_permission')
    setError('')
  }

  return (
    <div className="space-y-4 rounded-2xl border border-border bg-card-bg p-5">
      <div className="flex items-start gap-3">
        <CheckCircle2 className="mt-0.5 h-5 w-5 text-emerald-600" />
        <div>
          <p className="text-sm font-semibold text-foreground">{t('face.state.credentials_verified')}</p>
          <p className="text-xs text-muted-foreground">{t('face.state.mandatory_notice')}</p>
        </div>
      </div>

      {error && <Alert type="error" onClose={() => setError('')}>{error}</Alert>}

      {challenge && !challengeExpired && (
        <div className="space-y-4">
          <div className="relative overflow-hidden rounded-lg border border-border bg-black p-2">
            <video
              ref={videoRef}
              muted
              playsInline
              className="aspect-video w-full rounded-md object-cover -scale-x-100"
            />
            <div className="pointer-events-none absolute inset-2 flex items-center justify-center">
              <div className="h-[72%] w-[42%] rounded-[50%] border-2 border-emerald-300/80 shadow-[0_0_16px_rgba(110,231,183,0.35)]" />
            </div>
            <canvas ref={canvasRef} className="hidden" />
          </div>

          <div className="rounded-lg border border-primary/20 bg-primary/5 p-3" aria-live="polite">
            <p className="text-sm font-semibold text-foreground">
              {t(instruction)}
            </p>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {!cameraActive && (!challenge || challengeExpired) && (
          <Button
            type="button"
            onClick={() => void issueChallenge()}
            disabled={busy}
            leftIcon={<RotateCcw className="h-4 w-4" />}
          >
            {t('face.state.start_verification')}
          </Button>
        )}
        {challenge && !challengeExpired && !cameraActive && (
          <Button
            type="button"
            onClick={() => void startCamera()}
            disabled={busy}
            leftIcon={<Camera className="h-4 w-4" />}
          >
            {t('face.state.start_camera')}
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          onClick={cancel}
          leftIcon={<X className="h-4 w-4" />}
        >
          {t('face.cancel')}
        </Button>
      </div>
    </div>
  )
}
