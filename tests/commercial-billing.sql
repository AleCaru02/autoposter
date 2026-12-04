BEGIN;

DO $test$
DECLARE
  v_account_id text := 'qa-commercial-billing';
  v_id uuid;
  v_first_operation uuid := 'e67e78e6-730f-4f66-8b5a-d46d6e0d37d4';
  v_second_operation uuid := 'e67e78e6-730f-4f66-8b5a-d46d6e0d37d5';
BEGIN
  INSERT INTO neon_auth."user" (id, name, email) VALUES (v_account_id, 'QA Billing', 'billing-qa@example.invalid');
  INSERT INTO public.commercial_accounts (auth_user_id, stripe_customer_id) VALUES (v_account_id, 'cus_qa');

  BEGIN
    PERFORM public.provision_commercial_profile(v_account_id, v_first_operation, repeat('a',64), 'QA', 'qa-commercial', NULL, NULL, 'BUSINESS');
    RAISE EXCEPTION 'UNPAID_PROVISION_MUST_FAIL';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'COMMERCIAL_SUBSCRIPTION_REQUIRED' THEN RAISE; END IF;
  END;

  PERFORM public.sync_commercial_subscription('cus_qa', 'sub_qa', 'price_qa', 'essenziale', 'active', now() + interval '30 days', NULL, clock_timestamp());
  SELECT id INTO v_id FROM public.provision_commercial_profile(v_account_id, v_first_operation, repeat('a',64), 'QA', 'qa-commercial', NULL, NULL, 'BUSINESS');
  IF v_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profile_entitlement_package_assignments
    WHERE profile_id = v_id AND package_key = 'billing_essenziale' AND revoked_at IS NULL
  ) THEN RAISE EXCEPTION 'ENTITLEMENTS_MISSING'; END IF;
  IF (SELECT count(*) FROM public.profile_entitlements
      WHERE profile_id = v_id AND enabled AND (capability_key, limit_value) IN (
        ('ai.content.post', 8), ('ai.content.carousel', 2), ('ai.content.story', 4),
        ('ai.image.generate', 22), ('video.reel.budget.script', 2), ('video.reel.clip.generate', 12)
      )) <> 6 THEN RAISE EXCEPTION 'FORMAT_QUOTAS_MUST_MATCH_PACKAGE'; END IF;
  IF v_id <> (SELECT id FROM public.provision_commercial_profile(v_account_id, v_first_operation, repeat('a',64), 'QA', 'qa-commercial', NULL, NULL, 'BUSINESS'))
    THEN RAISE EXCEPTION 'PROVISION_RETRY_NOT_IDEMPOTENT'; END IF;

  BEGIN
    PERFORM public.provision_commercial_profile(v_account_id, v_second_operation, repeat('b',64), 'QA 2', 'qa-commercial-second', NULL, NULL, 'BUSINESS');
    RAISE EXCEPTION 'PROFILE_LIMIT_MUST_FAIL';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'COMMERCIAL_PROFILE_LIMIT' THEN RAISE; END IF;
  END;

  PERFORM public.sync_commercial_subscription('cus_qa', 'sub_qa', 'price_qa', 'essenziale', 'past_due', NULL, NULL, clock_timestamp());
  PERFORM public.sync_commercial_subscription('cus_qa', 'sub_qa', 'price_qa', 'essenziale', 'active', now() + interval '30 days', NULL, now() - interval '1 minute');
  IF NOT EXISTS (
    SELECT 1 FROM public.profile_entitlement_package_assignments
    WHERE profile_id = v_id AND package_key = 'billing_suspended' AND revoked_at IS NULL
  ) THEN RAISE EXCEPTION 'PAST_DUE_SHOULD_SUSPEND_AND_STALE_EVENT_MUST_NOT_RESTORE'; END IF;
  IF EXISTS (SELECT 1 FROM public.profile_entitlements WHERE profile_id = v_id AND enabled
             AND capability_key IN ('ai.content.post', 'video.reel.budget.script', 'video.reel.clip.generate'))
    THEN RAISE EXCEPTION 'SUSPENDED_FORMAT_QUOTAS_MUST_BE_DISABLED'; END IF;

  PERFORM public.sync_commercial_subscription('cus_qa', 'sub_qa', 'price_qa', 'essenziale', 'active', now() + interval '30 days', 'charge.dispute.created', clock_timestamp());
  PERFORM public.sync_commercial_subscription('cus_qa', 'sub_qa', 'price_qa', 'essenziale', 'active', now() + interval '30 days', NULL, clock_timestamp());
  IF NOT EXISTS (SELECT 1 FROM public.commercial_accounts WHERE auth_user_id = v_account_id AND hold_reason = 'charge.dispute.created')
    THEN RAISE EXCEPTION 'RISK_HOLD_MUST_SURVIVE_STATUS_SYNC'; END IF;

  IF has_table_privilege('authenticated', 'public.commercial_accounts', 'UPDATE')
    OR has_table_privilege('authenticated', 'public.commercial_quotes', 'SELECT')
    OR has_function_privilege('authenticated', 'public.sync_commercial_subscription(text,text,text,text,text,timestamptz,text,timestamptz)', 'EXECUTE')
    THEN RAISE EXCEPTION 'BILLING_MUST_BE_SERVER_ONLY'; END IF;
END;
$test$;

ROLLBACK;
SELECT 'COMMERCIAL_BILLING_SQL_PASS' AS result;
