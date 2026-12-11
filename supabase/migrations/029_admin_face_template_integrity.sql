BEGIN;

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
    JOIN public.face_verification_templates AS face_template
      ON face_template.user_id = app_user.id
    WHERE app_user.id = auth.uid()
      AND app_user.role = 'admin'
      AND app_user.is_verified IS TRUE
      AND face_grant.session_id = NULLIF(BTRIM(auth.jwt()->>'session_id'), '')
      AND face_grant.revoked_at IS NULL
      AND face_grant.expires_at > pg_catalog.now()
  );
$function$;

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
    JOIN public.face_verification_templates AS face_template
      ON face_template.user_id = app_user.id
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

CREATE OR REPLACE FUNCTION public.invalidate_admin_face_grants_on_template_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, pg_temp
AS $function$
BEGIN
  UPDATE public.admin_face_authentication_grants
  SET revoked_at = pg_catalog.now(),
      revocation_reason = 'face_template_changed'
  WHERE user_id = COALESCE(NEW.user_id, OLD.user_id)
    AND revoked_at IS NULL;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS admin_face_template_invalidate_grants
  ON public.face_verification_templates;
CREATE TRIGGER admin_face_template_invalidate_grants
AFTER INSERT OR UPDATE OR DELETE ON public.face_verification_templates
FOR EACH ROW
EXECUTE FUNCTION public.invalidate_admin_face_grants_on_template_change();

REVOKE ALL ON FUNCTION public.is_admin_face_authorized()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.require_admin_face_grant(UUID, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.invalidate_admin_face_grants_on_template_change()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.require_admin_face_grant(UUID, TEXT, TIMESTAMPTZ)
  TO service_role;

COMMENT ON FUNCTION public.is_admin_face_authorized() IS
  'Requires an active admin, matching session grant, and an enrolled template owned by that admin.';
COMMENT ON FUNCTION public.require_admin_face_grant(UUID, TEXT, TIMESTAMPTZ) IS
  'Requires an active admin, matching session grant, and an enrolled template owned by that admin.';
COMMENT ON FUNCTION public.invalidate_admin_face_grants_on_template_change() IS
  'Revokes all facial grants when an admin template is inserted, replaced, or deleted.';

COMMIT;
