\set ON_ERROR_STOP on
SET client_min_messages = warning;

CREATE TEMP TABLE ml8b_assertions (label TEXT NOT NULL);
CREATE FUNCTION pg_temp.ml8b_assert(p_label TEXT, p_passed BOOLEAN)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF p_passed IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'ML8B ASSERTION FAILED: %', p_label;
  END IF;
  INSERT INTO pg_temp.ml8b_assertions VALUES (p_label);
  RAISE NOTICE 'PASS: %', p_label;
END;
$$;

DO $structure$
DECLARE v_count INTEGER;
BEGIN
  SELECT count(*) INTO v_count FROM pg_catalog.pg_tables
  WHERE schemaname = 'public' AND tablename IN (
    'agricultural_market_price_observations', 'market_price_sync_runs', 'market_price_sync_lease'
  );
  PERFORM pg_temp.ml8b_assert('migration created all three tables', v_count = 3);
  PERFORM pg_temp.ml8b_assert('all three tables enable RLS', (
    SELECT count(*) = 3 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname IN (
      'agricultural_market_price_observations', 'market_price_sync_runs', 'market_price_sync_lease'
    ) AND c.relrowsecurity
  ));
  PERFORM pg_temp.ml8b_assert('anonymous observation SELECT denied', NOT has_table_privilege('anon', 'public.agricultural_market_price_observations', 'SELECT'));
  PERFORM pg_temp.ml8b_assert('authenticated observation SELECT granted', has_table_privilege('authenticated', 'public.agricultural_market_price_observations', 'SELECT'));
  PERFORM pg_temp.ml8b_assert('authenticated observation writes denied', NOT has_table_privilege('authenticated', 'public.agricultural_market_price_observations', 'INSERT,UPDATE,DELETE'));
  PERFORM pg_temp.ml8b_assert('service_role observation table access denied', NOT has_table_privilege('service_role', 'public.agricultural_market_price_observations', 'SELECT,INSERT,UPDATE,DELETE'));
  PERFORM pg_temp.ml8b_assert('service_role run SELECT granted', has_table_privilege('service_role', 'public.market_price_sync_runs', 'SELECT'));
  PERFORM pg_temp.ml8b_assert('service_role run writes denied', NOT has_table_privilege('service_role', 'public.market_price_sync_runs', 'INSERT,UPDATE,DELETE'));
  PERFORM pg_temp.ml8b_assert('all direct lease table privileges denied', NOT has_table_privilege('anon', 'public.market_price_sync_lease', 'SELECT,INSERT,UPDATE,DELETE') AND NOT has_table_privilege('authenticated', 'public.market_price_sync_lease', 'SELECT,INSERT,UPDATE,DELETE') AND NOT has_table_privilege('service_role', 'public.market_price_sync_lease', 'SELECT,INSERT,UPDATE,DELETE'));
  PERFORM pg_temp.ml8b_assert('authenticated read policy exists', EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname = 'public'
      AND tablename = 'agricultural_market_price_observations'
      AND policyname = 'agricultural_market_prices_authenticated_read'
      AND 'authenticated' = ANY(roles)
  ));
  PERFORM pg_temp.ml8b_assert('service_role can execute six owner-checked RPCs',
    has_function_privilege('service_role', 'public.acquire_market_price_sync_lease(uuid,integer)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.renew_market_price_sync_lease(uuid,integer)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.create_market_price_sync_run(uuid,text)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.release_market_price_sync_lease(uuid)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.finalize_market_price_sync_run(uuid,uuid,text,jsonb,text)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.ingest_market_price_observations(uuid,jsonb)', 'EXECUTE'));
  PERFORM pg_temp.ml8b_assert('anon and authenticated cannot execute any sync RPC',
    NOT has_function_privilege('anon', 'public.acquire_market_price_sync_lease(uuid,integer)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.acquire_market_price_sync_lease(uuid,integer)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.renew_market_price_sync_lease(uuid,integer)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.renew_market_price_sync_lease(uuid,integer)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.create_market_price_sync_run(uuid,text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.create_market_price_sync_run(uuid,text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.release_market_price_sync_lease(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.release_market_price_sync_lease(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.finalize_market_price_sync_run(uuid,uuid,text,jsonb,text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.finalize_market_price_sync_run(uuid,uuid,text,jsonb,text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.ingest_market_price_observations(uuid,jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.ingest_market_price_observations(uuid,jsonb)', 'EXECUTE'));
END;
$structure$;

DO $lifecycle$
DECLARE
  v_owner UUID := '10000000-0000-4000-8000-000000000001';
  v_other UUID := '20000000-0000-4000-8000-000000000002';
  v_run UUID;
  v_interrupted UUID;
  v_partial UUID;
  v_failed UUID;
  v_inserted INTEGER;
  v_updated INTEGER;
  v_unchanged INTEGER;
  v_batch JSONB;
  v_bad_batch JSONB;
  v_rejected BOOLEAN;
  v_row_id BIGINT;
  v_original_row_id BIGINT;
  v_expires TIMESTAMPTZ;
BEGIN
  PERFORM pg_temp.ml8b_assert('first lease acquisition succeeds', public.acquire_market_price_sync_lease(v_owner, 30));
  PERFORM pg_temp.ml8b_assert('active lease rejects sequential second owner', NOT public.acquire_market_price_sync_lease(v_other, 30));
  PERFORM pg_temp.ml8b_assert('wrong owner cannot renew lease', NOT public.renew_market_price_sync_lease(v_other, 30));
  SELECT expires_at INTO v_expires FROM public.market_price_sync_lease WHERE lease_key = 'agmarknet';
  PERFORM pg_sleep(0.01);
  PERFORM pg_temp.ml8b_assert('lease owner can renew before expiry', public.renew_market_price_sync_lease(v_owner, 60));
  PERFORM pg_temp.ml8b_assert('renewal extends lease expiry', (SELECT expires_at > v_expires FROM public.market_price_sync_lease WHERE lease_key = 'agmarknet'));

  v_run := public.create_market_price_sync_run(v_owner, 'Tomato');
  PERFORM pg_temp.ml8b_assert('owner-checked run creation creates a running row', EXISTS (
    SELECT 1 FROM public.market_price_sync_runs WHERE id = v_run AND owner_id = v_owner AND status = 'running' AND completed_at IS NULL
  ));
  v_rejected := FALSE;
  BEGIN
    PERFORM public.create_market_price_sync_run(v_other, 'Onion');
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'MARKET_PRICE_LEASE_LOST' THEN v_rejected := TRUE; ELSE RAISE; END IF;
  END;
  PERFORM pg_temp.ml8b_assert('wrong owner cannot create run', v_rejected);
  PERFORM pg_temp.ml8b_assert('wrong-owner run creation leaves no orphan row', NOT EXISTS (
    SELECT 1 FROM public.market_price_sync_runs WHERE owner_id = v_other AND status = 'running'
  ));

  v_batch := jsonb_build_array(
    jsonb_build_object('source','data.gov.in:9ef84268-d588-465a-a308-a864a43d0070','source_identity',repeat('a',64),'original_state','Maharashtra','original_district','Solapur','original_market','Akkalkot','original_commodity','Tomato','original_variety','Local','original_grade','FAQ','original_arrival_date','01/12/2026','source_payload',jsonb_build_object('modal_price',1500),'state','Maharashtra','district','Solapur','market','Akkalkot','market_key','akkalkot','commodity','Tomato','variety','Local','grade','FAQ','reporting_date','2026-12-01','min_price',1000,'max_price',2000,'modal_price',1500,'price_unit','unverified'),
    jsonb_build_object('source','data.gov.in:9ef84268-d588-465a-a308-a864a43d0070','source_identity',repeat('b',64),'original_state','Maharashtra','original_district','Nashik','original_market','Lasalgaon','original_commodity','Onion','original_variety','Red','original_grade','FAQ','original_arrival_date','01/12/2026','source_payload',jsonb_build_object('modal_price',900),'state','Maharashtra','district','Nashik','market','Lasalgaon','market_key','lasalgaon','commodity','Onion','variety','Red','grade','FAQ','reporting_date','2026-12-01','min_price',700,'max_price',1100,'modal_price',900,'price_unit','unverified')
  );
  SELECT inserted_count, updated_count, unchanged_count INTO v_inserted, v_updated, v_unchanged
    FROM public.ingest_market_price_observations(v_owner, v_batch);
  PERFORM pg_temp.ml8b_assert('successful ingestion inserts two observations', v_inserted = 2 AND v_updated = 0 AND v_unchanged = 0);
  SELECT id INTO v_original_row_id FROM public.agricultural_market_price_observations WHERE source_identity = repeat('a',64);
  SELECT inserted_count, updated_count, unchanged_count INTO v_inserted, v_updated, v_unchanged
    FROM public.ingest_market_price_observations(v_owner, v_batch);
  PERFORM pg_temp.ml8b_assert('repeated ingestion inserts no duplicate observations', v_inserted = 0 AND v_updated = 0 AND v_unchanged = 2 AND (SELECT count(*) = 1 FROM public.agricultural_market_price_observations WHERE source_identity = repeat('a',64)));

  v_batch := jsonb_set(v_batch, '{0,source_payload,modal_price}', '1550'::jsonb);
  v_batch := jsonb_set(v_batch, '{0,min_price}', '1100'::jsonb);
  v_batch := jsonb_set(v_batch, '{0,modal_price}', '1550'::jsonb);
  v_batch := jsonb_set(v_batch, '{0,max_price}', '2000'::jsonb);
  SELECT inserted_count, updated_count, unchanged_count INTO v_inserted, v_updated, v_unchanged
    FROM public.ingest_market_price_observations(v_owner, v_batch);
  PERFORM pg_temp.ml8b_assert('price correction counts one update and one unchanged row', v_inserted = 0 AND v_updated = 1 AND v_unchanged = 1);
  SELECT id INTO v_row_id FROM public.agricultural_market_price_observations WHERE source_identity = repeat('a',64);
  PERFORM pg_temp.ml8b_assert('price correction updates same observation identity and row', v_row_id = v_original_row_id AND (SELECT modal_price = 1550 FROM public.agricultural_market_price_observations WHERE id = v_row_id));
  PERFORM pg_temp.ml8b_assert('observations retain unverified price units', (SELECT count(*) = 2 FROM public.agricultural_market_price_observations WHERE price_unit = 'unverified'));

  v_bad_batch := jsonb_build_array(
    jsonb_build_object('source','data.gov.in:9ef84268-d588-465a-a308-a864a43d0070','source_identity',repeat('c',64),'original_state','Maharashtra','original_district','Pune','original_market','Pune','original_commodity','Tomato','original_variety',NULL,'original_grade',NULL,'original_arrival_date','02/12/2026','source_payload','{}'::jsonb,'state','Maharashtra','district','Pune','market','Pune','market_key','pune','commodity','Tomato','variety',NULL,'grade',NULL,'reporting_date','2026-12-02','min_price',100,'max_price',200,'modal_price',150,'price_unit','unverified'),
    jsonb_build_object('source','data.gov.in:9ef84268-d588-465a-a308-a864a43d0070','source_identity',repeat('d',64),'original_state','Maharashtra','original_district','Pune','original_market','Pune','original_commodity','Onion','original_variety',NULL,'original_grade',NULL,'original_arrival_date','02/12/2026','source_payload','{}'::jsonb,'state','Maharashtra','district','Pune','market','Pune','market_key','pune','commodity','Onion','variety',NULL,'grade',NULL,'reporting_date','2026-12-02','min_price',300,'max_price',200,'modal_price',250,'price_unit','unverified')
  );
  v_rejected := FALSE;
  BEGIN
    PERFORM * FROM public.ingest_market_price_observations(v_owner, v_bad_batch);
  EXCEPTION WHEN check_violation THEN v_rejected := TRUE;
  END;
  PERFORM pg_temp.ml8b_assert('invalid price constraint rejects entire batch', v_rejected AND NOT EXISTS (
    SELECT 1 FROM public.agricultural_market_price_observations WHERE source_identity IN (repeat('c',64), repeat('d',64))
  ));
  v_bad_batch := jsonb_set(v_bad_batch, '{0,price_unit}', '"INR/kg"'::jsonb);
  v_rejected := FALSE;
  BEGIN
    PERFORM * FROM public.ingest_market_price_observations(v_owner, jsonb_build_array(v_bad_batch->0));
  EXCEPTION WHEN check_violation THEN v_rejected := TRUE;
  END;
  PERFORM pg_temp.ml8b_assert('unverified unit constraint rejects conversion claims atomically', v_rejected AND NOT EXISTS (
    SELECT 1 FROM public.agricultural_market_price_observations WHERE source_identity = repeat('c',64)
  ));

  PERFORM pg_temp.ml8b_assert('succeeded run finalizes under lease owner', public.finalize_market_price_sync_run(v_owner, v_run, 'succeeded', '{"inserted":2}'::jsonb, NULL));
  PERFORM pg_temp.ml8b_assert('succeeded finalization stores completed status', EXISTS (
    SELECT 1 FROM public.market_price_sync_runs WHERE id = v_run AND status = 'succeeded' AND completed_at IS NOT NULL
  ));
  v_partial := public.create_market_price_sync_run(v_owner, 'Potato');
  PERFORM pg_temp.ml8b_assert('partial run finalizes', public.finalize_market_price_sync_run(v_owner, v_partial, 'partial', '{"missing":4}'::jsonb, 'partial source response'));
  PERFORM pg_temp.ml8b_assert('partial status and error persist', EXISTS (
    SELECT 1 FROM public.market_price_sync_runs WHERE id = v_partial AND status = 'partial' AND error_summary = 'partial source response' AND completed_at IS NOT NULL
  ));
  v_failed := public.create_market_price_sync_run(v_owner, 'Carrot');
  PERFORM pg_temp.ml8b_assert('failed run finalizes', public.finalize_market_price_sync_run(v_owner, v_failed, 'failed', '{}'::jsonb, 'source failed'));
  PERFORM pg_temp.ml8b_assert('failed status persists', EXISTS (
    SELECT 1 FROM public.market_price_sync_runs WHERE id = v_failed AND status = 'failed' AND completed_at IS NOT NULL
  ));
  v_rejected := FALSE;
  BEGIN
    PERFORM public.finalize_market_price_sync_run(v_other, v_run, 'succeeded', '{}'::jsonb, NULL);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'MARKET_PRICE_LEASE_LOST' THEN v_rejected := TRUE; ELSE RAISE; END IF;
  END;
  PERFORM pg_temp.ml8b_assert('wrong owner finalization rejected', v_rejected);
  PERFORM pg_temp.ml8b_assert('unknown or completed run cannot be finalized again', NOT public.finalize_market_price_sync_run(v_owner, '30000000-0000-4000-8000-000000000003', 'succeeded', '{}'::jsonb, NULL));

  v_interrupted := public.create_market_price_sync_run(v_owner, 'Brinjal');
  UPDATE public.market_price_sync_lease SET expires_at = pg_catalog.clock_timestamp() - INTERVAL '1 second' WHERE lease_key = 'agmarknet';
  PERFORM pg_temp.ml8b_assert('expired owner cannot renew', NOT public.renew_market_price_sync_lease(v_owner, 30));
  v_rejected := FALSE;
  BEGIN
    PERFORM public.create_market_price_sync_run(v_owner, 'Cabbage');
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'MARKET_PRICE_LEASE_LOST' THEN v_rejected := TRUE; ELSE RAISE; END IF;
  END;
  PERFORM pg_temp.ml8b_assert('expired worker cannot create orphan running row', v_rejected AND NOT EXISTS (
    SELECT 1 FROM public.market_price_sync_runs WHERE owner_id = v_owner AND commodity = 'Cabbage' AND status = 'running'
  ));
  v_rejected := FALSE;
  BEGIN
    PERFORM * FROM public.ingest_market_price_observations(v_owner, v_batch);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'MARKET_PRICE_LEASE_LOST' THEN v_rejected := TRUE; ELSE RAISE; END IF;
  END;
  PERFORM pg_temp.ml8b_assert('expired worker ingestion rejected', v_rejected);
  v_rejected := FALSE;
  BEGIN
    PERFORM public.finalize_market_price_sync_run(v_owner, v_interrupted, 'succeeded', '{}'::jsonb, NULL);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'MARKET_PRICE_LEASE_LOST' THEN v_rejected := TRUE; ELSE RAISE; END IF;
  END;
  PERFORM pg_temp.ml8b_assert('expired worker finalization rejected', v_rejected);
  PERFORM pg_temp.ml8b_assert('new owner recovers expired lease', public.acquire_market_price_sync_lease(v_other, 30));
  PERFORM pg_temp.ml8b_assert('interrupted running row is failed on recovery', EXISTS (
    SELECT 1 FROM public.market_price_sync_runs WHERE id = v_interrupted AND status = 'failed' AND completed_at IS NOT NULL AND summary->>'recovered_interrupted_run' = 'true'
  ));
  PERFORM pg_temp.ml8b_assert('old owner cannot release recovered lease', NOT public.release_market_price_sync_lease(v_owner));
  v_run := public.create_market_price_sync_run(v_other, 'Cabbage');
  PERFORM pg_temp.ml8b_assert('owner release returns success', public.release_market_price_sync_lease(v_other));
  PERFORM pg_temp.ml8b_assert('owner release removes the lease', NOT EXISTS (
    SELECT 1 FROM public.market_price_sync_lease WHERE lease_key = 'agmarknet'
  ));
  PERFORM pg_temp.ml8b_assert('owner release fails the unfinished run', EXISTS (
    SELECT 1 FROM public.market_price_sync_runs WHERE id = v_run AND status = 'failed' AND summary->>'recovered_unfinalized_run' = 'true'
  ));
END;
$lifecycle$;

SELECT 'SQL_ASSERTION_COUNT=' || count(*) FROM pg_temp.ml8b_assertions;
SELECT label FROM pg_temp.ml8b_assertions ORDER BY label;
