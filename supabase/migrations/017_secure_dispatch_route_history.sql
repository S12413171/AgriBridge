BEGIN;

CREATE OR REPLACE FUNCTION public.get_marketplace_dispatch_route_snapshot(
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
  v_order_status TEXT;
  v_snapshot JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  SELECT u.role
  INTO v_role
  FROM public.users AS u
  WHERE u.id = v_user_id;

  IF v_role IS DISTINCT FROM 'buyer' AND v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'ROUTE_ACCESS_FORBIDDEN';
  END IF;

  SELECT o.status
  INTO v_order_status
  FROM public.orders AS o
  WHERE o.id = p_order_id
    AND (
      v_role = 'admin'
      OR EXISTS (
        SELECT 1
        FROM public.buyers AS b
        WHERE b.id = o.buyer_id
          AND b.user_id = v_user_id
      )
    );

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;
  IF v_order_status NOT IN ('shipped', 'delivered') THEN
    RAISE EXCEPTION 'ROUTE_SNAPSHOT_NOT_DISPATCHED';
  END IF;

  SELECT JSONB_BUILD_OBJECT(
    'route_data', lr.route_data,
    'dispatch_confirmed_at', lr.dispatch_confirmed_at,
    'vehicle_capacity_kg', lr.vehicle_capacity_kg
  )
  INTO v_snapshot
  FROM public.logistics_routes AS lr
  WHERE lr.order_id = p_order_id
    AND lr.dispatch_snapshot IS TRUE;

  RETURN v_snapshot;
END;
$function$;

ALTER FUNCTION public.get_marketplace_dispatch_route_snapshot(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_marketplace_dispatch_route_snapshot(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_marketplace_dispatch_route_snapshot(UUID)
  TO authenticated;

COMMIT;
