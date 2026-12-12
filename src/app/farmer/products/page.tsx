'use client'

import React, { useState, useEffect, useMemo, useCallback } from 'react'
import Image from 'next/image'
import { motion, AnimatePresence } from 'motion/react'
import { Reveal } from '@/components/motion'
import { Card, Button, Badge, Input, Alert, LoadingSpinner } from '@/components/ui'
import { Plus, Layers, Trash2, CheckCircle2, Pencil } from 'lucide-react'
import { getCommodityImage, getCommodityAlt, getCommodityCategory } from '@/lib/commodities'
import { getMarketplaceImageUrl } from '@/lib/marketplace/catalog'
import { useLanguage } from '@/contexts/LanguageContext'
import { QualityAssessment } from '@/components/quality/quality-assessment'
import { normalizeCropName, mapDetectedVegetableToCrop, assessmentCropMatches } from '@/lib/crops'
import { takeQualityHandoff, type QualityHandoff } from '@/lib/quality/handoff'
import type { QualityAssessmentResult } from '@/types/quality'
import {
  IMAGE_UPLOAD_TOO_LARGE_MESSAGE,
  isImageUploadTooLarge,
} from '@/lib/http/upload-limits'
import { TraceabilityPanel } from '@/components/traceability/traceability-panel'
import { useAuth } from '@/hooks/useAuth'
import { clearUserDraft, loadUserDraft, saveUserDraft } from '@/lib/storage/user-drafts'

const CROP_OPTIONS = [
  'Tomatoes', 'Onions', 'Potatoes', 'Wheat', 'Rice', 'Soybean', 'Groundnut',
  'Green Chillies', 'Capsicum', 'Brinjal', 'Bitter Gourd', 'Pointed Gourd',
  'Carrots', 'Cabbage', 'Cauliflower',
]
const CUSTOM_CROP = '__custom__'
const LISTING_DRAFT_ID = 'farmer-product-listing'

interface ListingDraft {
  showModal: boolean
  cropName: string
  customCropName: string
  variety: string
  category: string
  quantity: string
  unit: string
  price: string
  harvestDate: string
  availabilityDate: string
  grade: string
}

function isListingDraft(value: unknown): value is ListingDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const draft = value as Record<string, unknown>
  return typeof draft.showModal === 'boolean'
    && ['cropName', 'customCropName', 'variety', 'category', 'quantity', 'unit', 'price', 'harvestDate', 'availabilityDate', 'grade']
      .every((key) => typeof draft[key] === 'string')
}

export interface FarmerProductItem {
  id: string
  name: string
  variety: string
  quantity: number
  unit: string
  price_per_unit: number
  harvest_date: string
  availability_date: string
  is_available: boolean
  quality_grade: string
  category: string
  image_url?: string | null
  updated_at: string
}

export default function FarmerProductsPage() {
  const { t } = useLanguage()
  const { user } = useAuth()

  const [products, setProducts] = useState<FarmerProductItem[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [showAddModal, setShowAddModal] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('All')
  const [editingProduct, setEditingProduct] = useState<FarmerProductItem | null>(null)
  const [customCropName, setCustomCropName] = useState('')
  const [produceImage, setProduceImage] = useState<File | null>(null)
  const [assessment, setAssessment] = useState<{ result: QualityAssessmentResult; proof?: string } | null>(null)
  const [initialHandoff, setInitialHandoff] = useState<QualityHandoff | null>(null)
  const [detectedVegetables, setDetectedVegetables] = useState<string[]>([])
  const [cropManuallySelected, setCropManuallySelected] = useState(false)
  const [traceProductId, setTraceProductId] = useState<string | null>(null)

  // Form state for adding produce lot
  const [newCropName, setNewCropName] = useState('Tomatoes')
  const [newVariety, setNewVariety] = useState('')
  const [newCategory, setNewCategory] = useState('Vegetables')
  const [newQuantity, setNewQuantity] = useState('500')
  const [newUnit, setNewUnit] = useState('kg')
  const [newPrice, setNewPrice] = useState('25')
  const [newHarvestDate, setNewHarvestDate] = useState(new Date().toISOString().split('T')[0])
  const [newAvailabilityDate, setNewAvailabilityDate] = useState(new Date().toISOString().split('T')[0])
  const [newGrade, setNewGrade] = useState('A')
  const [draftReady, setDraftReady] = useState(false)
  const [draftAccountKey, setDraftAccountKey] = useState<string | null>(null)

  const loadProducts = useCallback(async () => {
    try {
      const res = await fetch('/api/inventory')
      const data: unknown = await res.json()
      if (!res.ok) {
        const message = typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string'
          ? data.error
          : 'Failed to load products inventory'
        throw new Error(message)
      }
      if (!Array.isArray(data)) throw new Error('Inventory response was invalid')
      setProducts(data.map((item: Record<string, unknown>) => {
        const rawName = String(item.name ?? '')
        return {
          id: String(item.id),
          name: rawName,
          variety: String(item.variety ?? ''),
          quantity: Number(item.quantity ?? 0),
          unit: String(item.unit ?? 'kg'),
          price_per_unit: Number(item.price_per_unit ?? 0),
          harvest_date: String(item.harvest_date ?? ''),
          availability_date: String(item.availability_date ?? ''),
          is_available: Boolean(item.is_available),
          quality_grade: String(item.quality_grade ?? ''),
          category: String(item.category || getCommodityCategory(rawName)),
          image_url: typeof item.image_url === 'string' ? item.image_url : null,
          updated_at: String(item.updated_at ?? ''),
        }
      }))
      setError('')
    } catch (err) {
      console.error('Error fetching farmer products:', err)
      setError(err instanceof Error ? err.message : 'Failed to load products inventory')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void Promise.resolve().then(loadProducts)
  }, [loadProducts])

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('create') !== '1') return
    void takeQualityHandoff().then((handoff) => {
      if (!handoff) return
      const file = new File([handoff.file], handoff.fileName, { type: handoff.mimeType })
      if (isImageUploadTooLarge(file.size)) {
        setError(IMAGE_UPLOAD_TOO_LARGE_MESSAGE)
        return
      }
      setInitialHandoff(handoff)
      setProduceImage(file)
      setAssessment({ result: handoff.assessment, proof: handoff.proof })
      const vegetables = handoff.assessment.detected_vegetables
      setDetectedVegetables(vegetables)
      const suggestion = vegetables.length === 1 ? mapDetectedVegetableToCrop(vegetables[0]) : null
      setCropManuallySelected(false)
      if (suggestion) {
        setNewCropName(suggestion)
        setNewCategory(getCommodityCategory(suggestion))
      } else if (vegetables.length > 1) {
        setNewCropName('')
      }
      setShowAddModal(true)
    }).catch((err: unknown) => setError(err instanceof Error ? err.message : 'Unable to restore the quality assessment'))
  }, [])

  useEffect(() => {
    if (!user) return
    const timeout = window.setTimeout(() => {
      const draft = loadUserDraft(user.id, user.role, LISTING_DRAFT_ID, isListingDraft)
      if (draft) {
        setNewCropName(draft.cropName)
        setCustomCropName(draft.customCropName)
        setNewVariety(draft.variety)
        setNewCategory(draft.category)
        setNewQuantity(draft.quantity)
        setNewUnit(draft.unit)
        setNewPrice(draft.price)
        setNewHarvestDate(draft.harvestDate)
        setNewAvailabilityDate(draft.availabilityDate)
        setNewGrade(draft.grade)
        setShowAddModal(draft.showModal)
        setError('Draft restored. Re-upload the photograph and reassess it before listing.')
      }
      setDraftAccountKey(`${user.id}:${user.role}`)
      setDraftReady(true)
    }, 0)
    return () => window.clearTimeout(timeout)
  }, [user])

  useEffect(() => {
    if (!draftReady || !user || draftAccountKey !== `${user.id}:${user.role}` || !showAddModal) return
    const timeout = window.setTimeout(() => {
      saveUserDraft(user.id, user.role, LISTING_DRAFT_ID, {
        showModal: showAddModal,
        cropName: newCropName,
        customCropName,
        variety: newVariety,
        category: newCategory,
        quantity: newQuantity,
        unit: newUnit,
        price: newPrice,
        harvestDate: newHarvestDate,
        availabilityDate: newAvailabilityDate,
        grade: newGrade,
      } satisfies ListingDraft)
    }, 150)
    return () => window.clearTimeout(timeout)
  }, [
    customCropName, draftAccountKey, draftReady, newAvailabilityDate, newCategory, newCropName, newGrade,
    newHarvestDate, newPrice, newQuantity, newUnit, newVariety, showAddModal, user,
  ])

  const parseActionResponse = async (response: Response) => {
    const body: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const message = typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
        ? body.error
        : 'Inventory request failed'
      throw new Error(message)
    }
    return body
  }

  const toggleAvailability = async (productId: string, currentStatus: boolean) => {
    try {
      await parseActionResponse(await fetch('/api/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_availability',
          product_id: productId,
          is_available: !currentStatus,
        }),
      }))
      await loadProducts()
      setSuccess(t('farmer.products.status_updated'))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update availability')
    }
  }

  const deleteProduct = async (productId: string) => {
    if (!confirm(t('farmer.products.delete_confirm'))) return
    try {
      await parseActionResponse(await fetch('/api/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', product_id: productId }),
      }))
      await loadProducts()
      setSuccess(t('farmer.products.remove_success'))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete product')
    }
  }

  const openEditProduct = (product: FarmerProductItem) => {
    setEditingProduct(product)
    setNewCropName(CROP_OPTIONS.includes(product.name) ? product.name : CUSTOM_CROP)
    setCustomCropName(CROP_OPTIONS.includes(product.name) ? '' : product.name)
    setNewVariety(product.variety)
    setNewCategory(product.category)
    setNewQuantity(String(product.quantity))
    setNewUnit(product.unit)
    setNewPrice(String(product.price_per_unit))
    setNewHarvestDate(product.harvest_date || '')
    setNewAvailabilityDate(product.availability_date || '')
    setNewGrade(product.quality_grade || '')
    setProduceImage(null)
    setAssessment(null)
    setDetectedVegetables([])
    setInitialHandoff(null)
    setShowAddModal(true)
  }

  const resetProductForm = () => {
    setEditingProduct(null)
    setNewCropName('Tomatoes')
    setCustomCropName('')
    setNewVariety('')
    setNewCategory('Vegetables')
    setNewQuantity('500')
    setNewUnit('kg')
    setNewPrice('25')
    setNewHarvestDate(new Date().toISOString().split('T')[0])
    setNewAvailabilityDate(new Date().toISOString().split('T')[0])
    setNewGrade('A')
    setProduceImage(null)
    setAssessment(null)
    setDetectedVegetables([])
    setInitialHandoff(null)
    setCropManuallySelected(false)
    if (user) clearUserDraft(user.id, user.role, LISTING_DRAFT_ID)
  }

  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving) return
    if (produceImage && isImageUploadTooLarge(produceImage.size)) {
      setError(IMAGE_UPLOAD_TOO_LARGE_MESSAGE)
      return
    }
    if (!newCropName || !newQuantity || !newPrice || (newCropName === CUSTOM_CROP && !customCropName.trim())) {
      setError('Please provide crop name, quantity, and unit price')
      return
    }
    let cropName: string
    try {
      cropName = normalizeCropName(newCropName === CUSTOM_CROP ? customCropName : newCropName)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Enter a valid crop name')
      return
    }
    const formData = new FormData()
    formData.set('product', JSON.stringify({
      action: editingProduct ? 'update' : 'add',
      product_id: editingProduct?.id,
      expected_updated_at: editingProduct?.updated_at,
      name: cropName,
      variety: newVariety.trim(),
      category: newCategory || getCommodityCategory(cropName),
      quantity: Number(newQuantity),
      unit: newUnit,
      price_per_unit: Number(newPrice),
      harvest_date: newHarvestDate || null,
      availability_date: newAvailabilityDate,
      is_available: editingProduct?.is_available ?? true,
      quality_grade: newGrade || null,
    }))
    if (produceImage) formData.set('file', produceImage, produceImage.name)
    if (assessment?.proof) formData.set('assessment_proof', assessment.proof)
    setSaving(true)
    try {
      await parseActionResponse(await fetch('/api/inventory', {
        method: 'POST',
        body: formData,
      }))
      await loadProducts()
      setShowAddModal(false)
      setSuccess(editingProduct ? 'Product listing updated.' : t('farmer.products.add_success'))
      resetProductForm()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save product listing')
    } finally {
      setSaving(false)
    }
  }

  // 5-Tier Corrected Produce Taxonomy
  const TAXONOMY_CATEGORIES = useMemo(() => [
    { key: 'All', label: t('farmer.products.cat_all') },
    { key: 'Vegetables', label: t('farmer.products.cat_veg') },
    { key: 'Tubers', label: t('farmer.products.cat_tubers') },
    { key: 'Spices', label: t('farmer.products.cat_spices') },
    { key: 'Grains / Cereals', label: t('farmer.products.cat_grains') },
    { key: 'Pulses & Oilseeds', label: t('farmer.products.cat_pulses') }
  ], [t])

  const filteredProducts = useMemo(() => {
    return products.filter(product => {
      const matchesSearch = product.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                            product.variety.toLowerCase().includes(searchTerm.toLowerCase())
      const matchesCategory = selectedCategory === 'All' || product.category === selectedCategory
      return matchesSearch && matchesCategory
    })
  }, [products, searchTerm, selectedCategory])
  const selectedCropName = newCropName === CUSTOM_CROP ? customCropName : newCropName

  return (
    <div className="space-y-6">
      {/* Header Context */}
      <Reveal>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border">
          <div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/10 dark:bg-primary-950/70 border border-primary/20 dark:border-primary-800 text-xs font-semibold text-primary dark:text-[#8FBF2E] mb-1.5">
              <Layers className="w-3.5 h-3.5" />
              {t('farmer.products.badge')}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold font-display tracking-tight text-foreground">
              {t('farmer.products.title')}
            </h1>
            <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
              {t('farmer.products.subtitle')}
            </p>
          </div>

          <Button 
            variant="primary" 
            size="sm" 
            onClick={() => {
              resetProductForm()
              setShowAddModal(true)
            }}
            className="text-xs font-semibold shadow-xs shrink-0"
          >
            <Plus className="w-3.5 h-3.5 mr-1.5" />
            {t('farmer.products.btn_add')}
          </Button>
        </div>
      </Reveal>

      {error && (
        <Alert type="error" onClose={() => setError('')}>
          {error}
        </Alert>
      )}

      {success && (
        <Alert type="success" onClose={() => setSuccess('')}>
          {success}
        </Alert>
      )}

      {/* Filter & Search Toolbar */}
      <Reveal delay={0.05}>
        <div className="p-3 bg-card-bg rounded-xl border border-border shadow-xs flex flex-col sm:flex-row gap-3 items-center justify-between">
          {/* Corrected 5-Tier Category Filter Pills */}
          <div className="flex flex-wrap gap-1.5 text-xs w-full sm:w-auto">
            {TAXONOMY_CATEGORIES.map(cat => (
              <button
                key={cat.key}
                onClick={() => setSelectedCategory(cat.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  selectedCategory === cat.key 
                    ? 'bg-primary text-white shadow-xs' 
                    : 'bg-neutral-100 dark:bg-card-hover text-muted-foreground hover:text-foreground'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {/* Search */}
          <div className="w-full sm:w-72">
            <Input
              placeholder={t('farmer.products.search_placeholder')}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="text-xs h-9"
            />
          </div>
        </div>
      </Reveal>

      {/* Produce Inventory Table */}
      {traceProductId && (
        <Card className="border border-border bg-card-bg p-5">
          <TraceabilityPanel
            productId={traceProductId}
            title="Product blockchain traceability"
            compact
          />
          <button
            type="button"
            onClick={() => setTraceProductId(null)}
            className="mt-3 text-xs font-semibold text-muted-foreground hover:text-foreground"
          >
            Close traceability
          </button>
        </Card>
      )}
      <Card className="border border-border bg-card-bg shadow-xs overflow-hidden">
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center">
            <LoadingSpinner size="lg" />
            <p className="mt-3 text-xs font-mono text-muted-foreground">{t('common.loading')}</p>
          </div>
        ) : error ? (
          <div className="p-12 text-center text-xs text-muted-foreground">{error}</div>
        ) : filteredProducts.length === 0 ? (
          <div className="p-12 text-center text-xs text-muted-foreground font-mono">
            {t('farmer.products.empty_inventory')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-neutral-100/70 dark:bg-card-bg/80 border-b border-border text-muted-foreground uppercase tracking-wider font-semibold text-[10px]">
                  <th className="py-3 px-4">{t('farmer.products.col_produce')}</th>
                  <th className="py-3 px-4">{t('farmer.products.col_category')}</th>
                  <th className="py-3 px-4 font-mono">{t('farmer.products.col_qty')}</th>
                  <th className="py-3 px-4 font-mono">{t('farmer.products.col_price')}</th>
                  <th className="py-3 px-4">{t('farmer.products.col_grade')}</th>
                  <th className="py-3 px-4">{t('farmer.products.col_status')}</th>
                  <th className="py-3 px-4 text-right">{t('farmer.products.col_actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredProducts.map(product => {
                  // Rule: Zero quantity must NEVER display as "In Stock"
                  const isOutOfStock = product.quantity <= 0

                  return (
                    <tr key={product.id} className="hover:bg-neutral-50/50 dark:hover:bg-card-hover/40 transition-colors">
                      {/* Produce & Image */}
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-3">
                          <div className="relative w-10 h-10 rounded-lg overflow-hidden border border-border shrink-0 bg-neutral-100 dark:bg-card-hover">
                            <Image
                              src={getMarketplaceImageUrl(product.image_url, getCommodityImage(product.name))}
                              alt={getCommodityAlt(product.name, product.variety)}
                              fill
                              sizes="40px"
                              unoptimized={Boolean(product.image_url)}
                              className="object-cover"
                            />
                          </div>
                          <div>
                            <strong className="text-foreground text-sm font-semibold block">
                              {product.name}
                            </strong>
                            <span className="text-[11px] text-muted-foreground font-mono">
                              {product.variety || 'Standard'} • Lot #{product.id}
                            </span>
                            <span className="mt-0.5 block text-[10px] text-muted-foreground">
                              Harvest: {product.harvest_date || 'Not provided'} · Available: {product.availability_date || 'Not provided'}
                            </span>
                          </div>
                        </div>
                      </td>

                      {/* Category */}
                      <td className="py-3.5 px-4 text-muted-foreground font-medium">
                        {product.category}
                      </td>

                      {/* Available Quantity */}
                      <td className="py-3.5 px-4 font-mono font-bold text-foreground">
                        {product.quantity.toLocaleString()} {product.unit}
                      </td>

                      {/* Unit Price */}
                      <td className="py-3.5 px-4 font-mono font-bold text-primary dark:text-[#8FBF2E]">
                        ₹{product.price_per_unit} / {product.unit}
                      </td>

                      {/* Quality Grade (Accurate project specification disclosure per Constraint #5) */}
                      <td className="py-3.5 px-4">
                        <Badge variant="success" size="sm">
                          {product.quality_grade
                            ? `${t('farmer.products.grade_prefix')} ${product.quality_grade}`
                            : 'Not provided'}
                        </Badge>
                      </td>

                      {/* Stock State (Zero quantity strictly displays as Out of Stock) */}
                      <td className="py-3.5 px-4">
                        <Badge 
                          variant={isOutOfStock ? 'danger' : product.is_available ? 'success' : 'default'} 
                          size="sm"
                        >
                          {isOutOfStock 
                            ? t('farmer.products.out_of_stock') 
                            : product.is_available 
                              ? t('farmer.products.in_stock') 
                              : t('farmer.products.unavailable')}
                        </Badge>
                      </td>

                      {/* Actions */}
                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setTraceProductId(product.id)}
                            className="text-[11px] h-7 px-2"
                          >
                            Traceability
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openEditProduct(product)}
                            className="text-[11px] h-7 px-2"
                            aria-label={`Edit ${product.name}`}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => toggleAvailability(product.id, product.is_available)}
                            className="text-[11px] h-7 px-2.5"
                          >
                            {product.is_available ? t('farmer.products.btn_hold') : t('farmer.products.btn_release')}
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            onClick={() => deleteProduct(product.id)}
                            className="text-[11px] h-7 px-2"
                            title={t('farmer.products.delete_tooltip')}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Grade Specification Notice */}
      <div className="p-3 rounded-lg bg-surface-elevated/70 dark:bg-card-bg/60 border border-border flex items-center gap-2 text-xs text-muted-foreground font-mono">
        <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
        <span>{t('farmer.products.grade_standard_notice')}</span>
      </div>

      {/* Working Add Produce Lot Modal */}
      <AnimatePresence>
        {showAddModal && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
          >
            <motion.div 
              initial={{ opacity: 0, scale: 0.98, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.98, y: 8 }}
              transition={{ duration: 0.2 }}
              className="bg-card-bg border border-border rounded-xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 shadow-2xl space-y-4"
            >
              <div className="border-b border-border pb-3 flex items-center justify-between">
                <h3 className="text-base font-bold font-display text-foreground">
                  {editingProduct ? 'Edit Produce Listing' : t('farmer.products.modal_title')}
                </h3>
                <button 
                  onClick={() => {
                    setShowAddModal(false)
                    resetProductForm()
                  }}
                  className="text-muted-foreground hover:text-foreground text-sm font-bold p-1 rounded-md hover:bg-neutral-100 dark:hover:bg-card-hover"
                >
                  ✕
                </button>
              </div>

              <form onSubmit={handleAddProduct} className="space-y-4 text-xs">
                <section className="space-y-2 border-b border-border pb-4">
                  <p className="font-semibold text-foreground">Optional produce photo and AI assessment</p>
                  <p className="text-[11px] text-muted-foreground">
                    Upload a photo with or without assessment. AI is advisory and never assigns or certifies your grade.
                  </p>
                  <QualityAssessment
                    key={initialHandoff ? 'restored-assessment' : 'new-assessment'}
                    compact
                    initialHandoff={initialHandoff}
                    declaredVegetable={selectedCropName}
                    onFileChange={(file) => {
                      if (file && isImageUploadTooLarge(file.size)) {
                        setProduceImage(null)
                        setAssessment(null)
                        setError(IMAGE_UPLOAD_TOO_LARGE_MESSAGE)
                        return
                      }
                      setProduceImage(file)
                      if (!file) {
                        setAssessment(null)
                        setDetectedVegetables([])
                      }
                    }}
                    onAssessmentChange={(value) => {
                      setAssessment(value)
                      if (!value) {
                        setDetectedVegetables([])
                        return
                      }
                      const vegetables = value.result.detected_vegetables
                      setDetectedVegetables(vegetables)
                      if (value.result.assessment_status !== 'consistent_assessment') return
                      if (cropManuallySelected) return
                      if (vegetables.length === 1) {
                        const suggestion = mapDetectedVegetableToCrop(vegetables[0])
                        if (suggestion) setNewCropName(suggestion)
                      } else if (vegetables.length > 1) {
                        setNewCropName('')
                      }
                    }}
                    onDetectedCropConfirm={(detectedCrop) => {
                      setNewCropName(detectedCrop)
                      setNewCategory(getCommodityCategory(detectedCrop))
                      setCropManuallySelected(true)
                    }}
                  />
                </section>
                {detectedVegetables.length > 1 && (
                  <Alert type="info">
                    Mixed vegetables detected ({detectedVegetables.join(', ')}). Choose the crop you intend to list.
                  </Alert>
                )}
                {assessment && detectedVegetables.length === 1 && selectedCropName &&
                  !assessmentCropMatches(selectedCropName, detectedVegetables[0]) && (
                    <Alert type="warning">
                      The selected crop differs from the raw YOLO detection {detectedVegetables[0]}. Review the photo and listing; this detection is advisory.
                    </Alert>
                  )}
                {assessment?.result.assessment_status === 'consistent_assessment' && assessment.result.defective_count > 0 && (
                  <Alert type="warning">
                    YOLO labeled {assessment.result.defective_count} detection(s) as defective.
                    {newGrade === 'A' ? ' Please review this carefully before declaring Grade A.' : ''} This is advisory and does not certify safety or assign a grade.
                  </Alert>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-foreground mb-1">
                      {t('farmer.products.crop_name')}
                    </label>
                    <select 
                      value={newCropName}
                      onChange={(e) => {
                        setNewCropName(e.target.value)
                        setCropManuallySelected(true)
                        if (e.target.value !== CUSTOM_CROP) setNewCategory(getCommodityCategory(e.target.value))
                      }}
                      className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground text-xs"
                      required
                    >
                      <option value="" disabled>Select crop</option>
                      {CROP_OPTIONS.map((crop) => <option key={crop} value={crop}>{crop}</option>)}
                      <option value={CUSTOM_CROP}>Other / Custom Crop</option>
                    </select>
                  </div>

                  {newCropName === CUSTOM_CROP && (
                    <div className="col-span-2">
                      <label className="block font-semibold text-foreground mb-1" htmlFor="custom-crop-name">
                        Actual crop name
                      </label>
                      <input
                        id="custom-crop-name"
                        type="text"
                        value={customCropName}
                        onChange={(event) => setCustomCropName(event.target.value)}
                        maxLength={100}
                        required
                        className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground text-xs"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block font-semibold text-foreground mb-1">
                      {t('farmer.products.field_variety')}
                    </label>
                    <input
                      type="text"
                      value={newVariety}
                      onChange={(e) => setNewVariety(e.target.value)}
                      placeholder="e.g., Roma, Hybrid"
                      className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-foreground mb-1">
                      {t('farmer.products.field_category')}
                    </label>
                    <select 
                      value={newCategory}
                      onChange={(e) => setNewCategory(e.target.value)}
                      className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground text-xs"
                    >
                      <option value="Vegetables">Vegetables</option>
                      <option value="Tubers">Tubers</option>
                      <option value="Spices">Spices</option>
                      <option value="Grains / Cereals">Grains / Cereals</option>
                      <option value="Pulses & Oilseeds">Pulses & Oilseeds</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-foreground mb-1">
                      {t('farmer.products.field_grade')}
                    </label>
                    <select 
                      value={newGrade}
                      onChange={(e) => setNewGrade(e.target.value)}
                      className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground text-xs"
                    >
                      <option value="A">Grade A (Institutional Standard)</option>
                      <option value="B">Grade B (Commercial / Processing)</option>
                      <option value="C">Grade C (Other / Processing)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-foreground mb-1">
                      Quantity ({newUnit})
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="0.01"
                      value={newQuantity}
                      onChange={(e) => setNewQuantity(e.target.value)}
                      className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground text-xs font-mono"
                      required
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-foreground mb-1">Unit</label>
                    <select
                      value={newUnit}
                      onChange={(event) => setNewUnit(event.target.value)}
                      className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground text-xs"
                    >
                      <option value="kg">Kilograms</option>
                      <option value="quintal">Quintals</option>
                      <option value="tonne">Tonnes</option>
                      <option value="pieces">Pieces</option>
                      <option value="dozen">Dozen</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-foreground mb-1">
                      Price per {newUnit}
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={newPrice}
                      onChange={(e) => setNewPrice(e.target.value)}
                      className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground text-xs font-mono"
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-semibold text-foreground mb-1">
                    {t('farmer.products.field_harvest_date')}
                  </label>
                  <input
                    type="date"
                    value={newHarvestDate}
                    onChange={(e) => setNewHarvestDate(e.target.value)}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground text-xs"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-foreground mb-1" htmlFor="availability-date">
                    Available from
                  </label>
                  <input
                    id="availability-date"
                    type="date"
                    value={newAvailabilityDate}
                    onChange={(e) => setNewAvailabilityDate(e.target.value)}
                    required
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card-bg text-foreground text-xs"
                  />
                </div>

                <div className="pt-2 flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setShowAddModal(false)
                      resetProductForm()
                    }}
                    className="text-xs"
                  >
                    {t('farmer.products.btn_cancel')}
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={saving}
                    className="text-xs"
                  >
                    {saving ? 'Saving...' : editingProduct ? 'Save Changes' : t('farmer.products.btn_confirm_listing')}
                  </Button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}