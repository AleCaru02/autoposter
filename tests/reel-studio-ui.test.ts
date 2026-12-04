import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const panel = readFileSync(new URL("../src/components/reel-studio-panel.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/reel-studio.css", import.meta.url), "utf8");
const page = readFileSync(new URL("../src/pages/content-generator-page.tsx", import.meta.url), "utf8");
const approvals = readFileSync(new URL("../src/pages/approvals-page.tsx", import.meta.url), "utf8");

assert.match(page, /<ReelStudioPanel key=\{selectedProfile\.id\} profileId=\{selectedProfile\.id\} \/>/);
assert.match(page, /href="#reel-studio"/, "customers can reach the Reel Studio from the page heading");
assert.match(panel, /\/api\/render\/status\?profileId=/, "status comes from the server pipeline, never from local state");
assert.match(panel, /job\.steps_completed \/ job\.steps_total/, "progress is derived from real completed steps only");
assert.doesNotMatch(panel, /Math\.random|setTimeout\([^)]*progress/i, "no simulated progress");
assert.match(panel, /currentProfile\.current !== requested/, "stale responses from another activity are ignored");
assert.match(panel, /<ReelVideo /, "Reel player shared with private avatar media");
assert.match(readFileSync(new URL("../src/lib/private-media.tsx", import.meta.url), "utf8"), /playsInline/, "inline playback on iPhone");
assert.match(panel, /Generazione AI da configurare/, "missing configuration is shown explicitly instead of a dead button");
assert.match(panel, /disabled=\{!engine\?\.ready/, "Create is disabled while the engine is not configured");
assert.match(panel, /selectedMode \?\? \(engine\?\.designQuote \? "DESIGN" : "LOCAL"\)/, "the cloud animation falls back to local import when the activity lacks quota");
assert.match(panel, /\/api\/render\/local-brief\?/, "the local workflow exports the selected source and brand");
assert.match(panel, /downloadLocalBrief\(\)\} disabled=\{!sourceId \|\| sourcesState !== "ready" \|\| busy\}/, "the free workflow stays available when cloud generation is disabled");
assert.match(panel, /handleUploadUrl: "\/api\/render\/local-import\/upload"/, "the MP4 goes directly to Blob, outside the Vercel function request limit");
assert.match(panel, /api\("\/api\/render\/local-import\/complete"/, "Revisione is shown only after the backend validates the upload");
assert.match(css, /min-height:44px/, "44px touch targets");
assert.match(css, /font-size:16px/, "16px select avoids iOS zoom");
assert.match(css, /prefers-reduced-motion/);
assert.match(approvals, /variant\.format === "REEL" \?[^]*?<ReelVariantPreview/);
assert.match(approvals, /variant\.format !== "REEL" && <button/, "image regeneration is hidden for REEL variants");
console.log("PASS reel studio UI: stato reale, progresso a step, iPhone (44px, 16px, playsInline), Revisioni con video.");
