BEGIN;

ALTER TABLE public.face_verification_challenges
  ADD COLUMN observation_requests SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN observation_last_at TIMESTAMPTZ,
  ADD CONSTRAINT face_challenge_observation_requests_valid
    CHECK (observation_requests BETWEEN 0 AND 120);

CREATE TABLE public.admin_face_verification_sessions (
  session_hash TEXT PRIMARY KEY CHECK (LENGTH(session_hash) = 64),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

ALTER TABLE public.admin_face_verification_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_face_verification_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_face_verification_sessions TO service_role;

CREATE OR REPLACE FUNCTION public.ensure_admin_face_verification_session(
  p_user_id UUID,
  p_session_hash TEXT,
  p_now TIMESTAMPTZ
)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user_id UUID;
  v_expires_at TIMESTAMPTZ;
BEGIN
  INSERT INTO public.admin_face_verification_sessions (session_hash, user_id, expires_at)
  VALUES (p_session_hash, p_user_id, p_now + INTERVAL '10 minutes')
  ON CONFLICT (session_hash) DO NOTHING;

  SELECT session.user_id, session.expires_at
  INTO v_user_id, v_expires_at
  FROM public.admin_face_verification_sessions AS session
  WHERE session.session_hash = p_session_hash
  FOR UPDATE;

  IF v_user_id IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'FACE_PENDING_SESSION_INVALID';
  END IF;
  IF v_expires_at <= p_now THEN
    RAISE EXCEPTION 'FACE_PENDING_SESSION_EXPIRED';
  END IF;

  RETURN v_expires_at;
END;
$function$;

CREATE OR REPLACE FUNCTION public.end_admin_face_verification_session(
  p_user_id UUID,
  p_session_hash TEXT
)
RETURNS VOID
LANGUAGE SQL
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
  DELETE FROM public.admin_face_verification_sessions
  WHERE user_id = p_user_id
    AND session_hash = p_session_hash;
$function$;

REVOKE ALL ON FUNCTION public.ensure_admin_face_verification_session(UUID, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_admin_face_verification_session(UUID, TEXT, TIMESTAMPTZ)
  TO service_role;
REVOKE ALL ON FUNCTION public.end_admin_face_verification_session(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.end_admin_face_verification_session(UUID, TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.consume_face_verification_observation_budget(
  p_challenge_hash TEXT,
  p_user_id UUID,
  p_session_hash TEXT,
  p_now TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_accepted BOOLEAN := FALSE;
BEGIN
  UPDATE public.face_verification_challenges AS challenge
  SET observation_requests = challenge.observation_requests + 1,
      observation_last_at = p_now
  WHERE challenge.challenge_hash = p_challenge_hash
    AND challenge.user_id = p_user_id
    AND challenge.session_hash = p_session_hash
    AND challenge.purpose = 'verify'
    AND challenge.consumed_at IS NULL
    AND challenge.expires_at > p_now
    AND challenge.observation_requests < 120
    AND (
      challenge.observation_last_at IS NULL
      OR challenge.observation_last_at <= p_now - INTERVAL '900 milliseconds'
    )
  RETURNING TRUE INTO v_accepted;

  RETURN COALESCE(v_accepted, FALSE);
END;
$function$;

REVOKE ALL ON FUNCTION public.consume_face_verification_observation_budget(
  TEXT, UUID, TEXT, TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_face_verification_observation_budget(
  TEXT, UUID, TEXT, TIMESTAMPTZ
) TO service_role;

COMMENT ON FUNCTION public.consume_face_verification_observation_budget(
  TEXT, UUID, TEXT, TIMESTAMPTZ
) IS 'Atomically rate-limits bounded live face observations per short-lived authenticated challenge.';

COMMIT;
