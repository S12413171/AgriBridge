'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Image from 'next/image'
import { AlertCircle, CheckCircle2, ImagePlus, LoaderCircle, RefreshCw, Trash2, Upload } from 'lucide-react'
import { Alert, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui'
import {
  canonicalSupportedVegetableKey,
  getDetectedCropForConfirmation,
} from '@/lib/quality/identity'
import {
  qualityAssessmentResponseSchema,
  type QualityAssessmentResult,
  type QualityDetection,
} from '@/types/quality'
import type { QualityHandoff } from '@/lib/quality/handoff'
import {
  IMAGE_UPLOAD_LIMIT_LABEL,
  IMAGE_UPLOAD_TOO_LARGE_MESSAGE,
  isImageUploadTooLarge,
} from '@/lib/http/upload-limits'

const SUPPORTED_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const SUPPORTED_VEGETABLES = 'Potato, bitter gourd, brinjal, capsicum, onion, pointed gourd, and tomato'

interface QualityAssessmentProps {
  compact?: boolean
  initialHandoff?: QualityHandoff | null
  declaredVegetable?: string | null
  onFileChange?: (file: File | null) => void
  onAssessmentChange?: (assessment: { result: QualityAssessmentResult; proof?: string } | null) => void
  onContinueToListing?: (handoff: QualityHandoff) => void
  onDetectedCropConfirm?: (crop: string) => void
}

export function QualityAssessment({
  compact = false,
  initialHandoff = null,
  declaredVegetable = null,
  onFileChange,
  onAssessmentChange,
  onContinueToListing,
  onDetectedCropConfirm,
}: QualityAssessmentProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const initialHandoffIsWithinLimit =
    !initialHandoff || !isImageUploadTooLarge(initialHandoff.file.size)
  const [file, setFile] = useState<File | null>(() =>
    initialHandoff && initialHandoffIsWithinLimit && typeof File !== 'undefined'
      ? new File([initialHandoff.file], initialHandoff.fileName, { type: initialHandoff.mimeType })
      : null,
  )
  const previewUrl = useMemo(() => file ? URL.createObjectURL(file) : '', [file])
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null)
  const [result, setResult] = useState<QualityAssessmentResult | null>(
    initialHandoffIsWithinLimit ? initialHandoff?.assessment ?? null : null,
  )
  const [assessmentProof, setAssessmentProof] = useState(
    initialHandoffIsWithinLimit ? initialHandoff?.proof ?? '' : '',
  )
  const [error, setError] = useState(
    initialHandoffIsWithinLimit ? '' : IMAGE_UPLOAD_TOO_LARGE_MESSAGE,
  )
  const [dragging, setDragging] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const assessmentChangeRef = useRef(onAssessmentChange)
  const analysisRequestRef = useRef(0)
  const previousDeclaredVegetableRef = useRef(declaredVegetable)
  const currentResult = result && matchesDeclaredVegetable(result, declaredVegetable) ? result : null
  const currentAssessmentProof = currentResult ? assessmentProof : ''

  useEffect(() => {
    assessmentChangeRef.current = onAssessmentChange
  }, [onAssessmentChange])

  useEffect(() => {
    if (previousDeclaredVegetableRef.current === declaredVegetable) return
    previousDeclaredVegetableRef.current = declaredVegetable
    analysisRequestRef.current += 1
    setResult(null)
    setAssessmentProof('')
    assessmentChangeRef.current?.(null)
  }, [declaredVegetable])

  useEffect(() => {
    if (!result || currentResult) return
    assessmentChangeRef.current?.(null)
  }, [currentResult, result])

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    }
  }, [previewUrl])

  const selectFile = (selected: File | undefined) => {
    if (!selected) return
    analysisRequestRef.current += 1
    setError('')
    setResult(null)
    setAssessmentProof('')
    onAssessmentChange?.(null)
    if (!SUPPORTED_TYPES.includes(selected.type)) {
      setFile(null)
      setImageSize(null)
      onFileChange?.(null)
      setError('Choose a JPEG, PNG, or WebP image.')
      return
    }
    if (isImageUploadTooLarge(selected.size)) {
      setFile(null)
      setImageSize(null)
      onFileChange?.(null)
      setError(IMAGE_UPLOAD_TOO_LARGE_MESSAGE)
      if (inputRef.current) inputRef.current.value = ''
      return
    }
    setImageSize(null)
    setFile(selected)
    onFileChange?.(selected)
  }

  const removeImage = () => {
    analysisRequestRef.current += 1
    setFile(null)
    setImageSize(null)
    setResult(null)
    setAssessmentProof('')
    setError('')
    onFileChange?.(null)
    onAssessmentChange?.(null)
    if (inputRef.current) inputRef.current.value = ''
  }

  const analyze = async (cropOverride?: string) => {
    if (!file) return
    const requestId = ++analysisRequestRef.current
    const assessmentCrop = cropOverride ?? declaredVegetable
    setAnalyzing(true)
    setError('')
    setResult(null)
    const formData = new FormData()
    formData.append('file', file)
    if (assessmentCrop?.trim()) formData.append('declared_vegetable', assessmentCrop.trim())
    try {
      const response = await fetch('/api/quality/predict', { method: 'POST', body: formData })
      const body: unknown = await response.json()
      if (!response.ok) {
        const message =
          typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
            ? body.error
            : 'Could not assess this image. Please try again.'
        throw new Error(message)
      }
      const parsed = qualityAssessmentResponseSchema.safeParse(body)
      if (!parsed.success) throw new Error('The assessment service returned an invalid response. Please retry.')
      const { assessment_proof: proof, ...resultData } = parsed.data
      if (requestId !== analysisRequestRef.current) return
      setResult(resultData)
      setAssessmentProof(proof ?? '')
      onAssessmentChange?.({ result: resultData, ...(proof ? { proof } : {}) })
    } catch (caught) {
      if (requestId !== analysisRequestRef.current) return
      setError(caught instanceof Error ? caught.message : 'Quality assessment is unavailable. Please try again.')
    } finally {
      if (requestId === analysisRequestRef.current) setAnalyzing(false)
    }
  }

  const dropImage = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    selectFile(event.dataTransfer.files[0])
  }

  const confirmDetectedCrop = (crop: string) => {
    previousDeclaredVegetableRef.current = crop
    onDetectedCropConfirm?.(crop)
  }

  return (
    <div className={compact ? 'space-y-3' : 'space-y-6'}>
      {!compact && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            Supports {SUPPORTED_VEGETABLES}. Predictions are based on visible image characteristics and may be incorrect.
          </p>
        </div>
      )}

      <Card className="border border-border bg-card-bg shadow-xs">
        {!compact && (
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ImagePlus className="h-5 w-5 text-primary" />
              Upload a vegetable image
            </CardTitle>
            <CardDescription>
              Upload a clear photo containing supported vegetables (JPEG, PNG, WebP; up to {IMAGE_UPLOAD_LIMIT_LABEL}).
            </CardDescription>
          </CardHeader>
        )}
        <CardContent className={compact ? 'space-y-3 p-3' : 'space-y-4'}>
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            aria-label="Choose a vegetable image"
            onChange={(event) => selectFile(event.target.files?.[0])}
          />
          {!file ? (
            <div
              onDragOver={(event) => {
                event.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={dropImage}
              className={`rounded-xl border-2 border-dashed p-6 text-center transition-colors ${dragging ? 'border-primary bg-primary/5' : 'border-border'}`}
            >
              <Upload className="mx-auto mb-2 h-7 w-7 text-muted-foreground" />
              <p className="text-sm font-semibold text-foreground">Drag and drop an image here</p>
              <p className="my-1 text-xs text-muted-foreground">or choose a file from your device</p>
              <Button type="button" variant="outline" size="sm" onClick={() => inputRef.current?.click()}>
                Choose image
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <div
                className="relative w-full overflow-hidden rounded-xl border border-border bg-neutral-100 dark:bg-neutral-900"
                style={{ aspectRatio: imageSize ? `${imageSize.width} / ${imageSize.height}` : '4 / 3' }}
              >
                {previewUrl && (
                  <Image
                    src={previewUrl}
                    alt="Selected vegetable produce"
                    fill
                    unoptimized
                    sizes="(max-width: 768px) 100vw, 700px"
                    className="object-contain"
                    onLoad={(event) => setImageSize({
                      width: event.currentTarget.naturalWidth,
                      height: event.currentTarget.naturalHeight,
                    })}
                  />
                )}
                {currentResult && currentResult.detections.map((detection, index) => (
                  <DetectionBox key={`${detection.class_id}-${index}`} detection={detection} imageSize={currentResult.image} />
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="truncate text-xs text-muted-foreground">{file.name}</p>
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={analyzing} onClick={() => inputRef.current?.click()}>
                    Replace
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={analyzing} onClick={removeImage} aria-label="Remove image">
                    <Trash2 className="mr-1 h-3.5 w-3.5" />
                    Remove
                  </Button>
                </div>
              </div>
              <Button type="button" className="w-full" disabled={analyzing} onClick={() => void analyze()}>
                {analyzing ? (
                  <><LoaderCircle className="mr-2 h-4 w-4 animate-spin" />Analyzing image...</>
                ) : currentResult ? (
                  <><RefreshCw className="mr-2 h-4 w-4" />Analyze again</>
                ) : (
                  'Analyze quality'
                )}
              </Button>
            </div>
          )}

          {error && (
            <Alert type="error">
              <span className="inline-flex items-center gap-2"><AlertCircle className="h-4 w-4" />{error}</span>
            </Alert>
          )}

          {currentResult && (
            <ResultSummary
              result={currentResult}
              compact={compact}
              declaredVegetable={declaredVegetable}
              onDetectedCropConfirm={onDetectedCropConfirm ? confirmDetectedCrop : undefined}
              onReassess={analyze}
            />
          )}
          {currentResult && file && currentAssessmentProof && onContinueToListing && (
            <Button
              type="button"
              className="w-full"
              onClick={() => onContinueToListing({
                file,
                fileName: file.name,
                mimeType: file.type,
                assessment: currentResult,
                proof: currentAssessmentProof,
              })}
            >
              Continue to Create Listing
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

function matchesDeclaredVegetable(result: QualityAssessmentResult, declaredVegetable: string | null): boolean {
  const declared = declaredVegetable?.trim()
  if (!declared) return true
  const declaredKey = canonicalSupportedVegetableKey(declared)
  if (result.declared_vegetable) {
    const assessedKey = canonicalSupportedVegetableKey(result.declared_vegetable)
    if (assessedKey !== null || declaredKey !== null) return assessedKey === declaredKey
    return result.declared_vegetable.trim().toLocaleLowerCase() === declared.toLocaleLowerCase()
  }
  if (result.assessment_status !== 'consistent_assessment' || !declaredKey) return true
  const yoloKeys = [...new Set(result.detected_vegetables.map(canonicalSupportedVegetableKey))]
  const geminiKeys = [...new Set(result.gemini_vegetables.map(canonicalSupportedVegetableKey))]
  return yoloKeys.length === 1 && yoloKeys[0] === declaredKey
    && geminiKeys.length === 1 && geminiKeys[0] === declaredKey
}

function DetectionBox({
  detection,
  imageSize,
}: {
  detection: QualityDetection
  imageSize: { width: number; height: number }
}) {
  const { x1, y1, x2, y2 } = detection.bounding_box
  const color = detection.condition === 'fresh' ? 'border-emerald-500' : 'border-red-500'
  const tagColor = detection.condition === 'fresh' ? 'bg-emerald-600' : 'bg-red-600'
  return (
    <div
      className={`absolute border-2 ${color}`}
      style={{
        left: `${(x1 / imageSize.width) * 100}%`,
        top: `${(y1 / imageSize.height) * 100}%`,
        width: `${((x2 - x1) / imageSize.width) * 100}%`,
        height: `${((y2 - y1) / imageSize.height) * 100}%`,
      }}
    >
      <span className={`absolute -top-5 left-0 whitespace-nowrap rounded px-1 py-0.5 text-[10px] font-semibold text-white ${tagColor}`}>
        {detection.vegetable} · {detection.condition} · {(detection.confidence * 100).toFixed(1)}%
      </span>
    </div>
  )
}

function ResultSummary({
  result,
  compact,
  declaredVegetable,
  onDetectedCropConfirm,
  onReassess,
}: {
  result: QualityAssessmentResult
  compact: boolean
  declaredVegetable: string | null
  onDetectedCropConfirm?: (crop: string) => void
  onReassess: (cropOverride?: string) => Promise<void>
}) {
  const canShowSummary = result.assessment_status === 'consistent_assessment'
  return (
    <div className="space-y-4" aria-live="polite">
      <QualityAssessmentStatus result={result} declaredVegetable={declaredVegetable} />
      {result.identity_outcome === 'models_agree_different_crop' && onDetectedCropConfirm && (
        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={() => {
            const detectedCrop = getDetectedCropForConfirmation(result.identity_outcome, result.gemini_vegetables)
            if (!detectedCrop) return
            onDetectedCropConfirm(detectedCrop)
            void onReassess(detectedCrop)
          }}
        >
          Use detected crop: {result.gemini_vegetables[0]}
        </Button>
      )}

      {canShowSummary && (
        <>
          <div className={`grid grid-cols-2 ${compact ? 'gap-2' : 'gap-3 sm:grid-cols-4'}`}>
            <Metric label="YOLO detections" value={result.total_detected_objects} />
            <Metric label="YOLO fresh labels" value={result.fresh_count} color="text-emerald-600 dark:text-emerald-400" />
            <Metric label="YOLO defective labels" value={result.defective_count} color="text-red-600 dark:text-red-400" />
            <Metric
              label="Visible freshness · advisory"
              value={result.visible_freshness_percentage == null ? '—' : `${result.visible_freshness_percentage}%`}
            />
          </div>

          <div className="rounded-lg border border-border p-3">
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-foreground">
              <CheckCircle2 className="h-4 w-4 text-primary" />
              YOLO detection counts · advisory only
            </h3>
            {Object.keys(result.per_vegetable_counts).length === 0 ? (
              <p className="text-xs text-muted-foreground">No supported vegetables were detected in this image.</p>
            ) : (
              <ul className="space-y-1.5">
                {Object.entries(result.per_vegetable_counts).map(([vegetable, counts]) => (
                  <li key={vegetable} className="flex justify-between gap-2 text-xs">
                    <span className="font-medium text-foreground">{vegetable}</span>
                    <span className="text-muted-foreground">{counts.fresh} fresh · {counts.defective} defective</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      <div className="space-y-1.5">
        <h3 className="text-sm font-semibold text-foreground">Raw YOLO detections · unchanged</h3>
        {result.detections.length === 0 ? (
          <p className="text-xs text-muted-foreground">No detections to display.</p>
        ) : (
          <ul className="grid gap-1.5 sm:grid-cols-2">
            {result.detections.map((detection, index) => (
              <li key={`${detection.class_id}-${index}`} className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-2 text-xs">
                <span className={`font-semibold ${detection.condition === 'fresh' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                  {detection.vegetable} · {detection.condition}
                </span>
                <span className="font-mono text-muted-foreground">{(detection.confidence * 100).toFixed(1)}%</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {!compact && (
        <p className="text-[11px] text-muted-foreground">
          Model {result.model_version} · {result.processing_time_ms} ms · {result.image.width} × {result.image.height} px
        </p>
      )}
      <ul className="list-disc space-y-1 pl-5 text-[11px] text-muted-foreground">
        {result.warnings.map((warning) => <li key={warning}>{warning}</li>)}
      </ul>
    </div>
  )
}

export function QualityAssessmentStatus({
  result,
  declaredVegetable,
}: {
  result: QualityAssessmentResult
  declaredVegetable?: string | null
}) {
  const identityNeedsReview = result.identity_outcome === 'mismatched'
    || result.identity_outcome === 'models_agree_different_crop'
    || result.identity_outcome === 'models_disagree'
    || result.identity_outcome === 'conflicting_detections'
    || result.identity_outcome === 'uncertain'
    || result.identity_outcome === 'no_detection'
    || result.identity_outcome === 'unsupported_commodity'
  const statusHeading = result.identity_outcome === 'matched'
    ? 'Both models agree with the selected crop'
    : result.identity_outcome === 'models_agree_different_crop'
      ? 'Both models agree on a different crop'
      : result.identity_outcome === 'models_disagree'
        ? 'YOLO and Gemini disagree'
        : result.identity_outcome === 'no_detection'
          ? 'No supported produce detected'
          : result.identity_outcome === 'uncertain'
            ? 'Identity assessment is incomplete'
            : result.identity_outcome === 'unsupported_commodity'
              ? 'Unsupported commodity'
              : result.identity_outcome === 'mismatched'
                ? 'Detected crop differs from the selection'
                : 'Identity requires review'
  const explanation = result.identity_outcome === 'matched'
    ? 'YOLO and Gemini both support the crop selected for this listing.'
    : result.identity_outcome === 'models_agree_different_crop'
      ? `YOLO and Gemini both identify ${result.gemini_visual_identification}, which differs from the selected crop. Confirm the detected crop before reassessment.`
      : result.identity_outcome === 'models_disagree'
        ? 'The two AI models identify different produce. Automated grading remains unavailable until the identity is resolved manually.'
        : result.recommended_action
  return (
    <div
      className={`rounded-lg border p-3 ${identityNeedsReview
        ? 'border-amber-500/50 bg-amber-500/5'
        : 'border-border bg-surface-elevated/40'}`}
      role={identityNeedsReview ? 'alert' : 'status'}
      aria-live={identityNeedsReview ? 'assertive' : 'polite'}
    >
      <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
        {identityNeedsReview && <AlertCircle className="h-4 w-4 shrink-0 text-amber-600" />}
        {statusHeading}
      </p>
      <dl className="mt-2 grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
        <div><dt className="inline font-semibold">Expected / declared commodity: </dt><dd className="inline">{result.declared_vegetable || declaredVegetable || 'Not provided'}</dd></div>
        <div><dt className="inline font-semibold">Identity outcome / source: </dt><dd className="inline capitalize">{result.identity_outcome.replaceAll('_', ' ')} · {result.assessment_source.replaceAll('_', ' ')}</dd></div>
        <div><dt className="inline font-semibold">Gemini visual identification: </dt><dd className="inline">{result.gemini_visual_identification || 'Unavailable'}</dd></div>
        <div className="sm:col-span-2">
          <dt className="inline font-semibold">YOLO detected: </dt>
          <dd className="inline">{result.detected_vegetables.length ? result.detected_vegetables.join(', ') : 'No detections'}</dd>
        </div>
      </dl>
      <p className="mt-2 text-xs text-foreground">{explanation}</p>
      {result.visible_damage.length > 0 && (
        <div className="mt-2 text-xs text-muted-foreground">
          <p className="font-semibold">Gemini visible-damage observations · advisory</p>
          <ul className="list-disc pl-5">
            {result.visible_damage.map((observation, index) => <li key={`${index}-${observation}`}>{observation}</li>)}
          </ul>
        </div>
      )}
      {result.uncertainty_notes.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-xs text-muted-foreground">
          {result.uncertainty_notes.map((note, index) => <li key={`${index}-${note}`}>{note}</li>)}
        </ul>
      )}
    </div>
  )
}

function Metric({ label, value, color = 'text-foreground' }: { label: string; value: string | number; color?: string }) {
  return (
    <div className="rounded-lg border border-border bg-background p-3">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`mt-1 text-xl font-bold ${color}`}>{value}</p>
    </div>
  )
}
