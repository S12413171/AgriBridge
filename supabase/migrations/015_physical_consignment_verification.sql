BEGIN;

CREATE TABLE public.verification_points (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (BTRIM(name) <> ''),
  address TEXT NOT NULL CHECK (BTRIM(address) <> ''),
  location_lat NUMERIC(10, 8) NOT NULL CHECK (location_lat BETWEEN -90 AND 90),
  location_lng NUMERIC(11, 8) NOT NULL CHECK (location_lng BETWEEN -180 AND 180),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  authorized_verifier_id UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT DEFAULT auth.uid(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.verification_points
  ADD COLUMN IF NOT EXISTS max_device_distance_km NUMERIC(8, 3) NOT NULL DEFAULT 1.000
  CHECK (max_device_distance_km > 0 AND max_device_distance_km <= 100);
ALTER TABLE public.route_stops
  ADD COLUMN IF NOT EXISTS verification_point_id UUID;
DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'route_stops_verification_point_fk'
      AND conrelid = 'public.route_stops'::REGCLASS
  ) THEN
    ALTER TABLE public.route_stops
      ADD CONSTRAINT route_stops_verification_point_fk
      FOREIGN KEY (verification_point_id)
      REFERENCES public.verification_points(id)
      ON DELETE RESTRICT;
  END IF;
END
$migration$;

ALTER TABLE public.verification_points ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Administrators manage verification points"
  ON public.verification_points
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());
GRANT SELECT, INSERT, UPDATE ON public.verification_points TO authenticated;

CREATE OR REPLACE FUNCTION public.validate_verification_point_verifier()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.users AS u
    WHERE u.id = NEW.authorized_verifier_id AND u.role = 'admin'
  ) THEN
    RAISE EXCEPTION 'VERIFICATION_POINT_ADMIN_REQUIRED';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'VERIFICATION_POINT_CREATOR_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER verification_points_require_admin_verifier
BEFORE INSERT OR UPDATE ON public.verification_points
FOR EACH ROW
EXECUTE FUNCTION public.validate_verification_point_verifier();

CREATE TABLE public.consignment_verifications (
  id UUID PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  order_item_id UUID NOT NULL REFERENCES public.order_items(id) ON DELETE RESTRICT,
  farmer_id UUID NOT NULL REFERENCES public.farmers(id) ON DELETE RESTRICT,
  verifier_user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  verification_point_id UUID REFERENCES public.verification_points(id) ON DELETE RESTRICT,
  location_type TEXT NOT NULL CHECK (location_type IN ('registered_point', 'farmer_pickup')),
  location_name TEXT NOT NULL,
  location_address TEXT,
  location_lat NUMERIC(10, 8) NOT NULL CHECK (location_lat BETWEEN -90 AND 90),
  location_lng NUMERIC(11, 8) NOT NULL CHECK (location_lng BETWEEN -180 AND 180),
  device_lat NUMERIC(10, 8) NOT NULL CHECK (device_lat BETWEEN -90 AND 90),
  device_lng NUMERIC(11, 8) NOT NULL CHECK (device_lng BETWEEN -180 AND 180),
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
  declared_product_name TEXT NOT NULL,
  observed_product_name TEXT NOT NULL,
  identity_matches BOOLEAN NOT NULL,
  declared_quantity NUMERIC(14, 3) NOT NULL CHECK (declared_quantity > 0),
  measured_quantity NUMERIC(14, 3) NOT NULL CHECK (measured_quantity >= 0),
  quantity_unit TEXT NOT NULL,
  manual_quality_notes TEXT NOT NULL CHECK (BTRIM(manual_quality_notes) <> ''),
  remarks TEXT NOT NULL CHECK (BTRIM(remarks) <> ''),
  original_quality_assessment JSONB,
  new_quality_assessment JSONB,
  evidence_path TEXT NOT NULL,
  evidence_sha256 TEXT NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  blockchain_event JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX consignment_verifications_order_item_idx
  ON public.consignment_verifications(order_id, order_item_id, verified_at DESC, id DESC);

ALTER TABLE public.consignment_verifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Order buyers and administrators view consignment verifications"
  ON public.consignment_verifications
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.orders AS o
      JOIN public.buyers AS b ON b.id = o.buyer_id
      WHERE o.id = consignment_verifications.order_id
        AND b.user_id = auth.uid()
    )
  );
GRANT SELECT ON public.consignment_verifications TO authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.consignment_verifications FROM PUBLIC, anon, authenticated;

CREATE TABLE public.consignment_resolution_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  order_item_id UUID NOT NULL REFERENCES public.order_items(id) ON DELETE RESTRICT,
  actor_id UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  resolution TEXT NOT NULL CHECK (resolution IN ('on_hold', 'replacement_requested', 'resolved')),
  notes TEXT NOT NULL CHECK (BTRIM(notes) <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX consignment_resolution_order_item_idx
  ON public.consignment_resolution_events(order_id, order_item_id, created_at DESC, id DESC);
ALTER TABLE public.consignment_resolution_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Order buyers and administrators view consignment resolution events"
  ON public.consignment_resolution_events
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.orders AS o
      JOIN public.buyers AS b ON b.id = o.buyer_id
      WHERE o.id = consignment_resolution_events.order_id
        AND b.user_id = auth.uid()
    )
  );
GRANT SELECT ON public.consignment_resolution_events TO authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.consignment_resolution_events FROM PUBLIC, anon, authenticated;

CREATE TABLE public.order_quality_evidence_snapshots (
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  order_item_id UUID NOT NULL REFERENCES public.order_items(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  original_quality_assessment JSONB,
  evidence_status TEXT NOT NULL CHECK (evidence_status IN ('available', 'unavailable')),
  snapshot_source TEXT NOT NULL CHECK (snapshot_source IN ('order_time', 'legacy_migration')),
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (order_item_id),
  UNIQUE (order_id, order_item_id)
);

ALTER TABLE public.order_quality_evidence_snapshots ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Order participants view original evidence snapshots"
  ON public.order_quality_evidence_snapshots
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.orders AS o
      JOIN public.buyers AS b ON b.id = o.buyer_id
      WHERE o.id = order_quality_evidence_snapshots.order_id
        AND b.user_id = auth.uid()
    )
  );
GRANT SELECT ON public.order_quality_evidence_snapshots TO authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.order_quality_evidence_snapshots FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.capture_order_quality_evidence_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_assessment JSONB;
BEGIN
  SELECT CASE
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
  INTO v_assessment
  FROM public.product_quality_assessments AS qa
  WHERE qa.product_id = NEW.product_id;

  INSERT INTO public.order_quality_evidence_snapshots (
    order_id, order_item_id, product_id, original_quality_assessment,
    evidence_status, snapshot_source, captured_at
  )
  VALUES (
    NEW.order_id, NEW.id, NEW.product_id, v_assessment,
    CASE WHEN v_assessment IS NULL THEN 'unavailable' ELSE 'available' END,
    'order_time', NOW()
  )
  ON CONFLICT (order_item_id) DO NOTHING;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS order_items_capture_quality_evidence ON public.order_items;
CREATE TRIGGER order_items_capture_quality_evidence
AFTER INSERT ON public.order_items
FOR EACH ROW
EXECUTE FUNCTION public.capture_order_quality_evidence_snapshot();

INSERT INTO public.order_quality_evidence_snapshots (
  order_id, order_item_id, product_id, original_quality_assessment,
  evidence_status, snapshot_source, captured_at
)
SELECT oi.order_id, oi.id, oi.product_id, NULL,
       'unavailable', 'legacy_migration', NOW()
FROM public.order_items AS oi
WHERE NOT EXISTS (
  SELECT 1
  FROM public.order_quality_evidence_snapshots AS snapshot
  WHERE snapshot.order_item_id = oi.id
)
ON CONFLICT (order_item_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.get_marketplace_consignment_verification_context(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_role TEXT;
  v_context JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  SELECT role INTO v_role FROM public.users WHERE id = v_user_id;
  IF v_role IS NULL OR v_role NOT IN ('buyer', 'admin') THEN
    RAISE EXCEPTION 'VERIFICATION_CONTEXT_FORBIDDEN';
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
        'product_image_url', p.image_url,
        'quality_grade', p.quality_grade,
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
    AND (
      v_role = 'admin'
      OR EXISTS (
        SELECT 1
        FROM public.buyers AS b
        WHERE b.id = o.buyer_id AND b.user_id = v_user_id
      )
    );

  IF v_context IS NULL THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;
  RETURN v_context;
END;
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
  v_product public.products%ROWTYPE;
  v_farmer public.farmers%ROWTYPE;
  v_point public.verification_points%ROWTYPE;
  v_original_assessment JSONB;
  v_supported BOOLEAN;
  v_location_name TEXT;
  v_location_address TEXT;
  v_location_lat NUMERIC;
  v_location_lng NUMERIC;
  v_device_distance_km NUMERIC;
  v_max_device_distance_km NUMERIC;
  v_verified_at TIMESTAMPTZ := NOW();
  v_declared_product_name TEXT;
  v_allocation_status TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  SELECT role INTO v_role FROM public.users WHERE id = v_user_id FOR SHARE;
  IF v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'VERIFICATION_ROLE_REQUIRED';
  END IF;
  IF p_decision NOT IN ('approved', 'rejected')
     OR p_location_type NOT IN ('registered_point', 'farmer_pickup')
     OR p_measured_quantity IS NULL OR p_measured_quantity < 0
     OR NULLIF(BTRIM(p_observed_product_name), '') IS NULL
     OR NULLIF(BTRIM(p_manual_quality_notes), '') IS NULL
     OR NULLIF(BTRIM(p_remarks), '') IS NULL
     OR p_device_lat IS NULL OR p_device_lng IS NULL
     OR p_device_lat < -90 OR p_device_lat > 90
     OR p_device_lng < -180 OR p_device_lng > 180
     OR p_evidence_path IS NULL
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
     OR v_order.status = 'shipped'
     OR v_order.status = 'delivered'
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
  SELECT * INTO v_product FROM public.products WHERE id = v_item.product_id FOR SHARE;
  SELECT * INTO v_farmer FROM public.farmers WHERE id = v_item.farmer_id FOR SHARE;
  v_declared_product_name := v_product.name;
  v_supported := LOWER(v_product.name) ~
    '(potato|bitter[ -]?gourd|brinjal|eggplant|capsicum|bell[ -]?pepper|onion|pointed[ -]?gourd|parwal|tomato)';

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

  IF v_supported AND (
       p_new_quality_assessment IS NULL
       OR JSONB_TYPEOF(p_new_quality_assessment) <> 'object'
       OR NULLIF(p_new_quality_assessment->>'model_version', '') IS NULL
     ) THEN
    RAISE EXCEPTION 'VERIFICATION_AI_ASSESSMENT_REQUIRED';
  END IF;
  IF NOT v_supported AND p_new_quality_assessment IS NOT NULL THEN
    RAISE EXCEPTION 'VERIFICATION_MANUAL_INSPECTION_REQUIRED';
  END IF;
  IF p_decision = 'approved' AND (
       p_identity_matches IS DISTINCT FROM TRUE
       OR p_measured_quantity IS DISTINCT FROM v_item.quantity
     ) THEN
    RAISE EXCEPTION 'VERIFICATION_DISCREPANCY_REQUIRES_REJECTION';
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

CREATE OR REPLACE FUNCTION public.record_marketplace_consignment_resolution(
  p_actor_id UUID,
  p_order_id UUID,
  p_order_item_id UUID,
  p_resolution TEXT,
  p_notes TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := p_actor_id;
  v_role TEXT;
  v_event public.consignment_resolution_events%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_item public.order_items%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  SELECT role INTO v_role FROM public.users WHERE id = v_user_id FOR SHARE;
  IF v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'VERIFICATION_ROLE_REQUIRED';
  END IF;
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;
  IF v_order.status IN ('shipped', 'delivered')
     OR v_order.dispatch_confirmed_at IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM public.logistics_routes AS lr
       WHERE lr.order_id = p_order_id AND lr.dispatch_snapshot IS TRUE
     ) THEN
    RAISE EXCEPTION 'VERIFICATION_RESOLUTION_DISPATCH_LOCKED';
  END IF;
  SELECT * INTO v_item
  FROM public.order_items
  WHERE id = p_order_item_id AND order_id = p_order_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VERIFICATION_ALLOCATION_NOT_FOUND';
  END IF;
  IF p_resolution NOT IN ('replacement_requested', 'resolved')
     OR NULLIF(BTRIM(p_notes), '') IS NULL THEN
    RAISE EXCEPTION 'VERIFICATION_RESOLUTION_INVALID';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.consignment_verifications AS cv
    WHERE cv.order_id = p_order_id
      AND cv.order_item_id = p_order_item_id
      AND cv.decision = 'rejected'
  ) THEN
    RAISE EXCEPTION 'VERIFICATION_REJECTION_REQUIRED';
  END IF;

  INSERT INTO public.consignment_resolution_events (
    order_id, order_item_id, actor_id, resolution, notes
  )
  VALUES (p_order_id, p_order_item_id, v_user_id, p_resolution, BTRIM(p_notes))
  RETURNING * INTO v_event;

  RETURN JSONB_BUILD_OBJECT(
    'id', v_event.id,
    'order_id', v_event.order_id,
    'order_item_id', v_event.order_item_id,
    'resolution', v_event.resolution,
    'created_at', v_event.created_at
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.block_dispatch_without_verified_consignments()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_snapshot JSONB;
  v_authoritative_snapshot JSONB;
BEGIN
  IF NEW.status = 'shipped' AND OLD.status IS DISTINCT FROM 'shipped' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.order_items AS oi WHERE oi.order_id = NEW.id
    ) OR EXISTS (
      SELECT 1
      FROM public.order_items AS oi
      LEFT JOIN LATERAL (
        SELECT cv.decision
        FROM public.consignment_verifications AS cv
        WHERE cv.order_id = oi.order_id AND cv.order_item_id = oi.id
        ORDER BY cv.verified_at DESC, cv.id DESC
        LIMIT 1
      ) AS latest ON TRUE
      WHERE oi.order_id = NEW.id
        AND latest.decision IS DISTINCT FROM 'approved'
    ) THEN
      RAISE EXCEPTION 'DISPATCH_REQUIRES_VERIFIED_CONSIGNMENTS';
    END IF;

    SELECT lr.route_data
    INTO v_snapshot
    FROM public.logistics_routes AS lr
    WHERE lr.order_id = NEW.id
      AND lr.dispatch_snapshot IS TRUE
    FOR SHARE;
    IF v_snapshot IS NULL
       OR JSONB_TYPEOF(v_snapshot->'verification_snapshot') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'DISPATCH_REQUIRES_VERIFICATION_SNAPSHOT';
    END IF;

    SELECT COALESCE(
      JSONB_AGG(
        JSONB_BUILD_OBJECT(
          'id', cv.id,
          'order_item_id', cv.order_item_id,
          'farmer_id', cv.farmer_id,
          'verifier_user_id', cv.verifier_user_id,
          'verification_point_id', cv.verification_point_id,
          'location_type', cv.location_type,
          'location_name', cv.location_name,
          'location_address', cv.location_address,
          'location_lat', cv.location_lat,
          'location_lng', cv.location_lng,
          'device_lat', cv.device_lat,
          'device_lng', cv.device_lng,
          'verified_at', cv.verified_at,
          'decision', cv.decision,
          'declared_product_name', cv.declared_product_name,
          'observed_product_name', cv.observed_product_name,
          'identity_matches', cv.identity_matches,
          'declared_quantity', cv.declared_quantity,
          'measured_quantity', cv.measured_quantity,
          'quantity_unit', cv.quantity_unit,
          'manual_quality_notes', cv.manual_quality_notes,
          'remarks', cv.remarks,
          'original_quality_assessment', cv.original_quality_assessment,
          'new_quality_assessment', cv.new_quality_assessment,
          'evidence_sha256', cv.evidence_sha256,
          'blockchain_event', cv.blockchain_event
        )
        ORDER BY cv.order_item_id, cv.verified_at DESC, cv.id DESC
      ),
      '[]'::JSONB
    )
    INTO v_authoritative_snapshot
    FROM (
      SELECT DISTINCT ON (cv.order_item_id) cv.*
      FROM public.consignment_verifications AS cv
      WHERE cv.order_id = NEW.id
      ORDER BY cv.order_item_id, cv.verified_at DESC, cv.id DESC
    ) AS cv;

    IF v_snapshot->'verification_snapshot' IS DISTINCT FROM v_authoritative_snapshot THEN
      RAISE EXCEPTION 'DISPATCH_REQUIRES_VERIFICATION_SNAPSHOT';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM JSONB_ARRAY_ELEMENTS(v_authoritative_snapshot) AS entries(entry)
      WHERE entry->>'location_type' = 'registered_point'
        AND (
          NULLIF(entry->>'verification_point_id', '') IS NULL
          OR NOT EXISTS (
            SELECT 1
            FROM public.verification_points AS vp
            WHERE vp.id::TEXT = entry->>'verification_point_id'
              AND vp.is_active IS TRUE
              AND vp.authorized_verifier_id::TEXT = entry->>'verifier_user_id'
              AND ABS(vp.location_lat - (entry->>'location_lat')::NUMERIC) < 0.00000001
              AND ABS(vp.location_lng - (entry->>'location_lng')::NUMERIC) < 0.00000001
              AND 6371 * 2 * ASIN(
                SQRT(
                  POWER(SIN(RADIANS((entry->>'device_lat')::NUMERIC - vp.location_lat) / 2), 2)
                  + COS(RADIANS(vp.location_lat))
                  * COS(RADIANS((entry->>'device_lat')::NUMERIC))
                  * POWER(SIN(RADIANS((entry->>'device_lng')::NUMERIC - vp.location_lng) / 2), 2)
                )
              ) <= vp.max_device_distance_km
          )
        )
    ) THEN
      RAISE EXCEPTION 'DISPATCH_VERIFICATION_LOCATION_INVALID';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM JSONB_ARRAY_ELEMENTS(v_authoritative_snapshot) AS entries(entry)
      WHERE entry->>'location_type' = 'registered_point'
        AND NOT EXISTS (
          SELECT 1
          FROM JSONB_ARRAY_ELEMENTS(v_snapshot->'stops') AS stops(stop)
          WHERE stops.stop->>'type' = 'verification'
            AND stops.stop->>'verification_point_id' = entry->>'verification_point_id'
        )
    ) THEN
      RAISE EXCEPTION 'DISPATCH_VERIFICATION_POINT_SNAPSHOT_MISSING';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS orders_require_verified_consignments ON public.orders;
CREATE TRIGGER orders_require_verified_consignments
BEFORE UPDATE OF status ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.block_dispatch_without_verified_consignments();

CREATE OR REPLACE FUNCTION public.immutable_dispatch_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.dispatch_snapshot IS TRUE THEN
    RAISE EXCEPTION 'DISPATCH_ROUTE_SNAPSHOT_IMMUTABLE';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.dispatch_snapshot IS TRUE THEN
    RAISE EXCEPTION 'DISPATCH_ROUTE_SNAPSHOT_IMMUTABLE';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$function$;

CREATE TRIGGER logistics_dispatch_snapshots_are_immutable
BEFORE UPDATE OR DELETE ON public.logistics_routes
FOR EACH ROW
EXECUTE FUNCTION public.immutable_dispatch_snapshot();

CREATE OR REPLACE FUNCTION public.immutable_dispatch_route_stop()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_route_id UUID := CASE WHEN TG_OP = 'DELETE' THEN OLD.route_id ELSE NEW.route_id END;
  v_route_data JSONB;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.route_id IS DISTINCT FROM NEW.route_id THEN
      IF EXISTS (
        SELECT 1 FROM public.logistics_routes AS old_lr
        WHERE old_lr.id = OLD.route_id AND old_lr.dispatch_snapshot IS TRUE
      ) OR EXISTS (
        SELECT 1 FROM public.logistics_routes AS new_lr
        WHERE new_lr.id = NEW.route_id AND new_lr.dispatch_snapshot IS TRUE
      ) THEN
        RAISE EXCEPTION 'DISPATCH_ROUTE_SNAPSHOT_IMMUTABLE';
      END IF;
    END IF;
  END IF;

  SELECT lr.route_data INTO v_route_data
  FROM public.logistics_routes AS lr
  WHERE lr.id = v_route_id AND lr.dispatch_snapshot IS TRUE;
  IF FOUND THEN
    IF TG_OP = 'INSERT' THEN
      IF EXISTS (
        SELECT 1
        FROM public.route_stops AS existing
        WHERE existing.route_id = v_route_id
          AND existing.stop_order = NEW.stop_order
      ) THEN
        RAISE EXCEPTION 'DISPATCH_ROUTE_SNAPSHOT_IMMUTABLE';
      END IF;
      IF EXISTS (
        SELECT 1
        FROM JSONB_ARRAY_ELEMENTS(v_route_data->'stops') AS entries(entry)
        WHERE (entry->>'sequence')::INTEGER = NEW.stop_order
          AND entry->>'type' = NEW.type
          AND ABS(COALESCE((entry->'location'->>'lat')::NUMERIC, 999) - NEW.location_lat) < 0.00000001
          AND ABS(COALESCE((entry->'location'->>'lng')::NUMERIC, 999) - NEW.location_lng) < 0.00000001
      ) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'DISPATCH_ROUTE_SNAPSHOT_IMMUTABLE';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$function$;

CREATE TRIGGER dispatch_route_stops_are_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.route_stops
FOR EACH ROW
EXECUTE FUNCTION public.immutable_dispatch_route_stop();

CREATE OR REPLACE FUNCTION public.immutable_consignment_verification()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  RAISE EXCEPTION 'CONSIGNMENT_EVENT_IMMUTABLE';
END;
$function$;

CREATE TRIGGER consignment_verifications_are_immutable
BEFORE UPDATE OR DELETE ON public.consignment_verifications
FOR EACH ROW
EXECUTE FUNCTION public.immutable_consignment_verification();

CREATE TRIGGER consignment_resolution_events_are_immutable
BEFORE UPDATE OR DELETE ON public.consignment_resolution_events
FOR EACH ROW
EXECUTE FUNCTION public.immutable_consignment_verification();

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'agribridge-consignments',
  'agribridge-consignments',
  FALSE,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "Administrators upload consignment evidence"
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'agribridge-consignments' AND public.is_admin());
CREATE POLICY "Administrators read consignment evidence"
  ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'agribridge-consignments' AND public.is_admin());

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

ALTER FUNCTION public.record_marketplace_consignment_resolution(UUID, UUID, UUID, TEXT, TEXT)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_marketplace_consignment_resolution(UUID, UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_marketplace_consignment_resolution(UUID, UUID, UUID, TEXT, TEXT)
  TO service_role;

ALTER FUNCTION public.block_dispatch_without_verified_consignments() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.block_dispatch_without_verified_consignments()
  FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.validate_verification_point_verifier() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.validate_verification_point_verifier() FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.immutable_dispatch_snapshot() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.immutable_dispatch_snapshot() FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public.immutable_dispatch_route_stop() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.immutable_dispatch_route_stop() FROM PUBLIC, anon, authenticated;

COMMIT;
