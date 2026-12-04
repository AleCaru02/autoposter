BEGIN;

INSERT INTO public.entitlement_package_capabilities (
  package_key, package_version, capability_key, enabled, limit_type, limit_value,
  period_type, provider_attempt_reserve_usd
)
SELECT package.package_key, 1, format.key, package.package_key = 'personal_operator', 'COUNT_PER_MONTH',
       CASE WHEN package.package_key = 'personal_operator' THEN 200 ELSE NULL END,
       CASE WHEN package.package_key = 'personal_operator' THEN 'MONTH' ELSE 'NONE' END,
       CASE WHEN package.package_key = 'personal_operator' THEN 0.01 ELSE NULL END
FROM public.entitlement_packages package
CROSS JOIN (VALUES ('ai.content.post'), ('ai.content.carousel'), ('ai.content.story')) AS format(key)
WHERE package.version = 1 AND package.package_key IN ('personal_operator', 'commercial_guarded', 'billing_suspended')
ON CONFLICT (package_key, package_version, capability_key) DO NOTHING;

INSERT INTO public.entitlement_package_capabilities (
  package_key, package_version, capability_key, enabled, limit_type, limit_value,
  period_type, provider_attempt_reserve_usd
)
VALUES ('billing_suspended', 1, 'video.reel.budget.script', false, 'COUNT_PER_MONTH', NULL, 'NONE', NULL),
       ('billing_suspended', 1, 'video.reel.clip.generate', false, 'COUNT_PER_MONTH', NULL, 'NONE', NULL)
ON CONFLICT (package_key, package_version, capability_key) DO UPDATE SET
  enabled = false, limit_value = NULL, period_type = 'NONE', provider_attempt_reserve_usd = NULL;

WITH tiers(package_key, profiles, posts, carousels, stories, reels, images, provider_cap) AS (
  VALUES ('billing_essenziale', 1, 8, 2, 4, 2, 22, 13),
         ('billing_crescita', 2, 12, 3, 6, 4, 33, 21),
         ('billing_studio', 3, 16, 4, 8, 10, 44, 34)
), adjusted_packages AS (
  UPDATE public.entitlement_packages package
  SET hard_monthly_provider_cost_cap_usd = tier.provider_cap
  FROM tiers tier WHERE package.package_key = tier.package_key AND package.version = 1
  RETURNING package.package_key
)
INSERT INTO public.entitlement_package_capabilities (
  package_key, package_version, capability_key, enabled, limit_type, limit_value,
  period_type, provider_attempt_reserve_usd
)
SELECT tier.package_key, 1, quota.key, true, quota.limit_type, quota.quantity, 'MONTH', quota.reserve
FROM tiers tier JOIN adjusted_packages package USING (package_key)
CROSS JOIN LATERAL (VALUES
  ('workspace.profile.manage', 'CONCURRENT', tier.profiles, 0.01),
  ('ai.content.post', 'COUNT_PER_MONTH', tier.posts, 0.01),
  ('ai.content.carousel', 'COUNT_PER_MONTH', tier.carousels, 0.01),
  ('ai.content.story', 'COUNT_PER_MONTH', tier.stories, 0.01),
  ('ai.content.generate_text', 'COUNT_PER_MONTH', tier.posts + tier.carousels + tier.stories, 0.15),
  ('ai.image.generate', 'COUNT_PER_MONTH', tier.images, 0.25),
  ('video.reel.budget.script', 'COUNT_PER_MONTH', tier.reels, 0.08),
  ('video.reel.clip.generate', 'COUNT_PER_MONTH', tier.reels * 6, 0.16)
) AS quota(key, limit_type, quantity, reserve)
ON CONFLICT (package_key, package_version, capability_key) DO UPDATE SET
  enabled = EXCLUDED.enabled, limit_type = EXCLUDED.limit_type, limit_value = EXCLUDED.limit_value,
  period_type = EXCLUDED.period_type, provider_attempt_reserve_usd = EXCLUDED.provider_attempt_reserve_usd;

INSERT INTO public.profile_entitlements (
  profile_id, capability_key, enabled, limit_type, limit_value, period_type, source, metadata
)
SELECT assignment.profile_id, cap.capability_key, cap.enabled, cap.limit_type, cap.limit_value, cap.period_type,
       'PACKAGE:' || assignment.package_key || ':v1',
       jsonb_build_object('package_key', assignment.package_key, 'package_version', 1,
                          'package_assignment_id', assignment.id, 'provider_attempt_reserve_usd', cap.provider_attempt_reserve_usd)
FROM public.profile_entitlement_package_assignments assignment
JOIN public.entitlement_package_capabilities cap USING (package_key, package_version)
WHERE assignment.revoked_at IS NULL AND assignment.package_version = 1
  AND assignment.package_key IN ('billing_essenziale', 'billing_crescita', 'billing_studio', 'billing_suspended')
  AND cap.capability_key IN ('workspace.profile.manage', 'ai.content.post', 'ai.content.carousel', 'ai.content.story',
                             'ai.content.generate_text', 'ai.image.generate', 'video.reel.budget.script', 'video.reel.clip.generate')
ON CONFLICT (profile_id, capability_key) DO UPDATE SET
  enabled = EXCLUDED.enabled, limit_type = EXCLUDED.limit_type, limit_value = EXCLUDED.limit_value,
  period_type = EXCLUDED.period_type, source = EXCLUDED.source,
  metadata = public.profile_entitlements.metadata || EXCLUDED.metadata
WHERE public.profile_entitlements.source LIKE 'PACKAGE:billing\_%' ESCAPE '\';

CREATE OR REPLACE FUNCTION public.provision_commercial_profile(
  p_user text, p_operation uuid, p_fingerprint text, p_name text, p_slug text,
  p_website text, p_industry text, p_type text
)
RETURNS TABLE (
  id uuid, name text, slug text, website_url text, industry text, timezone text,
  locale text, onboarding_completed boolean, created_at timestamptz, profile_type text
)
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account public.commercial_accounts%ROWTYPE;
  v_limit integer;
  v_result record;
BEGIN
  SELECT * INTO v_account FROM public.commercial_accounts WHERE auth_user_id = p_user FOR UPDATE;
  IF NOT FOUND OR v_account.stripe_status IS DISTINCT FROM 'active'
    OR v_account.paid_through IS NULL OR v_account.paid_through <= now()
    OR v_account.hold_reason IS NOT NULL OR v_account.plan_key IS NULL THEN
    RAISE EXCEPTION 'COMMERCIAL_SUBSCRIPTION_REQUIRED' USING ERRCODE = '42501';
  END IF;
  SELECT limit_value INTO v_limit FROM public.entitlement_package_capabilities
    WHERE package_key = 'billing_' || v_account.plan_key AND package_version = 1
      AND capability_key = 'workspace.profile.manage' AND enabled;
  IF NOT EXISTS (SELECT 1 FROM public.onboarding_profile_provisioning WHERE owner_auth_user_id = p_user AND operation_id = p_operation)
    AND (v_limit IS NULL OR (SELECT count(*) FROM public.profiles WHERE owner_auth_user_id = p_user) >= v_limit) THEN
    RAISE EXCEPTION 'COMMERCIAL_PROFILE_LIMIT' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_result
  FROM public.provision_onboarding_profile(p_user, p_operation, p_fingerprint, p_name, p_slug, p_website, p_industry, p_type);
  IF NOT EXISTS (
    SELECT 1 FROM public.profile_entitlement_package_assignments
    WHERE profile_id = v_result.id AND revoked_at IS NULL AND package_key = 'billing_' || v_account.plan_key
  ) THEN
    PERFORM public.apply_entitlement_package(v_result.id, 'billing_' || v_account.plan_key, 1, p_user, 'STRIPE_BILLING', '{}'::jsonb);
  END IF;
  RETURN QUERY SELECT v_result.id, v_result.name, v_result.slug, v_result.website_url, v_result.industry,
    v_result.timezone, v_result.locale, v_result.onboarding_completed, v_result.created_at, v_result.profile_type;
END;
$$;

REVOKE ALL ON FUNCTION public.provision_commercial_profile(text,uuid,text,text,text,text,text,text) FROM PUBLIC, authenticated;

COMMIT;
