BEGIN;

-- Narrow, read-only public projection for government market reference data.
-- Does not grant table access or change migration 023 RLS/table privileges.
CREATE OR REPLACE FUNCTION public.get_public_market_price_observations(
  p_commodity TEXT DEFAULT NULL,
  p_district TEXT DEFAULT NULL,
  p_market_key TEXT DEFAULT NULL,
  p_from DATE DEFAULT NULL,
  p_to DATE DEFAULT NULL,
  p_limit INTEGER DEFAULT 100
)
RETURNS TABLE (
  source TEXT,
  district TEXT,
  market TEXT,
  market_key TEXT,
  commodity TEXT,
  variety TEXT,
  grade TEXT,
  reporting_date DATE,
  min_price NUMERIC,
  max_price NUMERIC,
  modal_price NUMERIC,
  price_unit TEXT,
  last_synchronized_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500
    OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to)
    OR (p_commodity IS NOT NULL AND p_commodity NOT IN (
      'Tomato', 'Onion', 'Potato', 'Brinjal', 'Capsicum', 'Bitter Gourd',
      'Pointed Gourd', 'Carrot', 'Cabbage', 'Cauliflower'
    ))
    OR (p_district IS NOT NULL AND (pg_catalog.length(p_district) > 100 OR pg_catalog.length(pg_catalog.btrim(p_district)) = 0))
    OR (p_market_key IS NOT NULL AND (pg_catalog.length(p_market_key) > 120 OR pg_catalog.length(pg_catalog.btrim(p_market_key)) = 0))
  THEN
    RAISE EXCEPTION 'INVALID_PUBLIC_MARKET_PRICE_QUERY' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
    SELECT o.source, o.district, o.market, o.market_key, o.commodity,
      pg_catalog.left(o.variety, 120), pg_catalog.left(o.grade, 120), o.reporting_date, o.min_price, o.max_price,
      o.modal_price, o.price_unit, o.last_synchronized_at
    FROM public.agricultural_market_price_observations AS o
    WHERE (p_commodity IS NULL OR o.commodity = p_commodity)
      AND (p_district IS NULL OR o.district = p_district)
      AND (p_market_key IS NULL OR o.market_key = p_market_key)
      AND (p_from IS NULL OR o.reporting_date >= p_from)
      AND (p_to IS NULL OR o.reporting_date <= p_to)
    ORDER BY o.reporting_date DESC, o.commodity, o.district, o.market_key
    LIMIT p_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_market_price_observations(TEXT, TEXT, TEXT, DATE, DATE, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_public_market_price_observations(TEXT, TEXT, TEXT, DATE, DATE, INTEGER)
  TO anon, authenticated;

COMMIT;
