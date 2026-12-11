\set ON_ERROR_STOP on
SET client_min_messages = warning;

CREATE TEMP TABLE face_027_assertions (label TEXT NOT NULL);
CREATE FUNCTION pg_temp.face_027_assert(p_label TEXT, p_passed BOOLEAN)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF p_passed IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'FACE-027 ASSERTION FAILED: %', p_label;
  END IF;
  INSERT INTO pg_temp.face_027_assertions VALUES (p_label);
  RAISE NOTICE 'PASS: %', p_label;
END;
$$;

DO $structure$
DECLARE
  v_count INTEGER;
BEGIN
  SELECT count(*) INTO v_count FROM pg_catalog.pg_tables
  WHERE schemaname = 'public'
    AND tablename IN ('face_verification_templates', 'face_verification_challenges');
  PERFORM pg_temp.face_027_assert('migration created both biometric tables', v_count = 2);
  PERFORM pg_temp.face_027_assert('both tables enable RLS', (
    SELECT count(*) = 2 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN ('face_verification_templates', 'face_verification_challenges')
      AND c.relrowsecurity
  ));
  PERFORM pg_temp.face_027_assert('anon and authenticated have no direct table privileges', (
    NOT has_table_privilege('anon', 'public.face_verification_templates', 'SELECT,INSERT,UPDATE,DELETE')
    AND NOT has_table_privilege('authenticated', 'public.face_verification_templates', 'SELECT,INSERT,UPDATE,DELETE')
    AND NOT has_table_privilege('anon', 'public.face_verification_challenges', 'SELECT,INSERT,UPDATE,DELETE')
    AND NOT has_table_privilege('authenticated', 'public.face_verification_challenges', 'SELECT,INSERT,UPDATE,DELETE')
  ));
  PERFORM pg_temp.face_027_assert('service_role has direct table access', (
    has_table_privilege('service_role', 'public.face_verification_templates', 'SELECT,INSERT,UPDATE,DELETE')
    AND has_table_privilege('service_role', 'public.face_verification_challenges', 'SELECT,INSERT,UPDATE,DELETE')
  ));
  PERFORM pg_temp.face_027_assert('only service_role can execute challenge RPCs', (
    has_function_privilege('service_role', 'public.issue_face_verification_challenge(uuid,text,text,text,jsonb,timestamptz,timestamptz)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.consume_face_verification_challenge(text,uuid,text,text,timestamptz)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.issue_face_verification_challenge(uuid,text,text,text,jsonb,timestamptz,timestamptz)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.issue_face_verification_challenge(uuid,text,text,text,jsonb,timestamptz,timestamptz)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.consume_face_verification_challenge(text,uuid,text,text,timestamptz)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.consume_face_verification_challenge(text,uuid,text,text,timestamptz)', 'EXECUTE')
  ));
END;
$structure$;

DO $lifecycle$
DECLARE
  v_user UUID := '10000000-0000-4000-8000-000000000001';
  v_other UUID := '20000000-0000-4000-8000-000000000002';
  v_challenge UUID;
  v_hash TEXT := repeat('a', 64);
  v_session TEXT := repeat('b', 64);
  v_other_session TEXT := repeat('c', 64);
  v_rejected BOOLEAN;
  v_consumed INTEGER;
BEGIN
  INSERT INTO public.users(id, email) VALUES
    (v_user, 'face-user-one@example.test'),
    (v_other, 'face-user-two@example.test');

  INSERT INTO public.face_verification_templates(
    user_id, encrypted_template, encryption_nonce, encryption_tag,
    encryption_key_version, model_version, consent_version, consented_at
  ) VALUES (
    v_user, decode('00', 'hex'), decode(repeat('01', 12), 'hex'), decode(repeat('02', 16), 'hex'),
    'v1', 'buffalo_l-onnx-v1', 'face-consent-v1', clock_timestamp()
  );
  PERFORM pg_temp.face_027_assert('valid encrypted template inserts', EXISTS (
    SELECT 1 FROM public.face_verification_templates WHERE user_id = v_user
  ));

  v_rejected := FALSE;
  BEGIN
    INSERT INTO public.face_verification_templates(
      user_id, encrypted_template, encryption_nonce, encryption_tag,
      encryption_key_version, model_version, consent_version, consented_at
    ) VALUES (
      v_other, decode('00', 'hex'), decode('01', 'hex'), decode('02', 'hex'),
      'v1', 'buffalo_l-onnx-v1', 'face-consent-v1', clock_timestamp()
    );
  EXCEPTION WHEN check_violation THEN
    v_rejected := TRUE;
  END;
  PERFORM pg_temp.face_027_assert('nonce and tag length constraints reject invalid metadata', v_rejected);

  v_rejected := FALSE;
  BEGIN
    INSERT INTO public.face_verification_challenges(
      user_id, purpose, challenge_hash, session_hash, instructions, expires_at
    ) VALUES (
      v_user, 'unknown', repeat('d', 64), repeat('e', 64),
      '["center","turn_left","turn_right"]'::JSONB,
      clock_timestamp() + INTERVAL '2 minutes'
    );
  EXCEPTION WHEN check_violation THEN
    v_rejected := TRUE;
  END;
  PERFORM pg_temp.face_027_assert('challenge purpose constraint rejects unknown purpose', v_rejected);

  v_rejected := FALSE;
  BEGIN
    INSERT INTO public.face_verification_challenges(
      user_id, purpose, challenge_hash, session_hash, instructions, expires_at
    ) VALUES (
      v_user, 'verify', repeat('f', 64), repeat('e', 64),
      '["center","turn_left","center"]'::JSONB,
      clock_timestamp() + INTERVAL '2 minutes'
    );
  EXCEPTION WHEN check_violation THEN
    v_rejected := TRUE;
  END;
  PERFORM pg_temp.face_027_assert('challenge instructions constraint rejects invalid sequences', v_rejected);

  INSERT INTO public.face_verification_challenges(
    user_id, purpose, challenge_hash, session_hash, instructions,
    expires_at, created_at
  ) VALUES (
    v_user, 'verify', repeat('0', 64), v_session,
    '["center","turn_left","turn_right"]'::JSONB,
    clock_timestamp() - INTERVAL '1 second',
    clock_timestamp() - INTERVAL '11 minutes'
  );
  v_challenge := public.issue_face_verification_challenge(
    v_user,
    'verify',
    v_hash,
    v_session,
    '["center","turn_left","turn_right"]'::JSONB,
    clock_timestamp() + INTERVAL '2 minutes',
    clock_timestamp() - INTERVAL '10 minutes'
  );
  PERFORM pg_temp.face_027_assert('expired challenge older than rate window is cleaned before issuance', (
    v_challenge IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.face_verification_challenges
      WHERE challenge_hash = repeat('0', 64)
    )
  ));

  PERFORM pg_temp.face_027_assert('challenge issued for account owner', EXISTS (
    SELECT 1 FROM public.face_verification_challenges WHERE id = v_challenge AND user_id = v_user
  ));
  PERFORM pg_temp.face_027_assert('cross-account challenge consumption is rejected', (
    SELECT count(*) = 0
    FROM public.consume_face_verification_challenge(
      v_hash, v_other, v_session, 'verify', clock_timestamp()
    )
  ));
  PERFORM pg_temp.face_027_assert('cross-session challenge consumption is rejected', (
    SELECT count(*) = 0
    FROM public.consume_face_verification_challenge(
      v_hash, v_user, v_other_session, 'verify', clock_timestamp()
    )
  ));
  SELECT count(*) INTO v_consumed
  FROM public.consume_face_verification_challenge(
    v_hash, v_user, v_session, 'verify', clock_timestamp()
  );
  PERFORM pg_temp.face_027_assert('challenge consumption succeeds once', v_consumed = 1);
  PERFORM pg_temp.face_027_assert('replayed challenge is rejected', (
    SELECT count(*) = 0
    FROM public.consume_face_verification_challenge(
      v_hash, v_user, v_session, 'verify', clock_timestamp()
    )
  ));

  v_rejected := FALSE;
  BEGIN
    PERFORM public.consume_face_verification_challenge(
      repeat('1', 64), v_user, v_session, 'verify', clock_timestamp()
    );
  EXCEPTION WHEN OTHERS THEN
    v_rejected := TRUE;
  END;
  PERFORM pg_temp.face_027_assert('unknown challenge returns no row rather than an exception', NOT v_rejected);

  DELETE FROM public.users WHERE id = v_user;
  PERFORM pg_temp.face_027_assert('account deletion cascades to template and challenge rows', (
    NOT EXISTS (SELECT 1 FROM public.face_verification_templates WHERE user_id = v_user)
    AND NOT EXISTS (SELECT 1 FROM public.face_verification_challenges WHERE user_id = v_user)
  ));
END;
$lifecycle$;

SELECT 'SQL_ASSERTION_COUNT=' || count(*) FROM pg_temp.face_027_assertions;
SELECT label FROM pg_temp.face_027_assertions ORDER BY label;
