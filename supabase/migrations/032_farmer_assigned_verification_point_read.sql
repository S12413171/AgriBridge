BEGIN;

CREATE OR REPLACE FUNCTION public.get_marketplace_farmer_verification_points(
  p_order_ids UUID[]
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
  v_farmer_id UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;
  SELECT role INTO v_role FROM public.users WHERE id = v_user_id;
  IF v_role IS DISTINCT FROM 'farmer' THEN
    RAISE EXCEPTION 'VERIFICATION_FARMER_REQUIRED';
  END IF;

  v_farmer_id := public.current_farmer_profile_id();
  IF v_farmer_id IS NULL THEN
    RAISE EXCEPTION 'FARMER_PROFILE_NOT_FOUND';
  END IF;

  RETURN COALESCE((
    SELECT JSONB_AGG(JSONB_BUILD_OBJECT(
      'order_id', allocation.order_id,
      'verification_point', JSONB_BUILD_OBJECT(
        'name', point.name,
        'address', point.address,
        'location_lat', point.location_lat,
        'location_lng', point.location_lng
      )
    ) ORDER BY allocation.order_id)
    FROM public.order_supplier_allocations AS allocation
    JOIN public.verification_points AS point
      ON point.id = allocation.verification_point_id
    WHERE allocation.farmer_id = v_farmer_id
      AND allocation.verification_point_id IS NOT NULL
      AND allocation.order_id = ANY(COALESCE(p_order_ids, ARRAY[]::UUID[]))
      AND EXISTS (
        SELECT 1
        FROM public.order_items AS item
        WHERE item.order_id = allocation.order_id
          AND item.farmer_id = v_farmer_id
      )
  ), '[]'::JSONB);
END;
$function$;

ALTER FUNCTION public.get_marketplace_farmer_verification_points(UUID[])
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_marketplace_farmer_verification_points(UUID[])
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_marketplace_farmer_verification_points(UUID[])
  TO authenticated;

COMMIT;
