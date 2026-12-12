import type { SupabaseClient } from '@supabase/supabase-js'
import { getSupabaseAdmin } from '@/lib/supabase/admin'
import { normalizeVerificationHistory } from './verification-history'
import { findStaleApprovedVerificationLocation } from './verification-location'
import {
  calculateOrderRoute,
  addRoadRouteEstimate,
  insertVerificationStop,
  insertVerificationStops,
  parseRouteCoordinates,
  routeInsertionStops,
  selectVerificationPoint,
  type RouteDelivery,
  type RouteCoordinates,
  type RouteStop,
  type RouteVerificationPoint,
  type RouteSupplier,
} from './route'

export class RoutePreparationError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'RoutePreparationError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numericValue(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function isMatrix(value: unknown): value is unknown[][] {
  return Array.isArray(value) && value.every(Array.isArray)
}

async function selectRoadInsertionPoint(
  stops: RouteStop[],
  points: Array<{
    id: string
    name: string
    address: string
    location_lat: number | string | null
    location_lng: number | string | null
  }>,
): Promise<RouteVerificationPoint | null> {
  const validPoints = points.flatMap((point) => {
    const location = parseRouteCoordinates({ lat: point.location_lat, lng: point.location_lng })
    return location ? [{ ...point, location }] : []
  })
  if (stops.length < 2 || validPoints.length === 0) return null

  const allLocations: RouteCoordinates[] = [
    ...stops.map((stop) => stop.location),
    ...validPoints.map((point) => point.location),
  ]
  const coordinateString = allLocations.map(({ lng, lat }) => `${lng},${lat}`).join(';')
  const routingBaseUrl = (process.env.OSRM_ROUTING_URL || 'https://router.project-osrm.org').replace(/\/+$/, '')
  const url = `${routingBaseUrl}/table/v1/driving/${coordinateString}?annotations=distance,duration`

  try {
    const response = await fetch(url, {
      cache: 'force-cache',
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) throw new Error(`OSRM table returned HTTP ${response.status}`)
    const payload: unknown = await response.json()
    if (!isRecord(payload) || payload.code !== 'Ok') {
      throw new Error('OSRM table returned an invalid response')
    }
    const distanceMatrix = payload.distances
    const durationMatrix = payload.durations
    if (!isMatrix(distanceMatrix) || !isMatrix(durationMatrix)) {
      throw new Error('OSRM table returned an invalid response')
    }

    let selected: RouteVerificationPoint | null = null
    let lowestCost = Number.POSITIVE_INFINITY
    validPoints.forEach((point, pointIndex) => {
      const matrixIndex = stops.length + pointIndex
      for (let stopIndex = 0; stopIndex < stops.length - 1; stopIndex += 1) {
        const distanceFrom = distanceMatrix[stopIndex]
        const distanceTo = distanceMatrix[matrixIndex]
        const durationFrom = durationMatrix[stopIndex]
        const durationTo = durationMatrix[matrixIndex]
        if (!Array.isArray(distanceFrom) || !Array.isArray(distanceTo)
          || !Array.isArray(durationFrom) || !Array.isArray(durationTo)) continue
        const fromDistance = distanceFrom[matrixIndex]
        const toDistance = distanceTo[stopIndex + 1]
        const directDistance = distanceFrom[stopIndex + 1]
        const fromDuration = durationFrom[matrixIndex]
        const toDuration = durationTo[stopIndex + 1]
        const directDuration = durationFrom[stopIndex + 1]
        if (typeof fromDistance !== 'number' || !Number.isFinite(fromDistance)
          || typeof toDistance !== 'number' || !Number.isFinite(toDistance)
          || typeof directDistance !== 'number' || !Number.isFinite(directDistance)
          || typeof fromDuration !== 'number' || !Number.isFinite(fromDuration)
          || typeof toDuration !== 'number' || !Number.isFinite(toDuration)
          || typeof directDuration !== 'number' || !Number.isFinite(directDuration)) continue

        const addedDistanceKm = Math.max(0, (fromDistance + toDistance - directDistance) / 1000)
        const addedDurationMinutes = Math.max(0, Math.ceil((fromDuration + toDuration - directDuration) / 60))
        const combinedCost = addedDistanceKm + addedDurationMinutes * (40 / 60)
        if (combinedCost >= lowestCost) continue
        lowestCost = combinedCost
        selected = {
          id: point.id,
          name: point.name,
          address: point.address,
          location: point.location,
          additional_distance_km: Math.round(addedDistanceKm * 100) / 100,
          additional_duration_minutes: addedDurationMinutes,
          insertion_after_sequence: stops[stopIndex].sequence,
          selection_methodology: 'OSRM road-network insertion cost using additional distance and estimated duration.',
        }
      }
    })
    if (!selected) throw new Error('OSRM did not provide routable distances for verification points')
    return selected
  } catch (error) {
    console.warn('OSRM point-selection matrix unavailable; using labelled Haversine insertion fallback:', error)
    return selectVerificationPoint(stops, validPoints)
  }
}

export async function prepareOrderRoute(
  supabase: SupabaseClient,
  orderId: string,
  vehicleCapacityKg: number | null,
  verifierUserId?: string,
) {
  const { data, error } = await supabase.rpc('get_marketplace_order_route_context', {
    p_order_id: orderId,
  })
  if (error) {
    const message = error.message || ''
    if (message.includes('UNAUTHENTICATED')) throw new RoutePreparationError('Please sign in to view this route.', 401)
    if (message.includes('ROUTE_ACCESS_FORBIDDEN')) {
      throw new RoutePreparationError('Only the order buyer or an administrator can view this route.', 403)
    }
    if (message.includes('ORDER_NOT_FOUND')) {
      throw new RoutePreparationError('The order was not found or is not accessible.', 404)
    }
    console.error('Order route context lookup failed:', { code: error.code, message })
    throw new RoutePreparationError('Unable to load route information right now.', 500)
  }

  if (!isRecord(data) || typeof data.order_id !== 'string'
    || typeof data.order_reference !== 'string'
    || typeof data.status !== 'string'
    || !Array.isArray(data.suppliers)) {
    throw new RoutePreparationError('The order route information is incomplete.', 500)
  }
  if (!['pending', 'confirmed', 'processing', 'ready_for_pickup'].includes(data.status)) {
    throw new RoutePreparationError('This order is not eligible for route planning. Completed orders use their saved dispatch route.', 409)
  }
  if (vehicleCapacityKg !== null
    && (!Number.isFinite(vehicleCapacityKg) || vehicleCapacityKg <= 0 || vehicleCapacityKg > 100000)) {
    throw new RoutePreparationError('Vehicle capacity must be between 1 and 100000 kg.', 400)
  }

  if (!isRecord(data.delivery)) {
    throw new RoutePreparationError('Buyer delivery location is required. Save valid coordinates in the buyer profile.', 409)
  }
  const deliveryCoordinates = parseRouteCoordinates({ lat: data.delivery.lat, lng: data.delivery.lng })
  if (!deliveryCoordinates) {
    throw new RoutePreparationError('Buyer delivery coordinates are missing or invalid. Save valid coordinates in the buyer profile.', 409)
  }
  const delivery: RouteDelivery = {
    buyer_id: typeof data.delivery.buyer_id === 'string' ? data.delivery.buyer_id : '',
    buyer_name: typeof data.delivery.buyer_name === 'string' ? data.delivery.buyer_name : 'Buyer',
    address: optionalText(data.delivery.address),
    ...deliveryCoordinates,
  }

  const suppliers: RouteSupplier[] = []
  for (const value of data.suppliers) {
    if (!isRecord(value)) throw new RoutePreparationError('Supplier route information is invalid.', 500)
    const coordinates = parseRouteCoordinates({ lat: value.lat, lng: value.lng })
    if (!coordinates) {
      const farmerName = optionalText(value.farmer_name) || 'A supplier'
      throw new RoutePreparationError(
        `${farmerName} has no valid pickup coordinates. Ask the farmer to save a pickup location before routing.`,
        409,
      )
    }
    if (typeof value.farmer_id !== 'string' || !Array.isArray(value.allocations)) {
      throw new RoutePreparationError('Supplier allocation information is invalid.', 500)
    }
    const allocations = value.allocations.map((item) => {
      if (!isRecord(item)) return null
      const quantity = numericValue(item.quantity)
      if (typeof item.product_name !== 'string' || typeof item.unit !== 'string' || quantity === null) return null
      return {
        product_name: item.product_name,
        variety: optionalText(item.variety),
        quantity,
        unit: item.unit,
      }
    })
    if (allocations.some((item) => item === null)) {
      throw new RoutePreparationError('Supplier quantity information is invalid.', 500)
    }
    suppliers.push({
      farmer_id: value.farmer_id,
      farmer_name: typeof value.farmer_name === 'string' ? value.farmer_name : 'Supplier',
      address: optionalText(value.address),
      ...coordinates,
      allocations: allocations.filter((item): item is NonNullable<typeof item> => item !== null),
    })
  }

  try {
    let route = calculateOrderRoute({
      order_id: data.order_id,
      order_reference: data.order_reference,
      suppliers,
      delivery,
      vehicle_capacity_kg: vehicleCapacityKg,
    })
    if (data.status === 'ready_for_pickup') {
      const { data: assignmentContext, error: assignmentError } = await supabase.rpc(
        'get_marketplace_supplier_verification_points',
        { p_order_id: data.order_id },
      )
      if (assignmentError) {
        const message = assignmentError.message || ''
        if (message.includes('UNAUTHENTICATED')) {
          throw new RoutePreparationError('Please sign in to view this order’s verification point assignments.', 401)
        }
        if (message.includes('FACE_AUTH_REQUIRED')) {
          throw new RoutePreparationError('Administrator facial authorization is required to view verification assignments.', 403)
        }
        if (message.includes('VERIFICATION_CONTEXT_FORBIDDEN')) {
          throw new RoutePreparationError('Only the order buyer or an authorized administrator can view verification assignments.', 403)
        }
        console.error('Supplier verification assignment lookup failed:', { code: assignmentError.code || 'unknown' })
        if (['PGRST202', 'PGRST205', '42P01', '42883'].includes(assignmentError.code || '')) {
          throw new RoutePreparationError(
            'Verification point assignments are unavailable because migration 031 is not deployed.',
            503,
          )
        }
        throw new RoutePreparationError('Unable to load this order’s verification point assignments.', 503)
      }

      const assignments = isRecord(assignmentContext) && Array.isArray(assignmentContext.supplier_assignments)
        ? assignmentContext.supplier_assignments
        : []
      const assignedPoints: RouteVerificationPoint[] = []
      for (const assignment of assignments) {
        if (!isRecord(assignment) || typeof assignment.farmer_id !== 'string'
          || typeof assignment.id !== 'string' || typeof assignment.name !== 'string'
          || typeof assignment.address !== 'string' || assignment.is_active !== true) {
          throw new RoutePreparationError(
            'An assigned verification point is inactive or its saved location is unavailable. Reassign it before routing.',
            409,
          )
        }
        if (vehicleCapacityKg !== null
          && assignment.authorized_verifier_id !== verifierUserId) {
          throw new RoutePreparationError(
            'The assigned verification point must be dispatched by its authorized verifier.',
            403,
          )
        }
        const location = parseRouteCoordinates({ lat: assignment.lat, lng: assignment.lng })
        const pickup = route.stops.find((stop) =>
          stop.type === 'pickup' && stop.farmer_id === assignment.farmer_id,
        )
        if (!location || !pickup) {
          throw new RoutePreparationError('An assigned verification point does not match a supplier allocation.', 409)
        }
        assignedPoints.push({
          id: assignment.id,
          name: assignment.name,
          address: assignment.address,
          location,
          farmer_id: assignment.farmer_id,
          additional_distance_km: 0,
          additional_duration_minutes: 0,
          insertion_after_sequence: pickup.sequence,
          selection_methodology: 'Assigned to this supplier allocation by an authorized administrator.',
        })
      }

      let routeLocations: RouteCoordinates[]
      if (assignedPoints.length > 0) {
        route = insertVerificationStops(route, assignedPoints)
        routeLocations = routeInsertionStops(route).map(({ location }) => location)
      } else if (vehicleCapacityKg !== null) {
        if (!verifierUserId) {
          throw new RoutePreparationError('An authenticated administrator is required to select a verification point.', 403)
        }
        const { data: points, error: pointsError } = await supabase
          .from('verification_points')
          .select('id,name,address,location_lat,location_lng')
          .eq('is_active', true)
          .eq('authorized_verifier_id', verifierUserId)
        if (pointsError) {
          console.error('Verification point lookup failed:', { code: pointsError.code, message: pointsError.message })
          throw new RoutePreparationError(
            'Verification point information is unavailable. Apply the physical verification migration before final route planning.',
            503,
          )
        }
        const insertionStops = routeInsertionStops(route)
        const selected = await selectRoadInsertionPoint(insertionStops, points || [])
        route = { ...route, verification_point: selected }
        if (selected) route = insertVerificationStop(route, selected)
        routeLocations = insertionStops.map(({ location }) => location)
        const selectedStopIndex = selected
          ? insertionStops.findIndex((stop) => stop.sequence === selected.insertion_after_sequence)
          : -1
        if (selected && selectedStopIndex >= 0) {
          routeLocations.splice(selectedStopIndex + 1, 0, selected.location)
        }
      } else {
        routeLocations = routeInsertionStops(route).map(({ location }) => location)
      }

      if (vehicleCapacityKg === null) {
        return {
          status: data.status,
          route: await addRoadRouteEstimate(route, routeLocations),
        }
      }
      if (!verifierUserId) {
        throw new RoutePreparationError('An authenticated administrator is required to retrieve verification history.', 403)
      }
      const { data: verificationSnapshot, error: verificationError } = await getSupabaseAdmin()
        .from('consignment_verifications')
        .select(
          'id,order_item_id,farmer_id,verifier_user_id,verification_point_id,location_type,location_name,location_address,location_lat,location_lng,device_lat,device_lng,verified_at,decision,declared_product_name,observed_product_name,identity_matches,declared_quantity,measured_quantity,quantity_unit,manual_quality_notes,remarks,original_quality_assessment,new_quality_assessment,evidence_sha256,blockchain_event',
        )
        .eq('order_id', data.order_id)
        .order('verified_at', { ascending: true })
      const history = normalizeVerificationHistory(verificationSnapshot, verificationError)
      if (history.status === 'failed') {
        console.error('Verification history lookup failed:', {
          order_id: data.order_id,
          code: history.code,
          message: history.message,
          query: 'consignment_verifications.select(order_id)',
        })
        throw new RoutePreparationError(
          'Unable to retrieve physical verification history. Retry before dispatch; physical verification remains mandatory.',
          503,
        )
      }
      const latestVerificationByAllocation = new Map<string, Record<string, unknown>>()
      for (const verification of history.rows) {
        if (!isRecord(verification) || typeof verification.order_item_id !== 'string') continue
        const existing = latestVerificationByAllocation.get(verification.order_item_id)
        if (!existing
          || String(verification.verified_at || '') > String(existing.verified_at || '')
          || (String(verification.verified_at || '') === String(existing.verified_at || '')
            && String(verification.id || '') > String(existing.id || ''))) {
          latestVerificationByAllocation.set(verification.order_item_id, verification)
        }
      }
      const latestVerifications = [...latestVerificationByAllocation.values()]
      const registeredPointIds = [...new Set(latestVerifications
        .filter((verification) => verification.decision === 'approved'
          && verification.location_type === 'registered_point'
          && typeof verification.verification_point_id === 'string')
        .map((verification) => verification.verification_point_id as string))]
      let currentVerificationPoints: Array<{
        id: string
        location_lat: number | string | null
        location_lng: number | string | null
      }> = []
      if (registeredPointIds.length > 0) {
        const { data: currentPoints, error: currentPointsError } = await getSupabaseAdmin()
          .from('verification_points')
          .select('id,location_lat,location_lng')
          .in('id', registeredPointIds)
        if (currentPointsError) {
          console.error('Verification location lookup failed:', {
            order_id: data.order_id,
            code: currentPointsError.code,
            message: currentPointsError.message,
          })
          throw new RoutePreparationError(
            'Unable to validate physical verification locations. Retry before dispatch.',
            503,
          )
        }
        currentVerificationPoints = currentPoints || []
      }
      const staleVerificationLocation = findStaleApprovedVerificationLocation(
        latestVerifications,
        suppliers,
        currentVerificationPoints,
      )
      if (staleVerificationLocation) {
        const locationName = staleVerificationLocation === 'farmer_pickup'
          ? 'farmer pickup location'
          : staleVerificationLocation === 'registered_point'
            ? 'registered verification point'
            : 'verification location'
        throw new RoutePreparationError(
          `An approved physical verification is tied to a changed or unavailable ${locationName}. Reverify the affected allocation before dispatch.`,
          409,
        )
      }
      route.verification_snapshot = [...latestVerificationByAllocation.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([, verification]) => verification)
      return {
        status: data.status,
        route: await addRoadRouteEstimate(route, routeLocations),
      }
    }
    return {
      status: data.status,
      route: await addRoadRouteEstimate(route),
    }
  } catch (error) {
    if (error instanceof RoutePreparationError) throw error
    throw new RoutePreparationError(
      error instanceof Error ? error.message : 'Unable to calculate this route.',
      422,
    )
  }
}
