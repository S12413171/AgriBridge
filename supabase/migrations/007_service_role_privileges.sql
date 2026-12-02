-- Explicitly grant only the table privileges used by existing server-side
-- admin operations and the authorized hosted test scripts.
GRANT SELECT (id, email, role, is_verified, created_at)
  ON TABLE public.users TO service_role;
GRANT INSERT (id, email, phone, password_hash, role, is_verified)
  ON TABLE public.users TO service_role;
GRANT DELETE ON TABLE public.users TO service_role;

GRANT SELECT (id, user_id, name, type, verification_status, total_earnings, rating, total_orders, created_at)
  ON TABLE public.farmers TO service_role;
GRANT INSERT (user_id, name, type, verification_status)
  ON TABLE public.farmers TO service_role;

GRANT SELECT (id, user_id, total_orders)
  ON TABLE public.buyers TO service_role;
GRANT INSERT (user_id, name, type)
  ON TABLE public.buyers TO service_role;
GRANT UPDATE (total_orders)
  ON TABLE public.buyers TO service_role;

GRANT SELECT ON TABLE public.products TO service_role;
GRANT INSERT (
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
  availability_manually_disabled
) ON TABLE public.products TO service_role;
GRANT UPDATE (
  name,
  variety,
  category,
  unit,
  quality_grade,
  quantity,
  is_available,
  availability_manually_disabled,
  price_per_unit
) ON TABLE public.products TO service_role;
GRANT DELETE ON TABLE public.products TO service_role;

GRANT SELECT (id, order_id, product_id)
  ON TABLE public.order_items TO service_role;
GRANT SELECT ON TABLE public.notifications TO service_role;
GRANT INSERT (user_id, type, title, message, related_order_id, is_read)
  ON TABLE public.notifications TO service_role;
GRANT DELETE ON TABLE public.notifications TO service_role;

GRANT SELECT (id) ON TABLE public.orders TO service_role;
GRANT DELETE ON TABLE public.orders TO service_role;
