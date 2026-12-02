'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Image from 'next/image'
import { AlertCircle, CheckCircle2, ImagePlus, LoaderCircle, RefreshCw, Trash2, Upload } from 'lucide-react'
import { Alert, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui'
import { qualityAssessmentResponseSchema, type QualityAssessmentResult, type QualityDetection } from '@/types/quality'
import type { QualityHandoff } from '@/lib/quality/handoff'

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const SUPPORTED_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const SUPPORTED_VEGETABLES = 'Potato, bitter gourd, brinjal, capsicum, onion, pointed gourd, and tomato'

interface QualityAssessmentProps {
  compact?: boolean
  initialHandoff?: QualityHandoff | null
  onFileChange?: (file: File | null) => void
  onAssessmentChange?: (assessment: { result: QualityAssessmentResult; proof: string } | null) => void
  onContinueToListing?: (handoff: QualityHandoff) => void
}

export function QualityAssessment({
  compact = false,
  initialHandoff = null,
  onFileChange,
  onAssessmentChange,
  onContinueToListing,
}: QualityAssessmentProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(() =>
    initialHandoff && typeof File !== 'undefined'
      ? new File([initialHandoff.file], initialHandoff.fileName, { type: initialHandoff.mimeType })
      : null,
  )
  const previewUrl = useMemo(() => file ? URL.createObjectURL(file) : '', [file])
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null)
  const [result, setResult] = useState<QualityAssessmentResult | null>(initialHandoff?.assessment ?? null)
  const [assessmentProof, setAssessmentProof] = useState(initialHandoff?.proof ?? '')
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    }
  }, [previewUrl])

  const selectFile = (selected: File | undefined) => {
    if (!selected) return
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
    if (selected.size > MAX_UPLOAD_BYTES) {
      setFile(null)
      setImageSize(null)
      onFileChange?.(null)
      setError('Image must be 10 MB or smaller.')
      return
    }
    setImageSize(null)
    setFile(selected)
    onFileChange?.(selected)
  }

  const removeImage = () => {
    setFile(null)
    setImageSize(null)
    setResult(null)
    setAssessmentProof('')
    setError('')
    onFileChange?.(null)
    onAssessmentChange?.(null)
    if (inputRef.current) inputRef.current.value = ''
  }

  const analyze = async () => {
    if (!file) return
    setAnalyzing(true)
    setError('')
    setResult(null)
    const formData = new FormData()
    formData.append('file', file)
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
      setResult(resultData)
      setAssessmentProof(proof)
      onAssessmentChange?.({ result: resultData, proof })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Quality assessment is unavailable. Please try again.')
    } finally {
      setAnalyzing(false)
    }
  }

  const dropImage = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    selectFile(event.dataTransfer.files[0])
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
            <CardDescription>Upload a clear photo containing supported vegetables (JPEG, PNG, WebP; up to 10 MB).</CardDescription>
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
                {result && imageSize && result.detections.map((detection, index) => (
                  <DetectionBox key={`${detection.class_id}-${index}`} detection={detection} imageSize={imageSize} />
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
              <Button type="button" className="w-full" disabled={analyzing} onClick={analyze}>
                {analyzing ? (
                  <><LoaderCircle className="mr-2 h-4 w-4 animate-spin" />Analyzing image...</>
                ) : result ? (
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

          {result && <ResultSummary result={result} compact={compact} />}
          {result && file && assessmentProof && onContinueToListing && (
            <Button
              type="button"
              className="w-full"
              onClick={() => onContinueToListing({
                file,
                fileName: file.name,
                mimeType: file.type,
                assessment: result,
                proof: assessmentProof,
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

function ResultSummary({ result, compact }: { result: QualityAssessmentResult; compact: boolean }) {
  return (
    <div className="space-y-4" aria-live="polite">
      <div className={`grid grid-cols-2 ${compact ? 'gap-2' : 'gap-3 sm:grid-cols-4'}`}>
        <Metric label="Detected" value={result.total_detected_objects} />
        <Metric label="Fresh" value={result.fresh_count} color="text-emerald-600 dark:text-emerald-400" />
        <Metric label="Defective" value={result.defective_count} color="text-red-600 dark:text-red-400" />
        <Metric
          label="Visible freshness"
          value={result.visible_freshness_percentage == null ? '—' : `${result.visible_freshness_percentage}%`}
        />
      </div>

      <div className="rounded-lg border border-border p-3">
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-foreground">
          <CheckCircle2 className="h-4 w-4 text-primary" />
          Vegetable-wise quality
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

      <div className="space-y-1.5">
        <h3 className="text-sm font-semibold text-foreground">Individual detections</h3>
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

function Metric({ label, value, color = 'text-foreground' }: { label: string; value: string | number; color?: string }) {
  return (
    <div className="rounded-lg border border-border bg-background p-3">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`mt-1 text-xl font-bold ${color}`}>{value}</p>
    </div>
  )
}
