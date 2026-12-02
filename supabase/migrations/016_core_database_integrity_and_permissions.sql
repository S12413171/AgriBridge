BEGIN;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS image_sha256 TEXT;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.products'::regclass
      AND conname = 'products_image_sha256_format'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_image_sha256_format
      CHECK (image_sha256 IS NULL OR image_sha256 ~ '^[0-9a-f]{64}$');
  END IF;
END;
$migration$;

ALTER TABLE public.order_quality_evidence_snapshots
  ADD COLUMN IF NOT EXISTS original_image_url TEXT,
  ADD COLUMN IF NOT EXISTS original_image_sha256 TEXT;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.order_quality_evidence_snapshots'::regclass
      AND conname = 'order_quality_snapshot_image_sha256_format'
  ) THEN
    ALTER TABLE public.order_quality_evidence_snapshots
      ADD CONSTRAINT order_quality_snapshot_image_sha256_format
      CHECK (
        original_image_sha256 IS NULL
        OR original_image_sha256 ~ '^[0-9a-f]{64}$'
      );
  END IF;
END;
$migration$;

-- Only server-side inventory writes may set the listing image and digest.
GRANT INSERT (image_url, image_sha256)
  ON TABLE public.products TO service_role;
GRANT UPDATE (image_url, image_sha256)
  ON TABLE public.products TO service_role;

-- Listing objects are append-only for farmers. Snapshots retain the original
-- object path, so farmer updates/deletes would destroy historical evidence.
DROP POLICY IF EXISTS "Farmers replace own product images" ON storage.objects;
DROP POLICY IF EXISTS "Farmers delete own product images" ON storage.objects;

-- Dispatch preparation reads exactly these immutable verification fields.
GRANT SELECT (
  id,
  order_id,
  order_item_id,
  farmer_id,
  verifier_user_id,
  verification_point_id,
  location_type,
  location_name,
  location_address,
  location_lat,
  location_lng,
  device_lat,
  device_lng,
  verified_at,
  decision,
  declared_product_name,
  observed_product_name,
  identity_matches,
  declared_quantity,
  measured_quantity,
  quantity_unit,
  manual_quality_notes,
  remarks,
  original_quality_assessment,
  new_quality_assessment,
  evidence_path,
  evidence_sha256,
  blockchain_event
) ON TABLE public.consignment_verifications TO service_role;
GRANT SELECT (product_id, original_image_url)
  ON TABLE public.order_quality_evidence_snapshots TO service_role;
REVOKE ALL ON TABLE public.order_reference_counters
  FROM PUBLIC, anon, authenticated, service_role;

-- The profile identifiers are resolved under the function owner so callers do
-- not need SELECT access to the private user_id columns.
CREATE OR REPLACE FUNCTION public.current_buyer_profile_id()
RETURNS UUID
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
  SELECT b.id
  FROM public.buyers AS b
  JOIN public.users AS u ON u.id = b.user_id
  WHERE b.user_id = auth.uid()
    AND u.role = 'buyer';
$function$;

CREATE OR REPLACE FUNCTION public.current_farmer_profile_id()
RETURNS UUID
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
  SELECT f.id
  FROM public.farmers AS f
  JOIN public.users AS u ON u.id = f.user_id
  WHERE f.user_id = auth.uid()
    AND u.role = 'farmer';
$function$;

ALTER FUNCTION public.current_buyer_profile_id() OWNER TO postgres;
ALTER FUNCTION public.current_farmer_profile_id() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.current_buyer_profile_id()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.current_farmer_profile_id()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.current_buyer_profile_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_farmer_profile_id() TO authenticated;

DROP POLICY IF EXISTS "Farmers can view own profile" ON public.farmers;
CREATE POLICY "Farmers can view own profile"
  ON public.farmers FOR SELECT TO authenticated
  USING (id = public.current_farmer_profile_id());

DROP POLICY IF EXISTS "Farmers can update own profile" ON public.farmers;
CREATE POLICY "Farmers can update own profile"
  ON public.farmers FOR UPDATE TO authenticated
  USING (id = public.current_farmer_profile_id())
  WITH CHECK (id = public.current_farmer_profile_id());

DROP POLICY IF EXISTS "Buyers can view own profile" ON public.buyers;
CREATE POLICY "Buyers can view own profile"
  ON public.buyers FOR SELECT TO authenticated
  USING (id = public.current_buyer_profile_id());

DROP POLICY IF EXISTS "Buyers can update own profile" ON public.buyers;
CREATE POLICY "Buyers can update own profile"
  ON public.buyers FOR UPDATE TO authenticated
  USING (id = public.current_buyer_profile_id())
  WITH CHECK (id = public.current_buyer_profile_id());

DROP POLICY IF EXISTS "Order buyers and administrators view consignment verifications"
  ON public.consignment_verifications;
CREATE POLICY "Order buyers and administrators view consignment verifications"
  ON public.consignment_verifications
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.orders AS o
      WHERE o.id = consignment_verifications.order_id
        AND o.buyer_id = public.current_buyer_profile_id()
    )
  );

DROP POLICY IF EXISTS "Order buyers and administrators view consignment resolution events"
  ON public.consignment_resolution_events;
CREATE POLICY "Order buyers and administrators view consignment resolution events"
  ON public.consignment_resolution_events
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.orders AS o
      WHERE o.id = consignment_resolution_events.order_id
        AND o.buyer_id = public.current_buyer_profile_id()
    )
  );

DROP POLICY IF EXISTS "Order participants view original evidence snapshots"
  ON public.order_quality_evidence_snapshots;
CREATE POLICY "Order participants view original evidence snapshots"
  ON public.order_quality_evidence_snapshots
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.orders AS o
      WHERE o.id = order_quality_evidence_snapshots.order_id
        AND o.buyer_id = public.current_buyer_profile_id()
    )
  );

CREATE OR REPLACE FUNCTION public.capture_order_quality_evidence_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_assessment JSONB;
  v_image_url TEXT;
  v_image_sha256 TEXT;
BEGIN
  SELECT p.image_url, p.image_sha256, CASE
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
  INTO v_image_url, v_image_sha256, v_assessment
  FROM public.products AS p
  LEFT JOIN public.product_quality_assessments AS qa ON qa.product_id = p.id
  WHERE p.id = NEW.product_id;

  INSERT INTO public.order_quality_evidence_snapshots (
    order_id,
    order_item_id,
    product_id,
    original_quality_assessment,
    evidence_status,
    snapshot_source,
    captured_at,
    original_image_url,
    original_image_sha256
  )
  VALUES (
    NEW.order_id,
    NEW.id,
    NEW.product_id,
    v_assessment,
    CASE WHEN v_assessment IS NULL THEN 'unavailable' ELSE 'available' END,
    'order_time',
    NOW(),
    v_image_url,
    COALESCE(v_image_sha256, v_assessment->>'image_sha256')
  )
  ON CONFLICT (order_item_id) DO NOTHING;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.capture_order_quality_evidence_snapshot() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.capture_order_quality_evidence_snapshot()
  FROM PUBLIC, anon, authenticated;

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
        'product_name', p.name,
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
      ) ORDER BY f.name, p.name, oi.id)
      FROM public.order_items AS oi
      JOIN public.farmers AS f ON f.id = oi.farmer_id
      JOIN public.products AS p ON p.id = oi.product_id
      LEFT JOIN public.order_quality_evidence_snapshots AS evidence
        ON evidence.order_item_id = oi.id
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

ALTER FUNCTION public.get_marketplace_consignment_verification_context(UUID)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_marketplace_consignment_verification_context(UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_marketplace_consignment_verification_context(UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.save_farmer_product(
  p_actor_user_id UUID,
  p_action TEXT,
  p_product_id UUID,
  p_product JSONB,
  p_image_url TEXT,
  p_image_sha256 TEXT,
  p_expected_updated_at TIMESTAMPTZ,
  p_assessment JSONB,
  p_clear_assessment BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := p_actor_user_id;
  v_farmer_id UUID;
  v_user_role TEXT;
  v_is_verified BOOLEAN;
  v_product_row public.products%ROWTYPE;
  v_assessment JSONB;
  v_allowed_keys TEXT[] := ARRAY[
    'name', 'category', 'variety', 'quantity', 'unit', 'price_per_unit',
    'harvest_date', 'availability_date', 'quality_grade', 'description',
    'min_order_quantity', 'image_url'
  ];
  v_key TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  SELECT role, is_verified
  INTO v_user_role, v_is_verified
  FROM public.users
  WHERE id = v_user_id
  FOR SHARE;
  IF v_user_role IS DISTINCT FROM 'farmer' OR v_is_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'VERIFIED_FARMER_REQUIRED';
  END IF;
  SELECT id INTO v_farmer_id
  FROM public.farmers
  WHERE user_id = v_user_id
    AND verification_status = 'verified'
  FOR SHARE;
  IF v_farmer_id IS NULL THEN
    RAISE EXCEPTION 'FARMER_PROFILE_NOT_FOUND';
  END IF;
  IF p_image_url IS NOT NULL
     AND POSITION(
       '/storage/v1/object/public/agribridge-products/'
         || v_farmer_id::TEXT || '/'
       IN p_image_url
     ) = 0 THEN
    RAISE EXCEPTION 'PRODUCT_IMAGE_PATH_INVALID';
  END IF;
  IF (p_image_url IS NULL) <> (p_image_sha256 IS NULL) THEN
    RAISE EXCEPTION 'PRODUCT_IMAGE_DIGEST_INVALID';
  END IF;
  IF p_product IS NULL OR JSONB_TYPEOF(p_product) <> 'object' THEN
    RAISE EXCEPTION 'PRODUCT_INPUT_INVALID';
  END IF;
  FOR v_key IN SELECT JSONB_OBJECT_KEYS(p_product)
  LOOP
    IF NOT (v_key = ANY(v_allowed_keys)) THEN
      RAISE EXCEPTION 'PRODUCT_INPUT_INVALID';
    END IF;
  END LOOP;

  IF p_action = 'add' THEN
    IF p_product_id IS NULL
       OR NOT (p_product ? 'name')
       OR NOT (p_product ? 'quantity')
       OR NOT (p_product ? 'unit')
       OR NOT (p_product ? 'price_per_unit')
       OR NOT (p_product ? 'availability_date')
       OR NOT (p_product ? 'min_order_quantity') THEN
      RAISE EXCEPTION 'PRODUCT_INPUT_INVALID';
    END IF;
    INSERT INTO public.products (
      id,
      farmer_id,
      name,
      category,
      variety,
      quantity,
      unit,
      price_per_unit,
      harvest_date,
      availability_date,
      is_available,
      quality_grade,
      description,
      min_order_quantity,
      availability_manually_disabled,
      image_url,
      image_sha256
    )
    VALUES (
      p_product_id,
      v_farmer_id,
      NULLIF(BTRIM(p_product->>'name'), ''),
      NULLIF(BTRIM(p_product->>'category'), ''),
      NULLIF(BTRIM(p_product->>'variety'), ''),
      (p_product->>'quantity')::NUMERIC,
      p_product->>'unit',
      (p_product->>'price_per_unit')::NUMERIC,
      NULLIF(p_product->>'harvest_date', '')::DATE,
      (p_product->>'availability_date')::DATE,
      (p_product->>'quantity')::NUMERIC > 0,
      NULLIF(p_product->>'quality_grade', ''),
      NULLIF(p_product->>'description', ''),
      (p_product->>'min_order_quantity')::NUMERIC,
      FALSE,
      p_image_url,
      p_image_sha256
    )
    RETURNING * INTO v_product_row;
  ELSIF p_action = 'update' THEN
    IF p_product_id IS NULL OR p_expected_updated_at IS NULL THEN
      RAISE EXCEPTION 'PRODUCT_INPUT_INVALID';
    END IF;
    SELECT * INTO v_product_row
    FROM public.products
    WHERE id = p_product_id AND farmer_id = v_farmer_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'PRODUCT_NOT_FOUND';
    END IF;
    IF v_product_row.updated_at IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'PRODUCT_CONCURRENT_UPDATE';
    END IF;

    UPDATE public.products
    SET name = CASE WHEN p_product ? 'name'
        THEN NULLIF(BTRIM(p_product->>'name'), '') ELSE name END,
        category = CASE WHEN p_product ? 'category'
        THEN NULLIF(BTRIM(p_product->>'category'), '') ELSE category END,
        variety = CASE WHEN p_product ? 'variety'
        THEN NULLIF(BTRIM(p_product->>'variety'), '') ELSE variety END,
        quantity = CASE WHEN p_product ? 'quantity'
        THEN (p_product->>'quantity')::NUMERIC ELSE quantity END,
        unit = CASE WHEN p_product ? 'unit'
        THEN p_product->>'unit' ELSE unit END,
        price_per_unit = CASE WHEN p_product ? 'price_per_unit'
        THEN (p_product->>'price_per_unit')::NUMERIC ELSE price_per_unit END,
        harvest_date = CASE WHEN p_product ? 'harvest_date'
        THEN NULLIF(p_product->>'harvest_date', '')::DATE ELSE harvest_date END,
        availability_date = CASE WHEN p_product ? 'availability_date'
        THEN (p_product->>'availability_date')::DATE ELSE availability_date END,
        quality_grade = CASE WHEN p_product ? 'quality_grade'
        THEN NULLIF(p_product->>'quality_grade', '') ELSE quality_grade END,
        description = CASE WHEN p_product ? 'description'
        THEN NULLIF(p_product->>'description', '') ELSE description END,
        min_order_quantity = CASE WHEN p_product ? 'min_order_quantity'
        THEN (p_product->>'min_order_quantity')::NUMERIC ELSE min_order_quantity END,
        is_available = CASE WHEN p_product ? 'quantity'
          THEN (p_product->>'quantity')::NUMERIC > 0
            AND NOT availability_manually_disabled
          ELSE is_available
        END,
        image_url = CASE WHEN p_product ? 'image_url' THEN p_image_url ELSE image_url END,
        image_sha256 = CASE WHEN p_product ? 'image_url' THEN p_image_sha256 ELSE image_sha256 END
    WHERE id = p_product_id AND farmer_id = v_farmer_id
    RETURNING * INTO v_product_row;
  ELSE
    RAISE EXCEPTION 'PRODUCT_INPUT_INVALID';
  END IF;

  IF p_clear_assessment IS TRUE THEN
    DELETE FROM public.product_quality_assessments
    WHERE product_id = v_product_row.id AND farmer_id = v_farmer_id;
  ELSIF p_assessment IS NOT NULL THEN
    IF p_assessment->>'product_id' IS DISTINCT FROM v_product_row.id::TEXT
       OR p_assessment->>'farmer_id' IS DISTINCT FROM v_farmer_id::TEXT
       OR p_assessment->>'image_sha256' IS DISTINCT FROM p_image_sha256 THEN
      RAISE EXCEPTION 'ASSESSMENT_INPUT_INVALID';
    END IF;
    INSERT INTO public.product_quality_assessments (
      product_id,
      farmer_id,
      detected_count,
      fresh_count,
      defective_count,
      visible_freshness_percentage,
      detections,
      model_version,
      image_sha256,
      assessed_at
    )
    VALUES (
      v_product_row.id,
      v_farmer_id,
      (p_assessment->>'detected_count')::INTEGER,
      (p_assessment->>'fresh_count')::INTEGER,
      (p_assessment->>'defective_count')::INTEGER,
      NULLIF(p_assessment->>'visible_freshness_percentage', '')::NUMERIC,
      COALESCE(p_assessment->'detections', '[]'::JSONB),
      p_assessment->>'model_version',
      p_assessment->>'image_sha256',
      (p_assessment->>'assessed_at')::TIMESTAMPTZ
    )
    ON CONFLICT (product_id) DO UPDATE
    SET farmer_id = EXCLUDED.farmer_id,
        detected_count = EXCLUDED.detected_count,
        fresh_count = EXCLUDED.fresh_count,
        defective_count = EXCLUDED.defective_count,
        visible_freshness_percentage = EXCLUDED.visible_freshness_percentage,
        detections = EXCLUDED.detections,
        model_version = EXCLUDED.model_version,
        image_sha256 = EXCLUDED.image_sha256,
        assessed_at = EXCLUDED.assessed_at;
  END IF;

  SELECT CASE
    WHEN qa.product_id IS NULL THEN NULL
    ELSE JSONB_BUILD_OBJECT(
      'detected_count', qa.detected_count,
      'fresh_count', qa.fresh_count,
      'defective_count', qa.defective_count,
      'visible_freshness_percentage', qa.visible_freshness_percentage,
      'detections', qa.detections,
      'model_version', qa.model_version,
      'assessed_at', qa.assessed_at
    )
  END
  INTO v_assessment
  FROM (SELECT v_product_row.id AS product_id) AS p
  LEFT JOIN public.product_quality_assessments AS qa
    ON qa.product_id = p.product_id;

  RETURN JSONB_BUILD_OBJECT(
    'item', TO_JSONB(v_product_row),
    'quality_assessment', v_assessment
  );
END;
$function$;

ALTER FUNCTION public.save_farmer_product(
  UUID, TEXT, UUID, JSONB, TEXT, TEXT, TIMESTAMPTZ, JSONB, BOOLEAN
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_farmer_product(
  UUID, TEXT, UUID, JSONB, TEXT, TEXT, TIMESTAMPTZ, JSONB, BOOLEAN
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_farmer_product(
  UUID, TEXT, UUID, JSONB, TEXT, TEXT, TIMESTAMPTZ, JSONB, BOOLEAN
) TO service_role;

CREATE OR REPLACE FUNCTION public.set_farmer_product_availability(
  p_actor_user_id UUID,
  p_product_id UUID,
  p_is_available BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_farmer_id UUID;
  v_user_role TEXT;
  v_is_verified BOOLEAN;
  v_product public.products%ROWTYPE;
BEGIN
  IF p_actor_user_id IS NULL OR p_product_id IS NULL OR p_is_available IS NULL THEN
    RAISE EXCEPTION 'PRODUCT_INPUT_INVALID';
  END IF;
  SELECT role, is_verified
  INTO v_user_role, v_is_verified
  FROM public.users
  WHERE id = p_actor_user_id
  FOR SHARE;
  IF v_user_role IS DISTINCT FROM 'farmer' OR v_is_verified IS NOT TRUE THEN
    RAISE EXCEPTION 'VERIFIED_FARMER_REQUIRED';
  END IF;
  SELECT id INTO v_farmer_id
  FROM public.farmers
  WHERE user_id = p_actor_user_id
    AND verification_status = 'verified'
  FOR SHARE;
  IF v_farmer_id IS NULL THEN
    RAISE EXCEPTION 'FARMER_PROFILE_NOT_FOUND';
  END IF;
  UPDATE public.products
  SET availability_manually_disabled = NOT p_is_available,
      is_available = p_is_available AND quantity > 0
  WHERE id = p_product_id AND farmer_id = v_farmer_id
  RETURNING * INTO v_product;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PRODUCT_NOT_FOUND';
  END IF;
  RETURN TO_JSONB(v_product);
END;
$function$;

ALTER FUNCTION public.set_farmer_product_availability(UUID, UUID, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_farmer_product_availability(UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_farmer_product_availability(UUID, UUID, BOOLEAN)
  TO service_role;

CREATE OR REPLACE FUNCTION public.get_current_farmer_profile()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_profile JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  SELECT JSONB_BUILD_OBJECT(
    'id', f.id,
    'name', f.name,
    'type', f.type,
    'fpo_name', f.fpo_name,
    'verification_status', f.verification_status,
    'location_lat', f.location_lat,
    'location_lng', f.location_lng,
    'address', f.address,
    'district', f.district,
    'state', f.state,
    'pincode', f.pincode
  )
  INTO v_profile
  FROM public.farmers AS f
  JOIN public.users AS u ON u.id = f.user_id
  WHERE f.user_id = v_user_id AND u.role = 'farmer';
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'FARMER_PROFILE_NOT_FOUND';
  END IF;
  RETURN v_profile;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_current_farmer_profile(
  p_name TEXT,
  p_type TEXT,
  p_fpo_name TEXT,
  p_address TEXT,
  p_district TEXT,
  p_state TEXT,
  p_pincode TEXT,
  p_location_lat NUMERIC,
  p_location_lng NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_profile JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  IF NULLIF(BTRIM(p_name), '') IS NULL OR LENGTH(BTRIM(p_name)) > 255
     OR p_type IS NULL OR p_type NOT IN ('individual', 'fpo')
     OR (p_fpo_name IS NOT NULL AND LENGTH(BTRIM(p_fpo_name)) > 255)
     OR (p_address IS NOT NULL AND LENGTH(BTRIM(p_address)) > 2000)
     OR (p_district IS NOT NULL AND LENGTH(BTRIM(p_district)) > 100)
     OR (p_state IS NOT NULL AND LENGTH(BTRIM(p_state)) > 100)
     OR (p_pincode IS NOT NULL AND LENGTH(BTRIM(p_pincode)) > 10)
     OR ((p_location_lat IS NULL) <> (p_location_lng IS NULL))
     OR (p_location_lat IS NOT NULL AND (p_location_lat < -90 OR p_location_lat > 90))
     OR (p_location_lng IS NOT NULL AND (p_location_lng < -180 OR p_location_lng > 180)) THEN
    RAISE EXCEPTION 'FARMER_PROFILE_INPUT_INVALID';
  END IF;
  UPDATE public.farmers AS f
  SET name = BTRIM(p_name),
      type = p_type,
      fpo_name = CASE WHEN p_type = 'fpo' THEN NULLIF(BTRIM(p_fpo_name), '') ELSE NULL END,
      address = NULLIF(BTRIM(p_address), ''),
      district = NULLIF(BTRIM(p_district), ''),
      state = NULLIF(BTRIM(p_state), ''),
      pincode = NULLIF(BTRIM(p_pincode), ''),
      location_lat = p_location_lat,
      location_lng = p_location_lng,
      updated_at = NOW()
  FROM public.users AS u
  WHERE f.user_id = v_user_id
    AND u.id = f.user_id
    AND u.role = 'farmer'
  RETURNING JSONB_BUILD_OBJECT(
    'id', f.id,
    'name', f.name,
    'type', f.type,
    'fpo_name', f.fpo_name,
    'verification_status', f.verification_status,
    'location_lat', f.location_lat,
    'location_lng', f.location_lng,
    'address', f.address,
    'district', f.district,
    'state', f.state,
    'pincode', f.pincode
  ) INTO v_profile;
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'FARMER_PROFILE_NOT_FOUND';
  END IF;
  RETURN v_profile;
END;
$function$;

ALTER FUNCTION public.get_current_farmer_profile() OWNER TO postgres;
ALTER FUNCTION public.update_current_farmer_profile(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_current_farmer_profile()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_current_farmer_profile(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC
)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_current_farmer_profile() TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_current_farmer_profile(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC
)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.get_current_buyer_profile()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_profile JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  SELECT JSONB_BUILD_OBJECT(
    'id', b.id,
    'name', b.name,
    'type', b.type,
    'business_name', b.business_name,
    'location_lat', b.location_lat,
    'location_lng', b.location_lng,
    'address', b.address,
    'district', b.district,
    'state', b.state,
    'pincode', b.pincode
  )
  INTO v_profile
  FROM public.buyers AS b
  JOIN public.users AS u ON u.id = b.user_id
  WHERE b.user_id = v_user_id AND u.role = 'buyer';
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'BUYER_PROFILE_NOT_FOUND';
  END IF;
  RETURN v_profile;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_current_buyer_profile(
  p_name TEXT,
  p_type TEXT,
  p_business_name TEXT,
  p_address TEXT,
  p_district TEXT,
  p_state TEXT,
  p_pincode TEXT,
  p_location_lat NUMERIC,
  p_location_lng NUMERIC
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_profile JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  IF NULLIF(BTRIM(p_name), '') IS NULL OR LENGTH(BTRIM(p_name)) > 255
     OR p_type IS NULL OR p_type NOT IN ('individual', 'retailer', 'wholesaler', 'institution')
     OR (p_business_name IS NOT NULL AND LENGTH(BTRIM(p_business_name)) > 255)
     OR (p_address IS NOT NULL AND LENGTH(BTRIM(p_address)) > 2000)
     OR (p_district IS NOT NULL AND LENGTH(BTRIM(p_district)) > 100)
     OR (p_state IS NOT NULL AND LENGTH(BTRIM(p_state)) > 100)
     OR (p_pincode IS NOT NULL AND LENGTH(BTRIM(p_pincode)) > 10)
     OR ((p_location_lat IS NULL) <> (p_location_lng IS NULL))
     OR (p_location_lat IS NOT NULL AND (p_location_lat < -90 OR p_location_lat > 90))
     OR (p_location_lng IS NOT NULL AND (p_location_lng < -180 OR p_location_lng > 180)) THEN
    RAISE EXCEPTION 'BUYER_PROFILE_INPUT_INVALID';
  END IF;
  UPDATE public.buyers AS b
  SET name = BTRIM(p_name),
      type = p_type,
      business_name = NULLIF(BTRIM(p_business_name), ''),
      address = NULLIF(BTRIM(p_address), ''),
      district = NULLIF(BTRIM(p_district), ''),
      state = NULLIF(BTRIM(p_state), ''),
      pincode = NULLIF(BTRIM(p_pincode), ''),
      location_lat = p_location_lat,
      location_lng = p_location_lng,
      updated_at = NOW()
  FROM public.users AS u
  WHERE b.user_id = v_user_id
    AND u.id = b.user_id
    AND u.role = 'buyer'
  RETURNING JSONB_BUILD_OBJECT(
    'id', b.id,
    'name', b.name,
    'type', b.type,
    'business_name', b.business_name,
    'location_lat', b.location_lat,
    'location_lng', b.location_lng,
    'address', b.address,
    'district', b.district,
    'state', b.state,
    'pincode', b.pincode
  ) INTO v_profile;
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'BUYER_PROFILE_NOT_FOUND';
  END IF;
  RETURN v_profile;
END;
$function$;

ALTER FUNCTION public.get_current_buyer_profile() OWNER TO postgres;
ALTER FUNCTION public.update_current_buyer_profile(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_current_buyer_profile()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_current_buyer_profile(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_current_buyer_profile() TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_current_buyer_profile(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC
) TO authenticated;

-- New Auth users are provisioned in the same PostgreSQL transaction as the
-- Auth insert; only the service-role Auth Admin API can set the app-metadata
-- marker used for administrator provisioning.
CREATE OR REPLACE FUNCTION public.provision_marketplace_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  v_is_trusted_provisioner BOOLEAN := COALESCE(
    NEW.raw_app_meta_data->>'agribridge_provisioner' = 'seed-demo-auth',
    FALSE
  );
  v_role TEXT;
  v_existing_user_id UUID;
  v_existing_role TEXT;
  v_name TEXT := COALESCE(
    NULLIF(BTRIM(NEW.raw_user_meta_data->>'name'), ''),
    NULLIF(BTRIM(NEW.raw_user_meta_data->>'display_name'), '')
  );
  v_phone TEXT := NULLIF(BTRIM(NEW.raw_user_meta_data->>'phone'), '');
BEGIN
  v_role := CASE
    WHEN v_is_trusted_provisioner
      THEN NEW.raw_app_meta_data->>'marketplace_role'
    ELSE NEW.raw_user_meta_data->>'role'
  END;

  IF v_role IS NULL
     OR v_role NOT IN ('farmer', 'buyer', 'admin')
     OR NEW.email IS NULL
     OR (v_role = 'admin' AND v_is_trusted_provisioner IS NOT TRUE) THEN
    RAISE EXCEPTION 'REGISTRATION_INPUT_INVALID';
  END IF;

  SELECT u.id, u.role
  INTO v_existing_user_id, v_existing_role
  FROM public.users AS u
  WHERE LOWER(u.email) = LOWER(NEW.email)
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing_role IS DISTINCT FROM v_role THEN
      RAISE EXCEPTION 'REGISTRATION_EMAIL_ALREADY_PROVISIONED';
    END IF;
    IF v_existing_user_id = NEW.id OR v_is_trusted_provisioner THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'REGISTRATION_EMAIL_ALREADY_PROVISIONED';
  END IF;

  v_name := COALESCE(v_name, SPLIT_PART(NEW.email, '@', 1));

  INSERT INTO public.users (id, email, phone, password_hash, role, is_verified)
  VALUES (NEW.id, NEW.email, v_phone, '', v_role, v_role = 'admin');

  IF v_role = 'farmer' THEN
    INSERT INTO public.farmers (user_id, name, type, verification_status)
    VALUES (NEW.id, v_name, 'individual', 'pending');
  ELSIF v_role = 'buyer' THEN
    INSERT INTO public.buyers (user_id, name, type)
    VALUES (NEW.id, v_name, 'individual');
  END IF;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.provision_marketplace_auth_user() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.provision_marketplace_auth_user()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS on_marketplace_auth_user_created ON auth.users;
CREATE TRIGGER on_marketplace_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.provision_marketplace_auth_user();

-- Correct the route-stop INSERT arity while preserving the original checks,
-- row locks, immutable snapshots, and one-transaction dispatch lifecycle.
CREATE OR REPLACE FUNCTION public.confirm_marketplace_dispatch_with_route(
  p_order_id UUID,
  p_vehicle_capacity_kg NUMERIC,
  p_notes TEXT,
  p_route_data JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_role TEXT;
  v_order public.orders%ROWTYPE;
  v_total_weight_kg NUMERIC;
  v_unweighed_count INTEGER;
  v_supplier_count INTEGER;
  v_delivery_lat NUMERIC;
  v_delivery_lng NUMERIC;
  v_delivery_address TEXT;
  v_route_id UUID;
  v_now TIMESTAMPTZ := NOW();
  v_stop JSONB;
  v_stop_count INTEGER;
  v_verification_count INTEGER;
  v_expected_stop_count INTEGER;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  SELECT role INTO v_role FROM public.users WHERE id = v_user_id FOR SHARE;
  IF v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'DISPATCH_ROLE_REQUIRED';
  END IF;
  IF p_vehicle_capacity_kg IS NULL OR p_vehicle_capacity_kg <= 0
     OR p_vehicle_capacity_kg > 100000 THEN
    RAISE EXCEPTION 'INVALID_VEHICLE_CAPACITY';
  END IF;
  IF p_route_data IS NULL OR JSONB_TYPEOF(p_route_data) <> 'object'
     OR JSONB_TYPEOF(p_route_data->'stops') <> 'array' THEN
    RAISE EXCEPTION 'DISPATCH_ROUTE_INVALID';
  END IF;

  SELECT o.* INTO v_order
  FROM public.orders AS o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;
  IF v_order.status <> 'ready_for_pickup'
     OR v_order.dispatch_confirmed_at IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM public.logistics_routes AS lr
       WHERE lr.order_id = p_order_id AND lr.dispatch_snapshot IS TRUE
     ) THEN
    RAISE EXCEPTION 'DISPATCH_ALREADY_CONFIRMED_OR_ORDER_NOT_READY';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.order_supplier_allocations AS a
    WHERE a.order_id = p_order_id
  ) OR EXISTS (
    SELECT 1 FROM public.order_supplier_allocations AS a
    WHERE a.order_id = p_order_id AND a.status <> 'ready_for_pickup'
  ) THEN
    RAISE EXCEPTION 'DISPATCH_REQUIRES_ALL_ALLOCATIONS_READY';
  END IF;

  SELECT COUNT(DISTINCT oi.farmer_id)
  INTO v_supplier_count
  FROM public.order_items AS oi
  WHERE oi.order_id = p_order_id;
  SELECT COUNT(*)
  INTO v_stop_count
  FROM JSONB_ARRAY_ELEMENTS(p_route_data->'stops') AS stops(stop);
  SELECT COUNT(*)
  INTO v_verification_count
  FROM JSONB_ARRAY_ELEMENTS(p_route_data->'stops') AS stops(stop)
  WHERE stop->>'type' = 'verification';
  v_expected_stop_count := v_supplier_count + 1
    + CASE WHEN v_verification_count > 0 THEN 1 ELSE 0 END;

  IF p_route_data->>'order_id' IS DISTINCT FROM p_order_id::TEXT
     OR p_route_data->>'order_reference' IS DISTINCT FROM v_order.order_reference
     OR p_route_data->>'capacity_status' IS DISTINCT FROM 'within_capacity'
     OR (p_route_data->>'vehicle_capacity_kg')::NUMERIC IS DISTINCT FROM p_vehicle_capacity_kg
     OR (p_route_data->>'supplier_count')::INTEGER IS DISTINCT FROM v_supplier_count
     OR (p_route_data->>'stop_count')::INTEGER IS DISTINCT FROM v_expected_stop_count
     OR v_stop_count <> v_expected_stop_count
     OR v_verification_count > 1
     OR (p_route_data->>'total_distance_km')::NUMERIC < 0
     OR (p_route_data->>'estimated_duration_minutes')::INTEGER < 0 THEN
    RAISE EXCEPTION 'DISPATCH_ROUTE_INVALID';
  END IF;

  SELECT b.location_lat, b.location_lng, b.address
  INTO v_delivery_lat, v_delivery_lng, v_delivery_address
  FROM public.buyers AS b
  WHERE b.id = v_order.buyer_id;
  IF v_delivery_lat IS NULL OR v_delivery_lng IS NULL THEN
    RAISE EXCEPTION 'DISPATCH_DELIVERY_COORDINATES_REQUIRED';
  END IF;
  IF (
    SELECT COUNT(*)
    FROM JSONB_ARRAY_ELEMENTS(p_route_data->'stops') AS stops(stop)
    WHERE stop->>'type' = 'delivery'
      AND stop->>'buyer_id' = v_order.buyer_id::TEXT
      AND (stop->'location'->>'lat')::NUMERIC = v_delivery_lat
      AND (stop->'location'->>'lng')::NUMERIC = v_delivery_lng
  ) <> 1 THEN
    RAISE EXCEPTION 'DISPATCH_DELIVERY_SNAPSHOT_MISMATCH';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT DISTINCT oi.farmer_id
      FROM public.order_items AS oi
      WHERE oi.order_id = p_order_id
    ) AS suppliers
    WHERE (
      SELECT COUNT(*)
      FROM JSONB_ARRAY_ELEMENTS(p_route_data->'stops') AS stops(stop)
      JOIN public.farmers AS f ON f.id::TEXT = stop->>'farmer_id'
      WHERE stop->>'type' = 'pickup'
        AND f.id = suppliers.farmer_id
        AND (stop->'location'->>'lat')::NUMERIC = f.location_lat
        AND (stop->'location'->>'lng')::NUMERIC = f.location_lng
    ) <> 1
  ) OR (
    SELECT COUNT(*)
    FROM JSONB_ARRAY_ELEMENTS(p_route_data->'stops') AS stops(stop)
    WHERE stop->>'type' = 'pickup'
  ) <> v_supplier_count THEN
    RAISE EXCEPTION 'DISPATCH_PICKUP_SNAPSHOT_MISMATCH';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM JSONB_ARRAY_ELEMENTS(p_route_data->'stops') AS stops(stop)
    WHERE stop->>'type' NOT IN ('pickup', 'delivery', 'verification')
      OR COALESCE(JSONB_TYPEOF(stop->'location'), '') <> 'object'
      OR COALESCE(JSONB_TYPEOF(stop->'products'), '') <> 'array'
      OR COALESCE(JSONB_TYPEOF(stop->'quantity_by_unit'), '') <> 'object'
  ) THEN
    RAISE EXCEPTION 'DISPATCH_ROUTE_INVALID';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM JSONB_ARRAY_ELEMENTS(p_route_data->'stops') AS stops(stop)
    WHERE stop->>'type' = 'verification'
      AND (
        NULLIF(stop->>'verification_point_id', '') IS NULL
        OR COALESCE(JSONB_TYPEOF(stop->'location'), '') <> 'object'
        OR (stop->'location'->>'lat')::NUMERIC IS NULL
        OR (stop->'location'->>'lng')::NUMERIC IS NULL
      )
  ) THEN
    RAISE EXCEPTION 'DISPATCH_VERIFICATION_POINT_INVALID';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM JSONB_ARRAY_ELEMENTS(p_route_data->'stops') AS stops(stop)
    JOIN public.verification_points AS vp
      ON vp.id::TEXT = stop->>'verification_point_id'
    WHERE stop->>'type' = 'verification'
      AND (
        vp.is_active IS NOT TRUE
        OR BTRIM(COALESCE(vp.name, '')) IS DISTINCT FROM
          BTRIM(COALESCE(stop->>'verification_point_name', ''))
        OR vp.location_lat <> (stop->'location'->>'lat')::NUMERIC
        OR vp.location_lng <> (stop->'location'->>'lng')::NUMERIC
      )
  ) OR (
    v_verification_count = 1
    AND NOT EXISTS (
      SELECT 1
      FROM JSONB_ARRAY_ELEMENTS(p_route_data->'stops') AS stops(stop)
      JOIN public.verification_points AS vp
        ON vp.id::TEXT = stop->>'verification_point_id'
      WHERE stop->>'type' = 'verification'
        AND vp.is_active IS TRUE
    )
  ) THEN
    RAISE EXCEPTION 'DISPATCH_VERIFICATION_POINT_INVALID';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM JSONB_ARRAY_ELEMENTS(p_route_data->'stops') AS stops(stop)
    JOIN public.order_items AS oi
      ON oi.order_id = p_order_id
     AND oi.farmer_id::TEXT = stop->>'farmer_id'
    JOIN public.products AS p ON p.id = oi.product_id
    WHERE stop->>'type' = 'pickup'
      AND (
        JSONB_ARRAY_LENGTH(stop->'products') <> (
          SELECT COUNT(*)
          FROM public.order_items AS expected
          WHERE expected.order_id = p_order_id
            AND expected.farmer_id = oi.farmer_id
        )
        OR NOT EXISTS (
          SELECT 1
          FROM JSONB_ARRAY_ELEMENTS(stop->'products') AS products(product)
          WHERE product->>'product_name' = p.name
            AND product->>'unit' = oi.unit
            AND (product->>'quantity')::NUMERIC = oi.quantity
            AND (product->>'variety') IS NOT DISTINCT FROM p.variety
        )
      )
  ) THEN
    RAISE EXCEPTION 'DISPATCH_ALLOCATION_SNAPSHOT_MISMATCH';
  END IF;

  SELECT
    COALESCE(SUM(oi.quantity * CASE oi.unit
      WHEN 'kg' THEN 1
      WHEN 'quintal' THEN 100
      WHEN 'tonne' THEN 1000
      ELSE NULL
    END), 0),
    COUNT(*) FILTER (WHERE oi.unit NOT IN ('kg', 'quintal', 'tonne'))
  INTO v_total_weight_kg, v_unweighed_count
  FROM public.order_items AS oi
  WHERE oi.order_id = p_order_id;
  IF v_unweighed_count > 0 THEN
    RAISE EXCEPTION 'DISPATCH_CAPACITY_UNIT_UNSUPPORTED';
  END IF;
  IF v_total_weight_kg > p_vehicle_capacity_kg THEN
    RAISE EXCEPTION 'DISPATCH_CAPACITY_EXCEEDED';
  END IF;

  INSERT INTO public.logistics_routes (
    order_id, route_type, total_distance, estimated_duration, route_data, cost,
    dispatch_snapshot, vehicle_capacity_kg, dispatch_confirmed_at,
    dispatch_confirmed_by, delivery_lat, delivery_lng, delivery_address
  )
  VALUES (
    p_order_id,
    CASE WHEN v_supplier_count = 1 THEN 'direct' ELSE 'optimized' END,
    (p_route_data->>'total_distance_km')::NUMERIC,
    (p_route_data->>'estimated_duration_minutes')::INTEGER,
    p_route_data || JSONB_BUILD_OBJECT('dispatch_confirmed_at', v_now),
    0, TRUE, p_vehicle_capacity_kg, v_now, v_user_id,
    v_delivery_lat, v_delivery_lng, v_delivery_address
  )
  RETURNING id INTO v_route_id;

  FOR v_stop IN
    SELECT stops.stop
    FROM JSONB_ARRAY_ELEMENTS(p_route_data->'stops') AS stops(stop)
    ORDER BY (stop->>'sequence')::INTEGER
  LOOP
    INSERT INTO public.route_stops (
      route_id,
      stop_order,
      type,
      farmer_id,
      buyer_id,
      location_lat,
      location_lng,
      address,
      stop_name,
      quantity_by_unit,
      products,
      cumulative_load_kg,
      verification_point_id
    )
    VALUES (
      v_route_id,
      (v_stop->>'sequence')::INTEGER,
      v_stop->>'type',
      NULLIF(v_stop->>'farmer_id', '')::UUID,
      NULLIF(v_stop->>'buyer_id', '')::UUID,
      (v_stop->'location'->>'lat')::NUMERIC,
      (v_stop->'location'->>'lng')::NUMERIC,
      NULLIF(BTRIM(v_stop->>'address'), ''),
      COALESCE(
        NULLIF(BTRIM(v_stop->>'farmer_name'), ''),
        NULLIF(BTRIM(v_stop->>'buyer_name'), ''),
        NULLIF(BTRIM(v_stop->>'verification_point_name'), '')
      ),
      v_stop->'quantity_by_unit',
      v_stop->'products',
      NULLIF(v_stop->>'cumulative_load_kg', '')::NUMERIC,
      NULLIF(v_stop->>'verification_point_id', '')::UUID
    );
  END LOOP;

  INSERT INTO public.order_status_history (
    order_id, farmer_id, from_status, to_status, actor_id, actor_role, changed_at, notes
  )
  SELECT p_order_id, a.farmer_id, a.status, 'shipped',
         v_user_id, v_role, v_now, NULLIF(BTRIM(p_notes), '')
  FROM public.order_supplier_allocations AS a
  WHERE a.order_id = p_order_id;

  UPDATE public.order_supplier_allocations
  SET status = 'shipped', updated_at = v_now, updated_by = v_user_id
  WHERE order_id = p_order_id;

  UPDATE public.orders
  SET status = 'shipped',
      dispatch_vehicle_capacity_kg = p_vehicle_capacity_kg,
      dispatch_confirmed_at = v_now,
      dispatch_confirmed_by = v_user_id,
      notes = COALESCE(NULLIF(BTRIM(p_notes), ''), notes),
      updated_at = v_now
  WHERE id = p_order_id;

  INSERT INTO public.notifications (user_id, type, title, message, related_order_id)
  SELECT b.user_id, 'status', 'Produce Dispatched',
         'Produce for order ' || v_order.order_reference || ' has been handed to dispatch.',
         p_order_id
  FROM public.buyers AS b
  WHERE b.id = v_order.buyer_id;

  RETURN JSONB_BUILD_OBJECT(
    'id', p_order_id,
    'order_reference', v_order.order_reference,
    'route_id', v_route_id,
    'status', 'shipped',
    'vehicle_capacity_kg', p_vehicle_capacity_kg,
    'load_kg', v_total_weight_kg,
    'dispatch_confirmed_at', v_now
  );
END;
$function$;

ALTER FUNCTION public.confirm_marketplace_dispatch_with_route(
  UUID, NUMERIC, TEXT, JSONB
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_marketplace_dispatch_with_route(
  UUID, NUMERIC, TEXT, JSONB
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_marketplace_dispatch_with_route(
  UUID, NUMERIC, TEXT, JSONB
) TO authenticated;

COMMIT;
