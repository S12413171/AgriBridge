BEGIN;

ALTER TABLE public.order_quality_evidence_snapshots
  ADD COLUMN product_name_snapshot TEXT,
  ADD COLUMN product_name_snapshot_source TEXT;

ALTER TABLE public.order_quality_evidence_snapshots
  ADD CONSTRAINT order_quality_product_name_snapshot_valid
  CHECK (
    (product_name_snapshot IS NULL AND product_name_snapshot_source IS NULL)
    OR (
      NULLIF(BTRIM(product_name_snapshot), '') IS NOT NULL
      AND product_name_snapshot_source IN ('order_time', 'legacy_catalog_backfill')
    )
  );

UPDATE public.order_quality_evidence_snapshots AS snapshot
SET product_name_snapshot = product.name,
    product_name_snapshot_source = 'legacy_catalog_backfill'
FROM public.products AS product
WHERE snapshot.product_id = product.id
  AND snapshot.product_name_snapshot IS NULL;

CREATE OR REPLACE FUNCTION public.prevent_order_product_snapshot_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF OLD.product_name_snapshot IS DISTINCT FROM NEW.product_name_snapshot
     OR OLD.product_name_snapshot_source IS DISTINCT FROM NEW.product_name_snapshot_source THEN
    RAISE EXCEPTION 'ORDERED_PRODUCT_SNAPSHOT_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER order_quality_product_name_snapshots_are_immutable
BEFORE UPDATE OF product_name_snapshot, product_name_snapshot_source
ON public.order_quality_evidence_snapshots
FOR EACH ROW
EXECUTE FUNCTION public.prevent_order_product_snapshot_mutation();

CREATE OR REPLACE FUNCTION public.capture_order_quality_evidence_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_assessment JSONB;
  v_product_name TEXT;
  v_image_url TEXT;
  v_image_sha256 TEXT;
BEGIN
  SELECT p.name, p.image_url, p.image_sha256, CASE
    WHEN qa.product_id IS NULL THEN NULL
    ELSE JSONB_BUILD_OBJECT(
      'product_id', qa.product_id,
      'image_sha256', qa.image_sha256,
      'detected_count', qa.detected_count,
      'fresh_count', qa.fresh_count,
      'defective_count', qa.defective_count,
      'visible_freshness_percentage', qa.visible_freshness_percentage,
      'detections', qa.detections,
      'model_version', qa.model_version,
      'assessed_at', qa.assessed_at
    )
  END
  INTO v_product_name, v_image_url, v_image_sha256, v_assessment
  FROM public.products AS p
  LEFT JOIN public.product_quality_assessments AS qa ON qa.product_id = p.id
  WHERE p.id = NEW.product_id;

  INSERT INTO public.order_quality_evidence_snapshots (
    order_id, order_item_id, product_id, original_quality_assessment,
    evidence_status, snapshot_source, captured_at,
    original_image_url, original_image_sha256,
    product_name_snapshot, product_name_snapshot_source
  )
  VALUES (
    NEW.order_id, NEW.id, NEW.product_id, v_assessment,
    CASE WHEN v_assessment IS NULL THEN 'unavailable' ELSE 'available' END,
    'order_time', NOW(), v_image_url,
    COALESCE(v_image_sha256, v_assessment->>'image_sha256'),
    v_product_name, 'order_time'
  )
  ON CONFLICT (order_item_id) DO NOTHING;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_marketplace_consignment_verification_context(
  p_order_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_role TEXT;
  v_buyer_id UUID;
  v_context JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  SELECT role INTO v_role FROM public.users WHERE id = v_user_id;
  IF v_role IS NULL OR v_role NOT IN ('buyer', 'admin') THEN
    RAISE EXCEPTION 'VERIFICATION_CONTEXT_FORBIDDEN';
  END IF;
  IF v_role = 'buyer' THEN
    v_buyer_id := public.current_buyer_profile_id();
    IF v_buyer_id IS NULL THEN
      RAISE EXCEPTION 'VERIFICATION_CONTEXT_FORBIDDEN';
    END IF;
  END IF;

  SELECT JSONB_BUILD_OBJECT(
    'order_id', o.id,
    'order_reference', o.order_reference,
    'status', o.status,
    'items', COALESCE((
      SELECT JSONB_AGG(JSONB_BUILD_OBJECT(
        'order_item_id', oi.id,
        'farmer_id', f.id,
        'farmer_name', f.name,
        'farmer_address', f.address,
        'farmer_lat', f.location_lat,
        'farmer_lng', f.location_lng,
        'product_id', p.id,
        'product_name', COALESCE(evidence.product_name_snapshot, p.name),
        'product_name_snapshot_source', COALESCE(evidence.product_name_snapshot_source, 'missing'),
        'variety', p.variety,
        'unit', oi.unit,
        'declared_quantity', oi.quantity,
        'product_image_url', evidence.original_image_url,
        'original_image_sha256', evidence.original_image_sha256,
        'original_quality_assessment', CASE
          WHEN evidence.evidence_status = 'available'
            THEN evidence.original_quality_assessment
          ELSE JSONB_BUILD_OBJECT(
            'status', 'unavailable',
            'snapshot_source', evidence.snapshot_source,
            'captured_at', evidence.captured_at
          )
        END,
        'latest_verification', (
          SELECT JSONB_BUILD_OBJECT(
            'id', cv.id,
            'decision', cv.decision,
            'verified_at', cv.verified_at,
            'verifier_user_id', cv.verifier_user_id,
            'observed_product_name', cv.observed_product_name,
            'measured_quantity', cv.measured_quantity,
            'quantity_unit', cv.quantity_unit,
            'remarks', cv.remarks,
            'evidence_sha256', cv.evidence_sha256
          )
          FROM public.consignment_verifications AS cv
          WHERE cv.order_item_id = oi.id
          ORDER BY cv.verified_at DESC, cv.id DESC
          LIMIT 1
        ),
        'latest_resolution', (
          SELECT JSONB_BUILD_OBJECT(
            'resolution', cre.resolution,
            'notes', cre.notes,
            'created_at', cre.created_at
          )
          FROM public.consignment_resolution_events AS cre
          WHERE cre.order_item_id = oi.id
          ORDER BY cre.created_at DESC, cre.id DESC
          LIMIT 1
        )
      ) ORDER BY f.name, COALESCE(evidence.product_name_snapshot, p.name), oi.id)
      FROM public.order_items AS oi
      JOIN public.farmers AS f ON f.id = oi.farmer_id
      JOIN public.products AS p ON p.id = oi.product_id
      LEFT JOIN public.order_quality_evidence_snapshots AS evidence
        ON evidence.order_item_id = oi.id
       AND evidence.order_id = oi.order_id
      WHERE oi.order_id = o.id
    ), '[]'::JSONB),
    'verification_points', COALESCE((
      SELECT JSONB_AGG(JSONB_BUILD_OBJECT(
        'id', vp.id,
        'name', vp.name,
        'address', vp.address,
        'lat', vp.location_lat,
        'lng', vp.location_lng,
        'authorized_verifier_id', vp.authorized_verifier_id
      ) ORDER BY vp.name, vp.id)
      FROM public.verification_points AS vp
      WHERE vp.is_active IS TRUE
        AND vp.authorized_verifier_id = v_user_id
    ), '[]'::JSONB)
  )
  INTO v_context
  FROM public.orders AS o
  WHERE o.id = p_order_id
    AND (v_role = 'admin' OR o.buyer_id = v_buyer_id);

  IF v_context IS NULL THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;
  RETURN v_context;
END;
$function$;

CREATE OR REPLACE FUNCTION public.normalize_consignment_commodity(p_commodity TEXT)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
STRICT
SET search_path = pg_catalog, public
AS $function$
  WITH normalized AS (
    SELECT REGEXP_REPLACE(LOWER(p_commodity), '[^a-z0-9]+', '', 'g') AS token
  )
  SELECT CASE token
    WHEN 'potato' THEN 'potato'
    WHEN 'potatoes' THEN 'potato'
    WHEN 'bittergourd' THEN 'bitter_gourd'
    WHEN 'karela' THEN 'bitter_gourd'
    WHEN 'brinjal' THEN 'brinjal'
    WHEN 'eggplant' THEN 'brinjal'
    WHEN 'aubergine' THEN 'brinjal'
    WHEN 'capsicum' THEN 'capsicum'
    WHEN 'bellpepper' THEN 'capsicum'
    WHEN 'sweetpepper' THEN 'capsicum'
    WHEN 'onion' THEN 'onion'
    WHEN 'onions' THEN 'onion'
    WHEN 'pointedgourd' THEN 'pointed_gourd'
    WHEN 'parwal' THEN 'pointed_gourd'
    WHEN 'tomato' THEN 'tomato'
    WHEN 'tomatoes' THEN 'tomato'
    ELSE token
  END
  FROM normalized;
$function$;

CREATE OR REPLACE FUNCTION public.record_marketplace_consignment_verification(
  p_verifier_user_id UUID,
  p_verification_id UUID,
  p_order_id UUID,
  p_order_item_id UUID,
  p_decision TEXT,
  p_observed_product_name TEXT,
  p_identity_matches BOOLEAN,
  p_measured_quantity NUMERIC,
  p_manual_quality_notes TEXT,
  p_remarks TEXT,
  p_verification_point_id UUID,
  p_location_type TEXT,
  p_device_lat NUMERIC,
  p_device_lng NUMERIC,
  p_new_quality_assessment JSONB,
  p_evidence_path TEXT,
  p_evidence_sha256 TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := p_verifier_user_id;
  v_role TEXT;
  v_order public.orders%ROWTYPE;
  v_item public.order_items%ROWTYPE;
  v_farmer public.farmers%ROWTYPE;
  v_point public.verification_points%ROWTYPE;
  v_original_assessment JSONB;
  v_location_name TEXT;
  v_location_address TEXT;
  v_location_lat NUMERIC;
  v_location_lng NUMERIC;
  v_device_distance_km NUMERIC;
  v_max_device_distance_km NUMERIC;
  v_verified_at TIMESTAMPTZ := NOW();
  v_declared_product_name TEXT;
  v_product_name_snapshot_source TEXT;
  v_allocation_status TEXT;
  v_identity_outcome TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  SELECT role INTO v_role FROM public.users WHERE id = v_user_id FOR SHARE;
  IF v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'VERIFICATION_ROLE_REQUIRED';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected')
     OR p_location_type NOT IN ('registered_point', 'farmer_pickup')
     OR p_measured_quantity IS NULL OR p_measured_quantity < 0
     OR NULLIF(BTRIM(p_observed_product_name), '') IS NULL
     OR NULLIF(BTRIM(p_manual_quality_notes), '') IS NULL
     OR NULLIF(BTRIM(p_remarks), '') IS NULL
     OR p_device_lat IS NULL OR p_device_lng IS NULL
     OR p_device_lat < -90 OR p_device_lat > 90
     OR p_device_lng < -180 OR p_device_lng > 180
     OR p_evidence_path IS NULL
     OR p_evidence_sha256 IS NULL
     OR p_evidence_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'VERIFICATION_INPUT_INVALID';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;
  IF v_order.status NOT IN ('ready_for_pickup', 'rejected')
     OR v_order.dispatch_confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFICATION_ORDER_NOT_READY';
  END IF;

  SELECT * INTO v_item
  FROM public.order_items
  WHERE id = p_order_item_id AND order_id = p_order_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VERIFICATION_ALLOCATION_NOT_FOUND';
  END IF;
  SELECT * INTO v_farmer FROM public.farmers WHERE id = v_item.farmer_id FOR SHARE;
  SELECT snapshot.product_name_snapshot, snapshot.product_name_snapshot_source
  INTO v_declared_product_name, v_product_name_snapshot_source
  FROM public.order_quality_evidence_snapshots AS snapshot
  WHERE snapshot.order_id = p_order_id
    AND snapshot.order_item_id = p_order_item_id
  FOR SHARE;
  IF NULLIF(BTRIM(v_declared_product_name), '') IS NULL
     OR v_product_name_snapshot_source IS NULL THEN
    RAISE EXCEPTION 'VERIFICATION_ORDERED_PRODUCT_SNAPSHOT_REQUIRED';
  END IF;

  IF p_location_type = 'registered_point' THEN
    SELECT * INTO v_point
    FROM public.verification_points
    WHERE id = p_verification_point_id
      AND is_active IS TRUE
      AND authorized_verifier_id = v_user_id
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'VERIFICATION_POINT_NOT_AUTHORIZED';
    END IF;
    v_location_name := v_point.name;
    v_location_address := v_point.address;
    v_location_lat := v_point.location_lat;
    v_location_lng := v_point.location_lng;
    v_max_device_distance_km := v_point.max_device_distance_km;
  ELSE
    IF p_verification_point_id IS NOT NULL THEN
      RAISE EXCEPTION 'VERIFICATION_POINT_INVALID';
    END IF;
    v_max_device_distance_km := 1.000;
    v_location_name := v_farmer.name || ' pickup location';
    v_location_address := v_farmer.address;
    v_location_lat := v_farmer.location_lat;
    v_location_lng := v_farmer.location_lng;
    IF v_location_lat IS NULL OR v_location_lng IS NULL THEN
      RAISE EXCEPTION 'VERIFICATION_PICKUP_COORDINATES_REQUIRED';
    END IF;
  END IF;

  v_device_distance_km := (
    6371 * 2 * ASIN(
      SQRT(
        POWER(SIN(RADIANS(p_device_lat - v_location_lat) / 2), 2)
        + COS(RADIANS(v_location_lat)) * COS(RADIANS(p_device_lat))
        * POWER(SIN(RADIANS(p_device_lng - v_location_lng) / 2), 2)
      )
    )
  );
  IF v_device_distance_km > v_max_device_distance_km THEN
    RAISE EXCEPTION 'VERIFICATION_DEVICE_LOCATION_TOO_FAR';
  END IF;

  IF p_new_quality_assessment IS NOT NULL THEN
    IF JSONB_TYPEOF(p_new_quality_assessment) <> 'object'
       OR NULLIF(p_new_quality_assessment->>'model_version', '') IS NULL
       OR p_new_quality_assessment->>'declared_vegetable' IS DISTINCT FROM v_declared_product_name
       OR p_new_quality_assessment->>'product_name_snapshot_source'
          IS DISTINCT FROM v_product_name_snapshot_source
       OR p_new_quality_assessment->>'image_sha256' IS DISTINCT FROM p_evidence_sha256
       OR p_new_quality_assessment->>'assessed_order_id' IS DISTINCT FROM p_order_id::TEXT
       OR p_new_quality_assessment->>'assessed_order_item_id' IS DISTINCT FROM p_order_item_id::TEXT
       OR p_new_quality_assessment->>'assessment_proof_verified' IS DISTINCT FROM 'true'
       OR NULLIF(p_new_quality_assessment->>'identity_outcome', '') IS NULL
       OR p_new_quality_assessment->>'identity_outcome' NOT IN (
         'matched', 'mismatched', 'uncertain', 'no_detection',
         'unsupported_commodity', 'conflicting_detections'
       ) THEN
      RAISE EXCEPTION 'VERIFICATION_MANUAL_INSPECTION_REQUIRED';
    END IF;
    v_identity_outcome := p_new_quality_assessment->>'identity_outcome';
  END IF;

  IF p_decision = 'approved' AND p_new_quality_assessment IS NULL THEN
    RAISE EXCEPTION 'VERIFICATION_AI_ASSESSMENT_REQUIRED';
  END IF;
  IF p_decision = 'approved' AND v_identity_outcome = 'mismatched' THEN
    RAISE EXCEPTION 'VERIFICATION_PRODUCT_IDENTITY_MISMATCH';
  END IF;
  IF p_decision = 'approved' AND (
       p_identity_matches IS DISTINCT FROM TRUE
       OR public.normalize_consignment_commodity(p_observed_product_name)
          IS DISTINCT FROM public.normalize_consignment_commodity(v_declared_product_name)
       OR p_measured_quantity IS DISTINCT FROM v_item.quantity
     ) THEN
    RAISE EXCEPTION 'VERIFICATION_DISCREPANCY_REQUIRES_REJECTION';
  END IF;
  IF p_decision = 'approved'
     AND (v_identity_outcome <> 'matched' OR v_product_name_snapshot_source <> 'order_time')
     AND p_new_quality_assessment->>'manual_identity_confirmation' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'VERIFICATION_PRODUCT_IDENTITY_REQUIRED';
  END IF;
  IF p_decision = 'approved'
     AND EXISTS (
       SELECT 1
       FROM public.consignment_verifications AS previous
       WHERE previous.order_item_id = p_order_item_id
         AND previous.decision = 'rejected'
     )
     AND COALESCE((
       SELECT resolution
       FROM public.consignment_resolution_events AS resolution_events
       WHERE resolution_events.order_item_id = p_order_item_id
       ORDER BY resolution_events.created_at DESC, resolution_events.id DESC
       LIMIT 1
     ), '') <> 'resolved' THEN
    RAISE EXCEPTION 'VERIFICATION_RESOLUTION_REQUIRED';
  END IF;

  SELECT CASE
    WHEN evidence.evidence_status = 'available'
      THEN evidence.original_quality_assessment
    ELSE JSONB_BUILD_OBJECT(
      'status', 'unavailable',
      'snapshot_source', evidence.snapshot_source,
      'captured_at', evidence.captured_at
    )
  END INTO v_original_assessment
  FROM public.order_quality_evidence_snapshots AS evidence
  WHERE evidence.order_item_id = p_order_item_id
    AND evidence.order_id = p_order_id;

  IF v_original_assessment IS NULL THEN
    v_original_assessment := JSONB_BUILD_OBJECT(
      'status', 'unavailable',
      'snapshot_source', 'legacy_migration',
      'captured_at', v_verified_at
    );
  END IF;

  INSERT INTO public.consignment_verifications (
    id, order_id, order_item_id, farmer_id, verifier_user_id,
    verification_point_id, location_type, location_name, location_address,
    location_lat, location_lng, device_lat, device_lng,
    verified_at, decision, declared_product_name, observed_product_name,
    identity_matches, declared_quantity, measured_quantity, quantity_unit,
    manual_quality_notes, remarks, original_quality_assessment,
    new_quality_assessment, evidence_path, evidence_sha256, blockchain_event
  )
  VALUES (
    p_verification_id, p_order_id, p_order_item_id, v_item.farmer_id, v_user_id,
    p_verification_point_id, p_location_type, v_location_name, v_location_address,
    v_location_lat, v_location_lng, p_device_lat, p_device_lng,
    v_verified_at, p_decision, v_declared_product_name, BTRIM(p_observed_product_name),
    COALESCE(p_identity_matches, FALSE), v_item.quantity, p_measured_quantity, v_item.unit,
    BTRIM(p_manual_quality_notes), BTRIM(p_remarks), v_original_assessment,
    p_new_quality_assessment, p_evidence_path, p_evidence_sha256,
    JSONB_BUILD_OBJECT(
      'schema_version', 1,
      'event_type', 'consignment_verification',
      'order_id', p_order_id,
      'order_item_id', p_order_item_id,
      'verification_id', p_verification_id,
      'actor_id', v_user_id,
      'decision', p_decision,
      'evidence_sha256', p_evidence_sha256,
      'occurred_at', v_verified_at
    )
  );

  IF p_decision = 'rejected' THEN
    INSERT INTO public.consignment_resolution_events (
      order_id, order_item_id, actor_id, resolution, notes
    )
    VALUES (p_order_id, p_order_item_id, v_user_id, 'on_hold', BTRIM(p_remarks));

    SELECT status INTO v_allocation_status
    FROM public.order_supplier_allocations
    WHERE order_id = p_order_id AND farmer_id = v_item.farmer_id
    FOR UPDATE;
    IF v_allocation_status IS DISTINCT FROM 'rejected' THEN
      INSERT INTO public.order_status_history (
        order_id, farmer_id, from_status, to_status, actor_id, actor_role, changed_at, notes
      )
      VALUES (
        p_order_id, v_item.farmer_id, v_allocation_status, 'rejected',
        v_user_id, v_role, v_verified_at, 'Physical consignment verification failed; allocation placed on hold.'
      );
      UPDATE public.order_supplier_allocations
      SET status = 'rejected', updated_at = v_verified_at, updated_by = v_user_id
      WHERE order_id = p_order_id AND farmer_id = v_item.farmer_id;
    END IF;
    INSERT INTO public.notifications (user_id, type, title, message, related_order_id)
    SELECT f.user_id, 'status', 'Consignment on hold',
           'A product allocation for order ' || v_order.order_reference ||
           ' failed physical verification and is on hold pending resolution.',
           p_order_id
    FROM public.farmers AS f
    WHERE f.id = v_item.farmer_id;
  ELSIF EXISTS (
    SELECT 1
    FROM public.order_supplier_allocations AS allocation
    WHERE allocation.order_id = p_order_id
      AND allocation.farmer_id = v_item.farmer_id
      AND allocation.status = 'rejected'
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.order_items AS oi
    LEFT JOIN LATERAL (
      SELECT cv.decision
      FROM public.consignment_verifications AS cv
      WHERE cv.order_item_id = oi.id
      ORDER BY cv.verified_at DESC, cv.id DESC
      LIMIT 1
    ) AS latest ON TRUE
    WHERE oi.order_id = p_order_id
      AND oi.farmer_id = v_item.farmer_id
      AND latest.decision IS DISTINCT FROM 'approved'
  ) THEN
    SELECT status INTO v_allocation_status
    FROM public.order_supplier_allocations
    WHERE order_id = p_order_id AND farmer_id = v_item.farmer_id
    FOR UPDATE;
    INSERT INTO public.order_status_history (
      order_id, farmer_id, from_status, to_status, actor_id, actor_role, changed_at, notes
    )
    VALUES (
      p_order_id, v_item.farmer_id, v_allocation_status, 'ready_for_pickup',
      v_user_id, v_role, v_verified_at, 'All product allocations passed physical verification after resolution.'
    );
    UPDATE public.order_supplier_allocations
    SET status = 'ready_for_pickup', updated_at = v_verified_at, updated_by = v_user_id
    WHERE order_id = p_order_id AND farmer_id = v_item.farmer_id;
    PERFORM public.refresh_marketplace_order_status(p_order_id);
  END IF;

  RETURN JSONB_BUILD_OBJECT(
    'id', p_verification_id,
    'order_id', p_order_id,
    'order_item_id', p_order_item_id,
    'decision', p_decision,
    'verified_at', v_verified_at,
    'verifier_user_id', v_user_id,
    'location_name', v_location_name
  );
END;
$function$;

ALTER FUNCTION public.normalize_consignment_commodity(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.normalize_consignment_commodity(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION public.capture_order_quality_evidence_snapshot() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.capture_order_quality_evidence_snapshot()
  FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.prevent_order_product_snapshot_mutation() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prevent_order_product_snapshot_mutation()
  FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.get_marketplace_consignment_verification_context(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_marketplace_consignment_verification_context(UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_marketplace_consignment_verification_context(UUID)
  TO authenticated;
ALTER FUNCTION public.record_marketplace_consignment_verification(
  UUID, UUID, UUID, UUID, TEXT, TEXT, BOOLEAN, NUMERIC, TEXT, TEXT,
  UUID, TEXT, NUMERIC, NUMERIC, JSONB, TEXT, TEXT
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_marketplace_consignment_verification(
  UUID, UUID, UUID, UUID, TEXT, TEXT, BOOLEAN, NUMERIC, TEXT, TEXT,
  UUID, TEXT, NUMERIC, NUMERIC, JSONB, TEXT, TEXT
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_marketplace_consignment_verification(
  UUID, UUID, UUID, UUID, TEXT, TEXT, BOOLEAN, NUMERIC, TEXT, TEXT,
  UUID, TEXT, NUMERIC, NUMERIC, JSONB, TEXT, TEXT
) TO service_role;

COMMIT;
