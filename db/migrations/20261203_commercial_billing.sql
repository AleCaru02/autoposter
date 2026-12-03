CREATE TABLE IF NOT EXISTS public.commercial_accounts (
  auth_user_id text PRIMARY KEY,
  stripe_customer_id text UNIQUE,
  stripe_subscription_id text UNIQUE,
  stripe_price_id text,
  plan_key text CHECK (plan_key IN ('essenziale', 'crescita', 'studio')),
  stripe_status text,
  paid_through timestamptz,
  hold_reason text,
  sync_started_at timestamptz NOT NULL DEFAULT '-infinity',
  checkout_attempt uuid,
  checkout_plan text CHECK (checkout_plan IN ('essenziale', 'crescita', 'studio', 'su-misura')),
  checkout_price_id text,
  checkout_until timestamptz
);

CREATE TABLE IF NOT EXISTS public.commercial_quotes (
  auth_user_id text PRIMARY KEY,
  brief text NOT NULL CHECK (char_length(brief) BETWEEN 20 AND 2000),
  custom_price_id text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.commercial_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_quotes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commercial_accounts, public.commercial_quotes FROM PUBLIC, authenticated;

INSERT INTO public.entitlement_packages (package_key, version, lifecycle, hard_monthly_provider_cost_cap_usd, metadata)
VALUES
  ('billing_essenziale', 1, 'ACTIVE', 4, '{"source":"stripe"}'),
  ('billing_crescita', 1, 'ACTIVE', 8, '{"source":"stripe"}'),
  ('billing_studio', 1, 'ACTIVE', 15, '{"source":"stripe"}'),
  ('billing_suspended', 1, 'ACTIVE', 1, '{"source":"stripe"}')
ON CONFLICT (package_key, version) DO NOTHING;

WITH tiers(package_key, profiles, texts, images, jobs, strategies) AS (
  VALUES ('billing_essenziale', 1, 30, 10, 30, 3),
         ('billing_crescita', 3, 90, 40, 90, 8),
         ('billing_studio', 8, 200, 100, 200, 15),
         ('billing_suspended', 0, 0, 0, 0, 0)
)
INSERT INTO public.entitlement_package_capabilities (
  package_key, package_version, capability_key, enabled, limit_type, limit_value,
  period_type, provider_attempt_reserve_usd
)
SELECT tier.package_key, 1, cap.capability_key,
  tier.profiles > 0 AND cap.capability_key NOT IN ('content.approval.auto', 'autopilot.hourly', 'autopilot.manage'),
  cap.limit_type,
  CASE WHEN tier.profiles = 0 OR cap.capability_key IN ('content.approval.auto', 'autopilot.hourly', 'autopilot.manage') THEN NULL
       WHEN cap.capability_key = 'workspace.profile.manage' THEN tier.profiles
       WHEN cap.capability_key = 'ai.content.generate_text' THEN tier.texts
       WHEN cap.capability_key = 'ai.image.generate' THEN tier.images
       WHEN cap.capability_key = 'ai.strategy.generate' THEN tier.strategies
       WHEN cap.capability_key LIKE 'social.%.connect' THEN 1
       WHEN cap.capability_key LIKE 'social.%.publish' OR cap.capability_key = 'schedule.job.create' THEN tier.jobs
       ELSE cap.limit_value END,
  CASE WHEN tier.profiles = 0 OR cap.capability_key IN ('content.approval.auto', 'autopilot.hourly', 'autopilot.manage') THEN 'NONE' ELSE cap.period_type END,
  CASE WHEN tier.profiles = 0 OR cap.capability_key IN ('content.approval.auto', 'autopilot.hourly', 'autopilot.manage') THEN NULL ELSE cap.provider_attempt_reserve_usd END
FROM tiers tier
CROSS JOIN public.entitlement_package_capabilities cap
WHERE cap.package_key = 'personal_operator' AND cap.package_version = 1 AND cap.enabled
ON CONFLICT (package_key, package_version, capability_key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.sync_commercial_subscription(
  p_customer text, p_subscription text, p_price text, p_plan text, p_status text, p_paid_through timestamptz,
  p_hold text, p_read_started timestamptz
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account public.commercial_accounts%ROWTYPE;
  v_profile uuid;
  v_package text;
BEGIN
  SELECT * INTO v_account FROM public.commercial_accounts
  WHERE stripe_customer_id = p_customer FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF v_account.sync_started_at >= p_read_started AND p_hold IS NULL THEN RETURN; END IF;
  IF v_account.stripe_subscription_id IS NOT NULL AND v_account.stripe_subscription_id <> p_subscription
    AND v_account.stripe_status NOT IN ('canceled', 'incomplete_expired') THEN RETURN; END IF;
  IF p_hold IS NULL AND v_account.stripe_subscription_id = p_subscription THEN
    p_hold := v_account.hold_reason;
  END IF;
  UPDATE public.commercial_accounts SET stripe_subscription_id = p_subscription, stripe_price_id = p_price,
    plan_key = p_plan, stripe_status = p_status, paid_through = p_paid_through, hold_reason = p_hold,
    sync_started_at = greatest(sync_started_at, p_read_started)
  WHERE auth_user_id = v_account.auth_user_id;

  v_package := CASE WHEN p_plan IS NOT NULL AND p_status = 'active' AND p_paid_through > now() AND p_hold IS NULL
    THEN 'billing_' || p_plan ELSE 'billing_suspended' END;
  FOR v_profile IN SELECT id FROM public.profiles WHERE owner_auth_user_id = v_account.auth_user_id
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.profile_entitlement_package_assignments
      WHERE profile_id = v_profile AND revoked_at IS NULL AND package_key = v_package AND package_version = 1
    ) THEN
      PERFORM public.apply_entitlement_package(v_profile, v_package, 1, v_account.auth_user_id, 'STRIPE_BILLING', '{}'::jsonb);
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_commercial_subscription(text,text,text,text,text,timestamptz,text,timestamptz) FROM PUBLIC, authenticated;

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
  v_limit := CASE v_account.plan_key WHEN 'essenziale' THEN 1 WHEN 'crescita' THEN 3 ELSE 8 END;
  IF NOT EXISTS (SELECT 1 FROM public.onboarding_profile_provisioning WHERE owner_auth_user_id = p_user AND operation_id = p_operation)
    AND (SELECT count(*) FROM public.profiles WHERE owner_auth_user_id = p_user) >= v_limit THEN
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
