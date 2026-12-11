\set ON_ERROR_STOP on

SELECT id::TEXT AS admin_a_id
FROM public.users
WHERE email = 'admin@demo.com'
\gset
SELECT id::TEXT AS farmer_id
FROM public.users
WHERE email = 'farmer1@demo.com'
\gset
\set admin_b_id 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

SELECT set_config('face_test.admin_a_id', :'admin_a_id', FALSE);
SELECT set_config('face_test.admin_b_id', :'admin_b_id', FALSE);
SELECT set_config('face_test.farmer_id', :'farmer_id', FALSE);

BEGIN;

INSERT INTO public.users (id, email, phone, password_hash, role, is_verified)
VALUES (
  :'admin_b_id'::UUID,
  'admin2@demo.com',
  NULL,
  '',
  'admin',
  TRUE
)
ON CONFLICT (id) DO UPDATE SET role = 'admin', is_verified = TRUE;

INSERT INTO auth.users (
  id, email, raw_app_meta_data, raw_user_meta_data
)
VALUES (
  :'admin_b_id'::UUID,
  'admin2@demo.com',
  '{"agribridge_provisioner":"seed-demo-auth","marketplace_role":"admin"}',
  '{"role":"admin"}'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.face_verification_templates (
  user_id, encrypted_template, encryption_nonce, encryption_tag,
  encryption_key_version, model_version, consent_version, consented_at
)
VALUES
  (
    :'admin_a_id'::UUID,
    decode('01', 'hex'),
    decode(REPEAT('02', 12), 'hex'),
    decode(REPEAT('03', 16), 'hex'),
    'v1', 'buffalo_l-onnx-v1', 'face-consent-v1', NOW()
  ),
  (
    :'admin_b_id'::UUID,
    decode('04', 'hex'),
    decode(REPEAT('05', 12), 'hex'),
    decode(REPEAT('06', 16), 'hex'),
    'v1', 'buffalo_l-onnx-v1', 'face-consent-v1', NOW()
  )
ON CONFLICT (user_id) DO NOTHING;

SELECT public.grant_admin_face_authentication(
  :'admin_a_id'::UUID,
  'session-a',
  NOW()
);
SELECT public.grant_admin_face_authentication(
  :'admin_b_id'::UUID,
  'session-b',
  NOW()
);

DO $test$
BEGIN
  IF has_function_privilege('authenticated', 'public.is_admin_face_authorized()', 'EXECUTE') THEN
    RAISE EXCEPTION 'is_admin_face_authorized unexpectedly executable by authenticated';
  END IF;
  IF has_function_privilege('anon', 'public.is_admin_face_authorized()', 'EXECUTE') THEN
    RAISE EXCEPTION 'is_admin_face_authorized unexpectedly executable by anon';
  END IF;
  IF has_function_privilege('service_role', 'public.is_admin_face_authorized()', 'EXECUTE') THEN
    RAISE EXCEPTION 'is_admin_face_authorized unexpectedly executable by service_role';
  END IF;
  IF has_function_privilege('authenticated', 'public.require_admin_face_grant(uuid,text,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'require_admin_face_grant unexpectedly executable by authenticated';
  END IF;
  IF has_function_privilege('anon', 'public.require_admin_face_grant(uuid,text,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'require_admin_face_grant unexpectedly executable by anon';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.require_admin_face_grant(uuid,text,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role lost require_admin_face_grant execute privilege';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.is_admin()', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated lost is_admin execute privilege';
  END IF;
  IF has_function_privilege('anon', 'public.is_admin()', 'EXECUTE') THEN
    RAISE EXCEPTION 'is_admin unexpectedly executable by anon';
  END IF;
  IF NOT (
    SELECT prosecdef
    FROM pg_proc
    WHERE oid = 'public.is_admin_face_authorized()'::REGPROCEDURE
  ) OR NOT (
    SELECT prosecdef
    FROM pg_proc
    WHERE oid = 'public.require_admin_face_grant(uuid,text,timestamptz)'::REGPROCEDURE
  ) THEN
    RAISE EXCEPTION 'FACE authorization functions must remain SECURITY DEFINER';
  END IF;
END;
$test$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'admin_a_id', TRUE);
SELECT set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin_a_id', 'session_id', 'session-a')::TEXT,
  TRUE
);

DO $test$
BEGIN
  IF public.is_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Valid template and grant did not authorize the admin';
  END IF;
END;
$test$;

RESET ROLE;
SET LOCAL ROLE service_role;
DO $test$
BEGIN
  IF public.require_admin_face_grant(
    current_setting('face_test.admin_a_id')::UUID,
    'session-a',
    NOW()
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Valid template and grant did not pass require_admin_face_grant';
  END IF;
END;
$test$;

RESET ROLE;
UPDATE public.face_verification_templates
SET encrypted_template = decode('0a', 'hex')
WHERE user_id = :'admin_a_id'::UUID;

SET LOCAL ROLE authenticated;
DO $test$
BEGIN
  IF public.is_admin() IS NOT FALSE THEN
    RAISE EXCEPTION 'Template replacement did not invalidate authorization';
  END IF;
END;
$test$;

RESET ROLE;
SET LOCAL ROLE service_role;
DO $test$
BEGIN
  BEGIN
    PERFORM public.require_admin_face_grant(
      current_setting('face_test.admin_a_id')::UUID,
      'session-a',
      NOW()
    );
    RAISE EXCEPTION 'Template replacement left require_admin_face_grant authorized';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'FACE_AUTH_REQUIRED' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

RESET ROLE;
SELECT public.grant_admin_face_authentication(
  :'admin_a_id'::UUID,
  'session-a',
  NOW()
);
DELETE FROM public.face_verification_templates
WHERE user_id = :'admin_a_id'::UUID;

SET LOCAL ROLE authenticated;
DO $test$
BEGIN
  IF public.is_admin() IS NOT FALSE THEN
    RAISE EXCEPTION 'Deleting a template did not invalidate authorization';
  END IF;
END;
$test$;

RESET ROLE;
SET LOCAL ROLE service_role;
DO $test$
BEGIN
  BEGIN
    PERFORM public.require_admin_face_grant(
      current_setting('face_test.admin_a_id')::UUID,
      'session-a',
      NOW()
    );
    RAISE EXCEPTION 'Missing template passed require_admin_face_grant';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'FACE_AUTH_REQUIRED' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

RESET ROLE;
INSERT INTO public.face_verification_templates (
  user_id, encrypted_template, encryption_nonce, encryption_tag,
  encryption_key_version, model_version, consent_version, consented_at
)
VALUES (
  :'admin_a_id'::UUID,
  decode('07', 'hex'),
  decode(REPEAT('08', 12), 'hex'),
  decode(REPEAT('09', 16), 'hex'),
  'v1', 'buffalo_l-onnx-v1', 'face-consent-v1', NOW()
);

DO $test$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.admin_face_authentication_grants
    WHERE user_id = current_setting('face_test.admin_a_id')::UUID
      AND session_id = 'session-a'
      AND revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Template recreation reactivated a stale grant';
  END IF;
END;
$test$;

SET LOCAL ROLE authenticated;
DO $test$
BEGIN
  IF public.is_admin() IS NOT FALSE THEN
    RAISE EXCEPTION 'A stale grant became valid after template recreation';
  END IF;
END;
$test$;

RESET ROLE;
SELECT public.grant_admin_face_authentication(
  :'admin_a_id'::UUID,
  'session-a',
  NOW()
);
SELECT public.grant_admin_face_authentication(
  :'admin_a_id'::UUID,
  'session-expired',
  NOW()
);
UPDATE public.admin_face_authentication_grants
SET issued_at = NOW() - INTERVAL '2 seconds',
    expires_at = NOW() - INTERVAL '1 second'
WHERE user_id = :'admin_a_id'::UUID
  AND session_id = 'session-expired';

SET LOCAL ROLE authenticated;
SELECT set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin_a_id', 'session_id', 'session-expired')::TEXT,
  TRUE
);
DO $test$
BEGIN
  IF public.is_admin() IS NOT FALSE THEN
    RAISE EXCEPTION 'Expired grant remained authorized';
  END IF;
END;
$test$;

RESET ROLE;
SET LOCAL ROLE service_role;
DO $test$
BEGIN
  BEGIN
    PERFORM public.require_admin_face_grant(
      current_setting('face_test.admin_a_id')::UUID,
      'session-expired',
      NOW()
    );
    RAISE EXCEPTION 'Expired grant passed require_admin_face_grant';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'FACE_AUTH_REQUIRED' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'admin_b_id', TRUE);
SELECT set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin_b_id', 'session_id', 'session-a')::TEXT,
  TRUE
);
DO $test$
BEGIN
  IF public.is_admin() IS NOT FALSE THEN
    RAISE EXCEPTION 'Cross-account grant reuse succeeded';
  END IF;
END;
$test$;

SELECT set_config('request.jwt.claim.sub', :'admin_a_id', TRUE);
SELECT set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin_a_id', 'session_id', 'session-b')::TEXT,
  TRUE
);
DO $test$
BEGIN
  IF public.is_admin() IS NOT FALSE THEN
    RAISE EXCEPTION 'Cross-session grant reuse succeeded';
  END IF;
END;
$test$;

RESET ROLE;
SET LOCAL ROLE service_role;
DO $test$
BEGIN
  BEGIN
    PERFORM public.require_admin_face_grant(
      current_setting('face_test.admin_b_id')::UUID,
      'session-a',
      NOW()
    );
    RAISE EXCEPTION 'Cross-account require_admin_face_grant reuse succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'FACE_AUTH_REQUIRED' THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM public.require_admin_face_grant(
      current_setting('face_test.admin_a_id')::UUID,
      'session-b',
      NOW()
    );
    RAISE EXCEPTION 'Cross-session require_admin_face_grant reuse succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'FACE_AUTH_REQUIRED' THEN
      RAISE;
    END IF;
  END;
END;
$test$;

RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'farmer_id', TRUE);
SELECT set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'farmer_id', 'session_id', 'session-a')::TEXT,
  TRUE
);
DO $test$
BEGIN
  IF public.is_admin() IS NOT FALSE THEN
    RAISE EXCEPTION 'Farmer account passed admin facial authorization';
  END IF;
END;
$test$;

ROLLBACK;
