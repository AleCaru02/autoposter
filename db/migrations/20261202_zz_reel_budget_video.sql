-- Up to 30 paid scripts and six metered video shots per script, per profile.
BEGIN;

INSERT INTO public.entitlement_package_capabilities(
  package_key, package_version, capability_key, enabled, limit_type, limit_value,
  period_type, provider_attempt_reserve_usd, metadata
) VALUES
  ('personal_operator', 1, 'video.reel.budget.script', true, 'COUNT_PER_MONTH', 30, 'MONTH', 0.08, '{"block":"REEL_ENGINE","personalFirst":true}'),
  ('personal_operator', 1, 'video.reel.clip.generate', true, 'COUNT_PER_MONTH', 180, 'MONTH', 0.16, '{"block":"REEL_ENGINE","personalFirst":true}'),
  ('commercial_guarded', 1, 'video.reel.budget.script', false, 'COUNT_PER_MONTH', NULL, 'NONE', NULL, '{"block":"REEL_ENGINE","commercialNotReady":true}'),
  ('commercial_guarded', 1, 'video.reel.clip.generate', false, 'COUNT_PER_MONTH', NULL, 'NONE', NULL, '{"block":"REEL_ENGINE","commercialNotReady":true}')
ON CONFLICT (package_key, package_version, capability_key) DO NOTHING;

INSERT INTO public.profile_entitlements(
  profile_id, capability_key, enabled, limit_type, limit_value, period_type, source, metadata
)
SELECT assignment.profile_id, cap.capability_key, cap.enabled, cap.limit_type, cap.limit_value, cap.period_type,
       'PACKAGE:' || assignment.package_key || ':v' || assignment.package_version::text,
       jsonb_build_object('package_key', assignment.package_key, 'package_version', assignment.package_version,
                          'package_assignment_id', assignment.id, 'provider_attempt_reserve_usd', cap.provider_attempt_reserve_usd)
FROM public.profile_entitlement_package_assignments assignment
JOIN public.entitlement_package_capabilities cap
  ON cap.package_key = assignment.package_key AND cap.package_version = assignment.package_version
 AND cap.capability_key IN ('video.reel.budget.script', 'video.reel.clip.generate')
WHERE assignment.revoked_at IS NULL
ON CONFLICT (profile_id, capability_key) DO NOTHING;

COMMIT;
