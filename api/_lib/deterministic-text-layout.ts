import * as fontkit from "fontkit";

export type TextRole = "BRAND" | "HEADLINE" | "SUBHEADLINE" | "BODY" | "CTA";
export type TextBlockInput = { role: TextRole; text: string; weight: 400 | 700; preferredSize: number; minimumSize: number; maxLines: number; box: Box };
export type Box = { x: number; y: number; width: number; height: number };
export type LaidOutTextBlock = TextBlockInput & { fontSize: number; lineHeight: number; lines: string[]; measuredWidth: number; measuredHeight: number };
export type TypographyPlacement = "TOP_GRADIENT" | "BOTTOM_GRADIENT" | "EDITORIAL_SPLIT" | "EDITORIAL_PROOF";
export type TypographyLayout = { canvas: { width: number; height: number }; placement: TypographyPlacement; blocks: LaidOutTextBlock[]; protectedMargins: number; visualZone: Box; textZone: Box };

export class TypographyPreflightError extends Error {
  constructor(readonly code: "TEXT_EMPTY" | "TEXT_FIT_FAIL" | "TEXT_COLLISION" | "TEXT_EDGE_COLLISION" | "BRAND_HEADLINE_CLEARSPACE") { super(code); }
}

function metric(font: fontkit.Font, value: string, size: number) {
  return font.layout(value).advanceWidth / font.unitsPerEm * size;
}

function splitLines(font: fontkit.Font, text: string, size: number, maxWidth: number, maxLines: number) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (metric(font, candidate, size) <= maxWidth) { line = candidate; continue; }
    if (!line || metric(font, word, size) > maxWidth) return null;
    lines.push(line);
    line = word;
    if (lines.length >= maxLines) return null;
  }
  if (line) lines.push(line);
  return lines.length && lines.length <= maxLines ? lines : null;
}

function layoutBlock(fontData: Uint8Array, input: TextBlockInput): LaidOutTextBlock {
  if (!input.text.trim()) throw new TypographyPreflightError("TEXT_EMPTY");
  const font = fontkit.create(fontData);
  for (let size = input.preferredSize; size >= input.minimumSize; size -= 2) {
    const lines = splitLines(font, input.text, size, input.box.width, input.maxLines);
    const lineHeight = Math.ceil(size * 1.18);
    if (!lines || lineHeight * lines.length > input.box.height) continue;
    const measuredWidth = Math.max(...lines.map((line) => metric(font, line, size)));
    return { ...input, fontSize: size, lineHeight, lines, measuredWidth, measuredHeight: lineHeight * lines.length };
  }
  throw new TypographyPreflightError("TEXT_FIT_FAIL");
}

function intersects(a: Box, b: Box) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function inside(box: Box, canvas: { width: number; height: number }, margin: number) {
  return box.x >= margin && box.y >= margin && box.x + box.width <= canvas.width - margin && box.y + box.height <= canvas.height - margin;
}

/** Shared fail-closed geometry check, kept public so the worker contract can
 * be tested without invoking a provider or PNG renderer. */
export function assertTypographySafety(blocks: Array<{ box: Box }>, canvas: { width: number; height: number }, margin: number) {
  for (const block of blocks) {
    if (!inside(block.box, canvas, margin)) throw new TypographyPreflightError("TEXT_EDGE_COLLISION");
  }
  for (let index = 0; index < blocks.length; index += 1) {
    for (let next = index + 1; next < blocks.length; next += 1) {
      if (intersects(blocks[index].box, blocks[next].box)) throw new TypographyPreflightError("TEXT_COLLISION");
    }
  }
}

/**
 * Brand-kit-first, photo-led layout geometry inspired by the MIT-licensed
 * kmcdotninja/social-post-designer rules: real typographic measurement,
 * a single alignment grid and a visual area larger than the caption overlay.
 * No AI or network calls occur here. Preflight runs before paid image generation.
 */
export function createTypographyLayout(input: {
  canvas: { width: number; height: number };
  fontRegular: Uint8Array; fontBold: Uint8Array; brand: string; headline: string;
  subheadline?: string | null; placement?: TypographyPlacement;
}) {
  const { width, height } = input.canvas;
  const placement = input.placement === "BOTTOM_GRADIENT" || input.placement === "EDITORIAL_SPLIT" || input.placement === "EDITORIAL_PROOF"
    ? input.placement : "TOP_GRADIENT";
  const margin = Math.round(Math.min(width, height) * 0.08);
  const textWidth = width - margin * 2;
  const bottom = placement === "BOTTOM_GRADIENT";
  // Text on image must be a micro-headline, not a caption paragraph.
  // Reject long sentences before paid image generation. The caption stays outside.
  const normalized = input.headline.replace(/\s+/g, " ").trim();
  if (!normalized || normalized.length > 72 || normalized.split(" ").length > 12)
    throw new TypographyPreflightError("TEXT_FIT_FAIL");
  if (bottom && input.subheadline?.trim())
    throw new TypographyPreflightError("TEXT_FIT_FAIL");

  if (placement === "EDITORIAL_PROOF") {
    const photoHeight = Math.round(height * 0.56);
    const labelY = Math.max(margin, photoHeight + Math.round(height * 0.036));
    const brandBox: Box = { x: margin, y: labelY, width: textWidth, height: Math.round(height * 0.042) };
    const gap = Math.round(height * 0.018);
    const headlineY = labelY + brandBox.height + gap;
    const availableHeight = height - margin - headlineY;
    const detail = input.subheadline?.trim();
    const headlineBox: Box = {
      x: margin, y: headlineY, width: textWidth,
      height: detail ? Math.round(availableHeight * 0.57) : availableHeight,
    };
    const measuredHeadline = layoutBlock(input.fontBold, {role:"HEADLINE",text:normalized,weight:700,preferredSize:88,minimumSize:44,maxLines:3,box:headlineBox});
    const headline = { ...measuredHeadline, box: { ...headlineBox, height: measuredHeadline.measuredHeight } };
    const blocks = [
      layoutBlock(input.fontBold, {role:"BRAND",text:input.brand,weight:700,preferredSize:34,minimumSize:22,maxLines:1,box:brandBox}),
      headline,
    ];
    if (detail) {
      const detailY = headlineY + headline.measuredHeight + gap;
      const detailBox = {x:margin,y:detailY,width:textWidth,height:height-margin-detailY};
      blocks.push(layoutBlock(input.fontRegular, {role:"SUBHEADLINE",text:detail,weight:400,preferredSize:44,minimumSize:27,maxLines:3,box:detailBox}));
    }
    const measuredBottom = Math.max(...blocks.map((block) => block.box.y + block.measuredHeight));
    const shift = Math.max(0, Math.min(height - margin - measuredBottom, Math.round(height * 0.72) - photoHeight));
    const placed = blocks.map((block) => ({
      ...block, box: { ...block.box, y: block.box.y + shift, height: block.measuredHeight },
    }));
    assertTypographySafety(placed, {width,height}, margin);
    return {
      canvas: {width,height}, placement, blocks: placed, protectedMargins: margin,
      visualZone: {x:0,y:0,width,height:photoHeight+shift},
      textZone: {x:margin,y:labelY+shift,width:textWidth,height:measuredBottom-labelY},
    } satisfies TypographyLayout;
  }

  // A third, distinct magazine layout: meaningful photographic subject on
  // the right, deliberate editorial hierarchy on the left. Neither a generic
  // photo+text overlay nor a transparent white card.
  if (placement === "EDITORIAL_SPLIT") {
    if (input.subheadline?.trim()) throw new TypographyPreflightError("TEXT_FIT_FAIL");
    const splitX = Math.round(width * 0.55);
    const leftTextWidth = splitX - margin - Math.round(width * 0.055);
    if (leftTextWidth < width * 0.30) throw new TypographyPreflightError("TEXT_FIT_FAIL");
    const brandBox: Box = { x: margin, y: Math.round(height * 0.12), width: leftTextWidth, height: 78 };
    const headlineBox: Box = {
      x: margin, y: Math.round(height * 0.30), width: leftTextWidth,
      height: Math.round(height * 0.40),
    };
    const blocks = [
      layoutBlock(input.fontBold, { role:"BRAND",text:input.brand,weight:700,preferredSize:33,minimumSize:24,maxLines:2,box:brandBox }),
      layoutBlock(input.fontBold, { role:"HEADLINE",text:normalized,weight:700,preferredSize:96,minimumSize:58,maxLines:5,box:headlineBox }),
    ];
    assertTypographySafety(blocks, { width, height }, margin);
    if (brandBox.y + blocks[0].measuredHeight + 60 > headlineBox.y)
      throw new TypographyPreflightError("BRAND_HEADLINE_CLEARSPACE");
    const xLimit = Math.max(...blocks.map(b=>b.box.x+b.measuredWidth));
    if (xLimit > splitX - margin*0.25) throw new TypographyPreflightError("TEXT_COLLISION");
    const textZone: Box = {x:margin,y:margin,width:leftTextWidth,height:height-margin*2};
    const visualZone: Box = {x:splitX,y:0,width:width-splitX,height};
    if (visualZone.width < width*0.38) throw new TypographyPreflightError("TEXT_FIT_FAIL");
    return { canvas:{width,height},placement,blocks,protectedMargins:margin,textZone,visualZone } satisfies TypographyLayout;
  }

  const story = bottom && height / width > 1.65;
  const brandY = bottom ? Math.round(height * (story ? 0.565 : 0.615)) : margin;
  const brandBox: Box = { x: margin, y: brandY, width: textWidth, height: 74 };
  const headlineY = brandY + (bottom ? 105 : 138);
  const headlineBox: Box = { x: margin, y: headlineY, width: textWidth, height: Math.round(height * (story ? 0.18 : bottom ? 0.23 : 0.25)) };
  const subheadlineBox: Box = { x: margin, y: headlineBox.y + headlineBox.height + 34, width: textWidth, height: Math.round(height * 0.11) };
  const inputs: TextBlockInput[] = [
    { role: "BRAND", text: input.brand, weight: 700, preferredSize: 38, minimumSize: 30, maxLines: 1, box: brandBox },
    { role: "HEADLINE", text: normalized, weight: 700, preferredSize: bottom ? 108 : 116, minimumSize: 76, maxLines: 3, box: headlineBox },
    ...(input.subheadline?.trim() ? [{ role: "SUBHEADLINE" as const, text: input.subheadline.trim(), weight: 400 as const, preferredSize: 44, minimumSize: 32, maxLines: 2, box: subheadlineBox }] : []),
  ];
  const blocks = inputs.map((block) => layoutBlock(block.weight === 700 ? input.fontBold : input.fontRegular, block));
  assertTypographySafety(blocks, { width, height }, margin);
  if (headlineBox.y - (brandBox.y + brandBox.height) < 24)
    throw new TypographyPreflightError("BRAND_HEADLINE_CLEARSPACE");
  const measuredBottom = Math.max(...blocks.map((block) => block.box.y + block.measuredHeight));
  const lowerPadding = Math.round(Math.min(width, height) * 0.045);
  const panelBottom = measuredBottom + lowerPadding;
  if (panelBottom > (story ? Math.round(height * 0.8) : height - margin)) throw new TypographyPreflightError("TEXT_FIT_FAIL");

  if (bottom) {
    const panelTop = brandY - Math.round(Math.min(width, height) * 0.045);
    const textZone: Box = { x: margin, y: panelTop, width: textWidth, height: panelBottom - panelTop };
    const visualZone: Box = { x: margin, y: margin, width: textWidth, height: panelTop - margin - 52 };
    if (visualZone.height < height * 0.42 || textZone.height > height * 0.37)
      throw new TypographyPreflightError("TEXT_FIT_FAIL");
    return { canvas: { width, height }, placement, blocks, protectedMargins: margin, textZone, visualZone } satisfies TypographyLayout;
  }

  if (panelBottom > height * 0.56) throw new TypographyPreflightError("TEXT_FIT_FAIL");
  const textZone: Box = { x: margin, y: margin, width: textWidth, height: panelBottom - margin };
  const visualY = Math.max(Math.round(height * 0.40), panelBottom + 68);
  const visualZone: Box = { x: margin, y: visualY, width: textWidth, height: height - visualY - margin };
  if (visualZone.height < height * 0.25) throw new TypographyPreflightError("TEXT_FIT_FAIL");
  return { canvas: { width, height }, placement, blocks, protectedMargins: margin, textZone, visualZone } satisfies TypographyLayout;
}

export function escapeXml(value: string) {
  return value.replace(/[<>&"']/g, (character) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[character] ?? character);
}
