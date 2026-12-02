\set ON_ERROR_STOP on

CREATE TEMP TABLE demo_seed_counts AS
SELECT
  (SELECT COUNT(*) FROM public.users WHERE email LIKE '%@demo.com') AS users,
  (SELECT COUNT(*) FROM public.farmers f JOIN public.users u ON u.id = f.user_id WHERE u.email LIKE '%@demo.com') AS farmers,
  (SELECT COUNT(*) FROM public.buyers b JOIN public.users u ON u.id = b.user_id WHERE u.email LIKE '%@demo.com') AS buyers,
  (SELECT COUNT(*) FROM public.products p JOIN public.farmers f ON f.id = p.farmer_id JOIN public.users u ON u.id = f.user_id WHERE u.email LIKE '%@demo.com') AS products,
  (SELECT COUNT(*) FROM public.orders o JOIN public.buyers b ON b.id = o.buyer_id JOIN public.users u ON u.id = b.user_id WHERE u.email LIKE '%@demo.com') AS orders,
  (SELECT COUNT(*) FROM public.notifications n JOIN public.users u ON u.id = n.user_id WHERE u.email LIKE '%@demo.com') AS notifications;

\ir ../../scripts/seed-demo-data.sql
\ir ../../scripts/seed-demo-data.sql

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM demo_seed_counts AS baseline
    WHERE baseline.users <> (SELECT COUNT(*) FROM public.users WHERE email LIKE '%@demo.com')
       OR baseline.farmers <> (SELECT COUNT(*) FROM public.farmers f JOIN public.users u ON u.id = f.user_id WHERE u.email LIKE '%@demo.com')
       OR baseline.buyers <> (SELECT COUNT(*) FROM public.buyers b JOIN public.users u ON u.id = b.user_id WHERE u.email LIKE '%@demo.com')
       OR baseline.products <> (SELECT COUNT(*) FROM public.products p JOIN public.farmers f ON f.id = p.farmer_id JOIN public.users u ON u.id = f.user_id WHERE u.email LIKE '%@demo.com')
       OR baseline.orders <> (SELECT COUNT(*) FROM public.orders o JOIN public.buyers b ON b.id = o.buyer_id JOIN public.users u ON u.id = b.user_id WHERE u.email LIKE '%@demo.com')
       OR baseline.notifications <> (SELECT COUNT(*) FROM public.notifications n JOIN public.users u ON u.id = n.user_id WHERE u.email LIKE '%@demo.com')
  ) THEN
    RAISE EXCEPTION 'Repeated demo seed execution changed demo record counts';
  END IF;
END;
$$;

DROP TABLE demo_seed_counts;
