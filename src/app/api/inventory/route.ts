import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { getAuthenticatedIdentity } from '@/lib/auth/server'
import { canManageFarmerInventory } from '@/lib/auth/authorization'
import { normalizeCropName } from '@/lib/crops'
import { verifyAssessmentProof } from '@/lib/quality/proof'
import { getProductImageStoragePath, getUploadedImageExtension, type ProductImageExtension } from '@/lib/inventory/images'
import { readBoundedFormData } from '@/lib/http/bounded-form-data'

const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const productInputSchema = z.object({
  action: z.enum(['add', 'update', 'update_availability', 'delete']),
  product_id: z.string().uuid().optional(),
  item: z.record(z.string(), z.unknown()).optional(),
  name: z.string().optional(),
  product_name: z.string().optional(),
  variety: z.string().optional(),
  product_variety: z.string().optional(),
  category: z.string().optional(),
  unit: z.enum(['kg', 'quintal', 'tonne', 'pieces', 'dozen']).optional(),
  quantity: z.union([z.number(), z.string()]).optional(),
  available_quantity: z.union([z.number(), z.string()]).optional(),
  price_per_unit: z.union([z.number(), z.string()]).optional(),
  harvest_date: z.string().nullable().optional(),
  availability_date: z.string().optional(),
  quality_grade: z.enum(['A', 'B', 'C']).nullable().optional(),
  description: z.string().nullable().optional(),
  min_order_quantity: z.union([z.number(), z.string()]).optional(),
  is_available: z.boolean().optional(),
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getProductPayload(body: unknown): unknown {
  if (!isRecord(body)) return body
  return body.item && isRecord(body.item) ? { action: body.action, ...body.item } : body
}

function productNameFromInput(input: z.infer<typeof productInputSchema>): string {
  const raw = input.product_name ?? input.name
  if (typeof raw !== 'string') throw new Error('Crop name is required.')
  return normalizeCropName(raw)
}

function isValidProductQuantity(value: number, allowZero: boolean): boolean {
  return Number.isFinite(value) &&
    (allowZero ? value >= 0 : value > 0) &&
    Math.round(value * 100) / 100 === value
}

function assessmentRow(
  productId: string,
  farmerId: string,
  imageSha256: string,
  assessedAt: string,
  result: ReturnType<typeof verifyAssessmentProof>['result'],
) {
  return {
    product_id: productId,
    farmer_id: farmerId,
    detected_count: result.total_detected_objects,
    fresh_count: result.fresh_count,
    defective_count: result.defective_count,
    visible_freshness_percentage: result.visible_freshness_percentage,
    detections: result.detections,
    model_version: result.model_version,
    image_sha256: imageSha256,
    assessed_at: assessedAt,
  }
}

async function getFarmerProfileId(supabase: Awaited<ReturnType<typeof createClient>>) {
  const { data, error } = await supabase.rpc('current_farmer_profile_id')
  if (error) {
    console.error('Unable to resolve authenticated farmer profile:', { code: error.code, message: error.message })
    throw new Error('Unable to load your farmer profile.')
  }
  if (!data) throw new Error('Farmer profile not found.')
  return data
}

async function getProductAssessmentMap(productIds: string[]) {
  if (productIds.length === 0) return new Map<string, Record<string, unknown>>()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('product_quality_assessments')
    .select('product_id,detected_count,fresh_count,defective_count,visible_freshness_percentage,detections,model_version,assessed_at')
    .in('product_id', productIds)
  if (error) {
    console.error('Unable to read product quality assessments:', { code: error.code, message: error.message })
    throw new Error('Failed to load product assessments.')
  }
  return new Map((data ?? []).map((assessment) => [assessment.product_id, assessment as Record<string, unknown>]))
}

export async function GET(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  const { searchParams } = new URL(request.url)
  const requestedFarmerId = searchParams.get('farmer_id')
  const productId = searchParams.get('product_id')
  const supabase = await createClient()

  let farmerId: string | null = requestedFarmerId
  if (identity?.role === 'farmer') {
    try {
      farmerId = await getFarmerProfileId(supabase)
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : 'Farmer profile unavailable' }, { status: 403 })
    }
    if (requestedFarmerId && requestedFarmerId !== farmerId) {
      return NextResponse.json({ error: 'You may only view your own inventory' }, { status: 403 })
    }
  }

  let query = supabase
    .from('products')
    .select('id,farmer_id,name,category,variety,quantity,unit,price_per_unit,harvest_date,availability_date,is_available,quality_grade,description,image_url,min_order_quantity,created_at,updated_at')
  if (farmerId) query = query.eq('farmer_id', farmerId)
  if (productId) query = query.eq('id', productId)

  const { data, error } = await query
  if (error) {
    console.error('GET /api/inventory query failed:', { code: error.code, message: error.message })
    return NextResponse.json({ error: 'Failed to fetch inventory' }, { status: 500 })
  }

  const products = data ?? []
  let assessmentMap: Map<string, Record<string, unknown>>
  try {
    assessmentMap = await getProductAssessmentMap(products.map((product) => product.id))
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Failed to load product assessments' }, { status: 500 })
  }
  const supplierById = new Map<string, { name: string | null; rating: number | null; location_lat: number | null; location_lng: number | null }>()
  if (products.length > 0 && identity?.role === 'buyer' && identity.isVerified) {
    const farmerIds = Array.from(new Set(products.map((product) => product.farmer_id)))
    const { data: farmers, error: farmerError } = await supabase
      .from('farmers')
      .select('id,name,location_lat,location_lng,rating')
      .in('id', farmerIds)
    if (farmerError) {
      console.error('GET /api/inventory supplier query failed:', { code: farmerError.code, message: farmerError.message })
      return NextResponse.json({ error: 'Failed to load supplier details' }, { status: 500 })
    }
    for (const farmer of farmers ?? []) {
      supplierById.set(farmer.id, {
        name: farmer.name,
        rating: farmer.rating,
        location_lat: farmer.location_lat,
        location_lng: farmer.location_lng,
      })
    }
  }

  return NextResponse.json(products.map((product) => ({
    ...product,
    supplier: supplierById.get(product.farmer_id) ?? null,
    quality_assessment: assessmentMap.get(product.id) ?? null,
  })))
}

export async function POST(request: NextRequest) {
  const identity = await getAuthenticatedIdentity()
  if (!identity) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!canManageFarmerInventory(identity)) {
    return NextResponse.json({ error: 'Verified farmer access is required to manage inventory' }, { status: 403 })
  }

  const supabase = await createClient()
  let farmerId: string
  try {
    farmerId = await getFarmerProfileId(supabase)
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Farmer profile unavailable' }, { status: 403 })
  }

  let body: unknown
  let file: File | null = null
  let assessmentProof: string | null = null
  if (request.headers.get('content-type')?.includes('multipart/form-data')) {
    const bounded = await readBoundedFormData(request, MAX_IMAGE_BYTES)
    if (!bounded.formData) {
      return NextResponse.json({ error: bounded.error }, { status: bounded.status })
    }
    const form = bounded.formData
    try {
      body = JSON.parse(String(form.get('product') ?? ''))
    } catch {
      return NextResponse.json({ error: 'Invalid product form data' }, { status: 400 })
    }
    const uploaded = form.get('file')
    if (uploaded instanceof File && uploaded.size === 0) {
      return NextResponse.json({ error: 'The uploaded image is empty' }, { status: 400 })
    }
    if (uploaded instanceof File) file = uploaded
    const proof = form.get('assessment_proof')
    if (typeof proof === 'string' && proof) assessmentProof = proof
  } else {
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid product request body' }, { status: 400 })
    }
  }

  const parsed = productInputSchema.safeParse(getProductPayload(body))
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid product details' }, { status: 400 })
  }
  const input = parsed.data

  let imageBytes: Uint8Array | null = null
  let extension: ProductImageExtension | null = null
  if (file) {
    if (file.size > MAX_IMAGE_BYTES) {
      return NextResponse.json({ error: 'Image upload exceeds the 10 MB limit' }, { status: 413 })
    }
    imageBytes = new Uint8Array(await file.arrayBuffer())
    extension = getUploadedImageExtension(file.type, imageBytes)
    if (!extension) {
      return NextResponse.json({ error: 'Choose a valid JPEG, PNG, or WebP image.' }, { status: 415 })
    }
  }

  let verifiedAssessment: ReturnType<typeof verifyAssessmentProof> | null = null
  if (assessmentProof) {
    if (!imageBytes) {
      return NextResponse.json({ error: 'The assessed image must be uploaded with the listing.' }, { status: 400 })
    }
    try {
      verifiedAssessment = verifyAssessmentProof(assessmentProof, identity.userId, imageBytes)
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : 'Assessment verification failed' }, { status: 400 })
    }
  }

  if (input.action === 'update_availability') {
    if (!input.product_id || typeof input.is_available !== 'boolean') {
      return NextResponse.json({ error: 'product_id and is_available are required' }, { status: 400 })
    }
    const { data: owned, error: ownershipError } = await supabaseAdmin
      .from('products')
      .select('id,quantity,availability_manually_disabled')
      .eq('id', input.product_id)
      .eq('farmer_id', farmerId)
      .maybeSingle()
    if (ownershipError) return NextResponse.json({ error: 'Unable to verify product ownership' }, { status: 500 })
    if (!owned) return NextResponse.json({ error: 'Product not found or not owned by this farmer' }, { status: 404 })

    const { data, error } = await supabaseAdmin
      .from('products')
      .update({
        is_available: input.is_available && Number(owned.quantity) > 0,
        availability_manually_disabled: !input.is_available,
      })
      .eq('id', input.product_id)
      .eq('farmer_id', farmerId)
      .select()
      .single()
    if (error) return NextResponse.json({ error: 'Failed to update product availability' }, { status: 500 })
    return NextResponse.json({ success: true, item: data })
  }

  if (input.action === 'delete') {
    if (!input.product_id) return NextResponse.json({ error: 'product_id is required' }, { status: 400 })
    const { data: owned, error: ownershipError } = await supabaseAdmin
      .from('products')
      .select('id,image_url')
      .eq('id', input.product_id)
      .eq('farmer_id', farmerId)
      .maybeSingle()
    if (ownershipError) return NextResponse.json({ error: 'Unable to verify product ownership' }, { status: 500 })
    if (!owned) return NextResponse.json({ error: 'Product not found or not owned by this farmer' }, { status: 404 })
    const { count, error: allocationError } = await supabaseAdmin
      .from('order_items')
      .select('id', { count: 'exact', head: true })
      .eq('product_id', input.product_id)
    if (allocationError) return NextResponse.json({ error: 'Unable to check order history' }, { status: 500 })
    if ((count ?? 0) > 0) {
      return NextResponse.json({ error: 'This product has order history and cannot be deleted. Hold the listing instead.' }, { status: 409 })
    }
    const { error } = await supabaseAdmin
      .from('products')
      .delete()
      .eq('id', input.product_id)
      .eq('farmer_id', farmerId)
    if (error?.code === '23503') {
      return NextResponse.json({ error: 'This product has order history and cannot be deleted. Hold the listing instead.' }, { status: 409 })
    }
    if (error) return NextResponse.json({ error: 'Failed to delete product' }, { status: 500 })
    if (owned.image_url) {
      const path = getProductImageStoragePath(owned.image_url)
      if (path) {
        const { error: storageError } = await supabase.storage.from('agribridge-products').remove([path])
        if (storageError) console.error('Unable to remove deleted product image:', { message: storageError.message })
      }
    }
    return NextResponse.json({ success: true, product_id: input.product_id })
  }

  if (input.action !== 'add' && input.action !== 'update') {
    return NextResponse.json({ error: 'Unsupported inventory action' }, { status: 400 })
  }

  let name: string
  try {
    name = productNameFromInput(input)
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Crop name is invalid' }, { status: 400 })
  }

  const quantity = Number(input.available_quantity ?? input.quantity)
  const price = Number(input.price_per_unit)
  const minOrder = Number(input.min_order_quantity ?? 1)
  if (input.action === 'add' && !isValidProductQuantity(quantity, false)) {
    return NextResponse.json({ error: 'Quantity must be positive and no more than two decimal places' }, { status: 400 })
  }
  if (input.action === 'add' && (!Number.isFinite(price) || price <= 0)) {
    return NextResponse.json({ error: 'Price must be positive' }, { status: 400 })
  }
  if (input.action === 'add' && (!Number.isFinite(minOrder) || minOrder <= 0)) {
    return NextResponse.json({ error: 'Minimum order quantity must be positive' }, { status: 400 })
  }

  const itemId = input.product_id ?? randomUUID()
  let existingImageUrl: string | null = null
  let existingManuallyDisabled = false
  if (input.action === 'update') {
    if (!input.product_id) return NextResponse.json({ error: 'product_id is required' }, { status: 400 })
    const { data: owned, error } = await supabaseAdmin
      .from('products')
      .select('id,image_url,quantity,availability_manually_disabled')
      .eq('id', input.product_id)
      .eq('farmer_id', farmerId)
      .maybeSingle()
    if (error) return NextResponse.json({ error: 'Unable to verify product ownership' }, { status: 500 })
    if (!owned) return NextResponse.json({ error: 'Product not found or not owned by this farmer' }, { status: 404 })
    existingImageUrl = owned.image_url
    existingManuallyDisabled = owned.availability_manually_disabled
  }

  let imageUrl = existingImageUrl
  let imagePath: string | null = null
  if (file && imageBytes && extension) {
    imagePath = `${farmerId}/${itemId}/${randomUUID()}.${extension}`
    const { error } = await supabase.storage.from('agribridge-products').upload(imagePath, imageBytes, {
      contentType: file.type,
      upsert: true,
    })
    if (error) {
      console.error('Product image upload failed:', { message: error.message })
      return NextResponse.json({ error: 'Unable to save product image. Check storage setup and retry.' }, { status: 500 })
    }
    imageUrl = supabase.storage.from('agribridge-products').getPublicUrl(imagePath).data.publicUrl
  }

  if (input.action === 'update' && file) {
    const { error: assessmentDeleteError } = await supabaseAdmin
      .from('product_quality_assessments')
      .delete()
      .eq('product_id', itemId)
      .eq('farmer_id', farmerId)
    if (assessmentDeleteError) {
      if (imagePath) await supabase.storage.from('agribridge-products').remove([imagePath])
      return NextResponse.json({ error: 'Unable to replace the existing assessment safely' }, { status: 500 })
    }
  }

  if (input.action === 'add') {
    const { data, error } = await supabaseAdmin
      .from('products')
      .insert({
        id: itemId,
        farmer_id: farmerId,
        name,
        category: input.category?.trim() || null,
        variety: input.product_variety?.trim() || input.variety?.trim() || null,
        quantity,
        unit: input.unit ?? 'kg',
        price_per_unit: price,
        harvest_date: input.harvest_date ?? null,
        availability_date: input.availability_date || new Date().toISOString().slice(0, 10),
        is_available: quantity > 0,
        quality_grade: input.quality_grade ?? null,
        description: input.description ?? null,
        min_order_quantity: minOrder,
        availability_manually_disabled: false,
        image_url: imageUrl,
      })
      .select()
      .single()
    if (error) {
      if (imagePath) await supabase.storage.from('agribridge-products').remove([imagePath])
      console.error('Product insert failed:', { code: error.code, message: error.message })
      return NextResponse.json({ error: 'Failed to create product listing' }, { status: 400 })
    }

    if (verifiedAssessment && imageBytes) {
      const { error: assessmentError } = await supabaseAdmin
        .from('product_quality_assessments')
        .insert(assessmentRow(itemId, farmerId, verifiedAssessment.imageSha256, verifiedAssessment.assessedAt, verifiedAssessment.result))
      if (assessmentError) {
        await supabaseAdmin.from('products').delete().eq('id', itemId).eq('farmer_id', farmerId)
        if (imagePath) await supabase.storage.from('agribridge-products').remove([imagePath])
        console.error('Product assessment save failed:', { code: assessmentError.code, message: assessmentError.message })
        return NextResponse.json({ error: 'Unable to save the verified assessment; the product was not listed.' }, { status: 500 })
      }
    }
    const qualityAssessment = verifiedAssessment
      ? {
          detected_count: verifiedAssessment.result.total_detected_objects,
          fresh_count: verifiedAssessment.result.fresh_count,
          defective_count: verifiedAssessment.result.defective_count,
          visible_freshness_percentage: verifiedAssessment.result.visible_freshness_percentage,
          detections: verifiedAssessment.result.detections,
          model_version: verifiedAssessment.result.model_version,
          assessed_at: verifiedAssessment.assessedAt,
        }
      : null
    return NextResponse.json({ success: true, item: { ...data, quality_assessment: qualityAssessment } })
  }

  const updates: Record<string, unknown> = {}
  updates.name = name
  if (input.category !== undefined) updates.category = input.category.trim() || null
  if (input.product_variety !== undefined || input.variety !== undefined) updates.variety = input.product_variety?.trim() || input.variety?.trim() || null
  if (input.unit !== undefined) updates.unit = input.unit
  if (input.quality_grade !== undefined) updates.quality_grade = input.quality_grade
  if (input.harvest_date !== undefined) updates.harvest_date = input.harvest_date
  if (input.availability_date !== undefined) updates.availability_date = input.availability_date
  if (input.description !== undefined) updates.description = input.description
  if (imageUrl !== existingImageUrl) updates.image_url = imageUrl
  if (input.available_quantity !== undefined || input.quantity !== undefined) {
    if (!isValidProductQuantity(quantity, true)) {
      return NextResponse.json({ error: 'Quantity must be non-negative and no more than two decimal places' }, { status: 400 })
    }
    updates.quantity = quantity
    updates.is_available = quantity > 0 && !existingManuallyDisabled
  }
  if (input.price_per_unit !== undefined) {
    if (!Number.isFinite(price) || price <= 0) return NextResponse.json({ error: 'Price must be positive' }, { status: 400 })
    updates.price_per_unit = price
  }

  const { data, error } = await supabaseAdmin
    .from('products')
    .update(updates)
    .eq('id', itemId)
    .eq('farmer_id', farmerId)
    .select()
    .single()
  if (error) {
    console.error('Product update failed:', { code: error.code, message: error.message })
    return NextResponse.json({ error: 'Failed to update product' }, { status: 500 })
  }

  if (verifiedAssessment && imageBytes) {
    const { error: assessmentError } = await supabaseAdmin
      .from('product_quality_assessments')
      .insert(assessmentRow(itemId, farmerId, verifiedAssessment.imageSha256, verifiedAssessment.assessedAt, verifiedAssessment.result))
    if (assessmentError) return NextResponse.json({ error: 'Unable to save verified assessment' }, { status: 500 })
  }

  const previousImagePath = getProductImageStoragePath(existingImageUrl)
  if (previousImagePath && imagePath && previousImagePath !== imagePath) {
    const { error: storageError } = await supabase.storage.from('agribridge-products').remove([previousImagePath])
    if (storageError) console.error('Unable to remove replaced product image:', { message: storageError.message })
  }

  return NextResponse.json({ success: true, item: data })
}
