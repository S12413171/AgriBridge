-- Replace recursive cross-table policy lookups with owner-controlled helpers.
CREATE OR REPLACE FUNCTION public.can_access_marketplace_order(p_order_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND (
       EXISTS (
         SELECT 1
         FROM public.users AS u
         WHERE u.id = auth.uid()
           AND u.role = 'admin'
       )
       OR EXISTS (
         SELECT 1
         FROM public.orders AS o
         JOIN public.buyers AS b ON b.id = o.buyer_id
         WHERE o.id = p_order_id
           AND b.user_id = auth.uid()
       )
       OR EXISTS (
         SELECT 1
         FROM public.order_items AS oi
         JOIN public.farmers AS f ON f.id = oi.farmer_id
         WHERE oi.order_id = p_order_id
           AND f.user_id = auth.uid()
       )
     );
$function$;

CREATE OR REPLACE FUNCTION public.can_access_marketplace_order_item(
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
       EXISTS (
         SELECT 1
         FROM public.users AS u
         WHERE u.id = auth.uid()
           AND u.role = 'admin'
       )
       OR EXISTS (
         SELECT 1
         FROM public.orders AS o
         JOIN public.buyers AS b ON b.id = o.buyer_id
         WHERE o.id = p_order_id
           AND b.user_id = auth.uid()
       )
       OR EXISTS (
         SELECT 1
         FROM public.farmers AS f
         JOIN public.order_items AS oi ON oi.farmer_id = f.id
         WHERE f.id = p_farmer_id
           AND f.user_id = auth.uid()
           AND oi.order_id = p_order_id
       )
     );
$function$;

CREATE OR REPLACE FUNCTION public.can_access_marketplace_route_stop(
  p_route_id UUID,
  p_farmer_id UUID,
  p_stop_type VARCHAR
)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND (
       EXISTS (
         SELECT 1
         FROM public.users AS u
         WHERE u.id = auth.uid()
           AND u.role = 'admin'
       )
       OR EXISTS (
         SELECT 1
         FROM public.logistics_routes AS lr
         JOIN public.orders AS o ON o.id = lr.order_id
         JOIN public.buyers AS b ON b.id = o.buyer_id
         WHERE lr.id = p_route_id
           AND b.user_id = auth.uid()
       )
       OR EXISTS (
         SELECT 1
         FROM public.farmers AS f
         JOIN public.order_items AS oi ON oi.farmer_id = f.id
         WHERE (f.id = p_farmer_id OR (p_farmer_id IS NULL AND p_stop_type = 'delivery'))
             AND f.user_id = auth.uid()
             AND EXISTS (
               SELECT 1
               FROM public.logistics_routes AS lr
               WHERE lr.id = p_route_id
                 AND lr.order_id = oi.order_id
             )
       )
     );
$function$;

CREATE OR REPLACE FUNCTION public.can_read_marketplace_metrics()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND EXISTS (
       SELECT 1
       FROM public.users AS u
       WHERE u.id = auth.uid()
         AND u.role IN ('buyer', 'farmer', 'admin')
     );
$function$;

ALTER FUNCTION public.can_access_marketplace_order(UUID) OWNER TO postgres;
ALTER FUNCTION public.can_access_marketplace_order_item(UUID, UUID) OWNER TO postgres;
ALTER FUNCTION public.can_access_marketplace_route_stop(UUID, UUID, VARCHAR) OWNER TO postgres;
ALTER FUNCTION public.can_read_marketplace_metrics() OWNER TO postgres;

REVOKE ALL ON FUNCTION public.can_access_marketplace_order(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.can_access_marketplace_order_item(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.can_access_marketplace_route_stop(UUID, UUID, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.can_read_marketplace_metrics() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.can_access_marketplace_order(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_access_marketplace_order_item(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_access_marketplace_route_stop(UUID, UUID, VARCHAR) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_read_marketplace_metrics() TO authenticated;

DROP POLICY IF EXISTS "Buyers can view own orders" ON public.orders;
DROP POLICY IF EXISTS "Farmers can view relevant orders" ON public.orders;
DROP POLICY IF EXISTS "Admins can view all orders" ON public.orders;
CREATE POLICY "Authorized participants can view orders" ON public.orders
  FOR SELECT TO authenticated
  USING (public.can_access_marketplace_order(id));

DROP POLICY IF EXISTS "Buyers can view own order items" ON public.order_items;
DROP POLICY IF EXISTS "Farmers can view own order items" ON public.order_items;
DROP POLICY IF EXISTS "Admins can view all order items" ON public.order_items;
CREATE POLICY "Authorized participants can view order items" ON public.order_items
  FOR SELECT TO authenticated
  USING (public.can_access_marketplace_order_item(order_id, farmer_id));

DROP POLICY IF EXISTS "Buyers can view own route stops" ON public.route_stops;
DROP POLICY IF EXISTS "Farmers can view relevant route stops" ON public.route_stops;
CREATE POLICY "Authorized participants can view route stops" ON public.route_stops
  FOR SELECT TO authenticated
  USING (public.can_access_marketplace_route_stop(route_id, farmer_id, type));

ALTER TABLE public.demand_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.demand_forecasts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_analytics ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.demand_history FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.demand_forecasts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.platform_analytics FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.demand_history TO authenticated;
GRANT SELECT ON TABLE public.demand_forecasts TO authenticated;
GRANT SELECT ON TABLE public.platform_analytics TO authenticated;

DROP POLICY IF EXISTS "Anyone can view demand history" ON public.demand_history;
DROP POLICY IF EXISTS "Anyone can view demand forecasts" ON public.demand_forecasts;
DROP POLICY IF EXISTS "Anyone can view platform analytics" ON public.platform_analytics;

CREATE POLICY "Marketplace users can view demand history" ON public.demand_history
  FOR SELECT TO authenticated
  USING (public.can_read_marketplace_metrics());

CREATE POLICY "Marketplace users can view demand forecasts" ON public.demand_forecasts
  FOR SELECT TO authenticated
  USING (public.can_read_marketplace_metrics());

CREATE POLICY "Marketplace users can view platform analytics" ON public.platform_analytics
  FOR SELECT TO authenticated
  USING (public.can_read_marketplace_metrics());
