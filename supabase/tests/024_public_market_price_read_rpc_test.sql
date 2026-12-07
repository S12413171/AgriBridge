DO $$
DECLARE
  v_function_oid OID := 'public.get_public_market_price_observations(text,text,text,date,date,integer)'::regprocedure;
  v_result TEXT;
  v_config TEXT[];
BEGIN
  IF pg_catalog.has_table_privilege('anon', 'public.agricultural_market_price_observations', 'SELECT') THEN
    RAISE EXCEPTION 'Public market read must not grant anon direct table SELECT';
  END IF;
  IF NOT pg_catalog.has_function_privilege('anon', v_function_oid, 'EXECUTE')
    OR NOT pg_catalog.has_function_privilege('authenticated', v_function_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'Expected public read RPC grants are missing';
  END IF;
  SELECT pg_catalog.pg_get_function_result(v_function_oid), p.proconfig
    INTO v_result, v_config FROM pg_catalog.pg_proc p WHERE p.oid = v_function_oid;
  IF v_result ILIKE '%source_payload%' OR v_result ILIKE '%source_identity%' OR v_result ILIKE '%original_%' THEN
    RAISE EXCEPTION 'Public read RPC exposes internal or raw source data';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(v_config) AS setting WHERE setting = 'search_path=""') THEN
    RAISE EXCEPTION 'Public SECURITY DEFINER RPC must pin an empty search_path';
  END IF;
END;
$$;
