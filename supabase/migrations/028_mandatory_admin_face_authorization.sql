BEGIN;

CREATE TABLE public.admin_authorizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN (
    'registration',
    'initial_enrollment',
    'template_replacement'
  )),
  token_hash TEXT NOT NULL UNIQUE CHECK (LENGTH(token_hash) = 64),
  target_email TEXT,
  target_user_id UUID REFERENCES public.users(id) ON DELETE CASCADE,
  claimed_user_id UUID REFERENCES public.users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  claimed_at TIMESTAMPTZ,
  consumed_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT admin_authorization_target_valid CHECK (
    (kind = 'registration' AND target_email IS NOT NULL AND target_user_id IS NULL)
    OR (kind <> 'registration' AND target_user_id IS NOT NULL AND target_email IS NULL)
  ),
  CONSTRAINT admin_authorization_claim_valid CHECK (
    (claimed_user_id IS NULL AND claimed_at IS NULL)
    OR (claimed_user_id IS NOT NULL AND claimed_at IS NOT NULL)
  ),
  CONSTRAINT admin_authorization_expiry_valid CHECK (expires_at > created_at)
);

CREATE INDEX admin_authorizations_target_email_idx
  ON public.admin_authorizations(LOWER(target_email))
  WHERE consumed_at IS NULL AND revoked_at IS NULL;
CREATE INDEX admin_authorizations_target_user_idx
  ON public.admin_authorizations(target_user_id)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

CREATE TABLE public.admin_face_authentication_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL CHECK (BTRIM(session_id) <> ''),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revocation_reason TEXT,
  CONSTRAINT admin_face_grant_expiry_valid CHECK (expires_at > issued_at),
  UNIQUE (user_id, session_id)
);

CREATE INDEX admin_face_authentication_grants_active_idx
  ON public.admin_face_authentication_grants(user_id, session_id, expires_at)
  WHERE revoked_at IS NULL;

ALTER TABLE public.admin_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_face_authentication_grants ENABLE ROW LEVEL SECURITY;

CREATE POLICY admin_authorizations_no_client_access
  ON public.admin_authorizations
  FOR ALL TO authenticated, anon
  USING (FALSE)
  WITH CHECK (FALSE);

CREATE POLICY admin_face_grants_no_client_access
  ON public.admin_face_authentication_grants
  FOR ALL TO authenticated, anon
  USING (FALSE)
  WITH CHECK (FALSE);

REVOKE ALL ON TABLE public.admin_authorizations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.admin_face_authentication_grants FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_authorizations TO service_role;
GRANT ALL ON TABLE public.admin_face_authentication_grants TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_admin_registration_authorization(
  p_token_hash TEXT,
  p_email TEXT,
  p_auth_user_id UUID,
  p_now TIMESTAMPTZ DEFAULT NOW()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_authorization public.admin_authorizations%ROWTYPE;
BEGIN
  IF p_token_hash IS NULL OR LENGTH(p_token_hash) <> 64
     OR p_email IS NULL OR BTRIM(p_email) = ''
     OR p_auth_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_ADMIN_AUTHORIZATION';
  END IF;

  SELECT authz.*
  INTO v_authorization
  FROM public.admin_authorizations AS authz
  WHERE authz.token_hash = p_token_hash
    AND authz.kind = 'registration'
  FOR UPDATE;

  IF NOT FOUND
     OR LOWER(v_authorization.target_email) IS DISTINCT FROM LOWER(BTRIM(p_email))
     OR v_authorization.expires_at <= p_now
     OR v_authorization.consumed_at IS NOT NULL
     OR v_authorization.revoked_at IS NOT NULL
     OR (
       v_authorization.claimed_user_id IS NOT NULL
       AND v_authorization.claimed_user_id IS DISTINCT FROM p_auth_user_id
     ) THEN
    RAISE EXCEPTION 'INVALID_ADMIN_AUTHORIZATION';
  END IF;

  UPDATE public.admin_authorizations
  SET claimed_user_id = p_auth_user_id,
      claimed_at = COALESCE(claimed_at, p_now)
  WHERE id = v_authorization.id;

  RETURN JSONB_BUILD_OBJECT(
    'id', v_authorization.id,
    'kind', v_authorization.kind,
    'target_email', v_authorization.target_email
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.release_admin_registration_authorization(
  p_token_hash TEXT,
  p_auth_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_updated INTEGER;
BEGIN
  UPDATE public.admin_authorizations
  SET claimed_user_id = NULL,
      claimed_at = NULL
  WHERE token_hash = p_token_hash
    AND kind = 'registration'
    AND claimed_user_id = p_auth_user_id
    AND consumed_at IS NULL
    AND revoked_at IS NULL;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated = 1;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_admin_face_authorization(
  p_token_hash TEXT,
  p_user_id UUID,
  p_now TIMESTAMPTZ DEFAULT NOW()
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_authorization public.admin_authorizations%ROWTYPE;
BEGIN
  SELECT authz.*
  INTO v_authorization
  FROM public.admin_authorizations AS authz
  WHERE authz.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND
     OR v_authorization.expires_at <= p_now
     OR v_authorization.consumed_at IS NOT NULL
     OR v_authorization.revoked_at IS NOT NULL
     OR (
       v_authorization.kind = 'registration'
       AND v_authorization.claimed_user_id IS DISTINCT FROM p_user_id
     )
     OR (
       v_authorization.kind <> 'registration'
       AND v_authorization.target_user_id IS DISTINCT FROM p_user_id
     ) THEN
    RAISE EXCEPTION 'INVALID_ADMIN_AUTHORIZATION';
  END IF;

  RETURN v_authorization.kind;
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_admin_face_enrollment(
  p_token_hash TEXT,
  p_user_id UUID,
  p_now TIMESTAMPTZ DEFAULT NOW()
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_authorization public.admin_authorizations%ROWTYPE;
  v_template_exists BOOLEAN;
BEGIN
  SELECT authz.*
  INTO v_authorization
  FROM public.admin_authorizations AS authz
  WHERE authz.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND
     OR v_authorization.expires_at <= p_now
     OR v_authorization.consumed_at IS NOT NULL
     OR v_authorization.revoked_at IS NOT NULL
     OR (
       v_authorization.kind = 'registration'
       AND v_authorization.claimed_user_id IS DISTINCT FROM p_user_id
     )
     OR (
       v_authorization.kind <> 'registration'
       AND v_authorization.target_user_id IS DISTINCT FROM p_user_id
     ) THEN
    RAISE EXCEPTION 'INVALID_ADMIN_AUTHORIZATION';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.face_verification_templates
    WHERE user_id = p_user_id
  ) INTO v_template_exists;

  IF NOT v_template_exists
     OR NOT EXISTS (
       SELECT 1 FROM public.users
       WHERE id = p_user_id AND role = 'admin'
     )
     OR (
       v_authorization.kind IN ('registration', 'initial_enrollment')
       AND EXISTS (
         SELECT 1 FROM public.face_verification_templates
         WHERE user_id = p_user_id
           AND enrolled_at < p_now - INTERVAL '1 minute'
       )
     ) THEN
    RAISE EXCEPTION 'ADMIN_ENROLLMENT_INCOMPLETE';
  END IF;

  UPDATE public.admin_authorizations
  SET consumed_at = p_now
  WHERE id = v_authorization.id;

  UPDATE public.users
  SET is_verified = TRUE,
      updated_at = p_now
  WHERE id = p_user_id AND role = 'admin';

  UPDATE public.admin_face_authentication_grants
  SET revoked_at = p_now,
      revocation_reason = 'face_template_replaced'
  WHERE user_id = p_user_id AND revoked_at IS NULL;

  RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.is_admin_face_authorized()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.users AS app_user
    JOIN public.admin_face_authentication_grants AS face_grant
      ON face_grant.user_id = app_user.id
    WHERE app_user.id = auth.uid()
      AND app_user.role = 'admin'
      AND app_user.is_verified IS TRUE
      AND face_grant.session_id = NULLIF(BTRIM(auth.jwt()->>'session_id'), '')
      AND face_grant.revoked_at IS NULL
      AND face_grant.expires_at > pg_catalog.now()
  );
$function$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
  SELECT public.is_admin_face_authorized();
$function$;

REVOKE ALL ON FUNCTION public.is_admin_face_authorized() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.require_admin_face_grant(
  p_user_id UUID,
  p_session_id TEXT,
  p_now TIMESTAMPTZ DEFAULT NOW()
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
BEGIN
  IF p_user_id IS NULL OR p_session_id IS NULL OR BTRIM(p_session_id) = '' THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.users AS app_user
    JOIN public.admin_face_authentication_grants AS face_grant
      ON face_grant.user_id = app_user.id
    WHERE app_user.id = p_user_id
      AND app_user.role = 'admin'
      AND app_user.is_verified IS TRUE
      AND face_grant.session_id = p_session_id
      AND face_grant.revoked_at IS NULL
      AND face_grant.expires_at > p_now
  ) THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.grant_admin_face_authentication(
  p_user_id UUID,
  p_session_id TEXT,
  p_now TIMESTAMPTZ DEFAULT NOW()
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
BEGIN
  IF p_user_id IS NULL OR p_session_id IS NULL OR BTRIM(p_session_id) = '' THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.users AS app_user
    WHERE app_user.id = p_user_id
      AND app_user.role = 'admin'
      AND app_user.is_verified IS TRUE
  ) OR NOT EXISTS (
    SELECT 1 FROM public.face_verification_templates
    WHERE user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'FACE_ENROLLMENT_REQUIRED';
  END IF;

  INSERT INTO public.admin_face_authentication_grants (
    user_id, session_id, issued_at, expires_at
  )
  VALUES (
    p_user_id,
    p_session_id,
    p_now,
    p_now + INTERVAL '30 minutes'
  )
  ON CONFLICT (user_id, session_id)
  DO UPDATE SET
    issued_at = EXCLUDED.issued_at,
    expires_at = EXCLUDED.expires_at,
    revoked_at = NULL,
    revocation_reason = NULL;

  RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.revoke_admin_face_authentication(
  p_user_id UUID,
  p_session_id TEXT,
  p_reason TEXT,
  p_now TIMESTAMPTZ DEFAULT NOW()
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_updated INTEGER;
BEGIN
  UPDATE public.admin_face_authentication_grants
  SET revoked_at = p_now,
      revocation_reason = NULLIF(BTRIM(p_reason), '')
  WHERE user_id = p_user_id
    AND (
      p_session_id IS NULL
      OR session_id = p_session_id
    )
    AND revoked_at IS NULL;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$function$;

REVOKE ALL ON FUNCTION public.reserve_admin_registration_authorization(TEXT, TEXT, UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_admin_registration_authorization(TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_admin_face_authorization(TEXT, UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_admin_face_enrollment(TEXT, UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.require_admin_face_grant(UUID, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.grant_admin_face_authentication(UUID, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.revoke_admin_face_authentication(UUID, TEXT, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.reserve_admin_registration_authorization(TEXT, TEXT, UUID, TIMESTAMPTZ)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.release_admin_registration_authorization(TEXT, UUID)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.validate_admin_face_authorization(TEXT, UUID, TIMESTAMPTZ)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_admin_face_enrollment(TEXT, UUID, TIMESTAMPTZ)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.require_admin_face_grant(UUID, TEXT, TIMESTAMPTZ)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.grant_admin_face_authentication(UUID, TEXT, TIMESTAMPTZ)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_admin_face_authentication(UUID, TEXT, TEXT, TIMESTAMPTZ)
  TO service_role;

CREATE OR REPLACE FUNCTION public.provision_marketplace_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_is_seed_provisioner BOOLEAN := COALESCE(
    NEW.raw_app_meta_data->>'agribridge_provisioner' = 'seed-demo-auth',
    FALSE
  );
  v_is_admin_registration BOOLEAN := COALESCE(
    NEW.raw_app_meta_data->>'agribridge_provisioner' = 'admin-registration',
    FALSE
  );
  v_role TEXT;
  v_existing_user_id UUID;
  v_existing_role TEXT;
  v_name TEXT := COALESCE(
    NULLIF(BTRIM(NEW.raw_user_meta_data->>'name'), ''),
    NULLIF(BTRIM(NEW.raw_user_meta_data->>'display_name'), '')
  );
  v_phone TEXT := NULLIF(BTRIM(NEW.raw_user_meta_data->>'phone'), '');
BEGIN
  v_role := CASE
    WHEN v_is_seed_provisioner
      THEN NEW.raw_app_meta_data->>'marketplace_role'
    ELSE NEW.raw_user_meta_data->>'role'
  END;

  IF v_role IS NULL
     OR v_role NOT IN ('farmer', 'buyer', 'admin')
     OR NEW.email IS NULL
     OR (
       v_role = 'admin'
       AND NOT v_is_seed_provisioner
       AND NOT v_is_admin_registration
     ) THEN
    RAISE EXCEPTION 'REGISTRATION_INPUT_INVALID';
  END IF;

  IF v_is_admin_registration AND NOT EXISTS (
    SELECT 1
    FROM public.admin_authorizations AS authz
    WHERE authz.kind = 'registration'
      AND LOWER(authz.target_email) = LOWER(NEW.email)
      AND authz.claimed_user_id = NEW.id
      AND authz.expires_at > pg_catalog.now()
      AND authz.consumed_at IS NULL
      AND authz.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'ADMIN_REGISTRATION_AUTHORIZATION_REQUIRED';
  END IF;

  SELECT u.id, u.role
  INTO v_existing_user_id, v_existing_role
  FROM public.users AS u
  WHERE LOWER(u.email) = LOWER(NEW.email)
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing_role IS DISTINCT FROM v_role THEN
      RAISE EXCEPTION 'REGISTRATION_EMAIL_ALREADY_PROVISIONED';
    END IF;
    IF v_existing_user_id = NEW.id OR v_is_seed_provisioner THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'REGISTRATION_EMAIL_ALREADY_PROVISIONED';
  END IF;

  v_name := COALESCE(v_name, SPLIT_PART(NEW.email, '@', 1));

  INSERT INTO public.users (id, email, phone, password_hash, role, is_verified)
  VALUES (
    NEW.id,
    NEW.email,
    v_phone,
    '',
    v_role,
    v_role = 'admin' AND v_is_seed_provisioner
  );

  IF v_role = 'farmer' THEN
    INSERT INTO public.farmers (user_id, name, type, verification_status)
    VALUES (NEW.id, v_name, 'individual', 'pending');
  ELSIF v_role = 'buyer' THEN
    INSERT INTO public.buyers (user_id, name, type)
    VALUES (NEW.id, v_name, 'individual');
  END IF;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.provision_marketplace_auth_user() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.provision_marketplace_auth_user()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.can_access_marketplace_order(p_order_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND (
       public.is_admin_face_authorized()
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
       public.is_admin_face_authorized()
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
       public.is_admin_face_authorized()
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
     AND (
       public.is_admin_face_authorized()
       OR EXISTS (
         SELECT 1
         FROM public.users AS app_user
         WHERE app_user.id = auth.uid()
           AND app_user.role IN ('buyer', 'farmer')
       )
     );
$function$;

ALTER FUNCTION public.update_marketplace_order_status(UUID, TEXT, TEXT)
  RENAME TO update_marketplace_order_status_legacy;
ALTER FUNCTION public.admin_set_verification(TEXT, UUID, TEXT)
  RENAME TO admin_set_verification_legacy;
ALTER FUNCTION public.confirm_marketplace_dispatch(UUID, NUMERIC, TEXT)
  RENAME TO confirm_marketplace_dispatch_legacy;
ALTER FUNCTION public.confirm_marketplace_dispatch_with_route(UUID, NUMERIC, TEXT, JSONB)
  RENAME TO confirm_marketplace_dispatch_with_route_legacy;
ALTER FUNCTION public.record_marketplace_consignment_verification(
  UUID, UUID, UUID, UUID, TEXT, TEXT, BOOLEAN, NUMERIC, TEXT, TEXT,
  UUID, TEXT, NUMERIC, NUMERIC, JSONB, TEXT, TEXT
) RENAME TO record_marketplace_consignment_verification_legacy;
ALTER FUNCTION public.record_marketplace_consignment_resolution(UUID, UUID, UUID, TEXT, TEXT)
  RENAME TO record_marketplace_consignment_resolution_legacy;
ALTER FUNCTION public.assistant_admin_operational_overview(INTEGER)
  RENAME TO assistant_admin_operational_overview_legacy;
ALTER FUNCTION public.get_marketplace_consignment_verification_context(UUID)
  RENAME TO get_marketplace_consignment_verification_context_legacy;
ALTER FUNCTION public.get_marketplace_order_route_context(UUID)
  RENAME TO get_marketplace_order_route_context_legacy;
ALTER FUNCTION public.get_marketplace_dispatch_route_snapshot(UUID)
  RENAME TO get_marketplace_dispatch_route_snapshot_legacy;
ALTER FUNCTION public.get_authorized_traceability_events(
  UUID, UUID, INTEGER, TIMESTAMPTZ, UUID
) RENAME TO get_authorized_traceability_events_legacy;

CREATE OR REPLACE FUNCTION public.update_marketplace_order_status(
  p_order_id UUID,
  p_status TEXT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_role TEXT;
BEGIN
  SELECT app_user.role INTO v_role
  FROM public.users AS app_user
  WHERE app_user.id = auth.uid();
  IF v_role = 'admin' AND NOT public.is_admin_face_authorized() THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  RETURN public.update_marketplace_order_status_legacy(p_order_id, p_status, p_notes);
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_set_verification(
  p_subject_type TEXT,
  p_subject_id UUID,
  p_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
BEGIN
  IF NOT public.is_admin_face_authorized() THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  RETURN public.admin_set_verification_legacy(p_subject_type, p_subject_id, p_status);
END;
$function$;

CREATE OR REPLACE FUNCTION public.confirm_marketplace_dispatch(
  p_order_id UUID,
  p_vehicle_capacity_kg NUMERIC,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
BEGIN
  IF NOT public.is_admin_face_authorized() THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  RETURN public.confirm_marketplace_dispatch_legacy(
    p_order_id, p_vehicle_capacity_kg, p_notes
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.confirm_marketplace_dispatch_with_route(
  p_order_id UUID,
  p_vehicle_capacity_kg NUMERIC,
  p_notes TEXT,
  p_route_data JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
BEGIN
  IF NOT public.is_admin_face_authorized() THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  RETURN public.confirm_marketplace_dispatch_with_route_legacy(
    p_order_id, p_vehicle_capacity_kg, p_notes, p_route_data
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_marketplace_consignment_verification(
  p_verifier_user_id UUID,
  p_verification_id UUID,
  p_order_id UUID,
  p_order_item_id UUID,
  p_decision TEXT,
  p_observed_product_name TEXT,
  p_identity_matches BOOLEAN,
  p_measured_quantity NUMERIC,
  p_manual_quality_notes TEXT,
  p_remarks TEXT,
  p_verification_point_id UUID,
  p_location_type TEXT,
  p_device_lat NUMERIC,
  p_device_lng NUMERIC,
  p_new_quality_assessment JSONB,
  p_evidence_path TEXT,
  p_evidence_sha256 TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
BEGIN
  IF p_verifier_user_id IS DISTINCT FROM auth.uid()
     OR NOT public.is_admin_face_authorized() THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  RETURN public.record_marketplace_consignment_verification_legacy(
    p_verifier_user_id, p_verification_id, p_order_id, p_order_item_id,
    p_decision, p_observed_product_name, p_identity_matches,
    p_measured_quantity, p_manual_quality_notes, p_remarks,
    p_verification_point_id, p_location_type, p_device_lat, p_device_lng,
    p_new_quality_assessment, p_evidence_path, p_evidence_sha256
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_marketplace_consignment_resolution(
  p_actor_id UUID,
  p_order_id UUID,
  p_order_item_id UUID,
  p_resolution TEXT,
  p_notes TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
BEGIN
  IF p_actor_id IS DISTINCT FROM auth.uid()
     OR NOT public.is_admin_face_authorized() THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  RETURN public.record_marketplace_consignment_resolution_legacy(
    p_actor_id, p_order_id, p_order_item_id, p_resolution, p_notes
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.assistant_admin_operational_overview(
  p_limit INTEGER DEFAULT 10
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
BEGIN
  IF NOT public.is_admin_face_authorized() THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  RETURN public.assistant_admin_operational_overview_legacy(p_limit);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_marketplace_consignment_verification_context(
  p_order_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_role TEXT;
BEGIN
  SELECT app_user.role INTO v_role
  FROM public.users AS app_user
  WHERE app_user.id = auth.uid();
  IF v_role = 'admin' AND NOT public.is_admin_face_authorized() THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  RETURN public.get_marketplace_consignment_verification_context_legacy(p_order_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_marketplace_order_route_context(
  p_order_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_role TEXT;
BEGIN
  SELECT app_user.role INTO v_role
  FROM public.users AS app_user
  WHERE app_user.id = auth.uid();
  IF v_role = 'admin' AND NOT public.is_admin_face_authorized() THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  RETURN public.get_marketplace_order_route_context_legacy(p_order_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_marketplace_dispatch_route_snapshot(
  p_order_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_role TEXT;
BEGIN
  SELECT app_user.role INTO v_role
  FROM public.users AS app_user
  WHERE app_user.id = auth.uid();
  IF v_role = 'admin' AND NOT public.is_admin_face_authorized() THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  RETURN public.get_marketplace_dispatch_route_snapshot_legacy(p_order_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_authorized_traceability_events(
  p_order_id UUID DEFAULT NULL,
  p_product_id UUID DEFAULT NULL,
  p_limit INTEGER DEFAULT 100,
  p_before_created_at TIMESTAMPTZ DEFAULT NULL,
  p_before_id UUID DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  event_type TEXT,
  evidence_schema_version INTEGER,
  evidence_hash TEXT,
  status TEXT,
  created_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  chain_id NUMERIC,
  contract_address TEXT,
  transaction_hash TEXT,
  confirmation_block_number BIGINT,
  confirmation_block_hash TEXT,
  last_error_code TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
DECLARE
  v_role TEXT;
BEGIN
  SELECT app_user.role INTO v_role
  FROM public.users AS app_user
  WHERE app_user.id = auth.uid();
  IF v_role = 'admin' AND NOT public.is_admin_face_authorized() THEN
    RAISE EXCEPTION 'FACE_AUTH_REQUIRED';
  END IF;
  RETURN QUERY
  SELECT legacy.*
  FROM public.get_authorized_traceability_events_legacy(
    p_order_id, p_product_id, p_limit, p_before_created_at, p_before_id
  ) AS legacy;
END;
$function$;

REVOKE ALL ON FUNCTION public.update_marketplace_order_status(UUID, TEXT, TEXT)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_set_verification(TEXT, UUID, TEXT)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.confirm_marketplace_dispatch(UUID, NUMERIC, TEXT)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.confirm_marketplace_dispatch_with_route(UUID, NUMERIC, TEXT, JSONB)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_marketplace_consignment_verification(
  UUID, UUID, UUID, UUID, TEXT, TEXT, BOOLEAN, NUMERIC, TEXT, TEXT,
  UUID, TEXT, NUMERIC, NUMERIC, JSONB, TEXT, TEXT
) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_marketplace_consignment_resolution(UUID, UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.assistant_admin_operational_overview(INTEGER)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_marketplace_consignment_verification_context(UUID)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_marketplace_order_route_context(UUID)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_marketplace_dispatch_route_snapshot(UUID)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_authorized_traceability_events(
  UUID, UUID, INTEGER, TIMESTAMPTZ, UUID
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.update_marketplace_order_status(UUID, TEXT, TEXT)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_verification(TEXT, UUID, TEXT)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_marketplace_dispatch(UUID, NUMERIC, TEXT)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_marketplace_dispatch_with_route(UUID, NUMERIC, TEXT, JSONB)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_marketplace_consignment_verification(
  UUID, UUID, UUID, UUID, TEXT, TEXT, BOOLEAN, NUMERIC, TEXT, TEXT,
  UUID, TEXT, NUMERIC, NUMERIC, JSONB, TEXT, TEXT
) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_marketplace_consignment_resolution(UUID, UUID, UUID, TEXT, TEXT)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.assistant_admin_operational_overview(INTEGER)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_marketplace_consignment_verification_context(UUID)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_marketplace_order_route_context(UUID)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_marketplace_dispatch_route_snapshot(UUID)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_authorized_traceability_events(
  UUID, UUID, INTEGER, TIMESTAMPTZ, UUID
) TO authenticated;

REVOKE ALL ON FUNCTION public.update_marketplace_order_status_legacy(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_verification_legacy(TEXT, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_marketplace_dispatch_legacy(UUID, NUMERIC, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_marketplace_dispatch_with_route_legacy(UUID, NUMERIC, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_marketplace_consignment_verification_legacy(
  UUID, UUID, UUID, UUID, TEXT, TEXT, BOOLEAN, NUMERIC, TEXT, TEXT,
  UUID, TEXT, NUMERIC, NUMERIC, JSONB, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_marketplace_consignment_resolution_legacy(UUID, UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assistant_admin_operational_overview_legacy(INTEGER)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_marketplace_consignment_verification_context_legacy(UUID)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_marketplace_order_route_context_legacy(UUID)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_marketplace_dispatch_route_snapshot_legacy(UUID)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_authorized_traceability_events_legacy(
  UUID, UUID, INTEGER, TIMESTAMPTZ, UUID
) FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.admin_authorizations IS
  'Owner-issued, hashed, single-use authorizations for admin registration and facial credential lifecycle.';
COMMENT ON TABLE public.admin_face_authentication_grants IS
  'Short-lived admin facial authentication grants bound to a Supabase session ID.';

COMMIT;
