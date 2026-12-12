BEGIN;

ALTER TABLE public.order_supplier_allocations
  ADD COLUMN IF NOT EXISTS verification_point_id UUID
    REFERENCES public.verification_points(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS verification_point_assigned_by UUID
    REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS verification_point_assigned_at TIMESTAMPTZ;

GRANT SELECT (
  verification_point_id,
  verification_point_assigned_by,
  verification_point_assigned_at
) ON TABLE public.order_supplier_allocations TO authenticated;

CREATE OR REPLACE FUNCTION public.get_marketplace_supplier_verification_points(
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
  v_result JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  SELECT role INTO v_role FROM public.users WHERE id = v_user_id;
  IF v_role IS NULL OR v_role NOT IN ('buyer', 'admin') THEN
    RAISE EXCEPTION 'VERIFICATION_CONTEXT_FORBIDDEN';
  END IF;
  IF v_role = 'admin' AND NOT public.is_admin_face_authorized() THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;

  SELECT JSONB_BUILD_OBJECT(
    'order_id', order_record.id,
    'supplier_assignments', COALESCE((
      SELECT JSONB_AGG(JSONB_BUILD_OBJECT(
        'farmer_id', allocation.farmer_id,
        'id', allocation.verification_point_id,
        'verification_point_id', allocation.verification_point_id,
        'assigned_by', allocation.verification_point_assigned_by,
        'assigned_at', allocation.verification_point_assigned_at,
        'authorized_verifier_id', point.authorized_verifier_id,
        'name', point.name,
        'address', point.address,
        'lat', point.location_lat,
        'lng', point.location_lng,
        'is_active', point.is_active
      ) ORDER BY farmer.name, allocation.farmer_id)
      FROM public.order_supplier_allocations AS allocation
      JOIN public.farmers AS farmer ON farmer.id = allocation.farmer_id
      LEFT JOIN public.verification_points AS point
        ON point.id = allocation.verification_point_id
      WHERE allocation.order_id = order_record.id
        AND allocation.verification_point_id IS NOT NULL
    ), '[]'::JSONB)
  )
  INTO v_result
  FROM public.orders AS order_record
  WHERE order_record.id = p_order_id
    AND (
      v_role = 'admin'
      OR EXISTS (
        SELECT 1 FROM public.buyers AS buyer
        WHERE buyer.id = order_record.buyer_id
          AND buyer.user_id = v_user_id
      )
    );

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.assign_marketplace_verification_points(
  p_order_id UUID,
  p_assignments JSONB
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
  v_assignment JSONB;
  v_farmer_id UUID;
  v_verification_point_id UUID;
  v_assigned_count INTEGER := 0;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  SELECT role INTO v_role FROM public.users WHERE id = v_user_id FOR SHARE;
  IF v_role IS DISTINCT FROM 'admin' OR NOT public.is_admin_face_authorized() THEN
    RAISE EXCEPTION 'VERIFICATION_ROLE_REQUIRED';
  END IF;
  IF JSONB_TYPEOF(p_assignments) IS DISTINCT FROM 'array'
     OR JSONB_ARRAY_LENGTH(p_assignments) = 0 THEN
    RAISE EXCEPTION 'VERIFICATION_ASSIGNMENT_INPUT_INVALID';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;
  IF v_order.status <> 'ready_for_pickup'
     OR v_order.dispatch_confirmed_at IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM public.logistics_routes AS route
       WHERE route.order_id = p_order_id AND route.dispatch_snapshot IS TRUE
     ) THEN
    RAISE EXCEPTION 'VERIFICATION_ASSIGNMENT_ORDER_LOCKED';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM JSONB_ARRAY_ELEMENTS(p_assignments) AS entry(value)
    WHERE JSONB_TYPEOF(entry.value) IS DISTINCT FROM 'object'
       OR COALESCE(entry.value->>'farmer_id', '') !~
         '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR COALESCE(entry.value->>'verification_point_id', '') !~
         '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) OR EXISTS (
    SELECT 1
    FROM JSONB_ARRAY_ELEMENTS(p_assignments) AS entry(value)
    GROUP BY entry.value->>'farmer_id'
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'VERIFICATION_ASSIGNMENT_INPUT_INVALID';
  END IF;

  FOR v_assignment IN SELECT value FROM JSONB_ARRAY_ELEMENTS(p_assignments)
  LOOP
    v_farmer_id := (v_assignment->>'farmer_id')::UUID;
    v_verification_point_id := (v_assignment->>'verification_point_id')::UUID;

    IF NOT EXISTS (
      SELECT 1 FROM public.order_supplier_allocations AS allocation
      WHERE allocation.order_id = p_order_id
        AND allocation.farmer_id = v_farmer_id
        AND allocation.status = 'ready_for_pickup'
    ) THEN
      RAISE EXCEPTION 'VERIFICATION_ASSIGNMENT_ALLOCATION_INVALID';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.order_items AS item
      JOIN public.consignment_verifications AS verification
        ON verification.order_item_id = item.id
      WHERE item.order_id = p_order_id
        AND item.farmer_id = v_farmer_id
    ) THEN
      RAISE EXCEPTION 'VERIFICATION_ASSIGNMENT_ALREADY_VERIFIED';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.verification_points AS point
      WHERE point.id = v_verification_point_id
        AND point.is_active IS TRUE
        AND point.authorized_verifier_id = v_user_id
    ) THEN
      RAISE EXCEPTION 'VERIFICATION_POINT_NOT_AUTHORIZED';
    END IF;

    UPDATE public.order_supplier_allocations
    SET verification_point_id = v_verification_point_id,
        verification_point_assigned_by = v_user_id,
        verification_point_assigned_at = v_now,
        updated_at = v_now,
        updated_by = v_user_id
    WHERE order_id = p_order_id AND farmer_id = v_farmer_id;
    v_assigned_count := v_assigned_count + 1;
  END LOOP;

  RETURN JSONB_BUILD_OBJECT(
    'order_id', p_order_id,
    'assigned_count', v_assigned_count,
    'assigned_at', v_now
  );
END;
$function$;

ALTER FUNCTION public.assign_marketplace_verification_points(UUID, JSONB)
  OWNER TO postgres;
ALTER FUNCTION public.get_marketplace_supplier_verification_points(UUID)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assign_marketplace_verification_points(UUID, JSONB)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_marketplace_supplier_verification_points(UUID)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_marketplace_verification_points(UUID, JSONB)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_marketplace_supplier_verification_points(UUID)
  TO authenticated;

DO $migration$
DECLARE
  v_function_definition TEXT;
  v_original_definition TEXT;
BEGIN
  v_function_definition := pg_get_functiondef(
    'public.confirm_marketplace_dispatch_with_route_legacy(uuid,numeric,text,jsonb)'::REGPROCEDURE
  );
  v_original_definition := v_function_definition;
  v_function_definition := REPLACE(
    v_function_definition,
    'CASE WHEN v_verification_count > 0 THEN 1 ELSE 0 END',
    'v_verification_count'
  );
  v_function_definition := REPLACE(
    v_function_definition,
    'OR v_verification_count > 1',
    ''
  );
  v_function_definition := REPLACE(
    v_function_definition,
    'JOIN public.verification_points AS vp
      ON vp.id::TEXT = stop->>''verification_point_id''
    WHERE stop->>''type'' = ''verification''
      AND (',
    'LEFT JOIN public.verification_points AS vp
      ON vp.id::TEXT = stop->>''verification_point_id''
    WHERE stop->>''type'' = ''verification''
      AND ('
  );
  IF v_function_definition = v_original_definition
     OR POSITION('OR v_verification_count > 1' IN v_function_definition) > 0
     OR POSITION('CASE WHEN v_verification_count > 0 THEN 1 ELSE 0 END' IN v_function_definition) > 0
     OR POSITION('LEFT JOIN public.verification_points AS vp' IN v_function_definition) = 0 THEN
    RAISE EXCEPTION 'Unable to enable multiple assigned verification stops in the dispatch validator.';
  END IF;
  EXECUTE v_function_definition;
END;
$migration$;

COMMIT;
