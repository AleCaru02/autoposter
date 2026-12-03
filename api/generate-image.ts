import { imageStorageUrl } from "./_lib/image-storage.js";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { imageAspectRatioForFormat, imageSizeForFormat, type ImageSocialFormat, type ImageSocialProvider } from "./_lib/openai-image.js";
import { generateRoutedImage } from "./_lib/routed-image.js";
import { preflightDeterministicTypography } from "./_lib/deterministic-text-compositor.js";
import { ImageGenerationMetering, technicalEventsFromImageResult } from "./_lib/image-generation-metering.js";
import { ActivityBudgetEngine } from "./_lib/activity-budget.js";
import { findReusableAsset, visualFingerprint, type ReusableAssetCandidate } from "./_lib/asset-intelligence.js";
import { normalizeBrandVisualIdentity } from "./_lib/brand-visual-identity.js";
import { brandTextStyle, confirmedBrandLogoId, verifiedBrandLogoDataUrl } from "./_lib/brand-visual-assets.js";
import { visualHeadlineForBrief } from "./_lib/visual-headline.js";
import { carouselSlideArtDirection, editorialPlacementForContent } from "./_lib/social-creative-direction.js";
import { neonDataApiUrl } from "./_lib/neon-endpoints.js";
import { dataApiFetch } from "./_lib/cold-start-fetch.js";

export const config = { maxDuration: 60 };

const DATA_API = neonDataApiUrl();
const VALID_PROVIDERS = new Set<ImageSocialProvider>(["INSTAGRAM", "FACEBOOK", "LINKEDIN", "GBP"]);
const VALID_FORMATS = new Set<ImageSocialFormat>(["POST", "CAROUSEL", "STORY"]);

type ProfileRow = { id: string; name: string; industry: string | null; profile_type: "BUSINESS" | "PERSONAL_BRAND" };
type BrandRow = { tone_of_voice: unknown; visual_identity: unknown };
type VariantRow = {
  id: string;
  content_id: string;
  provider: ImageSocialProvider;
  format: ImageSocialFormat;
  image_asset_id: string | null;
  hook: string | null;
};
type CarouselSlideImageRow = { id: string; content_id: string; variant_id: string; visual_brief: string; headline: string; body: string; alt_text: string; asset_id: string | null; position: number; purpose: string };
type AssetRow = ReusableAssetCandidate;

function bearer(req: VercelRequest) {
  const value = req.headers.authorization;
  return value?.startsWith("Bearer ") ? value.slice(7).trim() || null : null;
}

async function dataApi(path: string, token: string, init: RequestInit = {}) {
  return dataApiFetch(`${DATA_API}/${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
}

async function readRows<T>(path: string, token: string): Promise<T[]> {
  const response = await dataApi(path, token);
  if (!response.ok) throw new Error(`DATA_API_${response.status}`);
  return response.json() as Promise<T[]>;
}

async function deleteRow(path: string, token: string) {
  const response = await dataApi(path, token, { method: "DELETE" });
  if (!response.ok) console.error("data-api-delete", { path, status: response.status });
}

function summary(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const candidate = (value as Record<string, unknown>).summary;
  return typeof candidate === "string" && candidate.trim() ? candidate.trim() : null;
}

async function setVisualGenerationState(input: {
  token: string;
  profileId: string;
  contentVariantId: string | null;
  carouselSlideId: string | null;
  operationIdentity: string;
  status: "GENERATING" | "PASS" | "FAIL";
  error?: string | null;
}) {
  const now = new Date().toISOString();
  const payload = {
    visual_generation_status: input.status,
    visual_generation_error: input.error?.slice(0, 240) || null,
    visual_generation_operation_id: input.operationIdentity,
    visual_generation_updated_at: now,
    ...(input.status === "GENERATING" ? { visual_generation_started_at: now } : {}),
    updated_at: now,
  };
  if (input.carouselSlideId) {
    return dataApi(`content_carousel_slides?id=eq.${encodeURIComponent(input.carouselSlideId)}&profile_id=eq.${encodeURIComponent(input.profileId)}`, input.token, {
      method: "PATCH",
      headers: { prefer: "return=minimal" },
      body: JSON.stringify(payload),
    });
  }
  if (input.contentVariantId) {
    return dataApi(`content_variants?id=eq.${encodeURIComponent(input.contentVariantId)}&profile_id=eq.${encodeURIComponent(input.profileId)}`, input.token, {
      method: "PATCH",
      headers: { prefer: "return=minimal" },
      body: JSON.stringify(payload),
    });
  }
  return null;
}


export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
  const token = bearer(req);
  if (!token) return res.status(401).json({ error: "AUTH_REQUIRED" });
  if (!process.env.DATABASE_URL) return res.status(503).json({ error: "DATABASE_NOT_CONFIGURED" });

  const profileId = typeof req.body?.profileId === "string" ? req.body.profileId : "";
  const requestedProvider = typeof req.body?.provider === "string" && VALID_PROVIDERS.has(req.body.provider as ImageSocialProvider) ? req.body.provider as ImageSocialProvider : null;
  const requestedFormat = typeof req.body?.format === "string" && VALID_FORMATS.has(req.body.format as ImageSocialFormat) ? req.body.format as ImageSocialFormat : null;
  const contentVariantId = typeof req.body?.contentVariantId === "string" ? req.body.contentVariantId : null;
  const carouselSlideId = typeof req.body?.carouselSlideId === "string" ? req.body.carouselSlideId : null;
  let visualBrief = typeof req.body?.visualBrief === "string" ? req.body.visualBrief.trim().slice(0, 2_000) : "";
  let caption = typeof req.body?.caption === "string" ? req.body.caption.trim().slice(0, 1_500) : null;
  const additionalDirection = typeof req.body?.additionalDirection === "string" ? req.body.additionalDirection.trim().slice(0, 700) : null;
  const forceNewImage = req.body?.forceNewImage === true;
  const operationIdentityHeader = req.headers["x-post-automatici-operation-id"];
  const operationIdentity = (Array.isArray(operationIdentityHeader) ? operationIdentityHeader[0] : operationIdentityHeader || "").trim();
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(operationIdentity)) return res.status(400).json({ error: "OPERATION_ID_REQUIRED" });
  if (!profileId || !requestedProvider || !requestedFormat || !visualBrief) return res.status(400).json({ error: "IMAGE_INPUT_REQUIRED" });

  let activeMeter: ImageGenerationMetering | null = null;
  let activeEventId: string | null = null;
  let logicalCommitted = false;
  try {
    const profiles = await readRows<ProfileRow>(`profiles?id=eq.${encodeURIComponent(profileId)}&select=id,name,industry,profile_type&limit=1`, token);
    const profile = profiles[0];
    if (!profile) return res.status(404).json({ error: "PROFILE_NOT_FOUND" });
    const brands = await readRows<BrandRow>(`brand_profiles?profile_id=eq.${encodeURIComponent(profileId)}&select=tone_of_voice,visual_identity&limit=1`, token);
    const brandVisual = normalizeBrandVisualIdentity(brands[0]?.visual_identity, profile.industry);
    const logoAssetId = confirmedBrandLogoId(brands[0]?.visual_identity);
    const logoAssets = logoAssetId ? await readRows<{storage_url:string;mime_type:string|null}>(`assets?id=eq.${encodeURIComponent(logoAssetId)}&profile_id=eq.${encodeURIComponent(profileId)}&kind=eq.IMAGE&select=storage_url,mime_type&limit=1`, token) : [];
    const logoDataUrl = verifiedBrandLogoDataUrl(logoAssets[0]);

    let savedVariant: VariantRow | null = null;
    if (contentVariantId) {
      const rows = await readRows<VariantRow>(`content_variants?id=eq.${encodeURIComponent(contentVariantId)}&profile_id=eq.${encodeURIComponent(profileId)}&select=id,content_id,provider,format,image_asset_id,hook&limit=1`, token);
      savedVariant = rows[0] ?? null;
      if (!savedVariant) return res.status(404).json({ error: "CONTENT_VARIANT_NOT_FOUND" });
      if (savedVariant.provider !== requestedProvider || savedVariant.format !== requestedFormat) return res.status(409).json({ error: "CONTENT_VARIANT_MISMATCH" });
    }
    let savedSlide: CarouselSlideImageRow | null = null;
    if (carouselSlideId) {
      if (!savedVariant || savedVariant.format !== "CAROUSEL") return res.status(409).json({ error: "CAROUSEL_VARIANT_REQUIRED" });
      const slideRows = await readRows<CarouselSlideImageRow>(`content_carousel_slides?id=eq.${encodeURIComponent(carouselSlideId)}&profile_id=eq.${encodeURIComponent(profileId)}&variant_id=eq.${encodeURIComponent(savedVariant.id)}&select=id,content_id,variant_id,visual_brief,headline,body,alt_text,asset_id,position,purpose&limit=1`, token);
      savedSlide = slideRows[0] ?? null;
      if (!savedSlide) return res.status(404).json({ error: "CAROUSEL_SLIDE_NOT_FOUND" });
      visualBrief = savedSlide.visual_brief.trim().slice(0,2_000);
      caption = [savedSlide.headline,savedSlide.body].filter(Boolean).join(" — ").slice(0,1_500);
      if (!visualBrief) return res.status(409).json({ error: "CAROUSEL_SLIDE_VISUAL_BRIEF_REQUIRED" });
    }

    if (savedVariant) {
      const stateWrite = await setVisualGenerationState({
        token,
        profileId,
        contentVariantId: savedVariant.id,
        carouselSlideId: savedSlide?.id ?? null,
        operationIdentity,
        status: "GENERATING",
      });
      if (stateWrite && !stateWrite.ok) throw new Error(`VISUAL_STATE_START_${stateWrite.status}`);
    }

    // Reuse happens before metering and OpenAI: a suitable visual has zero AI cost.
    const aspectRatio = imageAspectRatioForFormat(requestedFormat, requestedProvider);
    // Reuse matching needs only metadata: never download every stored image (2-3 MB each) here.
    const candidates = (await readRows<Omit<ReusableAssetCandidate, "storage_url">>(`assets?profile_id=eq.${encodeURIComponent(profileId)}&kind=eq.IMAGE&storage_url=not.is.null&select=id,source,kind,name,mime_type,tags,metadata,quality_status,identity_status,created_at&order=created_at.desc&limit=100`, token))
      .map((row) => ({ ...row, storage_url: "stored" }) as ReusableAssetCandidate);
    const reusable = forceNewImage || savedSlide ? null : await findReusableAsset({ visualBrief, aspectRatio, candidates });
    if (reusable) {
      const storedRows = await readRows<{ storage_url: string }>(`assets?id=eq.${encodeURIComponent(reusable.asset.id)}&profile_id=eq.${encodeURIComponent(profileId)}&select=storage_url&limit=1`, token);
      if (!storedRows[0]?.storage_url) throw new Error("REUSED_ASSET_NOT_FOUND");
      const asset = { ...reusable.asset, storage_url: storedRows[0].storage_url };
      if (savedVariant) {
        const now = new Date().toISOString();
        const assetMetadata = asset.metadata && typeof asset.metadata === "object" && !Array.isArray(asset.metadata) ? asset.metadata as Record<string, unknown> : {};
        const assetWrite = await dataApi(`assets?id=eq.${encodeURIComponent(asset.id)}&profile_id=eq.${encodeURIComponent(profileId)}`, token, { method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify({ metadata: { ...assetMetadata, reuse_reason: reusable.reason, last_reused_at: now } }) });
        if (!assetWrite.ok) throw new Error(`ASSET_REUSE_TRACE_${assetWrite.status}`);
        const link = savedSlide
          ? await dataApi(`content_carousel_slides?id=eq.${encodeURIComponent(savedSlide.id)}&profile_id=eq.${encodeURIComponent(profileId)}`, token, { method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify({ asset_id: asset.id, qa_status: "PENDING", visual_generation_status: "PASS", visual_generation_error: null, visual_generation_operation_id: operationIdentity, visual_generation_updated_at: now, updated_at: now }) })
          : await dataApi(`content_variants?id=eq.${encodeURIComponent(savedVariant.id)}&profile_id=eq.${encodeURIComponent(profileId)}`, token, { method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify({ image_asset_id: asset.id, approval_status: "PENDING", visual_generation_status: "PASS", visual_generation_error: null, visual_generation_operation_id: operationIdentity, visual_generation_updated_at: now, updated_at: now }) });
        if (!link.ok) throw new Error(savedSlide ? `CAROUSEL_SLIDE_IMAGE_LINK_${link.status}` : `CONTENT_VARIANT_IMAGE_LINK_${link.status}`);
        await dataApi(`content_items?id=eq.${encodeURIComponent(savedVariant.content_id)}&profile_id=eq.${encodeURIComponent(profileId)}`, token, { method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify({ status: "IN_REVIEW", updated_at: now }) });
      }
      return res.status(200).json({ image: { dataUrl: asset.storage_url, mimeType: asset.mime_type, model: null, size: null, quality: null, provider: "REUSED_ASSET", aspectRatio }, asset, reused: true, reuseReason: reusable.reason, usage: { estimatedCostUsd: 0 }, budget: { currency: "EUR", avoidedCostEur: 0.25 } });
    }

    const typography = savedVariant ? { brand: profile.name, headline: savedSlide?.headline || visualHeadlineForBrief(visualBrief, savedVariant.hook || visualBrief), subheadline: savedSlide?.body || null, logoDataUrl, style: { ...brandTextStyle(brandVisual.activeSocialPalette), layout: editorialPlacementForContent({ format: requestedFormat, visualBrief, caption, slide: savedSlide }) } } : null;
    if (typography) {
      const [width, height] = imageSizeForFormat(requestedFormat, requestedProvider).split("x").map(Number);
      await preflightDeterministicTypography({ width, height, ...typography });
    }
    const meter = new ImageGenerationMetering(process.env.DATABASE_URL);
    activeMeter = meter;
    const reservation = await meter.reserve({
      profileId,
      source: "MANUAL",
      operationIdentity,
      referenceId: savedSlide?.id ?? savedVariant?.id ?? null,
      requestFingerprint: { contentVariantId, carouselSlideId, provider: requestedProvider, format: requestedFormat, visualBrief, caption, additionalDirection, forceNewImage },
    });
    if (reservation.status === "DENIED") return res.status(429).json({ error: reservation.code });
    if (reservation.status === "COMPLETED") return res.status(200).json(reservation.cached.response);
    if (reservation.status === "IN_PROGRESS") return res.status(409).json({ error: "IMAGE_GENERATION_IN_PROGRESS" });
    if (reservation.status === "RELEASED") return res.status(409).json({ error: "METERING_FAILED" });
    const eventId = reservation.eventId;
    activeEventId = eventId;

    const activityBudget = await new ActivityBudgetEngine(process.env.DATABASE_URL).preflight({
      profileId,
      task: "IMAGE_STANDARD",
      importance: "STANDARD",
      projectedOperationCostUsd: 0.25,
    });
    if (!activityBudget.allowed) {
      await meter.release(eventId, activityBudget.reason ?? "AI_BUDGET_HARD_STOP");
      return res.status(429).json({ error: activityBudget.reason ?? "AI_BUDGET_HARD_STOP", budget: activityBudget });
    }

    const routeImportance = req.body?.importance === "PREMIUM" || req.body?.importance === "CRITICAL" ? req.body.importance : "STANDARD";
    await meter.markProviderStarted(eventId, 0.25);
    const result = await generateRoutedImage({
      env: { OPENAI_API_KEY: process.env.OPENAI_API_KEY },
      budget: activityBudget,
      importance: routeImportance,
      profileName: profile.name,
      profileType: profile.profile_type,
      industry: profile.industry,
      tone: summary(brands[0]?.tone_of_voice),
      brandColors: [brandVisual.activeSocialPalette.primary, brandVisual.activeSocialPalette.secondary, brandVisual.activeSocialPalette.accent, brandVisual.activeSocialPalette.neutral],
      brandFonts: brandVisual.fonts,
      brandVisualStyle: brandVisual.visualStyle,
      provider: requestedProvider,
      format: requestedFormat,
      visualBrief,
      caption,
      additionalDirection: savedSlide ? [carouselSlideArtDirection(savedSlide.position, savedSlide.purpose), additionalDirection].filter(Boolean).join(" ") : additionalDirection,
      typography,
    });
    const dataUrl = `data:${result.mimeType};base64,${result.base64}`;
    await meter.persistTechnicalEvents(profileId, eventId, technicalEventsFromImageResult(result, {
      source: "MANUAL", provider: requestedProvider, format: requestedFormat,
    }));

    let asset: AssetRow | null = null;
    if (savedVariant) {
      const assetWrite = await dataApi("assets", token, {
        method: "POST",
        headers: { prefer: "return=representation" },
        body: JSON.stringify({
          profile_id: profileId,
          source: "AI_IMAGE",
          kind: "IMAGE",
          name: savedSlide ? `${requestedProvider}-CAROUSEL-${savedSlide.id}.png` : `${requestedProvider}-${requestedFormat}-${savedVariant.id}.png`,
          storage_url: (await imageStorageUrl({ profileId, name: savedVariant.id, bytes: new Uint8Array(Buffer.from(result.base64, "base64")), mimeType: result.mimeType })).storageUrl,
          mime_type: result.mimeType,
          tags: [requestedProvider, requestedFormat, "AI_GENERATED"],
          metadata: {
            provider: result.provider,
            model: result.model,
            profile_type: profile.profile_type,
            quality: result.quality,
            size: result.size,
            format: result.outputFormat,
            prompt_version: result.promptVersion,
            generation_timestamp: result.generationTimestamp,
            cost_usd: result.usage.estimatedCostUsd,
            aspect_ratio: result.aspectRatio,
            visual_brief: visualBrief,
            visual_fingerprint: await visualFingerprint({ visualBrief, aspectRatio: result.aspectRatio }),
            generation_prompt: result.generationPrompt.slice(0, 8_000),
            brand_palette: brandVisual.activeSocialPalette,
            typography_identity: brandVisual.typography,
            brand_fonts: brandVisual.fonts,
            brand_visual_style: brandVisual.visualStyle,
            provider_request_id: result.requestId,
            storage_mode: "DATABASE_DATA_URL_V1",
            text_compositor: result.textCompositor,
          },
        }),
      });
      if (!assetWrite.ok) throw new Error(`ASSET_WRITE_${assetWrite.status}`);
      const assetRows = await assetWrite.json() as AssetRow[];
      asset = assetRows[0] ?? null;
      if (!asset) throw new Error("ASSET_WRITE_EMPTY");

      const now = new Date().toISOString();
      const variantWrite = savedSlide
        ? await dataApi(`content_carousel_slides?id=eq.${encodeURIComponent(savedSlide.id)}&profile_id=eq.${encodeURIComponent(profileId)}`, token, {
            method: "PATCH",
            headers: { prefer: "return=minimal" },
            body: JSON.stringify({ asset_id: asset.id, qa_status: "PENDING", visual_generation_status: "PASS", visual_generation_error: null, visual_generation_operation_id: operationIdentity, visual_generation_updated_at: now, updated_at: now }),
          })
        : await dataApi(`content_variants?id=eq.${encodeURIComponent(savedVariant.id)}&profile_id=eq.${encodeURIComponent(profileId)}`, token, {
            method: "PATCH",
            headers: { prefer: "return=minimal" },
            body: JSON.stringify({ image_asset_id: asset.id, approval_status: "PENDING", visual_generation_status: "PASS", visual_generation_error: null, visual_generation_operation_id: operationIdentity, visual_generation_updated_at: now, updated_at: now }),
          });
      if (!variantWrite.ok) {
        await deleteRow(`assets?id=eq.${encodeURIComponent(asset.id)}&profile_id=eq.${encodeURIComponent(profileId)}`, token);
        throw new Error(savedSlide ? `CAROUSEL_SLIDE_IMAGE_LINK_${variantWrite.status}` : `CONTENT_VARIANT_IMAGE_LINK_${variantWrite.status}`);
      }
      const parentWrite = await dataApi(`content_items?id=eq.${encodeURIComponent(savedVariant.content_id)}&profile_id=eq.${encodeURIComponent(profileId)}`, token, {
        method: "PATCH",
        headers: { prefer: "return=minimal" },
        body: JSON.stringify({ status: "IN_REVIEW", updated_at: now }),
      });
      if (!parentWrite.ok) console.error("content-parent-reopen", { contentId: savedVariant.content_id, status: parentWrite.status });
      if (!savedSlide && savedVariant.image_asset_id && savedVariant.image_asset_id !== asset.id) {
        await deleteRow(`assets?id=eq.${encodeURIComponent(savedVariant.image_asset_id)}&profile_id=eq.${encodeURIComponent(profileId)}`, token);
      }
    }

    const responseBody = { image: { dataUrl, mimeType: result.mimeType, model: result.model, size: result.size, quality: result.quality, provider: result.provider, aspectRatio: result.aspectRatio }, asset, usage: result.usage, budget: { currency: "EUR", band: activityBudget.band, hardCapEur: activityBudget.hardCapEur, spendEur: activityBudget.spendEur, remainingEur: activityBudget.remainingEur, forecastEndOfMonthEur: activityBudget.forecastEndOfMonthEur } };
    const cachedResponse = { image: { dataUrl: null, mimeType: result.mimeType, model: result.model, size: result.size, quality: result.quality, provider: result.provider, aspectRatio: result.aspectRatio }, asset, usage: result.usage, budget: responseBody.budget, duplicate: true };
    await meter.storeResult(eventId, { response: cachedResponse, assetId: asset?.id ?? null, variantId: savedVariant?.id ?? null });
    await meter.commit(eventId);
    logicalCommitted = true;
    return res.status(200).json(responseBody);
  } catch (reason) {
    if (activeMeter && activeEventId && !logicalCommitted) await activeMeter.release(activeEventId, reason instanceof Error ? reason.message : "IMAGE_GENERATION_FAILED").catch(() => undefined);
    const detail = reason instanceof Error ? reason.message : "UNKNOWN_IMAGE_ERROR";
    if (contentVariantId) {
      await setVisualGenerationState({
        token,
        profileId,
        contentVariantId,
        carouselSlideId,
        operationIdentity,
        status: "FAIL",
        error: detail,
      }).catch(() => undefined);
    }
    console.error("generate-image", { profileId, detail });
    if (detail === "PROVIDER_COST_BUDGET_REACHED") return res.status(429).json({ error: detail });
    if (detail.startsWith("OPENAI_CREATIVE_CONCEPT_REJECTED:")) return res.status(422).json({ error: "CREATIVE_CONCEPT_REJECTED" });
    if (/OPENAI_IMAGE_HTTP_429_(CREDIT_BALANCE_EXHAUSTED|INSUFFICIENT_QUOTA|BILLING_HARD_LIMIT_REACHED|BILLING_NOT_ACTIVE|ACCOUNT_DEACTIVATED)/.test(detail)) return res.status(429).json({ error: "BLOCKED_BILLING" });
    if (detail.startsWith("OPENAI_IMAGE_HTTP_429_")) return res.status(503).json({ error: "RETRYABLE_PROVIDER_RATE_LIMIT" });
    if (detail.startsWith("MODEL_ROUTER_BLOCKED_PROVIDER") || detail.startsWith("OPENAI_")) return res.status(503).json({ error: "BLOCKED_PROVIDER" });
    const status = detail.startsWith("METERING_FAILED") ? 503 : 500;
    return res.status(status).json({ error: detail.startsWith("METERING_FAILED") ? "METERING_FAILED" : "IMAGE_GENERATION_FAILED" });
  }
}
