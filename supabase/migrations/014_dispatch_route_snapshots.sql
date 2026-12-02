BEGIN;

ALTER TABLE public.logistics_routes
  ADD COLUMN IF NOT EXISTS dispatch_snapshot BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS vehicle_capacity_kg NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS dispatch_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS dispatch_confirmed_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_lat NUMERIC(10, 8),
  ADD COLUMN IF NOT EXISTS delivery_lng NUMERIC(11, 8),
  ADD COLUMN IF NOT EXISTS delivery_address TEXT;

ALTER TABLE public.route_stops
  ADD COLUMN IF NOT EXISTS stop_name TEXT,
  ADD COLUMN IF NOT EXISTS quantity_by_unit JSONB NOT NULL DEFAULT '{}'::JSONB,
  ADD COLUMN IF NOT EXISTS products JSONB NOT NULL DEFAULT '[]'::JSONB,
  ADD COLUMN IF NOT EXISTS cumulative_load_kg NUMERIC(12, 3),
  ADD COLUMN IF NOT EXISTS verification_point_id UUID;

ALTER TABLE public.route_stops DROP CONSTRAINT IF EXISTS route_stops_type_check;
ALTER TABLE public.route_stops
  ADD CONSTRAINT route_stops_type_check
  CHECK (type IN ('pickup', 'delivery', 'verification'));

GRANT SELECT (verification_point_id) ON TABLE public.route_stops TO authenticated;

CREATE UNIQUE INDEX IF NOT EXISTS logistics_routes_one_dispatch_snapshot_per_order
  ON public.logistics_routes(order_id)
  WHERE dispatch_snapshot IS TRUE;

GRANT SELECT (
  id,
  order_id,
  route_type,
  total_distance,
  estimated_duration,
  route_data,
  cost,
  created_at,
  dispatch_snapshot,
  vehicle_capacity_kg,
  dispatch_confirmed_at,
  dispatch_confirmed_by,
  delivery_lat,
  delivery_lng,
  delivery_address
) ON TABLE public.logistics_routes TO authenticated;

GRANT SELECT (
  stop_name,
  quantity_by_unit,
  products,
  cumulative_load_kg,
  verification_point_id
) ON TABLE public.route_stops TO authenticated;

DROP POLICY IF EXISTS "Administrators can view dispatch route snapshots"
  ON public.logistics_routes;
CREATE POLICY "Administrators can view dispatch route snapshots"
  ON public.logistics_routes
  FOR SELECT TO authenticated
  USING (
    dispatch_snapshot IS TRUE
    AND EXISTS (
      SELECT 1
      FROM public.users AS u
      WHERE u.id = auth.uid() AND u.role = 'admin'
    )
  );

REVOKE ALL ON FUNCTION public.confirm_marketplace_dispatch(UUID, NUMERIC, TEXT)
  FROM PUBLIC, anon, authenticated;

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
    order_id,
    route_type,
    total_distance,
    estimated_duration,
    route_data,
    cost,
    dispatch_snapshot,
    vehicle_capacity_kg,
    dispatch_confirmed_at,
    dispatch_confirmed_by,
    delivery_lat,
    delivery_lng,
    delivery_address
  )
  VALUES (
    p_order_id,
    CASE WHEN v_supplier_count = 1 THEN 'direct' ELSE 'optimized' END,
    (p_route_data->>'total_distance_km')::NUMERIC,
    (p_route_data->>'estimated_duration_minutes')::INTEGER,
    p_route_data || JSONB_BUILD_OBJECT('dispatch_confirmed_at', v_now),
    0,
    TRUE,
    p_vehicle_capacity_kg,
    v_now,
    v_user_id,
    v_delivery_lat,
    v_delivery_lng,
    v_delivery_address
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
      cumulative_load_kg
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
      COALESCE(NULLIF(BTRIM(v_stop->>'farmer_name'), ''), NULLIF(BTRIM(v_stop->>'buyer_name'), '')),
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

ALTER FUNCTION public.confirm_marketplace_dispatch_with_route(UUID, NUMERIC, TEXT, JSONB)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_marketplace_dispatch_with_route(UUID, NUMERIC, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_marketplace_dispatch_with_route(UUID, NUMERIC, TEXT, JSONB)
  TO authenticated;

COMMIT;
