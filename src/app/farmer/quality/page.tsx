'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Alert } from '@/components/ui'
import { QualityAssessment } from '@/components/quality/quality-assessment'
import { saveQualityHandoff, type QualityHandoff } from '@/lib/quality/handoff'

export default function FarmerQualityPage() {
  const router = useRouter()
  const [error, setError] = useState('')

  const continueToListing = async (handoff: QualityHandoff) => {
    try {
      await saveQualityHandoff(handoff)
      router.push('/farmer/products?create=1')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to continue to listing')
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-primary">Optional produce check</p>
        <h1 className="mt-1 text-2xl font-bold font-display text-foreground">Vegetable Quality Assessment</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Review visible freshness signals in your produce photos before listing. This result is an advisory only.
        </p>
      </div>
      <Alert type="info">
        Supports potato, bitter gourd, brinjal, capsicum, onion, pointed gourd, and tomato. Results use detected object counts only—not weight, food safety, or your whole consignment. AI predictions may be incorrect; this is not food safety certification.
      </Alert>
      {error && <Alert type="error">{error}</Alert>}
      <QualityAssessment onContinueToListing={continueToListing} />
    </div>
  )
}
