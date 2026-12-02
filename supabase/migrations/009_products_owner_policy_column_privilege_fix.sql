-- The original product-owner SELECT policy queries farmers.user_id as the
-- caller. Authenticated clients intentionally lack SELECT on that private
-- column, so resolve ownership through the caller-bound helper from migration
-- 008 instead of widening farmer-profile privileges.
DROP POLICY IF EXISTS "Farmers can view own products" ON public.products;

CREATE POLICY "Farmers can view own products"
  ON public.products
  FOR SELECT
  TO authenticated
  USING (farmer_id = public.current_farmer_profile_id());
