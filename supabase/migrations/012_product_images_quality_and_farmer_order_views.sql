CREATE TABLE public.product_quality_assessments (
  product_id UUID PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  farmer_id UUID NOT NULL REFERENCES public.farmers(id) ON DELETE CASCADE,
  detected_count INTEGER NOT NULL CHECK (detected_count >= 0),
  fresh_count INTEGER NOT NULL CHECK (fresh_count >= 0),
  defective_count INTEGER NOT NULL CHECK (defective_count >= 0),
  visible_freshness_percentage NUMERIC(5, 2),
  detections JSONB NOT NULL CHECK (jsonb_typeof(detections) = 'array'),
  model_version TEXT NOT NULL,
  image_sha256 TEXT NOT NULL CHECK (image_sha256 ~ '^[0-9a-f]{64}$'),
  assessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT product_quality_assessment_counts_match
    CHECK (fresh_count + defective_count = detected_count),
  CONSTRAINT product_quality_assessment_freshness_matches
    CHECK (
      (detected_count = 0 AND visible_freshness_percentage IS NULL)
      OR (
        detected_count > 0
        AND visible_freshness_percentage BETWEEN 0 AND 100
      )
    )
);

CREATE INDEX product_quality_assessments_farmer_id_idx
  ON public.product_quality_assessments(farmer_id);

ALTER TABLE public.product_quality_assessments ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.current_verified_farmer_profile_id()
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
    AND u.role = 'farmer'
    AND u.is_verified IS TRUE
    AND f.verification_status = 'verified';
$function$;

ALTER FUNCTION public.current_verified_farmer_profile_id() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.current_verified_farmer_profile_id() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.current_verified_farmer_profile_id() TO authenticated;

CREATE POLICY "Public can view assessments for available products"
  ON public.product_quality_assessments
  FOR SELECT TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.products AS p
      WHERE p.id = product_quality_assessments.product_id
        AND p.is_available IS TRUE
        AND p.quantity > 0
    )
  );

CREATE POLICY "Farmers can view assessments for own products"
  ON public.product_quality_assessments
  FOR SELECT TO authenticated
  USING (farmer_id = public.current_farmer_profile_id());

GRANT SELECT (
  product_id,
  detected_count,
  fresh_count,
  defective_count,
  visible_freshness_percentage,
  detections,
  model_version,
  assessed_at
) ON public.product_quality_assessments TO anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.product_quality_assessments FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.product_quality_assessments TO service_role;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'agribridge-products',
  'agribridge-products',
  TRUE,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "Farmers upload own product images"
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'agribridge-products'
    AND (storage.foldername(name))[1] = public.current_verified_farmer_profile_id()::TEXT
  );

CREATE POLICY "Farmers replace own product images"
  ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'agribridge-products'
    AND (storage.foldername(name))[1] = public.current_verified_farmer_profile_id()::TEXT
  )
  WITH CHECK (
    bucket_id = 'agribridge-products'
    AND (storage.foldername(name))[1] = public.current_verified_farmer_profile_id()::TEXT
  );

CREATE POLICY "Farmers delete own product images"
  ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'agribridge-products'
    AND (storage.foldername(name))[1] = public.current_verified_farmer_profile_id()::TEXT
  );

CREATE OR REPLACE FUNCTION public.current_farmer_order_capabilities(p_order_ids UUID[])
RETURNS TABLE(order_id UUID, can_update_status BOOLEAN)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
  SELECT requested.order_id,
         COUNT(DISTINCT all_items.farmer_id) = 1 AS can_update_status
  FROM pg_catalog.unnest(COALESCE(p_order_ids, ARRAY[]::UUID[])) AS requested(order_id)
  JOIN public.farmers AS current_farmer
    ON current_farmer.user_id = auth.uid()
  JOIN public.order_items AS own_items
    ON own_items.order_id = requested.order_id
   AND own_items.farmer_id = current_farmer.id
  JOIN public.order_items AS all_items
    ON all_items.order_id = requested.order_id
  JOIN public.users AS app_user
    ON app_user.id = auth.uid()
   AND app_user.role = 'farmer'
  GROUP BY requested.order_id;
$function$;

ALTER FUNCTION public.current_farmer_order_capabilities(UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.current_farmer_order_capabilities(UUID[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.current_farmer_order_capabilities(UUID[])
  TO authenticated;
