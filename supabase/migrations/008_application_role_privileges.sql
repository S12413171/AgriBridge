-- Application roles need SQL privileges in addition to the existing RLS policies.
-- Keep profile and marketplace reads column-scoped; the policies below only widen
-- row visibility where the existing application requires a related public field.

GRANT USAGE ON SCHEMA public TO anon, authenticated;

-- A signed-in user can read only the fields required to resolve their own role.
-- RLS continues to restrict rows to the user's own record or an administrator.
GRANT SELECT (id, role, is_verified) ON TABLE public.users TO authenticated;

-- Farmer profiles expose only the fields used for supplier matching.
-- Address, earnings, contact data, and auth user IDs remain unavailable.
GRANT SELECT (id, name, location_lat, location_lng, rating, total_orders)
  ON TABLE public.farmers TO authenticated;

-- Buyer IDs support order joins; name is visible only to the buyer, an order
-- participant, or an administrator. The caller-bound RPC below resolves the
-- buyer's own profile ID without exposing the auth user ID column.
GRANT SELECT (id, name) ON TABLE public.buyers TO authenticated;

-- Public product data is intentionally available for marketplace browsing.
-- availability_manually_disabled remains an internal inventory control.
GRANT SELECT (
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
  image_url,
  min_order_quantity,
  created_at,
  updated_at
) ON TABLE public.products TO anon, authenticated;

-- RLS limits these order and route rows to participants and administrators.
-- Keep the idempotency key and request payload inaccessible to clients.
GRANT SELECT (
  id,
  buyer_id,
  status,
  total_amount,
  logistics_cost,
  logistics_savings,
  intermediary_savings,
  delivery_address,
  delivery_lat,
  delivery_lng,
  estimated_delivery_date,
  notes,
  created_at,
  updated_at
) ON TABLE public.orders TO authenticated;

GRANT SELECT (
  id,
  order_id,
  product_id,
  farmer_id,
  quantity,
  unit,
  price_per_unit,
  subtotal,
  created_at
) ON TABLE public.order_items TO authenticated;

GRANT SELECT (id, order_id, route_type, total_distance, estimated_duration, route_data, cost, created_at)
  ON TABLE public.logistics_routes TO authenticated;
GRANT SELECT (
  id,
  route_id,
  stop_order,
  type,
  farmer_id,
  buyer_id,
  location_lat,
  location_lng,
  address,
  estimated_arrival,
  status,
  created_at
) ON TABLE public.route_stops TO authenticated;

-- Notifications are owner-scoped by RLS. Users may only change their own
-- read-state; inserts remain owned by existing server/RPC paths.
GRANT SELECT ON TABLE public.notifications TO authenticated;
GRANT UPDATE (is_read) ON TABLE public.notifications TO authenticated;

-- Aggregate analytics were already granted to authenticated users in migration
-- 006; restate the intended read access for this role-privilege migration.
GRANT SELECT ON TABLE public.demand_history TO authenticated;
GRANT SELECT ON TABLE public.demand_forecasts TO authenticated;
GRANT SELECT ON TABLE public.platform_analytics TO authenticated;

-- Resolve a caller's profile identifier without granting access to the private
-- user_id columns on the farmer or buyer profile tables.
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
REVOKE ALL ON FUNCTION public.current_buyer_profile_id() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.current_farmer_profile_id() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.current_buyer_profile_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_farmer_profile_id() TO authenticated;

-- Existing policies expose only a user's own farmer row and admin rows. This
-- additive policy permits verified buyers to read supplier-matching rows; column grants
-- above intentionally omit private address, contact, and earnings fields.
CREATE POLICY "Verified buyers can view supplier details for matching"
  ON public.farmers
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.users AS u
      WHERE u.id = auth.uid()
        AND u.role = 'buyer'
        AND u.is_verified IS TRUE
    )
  );

-- The order API embeds a buyer's name for a related order. Keep visibility
-- limited to the buyer's own row or a row belonging to an order visible under
-- the existing participant/admin order policy.
CREATE POLICY "Order participants can view buyer names"
  ON public.buyers
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.orders AS o
      WHERE o.buyer_id = buyers.id
        AND public.can_access_marketplace_order(o.id)
    )
  );

-- Preserve the existing narrow RPC boundary: client-callable operations remain
-- authenticated-only, while demo identity linking remains service-role-only.
REVOKE ALL ON FUNCTION public.update_updated_at_column()
  FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.create_marketplace_order(JSONB, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_marketplace_order(JSONB, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT)
  TO authenticated;

REVOKE ALL ON FUNCTION public.update_marketplace_order_status(UUID, TEXT, TEXT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_marketplace_order_status(UUID, TEXT, TEXT)
  TO authenticated;

REVOKE ALL ON FUNCTION public.admin_set_verification(TEXT, UUID, TEXT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_verification(TEXT, UUID, TEXT)
  TO authenticated;

REVOKE ALL ON FUNCTION public.is_admin()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin()
  TO authenticated;

REVOKE ALL ON FUNCTION public.can_access_marketplace_order(UUID)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_marketplace_order(UUID)
  TO authenticated;

REVOKE ALL ON FUNCTION public.can_access_marketplace_order_item(UUID, UUID)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_marketplace_order_item(UUID, UUID)
  TO authenticated;

REVOKE ALL ON FUNCTION public.can_access_marketplace_route_stop(UUID, UUID, VARCHAR)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_marketplace_route_stop(UUID, UUID, VARCHAR)
  TO authenticated;

REVOKE ALL ON FUNCTION public.can_read_marketplace_metrics()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_marketplace_metrics()
  TO authenticated;
