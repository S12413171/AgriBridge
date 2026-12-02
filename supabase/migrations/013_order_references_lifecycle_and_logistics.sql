-- Add public order references, supplier-scoped fulfillment, auditable lifecycle
-- events, and caller-bound profile/routing functions.

BEGIN;

CREATE TABLE IF NOT EXISTS public.order_reference_counters (
  reference_date DATE PRIMARY KEY,
  last_value INTEGER NOT NULL CHECK (last_value > 0)
);

REVOKE ALL ON TABLE public.order_reference_counters FROM PUBLIC, anon, authenticated;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS order_reference TEXT;
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS dispatch_vehicle_capacity_kg NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS dispatch_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS dispatch_confirmed_by UUID REFERENCES public.users(id) ON DELETE SET NULL;

LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;

WITH existing_sequences AS (
  SELECT
    (created_at AT TIME ZONE 'UTC')::DATE AS reference_date,
    MAX(
      CASE
        WHEN order_reference ~ (
          '^AGB-' || TO_CHAR((created_at AT TIME ZONE 'UTC')::DATE, 'YYYYMMDD') || '-[0-9]+$'
        )
        THEN SPLIT_PART(order_reference, '-', 3)::INTEGER
      END
    ) AS last_number
  FROM public.orders
  WHERE order_reference IS NOT NULL
  GROUP BY (created_at AT TIME ZONE 'UTC')::DATE
), numbered_orders AS (
  SELECT
    orders.id,
    (orders.created_at AT TIME ZONE 'UTC')::DATE AS reference_date,
    COALESCE(existing_sequences.last_number, 0) + ROW_NUMBER() OVER (
      PARTITION BY (orders.created_at AT TIME ZONE 'UTC')::DATE
      ORDER BY orders.created_at, orders.id
    ) AS daily_number
  FROM public.orders AS orders
  LEFT JOIN existing_sequences
    ON existing_sequences.reference_date = (orders.created_at AT TIME ZONE 'UTC')::DATE
  WHERE orders.order_reference IS NULL
)
UPDATE public.orders AS orders
SET order_reference =
  'AGB-' || TO_CHAR(numbered_orders.reference_date, 'YYYYMMDD') || '-' ||
  CASE
    WHEN numbered_orders.daily_number < 10000
      THEN LPAD(numbered_orders.daily_number::TEXT, 4, '0')
    ELSE numbered_orders.daily_number::TEXT
  END
FROM numbered_orders
WHERE orders.id = numbered_orders.id
  AND orders.order_reference IS NULL;

INSERT INTO public.order_reference_counters (reference_date, last_value)
SELECT
  (created_at AT TIME ZONE 'UTC')::DATE,
  COALESCE(
    MAX(
      CASE
        WHEN order_reference ~ (
          '^AGB-' || TO_CHAR((created_at AT TIME ZONE 'UTC')::DATE, 'YYYYMMDD') || '-[0-9]+$'
        )
        THEN SPLIT_PART(order_reference, '-', 3)::INTEGER
      END
    ),
    COUNT(*)
  )::INTEGER
FROM public.orders
GROUP BY (created_at AT TIME ZONE 'UTC')::DATE
ON CONFLICT (reference_date) DO UPDATE
SET last_value = GREATEST(
  public.order_reference_counters.last_value,
  EXCLUDED.last_value
);

ALTER TABLE public.orders ALTER COLUMN order_reference SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS orders_order_reference_key ON public.orders(order_reference);
GRANT SELECT (order_reference) ON TABLE public.orders TO authenticated;

CREATE OR REPLACE FUNCTION public.next_order_reference(p_reference_date DATE)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_number INTEGER;
BEGIN
  INSERT INTO public.order_reference_counters AS counters (reference_date, last_value)
  VALUES (p_reference_date, 1)
  ON CONFLICT (reference_date) DO UPDATE
  SET last_value = counters.last_value + 1
  RETURNING last_value INTO v_number;

  RETURN 'AGB-' || TO_CHAR(p_reference_date, 'YYYYMMDD') || '-' ||
    CASE
      WHEN v_number < 10000 THEN LPAD(v_number::TEXT, 4, '0')
      ELSE v_number::TEXT
    END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_order_reference_and_delivery_location()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_latitude NUMERIC;
  v_longitude NUMERIC;
  v_address TEXT;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.order_reference IS DISTINCT FROM OLD.order_reference THEN
      RAISE EXCEPTION 'ORDER_REFERENCE_IMMUTABLE';
    END IF;
    RETURN NEW;
  END IF;

  SELECT b.location_lat, b.location_lng, b.address
  INTO v_latitude, v_longitude, v_address
  FROM public.buyers AS b
  WHERE b.id = NEW.buyer_id;

  IF FOUND THEN
    NEW.delivery_lat := v_latitude;
    NEW.delivery_lng := v_longitude;
    NEW.delivery_address := COALESCE(NULLIF(BTRIM(v_address), ''), NEW.delivery_address);
  END IF;

  NEW.order_reference := public.next_order_reference(
    COALESCE((NEW.created_at AT TIME ZONE 'UTC')::DATE, CURRENT_DATE)
  );
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS orders_set_reference_and_profile_delivery ON public.orders;
CREATE TRIGGER orders_set_reference_and_profile_delivery
BEFORE INSERT OR UPDATE OF order_reference ON public.orders
FOR EACH ROW
EXECUTE FUNCTION public.set_order_reference_and_delivery_location();

CREATE TABLE IF NOT EXISTS public.order_supplier_allocations (
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  farmer_id UUID NOT NULL REFERENCES public.farmers(id) ON DELETE RESTRICT,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN (
      'pending', 'confirmed', 'processing', 'ready_for_pickup',
      'shipped', 'delivered', 'cancelled', 'rejected'
    )),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  PRIMARY KEY (order_id, farmer_id)
);

LOCK TABLE public.order_items IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.order_supplier_allocations (order_id, farmer_id, status, updated_at)
SELECT DISTINCT
  oi.order_id,
  oi.farmer_id,
  o.status,
  o.updated_at
FROM public.order_items AS oi
JOIN public.orders AS o ON o.id = oi.order_id
ON CONFLICT (order_id, farmer_id) DO NOTHING;

CREATE INDEX IF NOT EXISTS order_supplier_allocations_farmer_status_idx
  ON public.order_supplier_allocations(farmer_id, status, order_id);

CREATE TABLE IF NOT EXISTS public.order_status_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  farmer_id UUID REFERENCES public.farmers(id) ON DELETE SET NULL,
  from_status VARCHAR(20),
  to_status VARCHAR(20) NOT NULL,
  actor_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  actor_role VARCHAR(20) CHECK (actor_role IN ('farmer', 'buyer', 'admin')),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notes TEXT,
  CHECK (from_status IS NULL OR from_status IN (
    'pending', 'confirmed', 'processing', 'ready_for_pickup',
    'shipped', 'delivered', 'cancelled', 'rejected'
  )),
  CHECK (to_status IN (
    'pending', 'confirmed', 'processing', 'ready_for_pickup',
    'shipped', 'delivered', 'cancelled', 'rejected'
  ))
);

CREATE INDEX IF NOT EXISTS order_status_history_order_changed_idx
  ON public.order_status_history(order_id, changed_at, id);

CREATE OR REPLACE FUNCTION public.can_access_order_allocation(
  p_order_id UUID,
  p_farmer_id UUID
)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND (
       public.is_admin()
       OR EXISTS (
         SELECT 1
         FROM public.orders AS o
         JOIN public.buyers AS b ON b.id = o.buyer_id
         WHERE o.id = p_order_id AND b.user_id = auth.uid()
       )
       OR EXISTS (
         SELECT 1
         FROM public.farmers AS f
         WHERE f.id = p_farmer_id AND f.user_id = auth.uid()
       )
     );
$function$;

ALTER TABLE public.order_supplier_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_status_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_supplier_allocations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.order_status_history FROM PUBLIC, anon, authenticated;
GRANT SELECT (order_id, farmer_id, status, updated_at, updated_by)
  ON TABLE public.order_supplier_allocations TO authenticated;
GRANT SELECT (id, order_id, farmer_id, from_status, to_status, actor_id, actor_role, changed_at, notes)
  ON TABLE public.order_status_history TO authenticated;

DROP POLICY IF EXISTS "Order participants can view their supplier allocations"
  ON public.order_supplier_allocations;
CREATE POLICY "Order participants can view their supplier allocations"
  ON public.order_supplier_allocations
  FOR SELECT TO authenticated
  USING (public.can_access_order_allocation(order_id, farmer_id));

DROP POLICY IF EXISTS "Order participants can view relevant status history"
  ON public.order_status_history;
CREATE POLICY "Order participants can view relevant status history"
  ON public.order_status_history
  FOR SELECT TO authenticated
  USING (public.can_access_order_allocation(order_id, farmer_id));

CREATE OR REPLACE FUNCTION public.create_order_supplier_allocation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_actor UUID;
  v_inserted_order_id UUID;
BEGIN
  INSERT INTO public.order_supplier_allocations (order_id, farmer_id, status)
  VALUES (NEW.order_id, NEW.farmer_id, 'pending')
  ON CONFLICT (order_id, farmer_id) DO NOTHING
  RETURNING order_id INTO v_inserted_order_id;

  IF v_inserted_order_id IS NOT NULL THEN
    SELECT b.user_id INTO v_actor
    FROM public.orders AS o
    JOIN public.buyers AS b ON b.id = o.buyer_id
    WHERE o.id = NEW.order_id;

    INSERT INTO public.order_status_history (
      order_id, farmer_id, from_status, to_status, actor_id, actor_role, changed_at
    )
    VALUES (NEW.order_id, NEW.farmer_id, NULL, 'pending', v_actor, 'buyer', NOW());
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS order_items_create_supplier_allocation ON public.order_items;
CREATE TRIGGER order_items_create_supplier_allocation
AFTER INSERT ON public.order_items
FOR EACH ROW
EXECUTE FUNCTION public.create_order_supplier_allocation();

CREATE OR REPLACE FUNCTION public.refresh_marketplace_order_status(p_order_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_status TEXT;
BEGIN
  SELECT CASE
    WHEN BOOL_AND(status = 'cancelled') THEN 'cancelled'
    WHEN BOOL_AND(status = 'rejected') THEN 'rejected'
    WHEN BOOL_AND(status = 'delivered') THEN 'delivered'
    WHEN BOOL_AND(status IN ('shipped', 'delivered')) THEN 'shipped'
    WHEN BOOL_AND(status IN ('ready_for_pickup', 'shipped', 'delivered')) THEN 'ready_for_pickup'
    WHEN BOOL_AND(status IN ('processing', 'ready_for_pickup', 'shipped', 'delivered')) THEN 'processing'
    WHEN BOOL_AND(status IN ('confirmed', 'processing', 'ready_for_pickup', 'shipped', 'delivered')) THEN 'confirmed'
    ELSE 'pending'
  END
  INTO v_status
  FROM public.order_supplier_allocations
  WHERE order_id = p_order_id;

  IF v_status IS NULL THEN
    RAISE EXCEPTION 'ORDER_ALLOCATIONS_NOT_FOUND';
  END IF;

  UPDATE public.orders
  SET status = v_status, updated_at = NOW()
  WHERE id = p_order_id;

  RETURN v_status;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_marketplace_order_status(
  p_order_id UUID,
  p_status TEXT,
  p_notes TEXT DEFAULT NULL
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
  v_farmer_id UUID;
  v_allocation public.order_supplier_allocations%ROWTYPE;
  v_item RECORD;
  v_new_order_status TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  SELECT u.role INTO v_role
  FROM public.users AS u
  WHERE u.id = v_user_id
  FOR SHARE;

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  SELECT o.* INTO v_order
  FROM public.orders AS o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;

  IF p_status IN ('confirmed', 'processing', 'ready_for_pickup') THEN
    IF v_role <> 'farmer' THEN
      RAISE EXCEPTION 'FARMER_STATUS_FORBIDDEN';
    END IF;

    SELECT f.id INTO v_farmer_id
    FROM public.farmers AS f
    WHERE f.user_id = v_user_id;

    SELECT a.* INTO v_allocation
    FROM public.order_supplier_allocations AS a
    WHERE a.order_id = p_order_id AND a.farmer_id = v_farmer_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'FORBIDDEN';
    END IF;

    IF NOT (
      (v_allocation.status = 'pending' AND p_status = 'confirmed')
      OR (v_allocation.status = 'confirmed' AND p_status = 'processing')
      OR (v_allocation.status = 'processing' AND p_status = 'ready_for_pickup')
    ) THEN
      RAISE EXCEPTION 'INVALID_STATUS_TRANSITION';
    END IF;

    INSERT INTO public.order_status_history (
      order_id, farmer_id, from_status, to_status, actor_id, actor_role, changed_at, notes
    )
    VALUES (
      p_order_id, v_farmer_id, v_allocation.status, p_status,
      v_user_id, v_role, NOW(), NULLIF(BTRIM(p_notes), '')
    );

    UPDATE public.order_supplier_allocations
    SET status = p_status, updated_at = NOW(), updated_by = v_user_id
    WHERE order_id = p_order_id AND farmer_id = v_farmer_id;

    v_new_order_status := public.refresh_marketplace_order_status(p_order_id);

    INSERT INTO public.notifications (user_id, type, title, message, related_order_id)
    SELECT b.user_id, 'status', 'Order Status Updated',
           'Order ' || v_order.order_reference || ' allocation status is now ' || p_status,
           p_order_id
    FROM public.buyers AS b
    WHERE b.id = v_order.buyer_id;

  ELSIF p_status = 'shipped' THEN
    RAISE EXCEPTION 'USE_DISPATCH_CONFIRMATION_ENDPOINT';
  ELSIF p_status = 'delivered' THEN
    IF v_role <> 'buyer' OR NOT EXISTS (
      SELECT 1 FROM public.buyers AS b
      WHERE b.id = v_order.buyer_id AND b.user_id = v_user_id
    ) THEN
      RAISE EXCEPTION 'CUSTOMER_STATUS_FORBIDDEN';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public.order_supplier_allocations AS a
      WHERE a.order_id = p_order_id
    ) OR EXISTS (
      SELECT 1
      FROM public.order_supplier_allocations AS a
      WHERE a.order_id = p_order_id AND a.status <> 'shipped'
    ) THEN
      RAISE EXCEPTION 'RECEIPT_CONFIRMATION_REQUIRES_SHIPPED_ORDER';
    END IF;

    INSERT INTO public.order_status_history (
      order_id, farmer_id, from_status, to_status, actor_id, actor_role, changed_at, notes
    )
    SELECT p_order_id, a.farmer_id, a.status, 'delivered',
           v_user_id, v_role, NOW(), NULLIF(BTRIM(p_notes), '')
    FROM public.order_supplier_allocations AS a
    WHERE a.order_id = p_order_id;

    UPDATE public.order_supplier_allocations
    SET status = 'delivered', updated_at = NOW(), updated_by = v_user_id
    WHERE order_id = p_order_id;

    v_new_order_status := public.refresh_marketplace_order_status(p_order_id);

    INSERT INTO public.notifications (user_id, type, title, message, related_order_id)
    SELECT f.user_id, 'status', 'Order Receipt Confirmed',
           'The buyer confirmed receipt of order ' || v_order.order_reference || '.',
           p_order_id
    FROM public.order_supplier_allocations AS a
    JOIN public.farmers AS f ON f.id = a.farmer_id
    WHERE a.order_id = p_order_id;

  ELSIF p_status = 'cancelled' THEN
    IF v_role <> 'buyer' OR NOT EXISTS (
      SELECT 1 FROM public.buyers AS b
      WHERE b.id = v_order.buyer_id AND b.user_id = v_user_id
    ) THEN
      RAISE EXCEPTION 'CUSTOMER_STATUS_FORBIDDEN';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public.order_supplier_allocations AS a
      WHERE a.order_id = p_order_id
    ) OR EXISTS (
      SELECT 1
      FROM public.order_supplier_allocations AS a
      WHERE a.order_id = p_order_id
        AND a.status NOT IN ('pending', 'confirmed', 'processing')
    ) THEN
      RAISE EXCEPTION 'INVALID_STATUS_TRANSITION';
    END IF;

    FOR v_item IN
      SELECT oi.product_id, oi.quantity, p.quantity AS current_quantity,
             p.availability_manually_disabled
      FROM public.order_items AS oi
      JOIN public.products AS p ON p.id = oi.product_id
      WHERE oi.order_id = p_order_id
      ORDER BY p.id
      FOR UPDATE OF p
    LOOP
      UPDATE public.products
      SET quantity = v_item.current_quantity + v_item.quantity,
          is_available =
            NOT v_item.availability_manually_disabled
            AND (v_item.current_quantity + v_item.quantity) > 0
      WHERE id = v_item.product_id;
    END LOOP;

    INSERT INTO public.order_status_history (
      order_id, farmer_id, from_status, to_status, actor_id, actor_role, changed_at, notes
    )
    SELECT p_order_id, a.farmer_id, a.status, 'cancelled',
           v_user_id, v_role, NOW(), NULLIF(BTRIM(p_notes), '')
    FROM public.order_supplier_allocations AS a
    WHERE a.order_id = p_order_id;

    UPDATE public.order_supplier_allocations
    SET status = 'cancelled', updated_at = NOW(), updated_by = v_user_id
    WHERE order_id = p_order_id;

    v_new_order_status := public.refresh_marketplace_order_status(p_order_id);

    INSERT INTO public.notifications (user_id, type, title, message, related_order_id)
    SELECT f.user_id, 'status', 'Order Cancelled',
           'Order ' || v_order.order_reference || ' was cancelled by the buyer.',
           p_order_id
    FROM public.order_supplier_allocations AS a
    JOIN public.farmers AS f ON f.id = a.farmer_id
    WHERE a.order_id = p_order_id;
  ELSE
    RAISE EXCEPTION 'INVALID_STATUS_TRANSITION';
  END IF;

  UPDATE public.orders
  SET notes = COALESCE(NULLIF(BTRIM(p_notes), ''), notes),
      updated_at = NOW()
  WHERE id = p_order_id;

  RETURN JSONB_BUILD_OBJECT(
    'id', p_order_id,
    'order_reference', v_order.order_reference,
    'status', v_new_order_status
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.confirm_marketplace_dispatch(
  p_order_id UUID,
  p_vehicle_capacity_kg NUMERIC,
  p_notes TEXT DEFAULT NULL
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

  SELECT o.* INTO v_order
  FROM public.orders AS o
  WHERE o.id = p_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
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

  INSERT INTO public.order_status_history (
    order_id, farmer_id, from_status, to_status, actor_id, actor_role, changed_at, notes
  )
  SELECT p_order_id, a.farmer_id, a.status, 'shipped',
         v_user_id, v_role, NOW(), NULLIF(BTRIM(p_notes), '')
  FROM public.order_supplier_allocations AS a
  WHERE a.order_id = p_order_id;

  UPDATE public.order_supplier_allocations
  SET status = 'shipped', updated_at = NOW(), updated_by = v_user_id
  WHERE order_id = p_order_id;

  UPDATE public.orders
  SET status = 'shipped',
      dispatch_vehicle_capacity_kg = p_vehicle_capacity_kg,
      dispatch_confirmed_at = NOW(),
      dispatch_confirmed_by = v_user_id,
      notes = COALESCE(NULLIF(BTRIM(p_notes), ''), notes),
      updated_at = NOW()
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
    'status', 'shipped',
    'vehicle_capacity_kg', p_vehicle_capacity_kg,
    'load_kg', v_total_weight_kg
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.current_farmer_order_capabilities(p_order_ids UUID[])
RETURNS TABLE(order_id UUID, can_update_status BOOLEAN)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
  SELECT a.order_id, a.status IN ('pending', 'confirmed', 'processing') AS can_update_status
  FROM public.order_supplier_allocations AS a
  JOIN public.farmers AS f ON f.id = a.farmer_id
  JOIN public.users AS u ON u.id = auth.uid() AND u.role = 'farmer'
  WHERE a.order_id = ANY(COALESCE(p_order_ids, ARRAY[]::UUID[]))
    AND f.user_id = auth.uid();
$function$;

CREATE OR REPLACE FUNCTION public.current_profile_location()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_role TEXT;
  v_profile JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  SELECT role INTO v_role FROM public.users WHERE id = v_user_id;
  IF v_role = 'farmer' THEN
    SELECT JSONB_BUILD_OBJECT(
      'address', address, 'district', district, 'state', state, 'pincode', pincode,
      'latitude', location_lat, 'longitude', location_lng
    ) INTO v_profile
    FROM public.farmers WHERE user_id = v_user_id;
  ELSIF v_role = 'buyer' THEN
    SELECT JSONB_BUILD_OBJECT(
      'address', address, 'district', district, 'state', state, 'pincode', pincode,
      'latitude', location_lat, 'longitude', location_lng
    ) INTO v_profile
    FROM public.buyers WHERE user_id = v_user_id;
  ELSE
    RAISE EXCEPTION 'PROFILE_ROLE_REQUIRED';
  END IF;

  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND';
  END IF;
  RETURN v_profile;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_current_profile_location(
  p_latitude DOUBLE PRECISION,
  p_longitude DOUBLE PRECISION,
  p_address TEXT,
  p_district TEXT,
  p_state TEXT,
  p_pincode TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_role TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  IF (p_latitude IS NULL) <> (p_longitude IS NULL) THEN
    RAISE EXCEPTION 'COORDINATE_PAIR_REQUIRED';
  END IF;
  IF p_latitude IS NOT NULL AND
     (
       p_latitude::TEXT IN ('NaN', 'Infinity', '-Infinity')
       OR p_longitude::TEXT IN ('NaN', 'Infinity', '-Infinity')
       OR p_latitude < -90 OR p_latitude > 90 OR p_longitude < -180 OR p_longitude > 180
     ) THEN
    RAISE EXCEPTION 'INVALID_COORDINATES';
  END IF;

  SELECT role INTO v_role FROM public.users WHERE id = v_user_id FOR SHARE;
  IF v_role = 'farmer' THEN
    UPDATE public.farmers
    SET location_lat = p_latitude,
        location_lng = p_longitude,
        address = NULLIF(BTRIM(p_address), ''),
        district = NULLIF(BTRIM(p_district), ''),
        state = NULLIF(BTRIM(p_state), ''),
        pincode = NULLIF(BTRIM(p_pincode), ''),
        updated_at = NOW()
    WHERE user_id = v_user_id;
  ELSIF v_role = 'buyer' THEN
    UPDATE public.buyers
    SET location_lat = p_latitude,
        location_lng = p_longitude,
        address = NULLIF(BTRIM(p_address), ''),
        district = NULLIF(BTRIM(p_district), ''),
        state = NULLIF(BTRIM(p_state), ''),
        pincode = NULLIF(BTRIM(p_pincode), ''),
        updated_at = NOW()
    WHERE user_id = v_user_id;
  ELSE
    RAISE EXCEPTION 'PROFILE_ROLE_REQUIRED';
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND';
  END IF;

  RETURN public.current_profile_location();
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_marketplace_order_route_context(p_order_id UUID)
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
  IF v_role NOT IN ('buyer', 'admin') THEN
    RAISE EXCEPTION 'ROUTE_ACCESS_FORBIDDEN';
  END IF;

  SELECT JSONB_BUILD_OBJECT(
    'order_id', o.id,
    'order_reference', o.order_reference,
    'status', o.status,
    'delivery', JSONB_BUILD_OBJECT(
      'buyer_id', b.id,
      'buyer_name', b.name,
      'address', COALESCE(
        NULLIF(BTRIM(b.address), ''),
        NULLIF(BTRIM(o.delivery_address), ''),
        NULLIF(BTRIM(CONCAT_WS(', ', b.district, b.state, b.pincode)), '')
      ),
      'lat', b.location_lat,
      'lng', b.location_lng
    ),
    'suppliers', COALESCE((
      SELECT JSONB_AGG(
        JSONB_BUILD_OBJECT(
          'farmer_id', f.id,
          'farmer_name', f.name,
          'address', COALESCE(
            NULLIF(BTRIM(f.address), ''),
            NULLIF(BTRIM(CONCAT_WS(', ', f.district, f.state, f.pincode)), '')
          ),
          'lat', f.location_lat,
          'lng', f.location_lng,
          'allocations', (
            SELECT JSONB_AGG(JSONB_BUILD_OBJECT(
              'product_name', p.name,
              'variety', p.variety,
              'quantity', oi.quantity,
              'unit', oi.unit
            ) ORDER BY p.name, oi.id)
            FROM public.order_items AS oi
            JOIN public.products AS p ON p.id = oi.product_id
            WHERE oi.order_id = o.id AND oi.farmer_id = f.id
          )
        )
        ORDER BY f.name, f.id
      )
      FROM (
        SELECT DISTINCT oi.farmer_id
        FROM public.order_items AS oi
        WHERE oi.order_id = o.id
      ) AS suppliers
      JOIN public.farmers AS f ON f.id = suppliers.farmer_id
    ), '[]'::JSONB)
  )
  INTO v_context
  FROM public.orders AS o
  JOIN public.buyers AS b ON b.id = o.buyer_id
  WHERE o.id = p_order_id
    AND (
      v_role = 'admin'
      OR EXISTS (
        SELECT 1 FROM public.buyers AS owned_buyer
        WHERE owned_buyer.id = o.buyer_id AND owned_buyer.user_id = v_user_id
      )
    );

  IF v_context IS NULL THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;
  RETURN v_context;
END;
$function$;

CREATE OR REPLACE FUNCTION public.add_order_reference_to_notification()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_order_reference TEXT;
BEGIN
  IF NEW.related_order_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT order_reference INTO v_order_reference
  FROM public.orders WHERE id = NEW.related_order_id;
  IF v_order_reference IS NOT NULL THEN
    NEW.message := REPLACE(NEW.message, NEW.related_order_id::TEXT, v_order_reference);
    IF POSITION(v_order_reference IN NEW.message) = 0 THEN
      NEW.message := 'Order ' || v_order_reference || ': ' || NEW.message;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS notifications_add_order_reference ON public.notifications;
CREATE TRIGGER notifications_add_order_reference
BEFORE INSERT ON public.notifications
FOR EACH ROW
EXECUTE FUNCTION public.add_order_reference_to_notification();

UPDATE public.notifications AS notifications
SET message = CASE
  WHEN POSITION(orders.order_reference IN notifications.message) = 0
    THEN 'Order ' || orders.order_reference || ': '
         || REPLACE(notifications.message, orders.id::TEXT, orders.order_reference)
  ELSE REPLACE(notifications.message, orders.id::TEXT, orders.order_reference)
END
FROM public.orders AS orders
WHERE notifications.related_order_id = orders.id
  AND (
    POSITION(orders.order_reference IN notifications.message) = 0
    OR POSITION(orders.id::TEXT IN notifications.message) > 0
  );

-- These seed values are the known demo map coordinates for Nashik-labelled
-- farmers, but they point to Mumbai. Clear only these exact mismatched values;
-- the farmer must set a verified pickup point before routing can use it.
UPDATE public.farmers
SET location_lat = NULL, location_lng = NULL, updated_at = NOW()
WHERE LOWER(BTRIM(district)) = 'nashik'
  AND (
    (location_lat = 19.0760 AND location_lng = 72.8777)
    OR (location_lat = 19.0860 AND location_lng = 72.8877)
  );

ALTER FUNCTION public.next_order_reference(DATE) OWNER TO postgres;
ALTER FUNCTION public.set_order_reference_and_delivery_location() OWNER TO postgres;
ALTER FUNCTION public.can_access_order_allocation(UUID, UUID) OWNER TO postgres;
ALTER FUNCTION public.create_order_supplier_allocation() OWNER TO postgres;
ALTER FUNCTION public.refresh_marketplace_order_status(UUID) OWNER TO postgres;
ALTER FUNCTION public.update_marketplace_order_status(UUID, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.confirm_marketplace_dispatch(UUID, NUMERIC, TEXT) OWNER TO postgres;
ALTER FUNCTION public.current_farmer_order_capabilities(UUID[]) OWNER TO postgres;
ALTER FUNCTION public.current_profile_location() OWNER TO postgres;
ALTER FUNCTION public.update_current_profile_location(DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.get_marketplace_order_route_context(UUID) OWNER TO postgres;
ALTER FUNCTION public.add_order_reference_to_notification() OWNER TO postgres;

REVOKE ALL ON FUNCTION public.next_order_reference(DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_order_reference_and_delivery_location() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.can_access_order_allocation(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_order_supplier_allocation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refresh_marketplace_order_status(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_marketplace_order_status(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_marketplace_dispatch(UUID, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.current_farmer_order_capabilities(UUID[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.current_profile_location() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_current_profile_location(DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_marketplace_order_route_context(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.add_order_reference_to_notification() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.can_access_order_allocation(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_marketplace_order_status(UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_marketplace_dispatch(UUID, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_farmer_order_capabilities(UUID[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_profile_location() TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_current_profile_location(DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_marketplace_order_route_context(UUID) TO authenticated;

COMMIT;
