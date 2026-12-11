\set ON_ERROR_STOP on

SELECT id::TEXT AS admin_id FROM public.users WHERE email = 'admin@demo.com' \gset
SELECT id::TEXT AS farmer_id FROM public.users WHERE email = 'farmer1@demo.com' \gset

BEGIN;

INSERT INTO public.face_verification_templates (
  user_id, encrypted_template, encryption_nonce, encryption_tag,
  encryption_key_version, model_version, consent_version, consented_at
)
VALUES (
  :'admin_id'::UUID,
  decode('01', 'hex'),
  decode(REPEAT('02', 12), 'hex'),
  decode(REPEAT('03', 16), 'hex'),
  'v1', 'buffalo_l-onnx-v1', 'face-consent-v1', NOW()
)
ON CONFLICT (user_id) DO UPDATE SET
  updated_at = NOW();

DELETE FROM public.verification_points
WHERE name = 'Face authorization test point';

INSERT INTO public.verification_points (
  name, address, location_lat, location_lng, authorized_verifier_id, created_by
)
VALUES (
  'Face authorization test point',
  'Local test address',
  19.9975,
  73.7898,
  :'admin_id'::UUID,
  :'admin_id'::UUID
)
ON CONFLICT DO NOTHING;

DO $$
BEGIN
  IF has_function_privilege('authenticated', 'public.admin_set_verification(text,uuid,text)', 'EXECUTE') IS NOT TRUE THEN
    RAISE EXCEPTION 'Authenticated role cannot execute the protected admin RPC';
  END IF;
  IF has_function_privilege('authenticated', 'public.admin_set_verification_legacy(text,uuid,text)', 'EXECUTE') IS TRUE THEN
    RAISE EXCEPTION 'Legacy admin RPC remains executable by authenticated users';
  END IF;
END;
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'admin_id', TRUE);
SELECT set_config('request.jwt.claim.session_id', 'session-a', TRUE);
SELECT set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin_id', 'session_id', 'session-a')::TEXT,
  TRUE
);

DO $$
BEGIN
  BEGIN
    PERFORM public.assistant_admin_operational_overview(1);
    RAISE EXCEPTION 'Admin RPC succeeded without a face grant';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'FACE_AUTH_REQUIRED' THEN
      RAISE;
    END IF;
  END;

  IF (SELECT COUNT(*) FROM public.verification_points) <> 0 THEN
    RAISE EXCEPTION 'Admin table RLS exposed rows without a face grant';
  END IF;
END;
$$;

SET LOCAL ROLE postgres;
SELECT public.grant_admin_face_authentication(
  :'admin_id'::UUID,
  'session-a',
  NOW()
);

SET LOCAL ROLE authenticated;
DO $$
DECLARE
  v_result JSONB;
  v_visible_points INTEGER;
BEGIN
  v_result := public.assistant_admin_operational_overview(1);
  IF v_result IS NULL THEN
    RAISE EXCEPTION 'Granted admin RPC did not return an operational overview';
  END IF;

  SELECT COUNT(*) INTO v_visible_points
  FROM public.verification_points;
  IF v_visible_points <> 1 THEN
    RAISE EXCEPTION 'Granted admin session could not read protected verification points';
  END IF;
END;
$$;

SELECT set_config('request.jwt.claim.session_id', 'session-b', TRUE);
SELECT set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin_id', 'session_id', 'session-b')::TEXT,
  TRUE
);
DO $$
BEGIN
  BEGIN
    PERFORM public.assistant_admin_operational_overview(1);
    RAISE EXCEPTION 'Cross-session face grant was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'FACE_AUTH_REQUIRED' THEN
      RAISE;
    END IF;
  END;
END;
$$;

SELECT set_config('request.jwt.claim.sub', :'farmer_id', TRUE);
SELECT set_config('request.jwt.claim.session_id', 'session-a', TRUE);
SELECT set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'farmer_id', 'session_id', 'session-a')::TEXT,
  TRUE
);
DO $$
BEGIN
  BEGIN
    PERFORM public.assistant_admin_operational_overview(1);
    RAISE EXCEPTION 'Cross-account face grant was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'FACE_AUTH_REQUIRED' THEN
      RAISE;
    END IF;
  END;
END;
$$;

SET LOCAL ROLE postgres;
SELECT public.revoke_admin_face_authentication(
  :'admin_id'::UUID,
  'session-a',
  'test_logout',
  NOW()
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', :'admin_id', TRUE);
SELECT set_config('request.jwt.claim.session_id', 'session-a', TRUE);
SELECT set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', :'admin_id', 'session_id', 'session-a')::TEXT,
  TRUE
);
DO $$
BEGIN
  BEGIN
    PERFORM public.assistant_admin_operational_overview(1);
    RAISE EXCEPTION 'Revoked face grant remained usable';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'FACE_AUTH_REQUIRED' THEN
      RAISE;
    END IF;
  END;
END;
$$;

SET LOCAL ROLE postgres;
DO $$
DECLARE
  v_user_id UUID := gen_random_uuid();
  v_token_hash TEXT := REPEAT('a', 64);
  v_expired_hash TEXT := REPEAT('b', 64);
  v_wrong_email_hash TEXT := REPEAT('c', 64);
BEGIN
  INSERT INTO public.users (
    id, email, phone, password_hash, role, is_verified
  )
  VALUES (
    v_user_id,
    'face-028-registration-' || v_user_id::TEXT || '@invalid.local',
    NULL,
    '',
    'admin',
    FALSE
  );

  INSERT INTO public.admin_authorizations (
    kind, token_hash, target_email, expires_at
  )
  VALUES (
    'registration',
    v_token_hash,
    'face-028-registration-' || v_user_id::TEXT || '@invalid.local',
    NOW() + INTERVAL '1 hour'
  );

  PERFORM public.reserve_admin_registration_authorization(
    v_token_hash,
    'face-028-registration-' || v_user_id::TEXT || '@invalid.local',
    v_user_id,
    NOW()
  );

  INSERT INTO public.face_verification_templates (
    user_id, encrypted_template, encryption_nonce, encryption_tag,
    encryption_key_version, model_version, consent_version, consented_at
  )
  VALUES (
    v_user_id,
    decode('04', 'hex'),
    decode(REPEAT('05', 12), 'hex'),
    decode(REPEAT('06', 16), 'hex'),
    'v1', 'buffalo_l-onnx-v1', 'face-consent-v1', NOW()
  );

  IF public.complete_admin_face_enrollment(v_token_hash, v_user_id, NOW()) IS NOT TRUE THEN
    RAISE EXCEPTION 'Valid registration authorization was not consumed';
  END IF;

  BEGIN
    PERFORM public.complete_admin_face_enrollment(v_token_hash, v_user_id, NOW());
    RAISE EXCEPTION 'Registration authorization was reusable';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'INVALID_ADMIN_AUTHORIZATION' THEN
      RAISE;
    END IF;
  END;

  INSERT INTO public.admin_authorizations (
    kind, token_hash, target_email, expires_at
  )
  VALUES (
    'registration',
    v_expired_hash,
    'expired-' || v_user_id::TEXT || '@invalid.local',
    NOW() + INTERVAL '1 second'
  );
  BEGIN
    PERFORM public.reserve_admin_registration_authorization(
      v_expired_hash,
      'expired-' || v_user_id::TEXT || '@invalid.local',
      v_user_id,
      NOW() + INTERVAL '1 hour'
    );
    RAISE EXCEPTION 'Expired registration authorization was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'INVALID_ADMIN_AUTHORIZATION' THEN
      RAISE;
    END IF;
  END;

  INSERT INTO public.admin_authorizations (
    kind, token_hash, target_email, expires_at
  )
  VALUES (
    'registration',
    v_wrong_email_hash,
    'bound-' || v_user_id::TEXT || '@invalid.local',
    NOW() + INTERVAL '1 hour'
  );
  BEGIN
    PERFORM public.reserve_admin_registration_authorization(
      v_wrong_email_hash,
      'wrong-' || v_user_id::TEXT || '@invalid.local',
      v_user_id,
      NOW()
    );
    RAISE EXCEPTION 'Email-unbound registration authorization was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'INVALID_ADMIN_AUTHORIZATION' THEN
      RAISE;
    END IF;
  END;
END;
$$;

ROLLBACK;
