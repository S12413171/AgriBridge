BEGIN;

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS product_name_at_order TEXT;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.order_items AS oi
    LEFT JOIN public.products AS p ON p.id = oi.product_id
    WHERE oi.product_id IS NULL OR p.id IS NULL
  ) THEN
    RAISE EXCEPTION 'ORDER_ITEM_PRODUCT_REFERENCE_INVALID';
  END IF;
END;
$$;

UPDATE public.order_items AS oi
SET product_name_at_order = p.name
FROM public.products AS p
WHERE oi.product_id = p.id
  AND oi.product_name_at_order IS NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.order_items AS oi
    WHERE oi.product_name_at_order IS NULL
      OR pg_catalog.btrim(oi.product_name_at_order) = ''
  ) THEN
    RAISE EXCEPTION 'ORDER_ITEM_PRODUCT_NAME_SNAPSHOT_INVALID';
  END IF;
END;
$$;

ALTER TABLE public.order_items
  ALTER COLUMN product_name_at_order SET NOT NULL;

CREATE OR REPLACE FUNCTION public.capture_order_item_product_name()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.product_name_at_order IS DISTINCT FROM OLD.product_name_at_order THEN
      RAISE EXCEPTION 'ORDER_ITEM_PRODUCT_NAME_SNAPSHOT_IMMUTABLE';
    END IF;
    NEW.product_name_at_order := OLD.product_name_at_order;
    RETURN NEW;
  END IF;

  SELECT p.name INTO NEW.product_name_at_order
  FROM public.products AS p
  WHERE p.id = NEW.product_id;
  IF NOT FOUND OR NEW.product_name_at_order IS NULL
    OR pg_catalog.btrim(NEW.product_name_at_order) = '' THEN
    RAISE EXCEPTION 'ORDER_ITEM_PRODUCT_NOT_FOUND';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS order_items_capture_product_name ON public.order_items;
CREATE TRIGGER order_items_capture_product_name
  BEFORE INSERT OR UPDATE OF product_name_at_order ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.capture_order_item_product_name();
REVOKE ALL ON FUNCTION public.capture_order_item_product_name() FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.market_demand_coverage (
  coverage_key TEXT PRIMARY KEY CHECK (coverage_key = 'marketplace'),
  complete_from DATE NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT
);
ALTER TABLE public.market_demand_coverage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.market_demand_coverage FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.prevent_future_market_demand_coverage()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.complete_from > (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::DATE THEN
    RAISE EXCEPTION 'MARKET_DEMAND_COVERAGE_CANNOT_START_IN_FUTURE';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS market_demand_coverage_prevent_future_date ON public.market_demand_coverage;
CREATE TRIGGER market_demand_coverage_prevent_future_date
  BEFORE INSERT OR UPDATE OF complete_from ON public.market_demand_coverage
  FOR EACH ROW EXECUTE FUNCTION public.prevent_future_market_demand_coverage();
REVOKE ALL ON FUNCTION public.prevent_future_market_demand_coverage() FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.market_insights_excluded_orders (
  order_id UUID PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('demo', 'test', 'other')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.market_insights_excluded_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.market_insights_excluded_orders FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.market_insights_excluded_farmers (
  farmer_id UUID PRIMARY KEY REFERENCES public.farmers(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (reason IN ('demo', 'test', 'other')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.market_insights_excluded_farmers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.market_insights_excluded_farmers FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.market_insights_excluded_orders (order_id, reason)
SELECT id, 'demo'
FROM public.orders
WHERE id = '40000000-0000-4000-8000-000000000001'::UUID
ON CONFLICT (order_id) DO NOTHING;

INSERT INTO public.market_insights_excluded_farmers (farmer_id, reason)
SELECT f.id,
  CASE
    WHEN pg_catalog.lower(u.email) LIKE '%demo%' THEN 'demo'
    ELSE 'test'
  END
FROM public.farmers AS f
JOIN public.users AS u ON u.id = f.user_id
WHERE pg_catalog.lower(u.email) LIKE '%demo%'
   OR pg_catalog.lower(u.email) LIKE '%test%'
ON CONFLICT (farmer_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.get_public_market_demand(p_from DATE, p_to DATE)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_min_public_buyers CONSTANT INTEGER := 5;
  v_today DATE := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::DATE;
  v_last_complete_month_end DATE;
  v_period_days INTEGER;
  v_coverage_start DATE;
  v_effective_coverage_start DATE;
  v_first_week DATE;
  v_last_week DATE;
  v_first_month DATE;
  v_last_month DATE;
BEGIN
  v_last_complete_month_end := date_trunc('month', v_today::TIMESTAMP)::DATE - 1;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to
    OR p_to <> v_last_complete_month_end
    OR p_to <> (date_trunc('month', p_to::TIMESTAMP) + INTERVAL '1 month' - INTERVAL '1 day')::DATE THEN
    RAISE EXCEPTION 'INVALID_MARKET_DEMAND_PERIOD' USING ERRCODE = '22023';
  END IF;

  v_period_days := p_to - p_from + 1;
  IF v_period_days NOT IN (30, 90, 365) THEN
    RAISE EXCEPTION 'INVALID_MARKET_DEMAND_PERIOD' USING ERRCODE = '22023';
  END IF;

  SELECT coverage.complete_from INTO v_coverage_start
  FROM public.market_demand_coverage AS coverage
  WHERE coverage.coverage_key = 'marketplace';

  IF v_coverage_start > p_to THEN
    v_coverage_start := NULL;
  END IF;

  IF v_coverage_start IS NOT NULL THEN
    v_effective_coverage_start := GREATEST(v_coverage_start, p_from);

    v_first_week := CASE
      WHEN date_trunc('week', v_effective_coverage_start::TIMESTAMP)::DATE = v_effective_coverage_start
        THEN v_effective_coverage_start
      ELSE (date_trunc('week', v_effective_coverage_start::TIMESTAMP) + INTERVAL '7 days')::DATE
    END;
    v_last_week := CASE
      WHEN EXTRACT(ISODOW FROM p_to) = 7 THEN date_trunc('week', p_to::TIMESTAMP)::DATE
      ELSE (date_trunc('week', p_to::TIMESTAMP) - INTERVAL '7 days')::DATE
    END;

    v_first_month := CASE
      WHEN EXTRACT(DAY FROM v_effective_coverage_start) = 1 THEN date_trunc('month', v_effective_coverage_start::TIMESTAMP)::DATE
      ELSE (date_trunc('month', v_effective_coverage_start::TIMESTAMP) + INTERVAL '1 month')::DATE
    END;
    v_last_month := CASE
      WHEN (p_to + 1) = date_trunc('month', (p_to + 1)::TIMESTAMP)::DATE
        THEN date_trunc('month', p_to::TIMESTAMP)::DATE
      ELSE (date_trunc('month', p_to::TIMESTAMP) - INTERVAL '1 month')::DATE
    END;
  END IF;

  RETURN (
    WITH eligible_orders AS (
      SELECT o.id, o.buyer_id, o.status, (o.created_at AT TIME ZONE 'Asia/Kolkata')::DATE AS order_date
      FROM public.orders AS o
      JOIN public.buyers AS b ON b.id = o.buyer_id
      JOIN public.users AS u ON u.id = b.user_id
      WHERE (o.created_at AT TIME ZONE 'Asia/Kolkata')::DATE BETWEEN p_from AND p_to
        AND o.status IN ('pending', 'confirmed', 'processing', 'ready_for_pickup', 'shipped', 'delivered')
        AND pg_catalog.lower(u.email) NOT LIKE '%demo%'
        AND pg_catalog.lower(u.email) NOT LIKE '%test%'
        AND o.id <> '40000000-0000-4000-8000-000000000001'::UUID
        AND NOT EXISTS (
          SELECT 1
          FROM public.market_insights_excluded_orders AS excluded
          WHERE excluded.order_id = o.id
        )
    ),
    eligible_items AS (
      SELECT
        eo.id AS order_id,
        eo.buyer_id,
        eo.order_date,
        CASE pg_catalog.lower(pg_catalog.btrim(oi.product_name_at_order))
          WHEN 'tomatoes' THEN 'Tomato'
          WHEN 'tomato' THEN 'Tomato'
          WHEN 'onions' THEN 'Onion'
          WHEN 'onion' THEN 'Onion'
          WHEN 'potatoes' THEN 'Potato'
          WHEN 'potato' THEN 'Potato'
          ELSE pg_catalog.initcap(pg_catalog.btrim(oi.product_name_at_order))
        END AS commodity,
        CASE
          WHEN pg_catalog.lower(pg_catalog.btrim(oi.unit)) IN ('kg', 'kilogram', 'kilograms', 'quintal', 'quintals', 'tonne', 'tonnes', 'metric ton') THEN 'kg'
          WHEN pg_catalog.lower(pg_catalog.btrim(oi.unit)) IN ('pieces', 'piece', 'dozen') THEN 'pieces'
          ELSE pg_catalog.lower(pg_catalog.btrim(oi.unit))
        END AS quantity_unit,
        oi.quantity * CASE
          WHEN pg_catalog.lower(pg_catalog.btrim(oi.unit)) IN ('quintal', 'quintals') THEN 100
          WHEN pg_catalog.lower(pg_catalog.btrim(oi.unit)) IN ('tonne', 'tonnes', 'metric ton') THEN 1000
          WHEN pg_catalog.lower(pg_catalog.btrim(oi.unit)) = 'dozen' THEN 12
          ELSE 1
        END AS normalized_quantity,
        COALESCE(allocation.status, eo.status) AS supplier_status
      FROM eligible_orders AS eo
      JOIN public.order_items AS oi ON oi.order_id = eo.id
      LEFT JOIN public.order_supplier_allocations AS allocation
        ON allocation.order_id = oi.order_id AND allocation.farmer_id = oi.farmer_id
      WHERE COALESCE(allocation.status, eo.status) NOT IN ('cancelled', 'rejected')
    ),
    observed_cells AS (
      SELECT
        commodity,
        quantity_unit,
        order_date,
        COUNT(DISTINCT buyer_id) AS buyer_count
      FROM eligible_items
      GROUP BY commodity, quantity_unit, order_date
    ),
    safe_demand_series AS (
      SELECT commodity, quantity_unit
      FROM observed_cells
      GROUP BY commodity, quantity_unit
      HAVING bool_and(buyer_count >= v_min_public_buyers)
    ),
    raw_supply AS (
      SELECT
        CASE pg_catalog.lower(pg_catalog.btrim(p.name))
          WHEN 'tomatoes' THEN 'Tomato'
          WHEN 'tomato' THEN 'Tomato'
          WHEN 'onions' THEN 'Onion'
          WHEN 'onion' THEN 'Onion'
          WHEN 'potatoes' THEN 'Potato'
          WHEN 'potato' THEN 'Potato'
          ELSE pg_catalog.initcap(pg_catalog.btrim(p.name))
        END AS commodity,
        CASE
          WHEN pg_catalog.lower(pg_catalog.btrim(p.unit)) IN ('kg', 'kilogram', 'kilograms', 'quintal', 'quintals', 'tonne', 'tonnes', 'metric ton') THEN 'kg'
          WHEN pg_catalog.lower(pg_catalog.btrim(p.unit)) IN ('pieces', 'piece', 'dozen') THEN 'pieces'
          ELSE pg_catalog.lower(pg_catalog.btrim(p.unit))
        END AS quantity_unit,
        SUM(p.quantity * CASE
          WHEN pg_catalog.lower(pg_catalog.btrim(p.unit)) IN ('quintal', 'quintals') THEN 100
          WHEN pg_catalog.lower(pg_catalog.btrim(p.unit)) IN ('tonne', 'tonnes', 'metric ton') THEN 1000
          WHEN pg_catalog.lower(pg_catalog.btrim(p.unit)) = 'dozen' THEN 12
          ELSE 1
        END) AS available_supply_quantity,
        COUNT(DISTINCT p.id) AS available_supply_count,
        COUNT(DISTINCT p.farmer_id) AS supplier_count
      FROM public.products AS p
      JOIN public.farmers AS farmer ON farmer.id = p.farmer_id
      JOIN public.users AS supplier_user ON supplier_user.id = farmer.user_id
      WHERE p.is_available IS TRUE
        AND p.quantity > 0
        AND p.availability_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::DATE
        AND pg_catalog.lower(supplier_user.email) NOT LIKE '%demo%'
        AND pg_catalog.lower(supplier_user.email) NOT LIKE '%test%'
        AND NOT EXISTS (
          SELECT 1
          FROM public.market_insights_excluded_farmers AS excluded
          WHERE excluded.farmer_id = farmer.id
        )
      GROUP BY commodity, quantity_unit
    ),
    safe_supply AS (
      SELECT commodity, quantity_unit, available_supply_quantity, available_supply_count
      FROM raw_supply
      WHERE supplier_count >= v_min_public_buyers
    ),
    published_series AS (
      SELECT demand.commodity, demand.quantity_unit
      FROM safe_demand_series AS demand
      WHERE NOT EXISTS (
        SELECT 1
        FROM raw_supply AS supply
        WHERE supply.commodity = demand.commodity
          AND supply.quantity_unit = demand.quantity_unit
          AND supply.supplier_count BETWEEN 1 AND v_min_public_buyers - 1
      )
    ),
    publishable_items AS (
      SELECT item.*
      FROM eligible_items AS item
      JOIN published_series AS series USING (commodity, quantity_unit)
    ),
    demand_totals AS (
      SELECT
        commodity,
        quantity_unit,
        SUM(normalized_quantity) AS ordered_quantity,
        COALESCE(SUM(normalized_quantity) FILTER (WHERE supplier_status = 'delivered'), 0) AS completed_sales_quantity,
        COALESCE(SUM(normalized_quantity) FILTER (WHERE supplier_status IN ('pending', 'confirmed', 'processing', 'ready_for_pickup', 'shipped')), 0) AS outstanding_demand_quantity,
        COUNT(DISTINCT order_id) AS order_count,
        COUNT(DISTINCT order_id) FILTER (WHERE supplier_status = 'delivered') AS completed_order_count
      FROM publishable_items
      GROUP BY commodity, quantity_unit
    ),
    series_keys AS (
      SELECT commodity, quantity_unit FROM published_series
      UNION
      SELECT supply.commodity, supply.quantity_unit
      FROM safe_supply AS supply
      WHERE v_coverage_start <= p_from
        AND NOT EXISTS (
          SELECT 1 FROM eligible_items AS item
          WHERE item.commodity = supply.commodity AND item.quantity_unit = supply.quantity_unit
        )
    ),
    commodity_summary AS (
      SELECT
        keys.commodity,
        keys.quantity_unit,
        COALESCE(demand.ordered_quantity, 0) AS ordered_quantity,
        COALESCE(demand.completed_sales_quantity, 0) AS completed_sales_quantity,
        COALESCE(demand.outstanding_demand_quantity, 0) AS outstanding_demand_quantity,
        COALESCE(demand.order_count, 0) AS order_count,
        COALESCE(demand.completed_order_count, 0) AS completed_order_count,
        COALESCE(supply.available_supply_quantity, 0) AS available_supply_quantity,
        COALESCE(supply.available_supply_count, 0) AS available_supply_count,
        CASE WHEN COALESCE(supply.available_supply_quantity, 0) > 0
          THEN COALESCE(demand.ordered_quantity, 0) / supply.available_supply_quantity
          ELSE NULL
        END AS demand_to_supply_ratio
      FROM series_keys AS keys
      LEFT JOIN demand_totals AS demand USING (commodity, quantity_unit)
      LEFT JOIN safe_supply AS supply USING (commodity, quantity_unit)
    ),
    observed_weekly AS (
      SELECT
        commodity, quantity_unit, date_trunc('week', order_date::TIMESTAMP)::DATE AS period_start,
        SUM(normalized_quantity) AS ordered_quantity,
        COALESCE(SUM(normalized_quantity) FILTER (WHERE supplier_status = 'delivered'), 0) AS completed_sales_quantity,
        COALESCE(SUM(normalized_quantity) FILTER (WHERE supplier_status IN ('pending', 'confirmed', 'processing', 'ready_for_pickup', 'shipped')), 0) AS outstanding_demand_quantity,
        COUNT(DISTINCT order_id) AS order_count,
        COUNT(DISTINCT order_id) FILTER (WHERE supplier_status = 'delivered') AS completed_order_count
      FROM publishable_items
      GROUP BY commodity, quantity_unit, date_trunc('week', order_date::TIMESTAMP)::DATE
    ),
    covered_weeks AS (
      SELECT generated.period_start::DATE AS period_start
      FROM pg_catalog.generate_series(v_first_week::TIMESTAMP, v_last_week::TIMESTAMP, INTERVAL '7 days') AS generated(period_start)
      WHERE v_effective_coverage_start IS NOT NULL AND v_first_week <= v_last_week
    ),
    weekly_rows AS (
      SELECT
        observed.*,
        (covered.period_start IS NOT NULL) AS coverage_complete
      FROM observed_weekly AS observed
      LEFT JOIN covered_weeks AS covered USING (period_start)
      UNION ALL
      SELECT
        keys.commodity, keys.quantity_unit, covered.period_start,
        0::NUMERIC, 0::NUMERIC, 0::NUMERIC, 0::BIGINT, 0::BIGINT, TRUE
      FROM series_keys AS keys
      CROSS JOIN covered_weeks AS covered
      LEFT JOIN observed_weekly AS observed
        ON observed.commodity = keys.commodity
        AND observed.quantity_unit = keys.quantity_unit
        AND observed.period_start = covered.period_start
      WHERE observed.period_start IS NULL
    ),
    observed_monthly AS (
      SELECT
        commodity, quantity_unit, date_trunc('month', order_date::TIMESTAMP)::DATE AS period_start,
        SUM(normalized_quantity) AS ordered_quantity,
        COALESCE(SUM(normalized_quantity) FILTER (WHERE supplier_status = 'delivered'), 0) AS completed_sales_quantity,
        COALESCE(SUM(normalized_quantity) FILTER (WHERE supplier_status IN ('pending', 'confirmed', 'processing', 'ready_for_pickup', 'shipped')), 0) AS outstanding_demand_quantity,
        COUNT(DISTINCT order_id) AS order_count,
        COUNT(DISTINCT order_id) FILTER (WHERE supplier_status = 'delivered') AS completed_order_count
      FROM publishable_items
      GROUP BY commodity, quantity_unit, date_trunc('month', order_date::TIMESTAMP)::DATE
    ),
    covered_months AS (
      SELECT generated.period_start::DATE AS period_start
      FROM pg_catalog.generate_series(v_first_month::TIMESTAMP, v_last_month::TIMESTAMP, INTERVAL '1 month') AS generated(period_start)
      WHERE v_effective_coverage_start IS NOT NULL AND v_first_month <= v_last_month
    ),
    monthly_rows AS (
      SELECT
        observed.*,
        (covered.period_start IS NOT NULL) AS coverage_complete
      FROM observed_monthly AS observed
      LEFT JOIN covered_months AS covered USING (period_start)
      UNION ALL
      SELECT
        keys.commodity, keys.quantity_unit, covered.period_start,
        0::NUMERIC, 0::NUMERIC, 0::NUMERIC, 0::BIGINT, 0::BIGINT, TRUE
      FROM series_keys AS keys
      CROSS JOIN covered_months AS covered
      LEFT JOIN observed_monthly AS observed
        ON observed.commodity = keys.commodity
        AND observed.quantity_unit = keys.quantity_unit
        AND observed.period_start = covered.period_start
      WHERE observed.period_start IS NULL
    ),
    period_coverage AS (
      SELECT
        MIN(order_date) AS first_observed_order_date,
        MAX(order_date) AS last_observed_order_date,
        COUNT(DISTINCT order_id) AS eligible_order_count,
        COUNT(DISTINCT order_id) FILTER (WHERE supplier_status = 'delivered') AS completed_order_count,
        COUNT(DISTINCT order_id) FILTER (WHERE supplier_status IN ('pending', 'confirmed', 'processing', 'ready_for_pickup', 'shipped')) AS outstanding_order_count
      FROM publishable_items
    )
    SELECT pg_catalog.jsonb_build_object(
      'reporting_period', pg_catalog.jsonb_build_object('from_date', p_from, 'to_date', p_to),
      'coverage', pg_catalog.jsonb_build_object(
        'verified_from', v_coverage_start,
        'first_observed_order_date', coverage.first_observed_order_date,
        'last_observed_order_date', coverage.last_observed_order_date,
        'eligible_order_count', coverage.eligible_order_count,
        'completed_order_count', coverage.completed_order_count,
        'outstanding_order_count', coverage.outstanding_order_count
      ),
      'commodities', COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'commodity', summary.commodity,
          'quantity_unit', summary.quantity_unit,
          'ordered_quantity', summary.ordered_quantity,
          'completed_sales_quantity', summary.completed_sales_quantity,
          'outstanding_demand_quantity', summary.outstanding_demand_quantity,
          'order_count', summary.order_count,
          'completed_order_count', summary.completed_order_count,
          'available_supply_quantity', summary.available_supply_quantity,
          'available_supply_count', summary.available_supply_count,
          'demand_to_supply_ratio', summary.demand_to_supply_ratio
        ) ORDER BY summary.ordered_quantity DESC, summary.commodity)
        FROM commodity_summary AS summary
      ), '[]'::JSONB),
      'weekly_history', COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'commodity', row.commodity,
          'quantity_unit', row.quantity_unit,
          'period_start', row.period_start,
          'period_end', row.period_start + 6,
          'ordered_quantity', row.ordered_quantity,
          'completed_sales_quantity', row.completed_sales_quantity,
          'outstanding_demand_quantity', row.outstanding_demand_quantity,
          'order_count', row.order_count,
          'completed_order_count', row.completed_order_count,
          'coverage_complete', row.coverage_complete
        ) ORDER BY row.commodity, row.quantity_unit, row.period_start)
        FROM weekly_rows AS row
      ), '[]'::JSONB),
      'monthly_history', COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'commodity', row.commodity,
          'quantity_unit', row.quantity_unit,
          'period_start', row.period_start,
          'period_end', (row.period_start + INTERVAL '1 month' - INTERVAL '1 day')::DATE,
          'ordered_quantity', row.ordered_quantity,
          'completed_sales_quantity', row.completed_sales_quantity,
          'outstanding_demand_quantity', row.outstanding_demand_quantity,
          'order_count', row.order_count,
          'completed_order_count', row.completed_order_count,
          'coverage_complete', row.coverage_complete
        ) ORDER BY row.commodity, row.quantity_unit, row.period_start)
        FROM monthly_rows AS row
      ), '[]'::JSONB)
    )
    FROM period_coverage AS coverage
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_market_demand(DATE, DATE) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_public_market_demand(DATE, DATE) TO anon, authenticated;

COMMIT;
