CREATE TABLE IF NOT EXISTS public.reel_creative_reviews (
  variant_id uuid PRIMARY KEY REFERENCES public.content_variants(id) ON DELETE CASCADE,
  video_asset_id uuid NOT NULL,
  qa_fingerprint text NOT NULL,
  reviewer_auth_user_id text NOT NULL,
  checks jsonb NOT NULL CHECK (checks @> '{"visual":true,"voice":true,"editorial":true}'::jsonb),
  review_transaction xid8 NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.reel_creative_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reel_creative_reviews FROM PUBLIC, authenticated;

CREATE OR REPLACE FUNCTION public.guard_reel_creative_approval()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=public,pg_temp
AS $guard_reel$
BEGIN
  IF NEW.format IS DISTINCT FROM 'REEL' OR NEW.approval_status IS DISTINCT FROM 'APPROVED' THEN
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE' AND ROW(OLD.format,OLD.approval_status,OLD.workflow_status,OLD.approved_at,OLD.approved_by,OLD.approved_fingerprint,OLD.video_asset_id,OLD.qa_fingerprint)
                          IS NOT DISTINCT FROM
                        ROW(NEW.format,NEW.approval_status,NEW.workflow_status,NEW.approved_at,NEW.approved_by,NEW.approved_fingerprint,NEW.video_asset_id,NEW.qa_fingerprint) THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.reel_creative_reviews review
    WHERE review.variant_id=NEW.id
      AND review.video_asset_id=NEW.video_asset_id
      AND review.qa_fingerprint=NEW.qa_fingerprint
      AND review.reviewer_auth_user_id=NEW.approved_by
      AND review.review_transaction=pg_current_xact_id()
  ) THEN
    RAISE EXCEPTION 'CONTENT_REVIEW_REEL_CHECKS_REQUIRED' USING ERRCODE='22023';
  END IF;
  RETURN NEW;
END;
$guard_reel$;

DROP TRIGGER IF EXISTS content_variants_reel_creative_approval_guard ON public.content_variants;
CREATE TRIGGER content_variants_reel_creative_approval_guard
BEFORE INSERT OR UPDATE OF format,approval_status,workflow_status,approved_at,approved_by,approved_fingerprint,video_asset_id,qa_fingerprint
ON public.content_variants
FOR EACH ROW EXECUTE FUNCTION public.guard_reel_creative_approval();

CREATE OR REPLACE FUNCTION public.review_reel_variant_v1(
  p_actor_auth_user_id text,
  p_profile_id uuid,
  p_content_id uuid,
  p_variant_id uuid,
  p_expected_updated_at timestamptz,
  p_hook text,
  p_caption text,
  p_cta text,
  p_hashtags jsonb,
  p_visual_brief text,
  p_alt_text text,
  p_video_asset_id uuid,
  p_qa_fingerprint text,
  p_checks jsonb
)
RETURNS TABLE(variant_id uuid, approval_status text, workflow_status text, content_status text, updated_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=public,pg_temp
AS $review_reel$
DECLARE
  v_variant public.content_variants%ROWTYPE;
BEGIN
  IF p_checks IS NULL OR NOT (p_checks @> '{"visual":true,"voice":true,"editorial":true}'::jsonb)
     OR p_video_asset_id IS NULL OR nullif(btrim(p_qa_fingerprint),'') IS NULL THEN
    RAISE EXCEPTION 'CONTENT_REVIEW_REEL_CHECKS_REQUIRED' USING ERRCODE='22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles profile
    JOIN neon_auth.user auth_user ON auth_user.id::text=p_actor_auth_user_id AND coalesce(auth_user.banned,false) IS FALSE
    WHERE profile.id=p_profile_id AND profile.owner_auth_user_id=p_actor_auth_user_id AND profile.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'CONTENT_REVIEW_FORBIDDEN' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_variant
  FROM public.content_variants variant
  WHERE variant.id=p_variant_id AND variant.content_id=p_content_id AND variant.profile_id=p_profile_id
    AND variant.format='REEL'
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTENT_REVIEW_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF v_variant.updated_at IS DISTINCT FROM p_expected_updated_at
     OR v_variant.video_asset_id IS DISTINCT FROM p_video_asset_id
     OR v_variant.qa_fingerprint IS DISTINCT FROM p_qa_fingerprint THEN
    RAISE EXCEPTION 'CONTENT_REVIEW_STALE' USING ERRCODE='40001';
  END IF;
  IF v_variant.qa_status IS DISTINCT FROM 'PASS' THEN
    RAISE EXCEPTION 'CONTENT_QA_PASS_REQUIRED' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.reel_creative_reviews AS review
    (variant_id,video_asset_id,qa_fingerprint,reviewer_auth_user_id,checks,review_transaction)
  VALUES (p_variant_id,p_video_asset_id,p_qa_fingerprint,p_actor_auth_user_id,p_checks,pg_current_xact_id())
  ON CONFLICT ON CONSTRAINT reel_creative_reviews_pkey DO UPDATE
    SET video_asset_id=excluded.video_asset_id,
        qa_fingerprint=excluded.qa_fingerprint,
        reviewer_auth_user_id=excluded.reviewer_auth_user_id,
        checks=excluded.checks,
        review_transaction=excluded.review_transaction,
        reviewed_at=excluded.reviewed_at;

  RETURN QUERY
  SELECT existing.* FROM public.review_content_variant_v2(
    p_actor_auth_user_id,p_profile_id,p_content_id,p_variant_id,p_expected_updated_at,
    p_hook,p_caption,p_cta,p_hashtags,p_visual_brief,p_alt_text,'APPROVED',NULL
  ) existing;
END;
$review_reel$;

REVOKE ALL ON FUNCTION public.guard_reel_creative_approval() FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION public.review_reel_variant_v1(text,uuid,uuid,uuid,timestamptz,text,text,text,jsonb,text,text,uuid,text,jsonb) FROM PUBLIC, authenticated;
