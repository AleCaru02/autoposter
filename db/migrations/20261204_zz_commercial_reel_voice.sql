BEGIN;

INSERT INTO public.entitlement_package_capabilities
  (package_key, package_version, capability_key, enabled, limit_type, limit_value, period_type, provider_attempt_reserve_usd)
SELECT p.package_key, p.package_version, voice.key, p.enabled, p.limit_type,
       p.limit_value * CASE WHEN voice.key = 'ai.voice.tts' THEN 2 ELSE 1 END, p.period_type,
       CASE WHEN p.enabled THEN voice.reserve ELSE NULL END
FROM public.entitlement_package_capabilities p
CROSS JOIN (VALUES ('ai.voice.tts', 0.05), ('ai.reel.script', 0.08)) AS voice(key, reserve)
WHERE p.capability_key = 'video.reel.budget.script' AND p.package_version = 1
  AND p.package_key IN ('billing_essenziale', 'billing_crescita', 'billing_studio', 'billing_suspended')
ON CONFLICT (package_key, package_version, capability_key) DO UPDATE SET
  enabled = EXCLUDED.enabled, limit_type = EXCLUDED.limit_type, limit_value = EXCLUDED.limit_value,
  period_type = EXCLUDED.period_type, provider_attempt_reserve_usd = EXCLUDED.provider_attempt_reserve_usd;

INSERT INTO public.profile_entitlements
  (profile_id, capability_key, enabled, limit_type, limit_value, period_type, source, metadata)
SELECT a.profile_id, c.capability_key, c.enabled, c.limit_type, c.limit_value, c.period_type, 'PACKAGE:' || a.package_key || ':v1',
       jsonb_build_object('package_key', a.package_key, 'package_version', 1, 'package_assignment_id', a.id,
                          'provider_attempt_reserve_usd', c.provider_attempt_reserve_usd)
FROM public.profile_entitlement_package_assignments a
JOIN public.entitlement_package_capabilities c USING (package_key, package_version)
WHERE a.revoked_at IS NULL AND a.package_version = 1
  AND a.package_key IN ('billing_essenziale', 'billing_crescita', 'billing_studio', 'billing_suspended')
  AND c.capability_key IN ('ai.voice.tts', 'ai.reel.script')
ON CONFLICT (profile_id, capability_key) DO UPDATE SET
  enabled = EXCLUDED.enabled, limit_type = EXCLUDED.limit_type, limit_value = EXCLUDED.limit_value,
  period_type = EXCLUDED.period_type, source = EXCLUDED.source,
  metadata = public.profile_entitlements.metadata || EXCLUDED.metadata
WHERE public.profile_entitlements.source LIKE 'PACKAGE:billing\_%' ESCAPE '\';

COMMIT;
