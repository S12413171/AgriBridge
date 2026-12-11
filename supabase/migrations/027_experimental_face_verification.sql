BEGIN;

CREATE TABLE public.face_verification_templates (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  encrypted_template BYTEA NOT NULL,
  encryption_nonce BYTEA NOT NULL,
  encryption_tag BYTEA NOT NULL,
  encryption_key_version TEXT NOT NULL,
  model_version TEXT NOT NULL,
  consent_version TEXT NOT NULL,
  consented_at TIMESTAMPTZ NOT NULL,
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_verified_at TIMESTAMPTZ,
  CONSTRAINT face_template_nonce_length CHECK (OCTET_LENGTH(encryption_nonce) = 12),
  CONSTRAINT face_template_tag_length CHECK (OCTET_LENGTH(encryption_tag) = 16),
  CONSTRAINT face_template_nonempty CHECK (OCTET_LENGTH(encrypted_template) > 0),
  CONSTRAINT face_template_key_version_valid CHECK (BTRIM(encryption_key_version) <> ''),
  CONSTRAINT face_template_model_version_valid CHECK (BTRIM(model_version) <> ''),
  CONSTRAINT face_template_consent_version_valid CHECK (BTRIM(consent_version) <> '')
);

CREATE TABLE public.face_verification_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('enroll', 'verify')),
  challenge_hash TEXT NOT NULL UNIQUE,
  session_hash TEXT NOT NULL,
  instructions JSONB NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 1),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT face_challenge_instructions_valid CHECK (
    JSONB_TYPEOF(instructions) = 'array'
    AND JSONB_ARRAY_LENGTH(instructions) = 3
    AND (
      instructions = '["center","turn_left","turn_right"]'::JSONB
      OR instructions = '["center","turn_right","turn_left"]'::JSONB
    )
  ),
  CONSTRAINT face_challenge_expiry_valid CHECK (expires_at > created_at),
  CONSTRAINT face_challenge_hash_length CHECK (LENGTH(challenge_hash) = 64),
  CONSTRAINT face_challenge_session_hash_length CHECK (LENGTH(session_hash) = 64)
);

CREATE INDEX face_verification_challenges_user_created_idx
  ON public.face_verification_challenges(user_id, created_at DESC);

ALTER TABLE public.face_verification_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.face_verification_challenges ENABLE ROW LEVEL SECURITY;

CREATE POLICY face_templates_no_client_access
  ON public.face_verification_templates
  FOR ALL
  TO authenticated, anon
  USING (FALSE)
  WITH CHECK (FALSE);

CREATE POLICY face_challenges_no_client_access
  ON public.face_verification_challenges
  FOR ALL
  TO authenticated, anon
  USING (FALSE)
  WITH CHECK (FALSE);

REVOKE ALL ON TABLE public.face_verification_templates FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.face_verification_challenges FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.face_verification_templates TO service_role;
GRANT ALL ON TABLE public.face_verification_challenges TO service_role;

CREATE OR REPLACE FUNCTION public.issue_face_verification_challenge(
  p_user_id UUID,
  p_purpose TEXT,
  p_challenge_hash TEXT,
  p_session_hash TEXT,
  p_instructions JSONB,
  p_expires_at TIMESTAMPTZ,
  p_window_start TIMESTAMPTZ
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_challenge_id UUID;
  v_recent_count INTEGER;
BEGIN
  DELETE FROM public.face_verification_challenges AS challenge
  WHERE challenge.id IN (
    SELECT expired.id
    FROM public.face_verification_challenges AS expired
    WHERE expired.user_id = p_user_id
      AND expired.expires_at < pg_catalog.clock_timestamp()
      AND expired.created_at < p_window_start
    ORDER BY expired.created_at
    LIMIT 100
  );

  PERFORM 1
  FROM public.users
  WHERE id = p_user_id
  FOR UPDATE;

  SELECT COUNT(*)
  INTO v_recent_count
  FROM public.face_verification_challenges
  WHERE user_id = p_user_id
    AND created_at >= p_window_start;

  IF v_recent_count >= 5 THEN
    RAISE EXCEPTION 'FACE_CHALLENGE_RATE_LIMITED';
  END IF;

  INSERT INTO public.face_verification_challenges (
    user_id,
    purpose,
    challenge_hash,
    session_hash,
    instructions,
    expires_at
  )
  VALUES (
    p_user_id,
    p_purpose,
    p_challenge_hash,
    p_session_hash,
    p_instructions,
    p_expires_at
  )
  RETURNING id INTO v_challenge_id;

  RETURN v_challenge_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_face_verification_challenge(
  UUID, TEXT, TEXT, TEXT, JSONB, TIMESTAMPTZ, TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_face_verification_challenge(
  UUID, TEXT, TEXT, TEXT, JSONB, TIMESTAMPTZ, TIMESTAMPTZ
) TO service_role;

CREATE OR REPLACE FUNCTION public.consume_face_verification_challenge(
  p_challenge_hash TEXT,
  p_user_id UUID,
  p_session_hash TEXT,
  p_purpose TEXT,
  p_now TIMESTAMPTZ
)
RETURNS TABLE(id UUID, instructions JSONB)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  RETURN QUERY
  UPDATE public.face_verification_challenges AS challenge
  SET attempts = 1,
      consumed_at = p_now
  WHERE challenge.challenge_hash = p_challenge_hash
    AND challenge.user_id = p_user_id
    AND challenge.session_hash = p_session_hash
    AND challenge.purpose = p_purpose
    AND challenge.consumed_at IS NULL
    AND challenge.expires_at > p_now
  RETURNING challenge.id, challenge.instructions;
END;
$function$;

REVOKE ALL ON FUNCTION public.consume_face_verification_challenge(
  TEXT, UUID, TEXT, TEXT, TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_face_verification_challenge(
  TEXT, UUID, TEXT, TEXT, TIMESTAMPTZ
) TO service_role;

COMMENT ON TABLE public.face_verification_templates IS
  'Experimental facial embeddings encrypted by the application server. No client role has access.';
COMMENT ON TABLE public.face_verification_challenges IS
  'Short-lived server-issued facial challenge state. No client role has access.';

COMMIT;
