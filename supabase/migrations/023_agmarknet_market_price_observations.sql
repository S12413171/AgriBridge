BEGIN;

CREATE TABLE public.agricultural_market_price_observations (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source TEXT NOT NULL,
  source_identity TEXT NOT NULL UNIQUE CHECK (source_identity ~ '^[0-9a-f]{64}$'),
  original_state TEXT NOT NULL,
  original_district TEXT NOT NULL,
  original_market TEXT NOT NULL,
  original_commodity TEXT NOT NULL,
  original_variety TEXT,
  original_grade TEXT,
  original_arrival_date TEXT NOT NULL,
  source_payload JSONB NOT NULL,
  state TEXT NOT NULL CHECK (state = 'Maharashtra'),
  district TEXT NOT NULL,
  market TEXT NOT NULL,
  market_key TEXT NOT NULL,
  commodity TEXT NOT NULL,
  variety TEXT,
  grade TEXT,
  reporting_date DATE NOT NULL,
  min_price NUMERIC(14, 3) NOT NULL CHECK (min_price > 0),
  max_price NUMERIC(14, 3) NOT NULL CHECK (max_price >= min_price),
  modal_price NUMERIC(14, 3) NOT NULL CHECK (modal_price BETWEEN min_price AND max_price),
  price_unit TEXT NOT NULL DEFAULT 'unverified' CHECK (price_unit = 'unverified'),
  ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_synchronized_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX agricultural_market_prices_latest_idx ON public.agricultural_market_price_observations (commodity, district, market_key, reporting_date DESC);
CREATE INDEX agricultural_market_prices_date_idx ON public.agricultural_market_price_observations (reporting_date DESC);
ALTER TABLE public.agricultural_market_price_observations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agricultural_market_price_observations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.agricultural_market_price_observations TO authenticated;
CREATE POLICY agricultural_market_prices_authenticated_read ON public.agricultural_market_price_observations
  FOR SELECT TO authenticated USING (true);

CREATE TABLE public.market_price_sync_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  source TEXT NOT NULL,
  commodity TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'partial', 'failed')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  error_summary TEXT,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  CHECK ((status = 'running' AND completed_at IS NULL) OR (status <> 'running' AND completed_at IS NOT NULL))
);
CREATE INDEX market_price_sync_runs_owner_status_idx ON public.market_price_sync_runs (owner_id, status);
ALTER TABLE public.market_price_sync_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.market_price_sync_runs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.market_price_sync_runs TO service_role;

CREATE TABLE public.market_price_sync_lease (
  lease_key TEXT PRIMARY KEY CHECK (lease_key = 'agmarknet'),
  owner_id UUID NOT NULL,
  acquired_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE public.market_price_sync_lease ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.market_price_sync_lease FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.acquire_market_price_sync_lease(p_owner UUID, p_ttl_seconds INTEGER DEFAULT 120)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_lease public.market_price_sync_lease%ROWTYPE;
BEGIN
  IF p_owner IS NULL OR p_ttl_seconds IS NULL OR p_ttl_seconds < 30 OR p_ttl_seconds > 300 THEN RAISE EXCEPTION 'INVALID_LEASE_REQUEST'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('agribridge:agmarknet-sync'));
  SELECT * INTO v_lease FROM public.market_price_sync_lease WHERE lease_key = 'agmarknet' FOR UPDATE;
  IF FOUND AND v_lease.expires_at > pg_catalog.clock_timestamp() THEN RETURN FALSE; END IF;
  IF FOUND AND v_lease.expires_at <= pg_catalog.clock_timestamp() THEN
    UPDATE public.market_price_sync_runs
      SET status = 'failed', completed_at = pg_catalog.clock_timestamp(),
          error_summary = 'Previous synchronization lease expired before completion.',
          summary = summary || '{"recovered_interrupted_run":true}'::jsonb
      WHERE owner_id = v_lease.owner_id AND status = 'running';
  END IF;
  INSERT INTO public.market_price_sync_lease (lease_key, owner_id, acquired_at, expires_at)
    VALUES ('agmarknet', p_owner, pg_catalog.clock_timestamp(), pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => p_ttl_seconds))
  ON CONFLICT (lease_key) DO UPDATE SET owner_id = EXCLUDED.owner_id, acquired_at = EXCLUDED.acquired_at, expires_at = EXCLUDED.expires_at;
  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.renew_market_price_sync_lease(p_owner UUID, p_ttl_seconds INTEGER DEFAULT 120)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_ttl_seconds IS NULL OR p_ttl_seconds < 30 OR p_ttl_seconds > 300 THEN RAISE EXCEPTION 'INVALID_LEASE_REQUEST'; END IF;
  UPDATE public.market_price_sync_lease SET expires_at = pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => p_ttl_seconds)
    WHERE lease_key = 'agmarknet' AND owner_id = p_owner AND expires_at > pg_catalog.clock_timestamp();
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_market_price_sync_run(p_owner UUID, p_commodity TEXT)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_expires TIMESTAMPTZ; v_run UUID;
BEGIN
  IF p_owner IS NULL OR p_commodity IS NULL OR pg_catalog.length(pg_catalog.btrim(p_commodity)) = 0
    OR pg_catalog.length(p_commodity) > 100 THEN
    RAISE EXCEPTION 'INVALID_RUN_REQUEST';
  END IF;
  SELECT expires_at INTO v_expires FROM public.market_price_sync_lease
    WHERE lease_key = 'agmarknet' AND owner_id = p_owner FOR UPDATE;
  IF NOT FOUND OR v_expires <= pg_catalog.clock_timestamp() THEN RAISE EXCEPTION 'MARKET_PRICE_LEASE_LOST'; END IF;
  INSERT INTO public.market_price_sync_runs (owner_id, source, commodity, status, summary)
    VALUES (p_owner, 'data.gov.in:9ef84268-d588-465a-a308-a864a43d0070', p_commodity, 'running', '{}'::jsonb)
    RETURNING id INTO v_run;
  RETURN v_run;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_market_price_sync_lease(p_owner UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_owner UUID;
BEGIN
  SELECT owner_id INTO v_owner FROM public.market_price_sync_lease
    WHERE lease_key = 'agmarknet' FOR UPDATE;
  IF NOT FOUND OR v_owner IS DISTINCT FROM p_owner THEN RETURN FALSE; END IF;
  UPDATE public.market_price_sync_runs
    SET status = 'failed', completed_at = pg_catalog.clock_timestamp(),
        error_summary = 'Synchronization worker released before finalizing this run.',
        summary = summary || '{"recovered_unfinalized_run":true}'::jsonb
    WHERE owner_id = p_owner AND status = 'running';
  DELETE FROM public.market_price_sync_lease WHERE lease_key = 'agmarknet' AND owner_id = p_owner;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_market_price_sync_run(p_owner UUID, p_run UUID, p_status TEXT, p_summary JSONB, p_error TEXT DEFAULT NULL)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_expires TIMESTAMPTZ;
BEGIN
  IF p_status NOT IN ('succeeded', 'partial', 'failed') THEN RAISE EXCEPTION 'INVALID_RUN_STATUS'; END IF;
  SELECT expires_at INTO v_expires FROM public.market_price_sync_lease
    WHERE lease_key = 'agmarknet' AND owner_id = p_owner FOR UPDATE;
  IF NOT FOUND OR v_expires <= pg_catalog.clock_timestamp() THEN RAISE EXCEPTION 'MARKET_PRICE_LEASE_LOST'; END IF;
  UPDATE public.market_price_sync_runs SET status = p_status, completed_at = pg_catalog.clock_timestamp(),
    summary = p_summary, error_summary = p_error
    WHERE id = p_run AND owner_id = p_owner AND status = 'running';
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.ingest_market_price_observations(p_owner UUID, p_rows JSONB)
RETURNS TABLE(inserted_count INTEGER, updated_count INTEGER, unchanged_count INTEGER)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_expires TIMESTAMPTZ; v_count INTEGER;
BEGIN
  SELECT expires_at INTO v_expires FROM public.market_price_sync_lease
    WHERE lease_key = 'agmarknet' AND owner_id = p_owner FOR UPDATE;
  IF NOT FOUND OR v_expires <= pg_catalog.clock_timestamp() THEN RAISE EXCEPTION 'MARKET_PRICE_LEASE_LOST'; END IF;
  IF p_rows IS NULL OR pg_catalog.jsonb_typeof(p_rows) <> 'array' OR pg_catalog.jsonb_array_length(p_rows) > 500 THEN RAISE EXCEPTION 'INVALID_INGEST_BATCH'; END IF;
  SELECT pg_catalog.count(*) INTO v_count FROM pg_catalog.jsonb_to_recordset(p_rows) AS x(source_identity TEXT);
  IF v_count <> (SELECT pg_catalog.count(DISTINCT x.source_identity) FROM pg_catalog.jsonb_to_recordset(p_rows) AS x(source_identity TEXT)) THEN
    RAISE EXCEPTION 'DUPLICATE_SOURCE_IDENTITY_IN_BATCH';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_to_recordset(p_rows) AS x(source_identity TEXT)
      WHERE x.source_identity !~ '^[0-9a-f]{64}$') THEN RAISE EXCEPTION 'INVALID_SOURCE_IDENTITY'; END IF;
  SELECT pg_catalog.count(*)::INTEGER INTO v_count
    FROM public.agricultural_market_price_observations o
    JOIN pg_catalog.jsonb_to_recordset(p_rows) AS x(
      source_identity TEXT, source_payload JSONB, min_price NUMERIC, max_price NUMERIC, modal_price NUMERIC
    ) USING (source_identity);
  SELECT pg_catalog.count(*)::INTEGER INTO updated_count
    FROM public.agricultural_market_price_observations o
    JOIN pg_catalog.jsonb_to_recordset(p_rows) AS x(
      source_identity TEXT, source_payload JSONB, min_price NUMERIC, max_price NUMERIC, modal_price NUMERIC
    ) USING (source_identity)
    WHERE ROW(o.source_payload, o.min_price, o.max_price, o.modal_price)
      IS DISTINCT FROM ROW(x.source_payload, x.min_price, x.max_price, x.modal_price);
  inserted_count := pg_catalog.jsonb_array_length(p_rows) - v_count;
  unchanged_count := v_count - updated_count;
  INSERT INTO public.agricultural_market_price_observations (
    source, source_identity, original_state, original_district, original_market, original_commodity,
    original_variety, original_grade, original_arrival_date, source_payload, state, district, market,
    market_key, commodity, variety, grade, reporting_date, min_price, max_price, modal_price, price_unit
  )
  SELECT x.source, x.source_identity, x.original_state, x.original_district, x.original_market, x.original_commodity,
    x.original_variety, x.original_grade, x.original_arrival_date, x.source_payload, x.state, x.district, x.market,
    x.market_key, x.commodity, x.variety, x.grade, x.reporting_date, x.min_price, x.max_price, x.modal_price, x.price_unit
  FROM pg_catalog.jsonb_to_recordset(p_rows) AS x(
    source TEXT, source_identity TEXT, original_state TEXT, original_district TEXT, original_market TEXT,
    original_commodity TEXT, original_variety TEXT, original_grade TEXT, original_arrival_date TEXT,
    source_payload JSONB, state TEXT, district TEXT, market TEXT, market_key TEXT, commodity TEXT,
    variety TEXT, grade TEXT, reporting_date DATE, min_price NUMERIC, max_price NUMERIC, modal_price NUMERIC, price_unit TEXT
  )
  ON CONFLICT (source_identity) DO UPDATE SET
    source_payload = EXCLUDED.source_payload, min_price = EXCLUDED.min_price, max_price = EXCLUDED.max_price,
    modal_price = EXCLUDED.modal_price, last_synchronized_at = pg_catalog.clock_timestamp();
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_market_price_sync_lease(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.renew_market_price_sync_lease(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_market_price_sync_run(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_market_price_sync_lease(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_market_price_sync_run(UUID, UUID, TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ingest_market_price_observations(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_market_price_sync_lease(UUID, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.renew_market_price_sync_lease(UUID, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_market_price_sync_run(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_market_price_sync_lease(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_market_price_sync_run(UUID, UUID, TEXT, JSONB, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.ingest_market_price_observations(UUID, JSONB) TO service_role;
CREATE OR REPLACE FUNCTION public.set_market_price_last_synchronized_at()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.last_synchronized_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER market_price_last_synchronized_at
  BEFORE UPDATE ON public.agricultural_market_price_observations
  FOR EACH ROW EXECUTE FUNCTION public.set_market_price_last_synchronized_at();
REVOKE ALL ON FUNCTION public.set_market_price_last_synchronized_at() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.agricultural_market_price_observations_id_seq FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
