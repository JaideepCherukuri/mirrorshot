import { GoogleGenAI } from "@google/genai";
import type { GenerationRequest } from "./types.js";
import { sourceToBuffer } from "./background-removal.js";

const GROUNDING_MODEL = "gemini-3.1-flash-lite-preview";
const CRITIQUE_MODEL = "gemini-3.1-flash-lite-preview";

interface NormalizedRegion {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  notes?: string;
}

interface ScreenshotGroundingResult {
  overallLayout: string;
  assetPlacement: string[];
  criticalGeometry: string[];
  fidelityRisks: string[];
  majorRegions?: NormalizedRegion[];
  imageRegions?: NormalizedRegion[];
  visibleTexts?: string[];
  colorPalette?: string[];
  implementationSteps?: string[];
  criticalAssets?: string[];
}

interface VisualCritiqueResult {
  priorityFixes: string[];
  phaseRecommendation?: "layout" | "assets" | "polish";
}

function getGeminiApiKey(request?: GenerationRequest) {
  return request?.geminiApiKey || process.env.GEMINI_API_KEY || "";
}

function extractJsonPayload(text: string) {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }

  try {
    return JSON.parse(trimmed);
  } catch {}

  const objectMatch = trimmed.match(/\{[\s\S]*\}/);
  if (!objectMatch) {
    return null;
  }

  try {
    return JSON.parse(objectMatch[0]);
  } catch {
    return null;
  }
}

function clampPercent(value: unknown) {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseFloat(value)
        : Number.NaN;
  if (!Number.isFinite(numeric)) {
    return null;
  }
  return Math.max(0, Math.min(100, Math.round(numeric * 10) / 10));
}

function formatRegions(title: string, regions?: NormalizedRegion[]) {
  const normalized = (regions || [])
    .map((region) => {
      const x = clampPercent(region?.x);
      const y = clampPercent(region?.y);
      const width = clampPercent(region?.width);
      const height = clampPercent(region?.height);
      if (
        !region?.name ||
        x === null ||
        y === null ||
        width === null ||
        height === null
      ) {
        return null;
      }

      const notes = region.notes ? ` — ${region.notes}` : "";
      return `${region.name}: x=${x}%, y=${y}%, w=${width}%, h=${height}%${notes}`;
    })
    .filter(Boolean);

  if (!normalized.length) {
    return null;
  }

  return `${title}:\n- ${normalized.join("\n- ")}`;
}

async function generateJson({
  apiKey,
  model,
  prompt,
  inlineAssets,
}: {
  apiKey: string;
  model: string;
  prompt: string;
  inlineAssets: Array<{ mimeType: string; data: string }>;
}) {
  if (!apiKey) {
    return null;
  }

  const genai = new GoogleGenAI({ apiKey });
  const contents = [
    { text: prompt },
    ...inlineAssets.map((asset) => ({
      inlineData: {
        mimeType: asset.mimeType,
        data: asset.data,
      },
    })),
  ];

  const response = await genai.models.generateContent({
    model,
    contents,
    config: {
      responseMimeType: "application/json",
    },
  });

  const text = response.text;
  if (!text) {
    return null;
  }

  return extractJsonPayload(text);
}

export async function buildScreenshotGroundingInstruction(
  request: GenerationRequest,
) {
  if (
    request.generationType !== "create" ||
    request.inputMode !== "image" ||
    !request.prompt.images?.[0]
  ) {
    return null;
  }

  const apiKey = getGeminiApiKey(request);
  if (!apiKey) {
    return null;
  }

  const source = await sourceToBuffer(request.prompt.images[0]);
  const payload = (await generateJson({
    apiKey,
    model: GROUNDING_MODEL,
    prompt: [
      "Analyze this UI screenshot for a coding agent that must recreate the first viewport precisely.",
      "Return strict JSON with keys:",
      "overallLayout: short sentence,",
      "assetPlacement: array of up to 4 bullets about major raster/image asset size, anchor position, overlap, and relative scale,",
      "criticalGeometry: array of up to 6 bullets about the most important spacing/alignment/layout constraints,",
      "fidelityRisks: array of up to 3 bullets about the easiest ways to get a low visual score.",
      "majorRegions: array of up to 8 major visible blocks in normalized percentages with keys name, x, y, width, height, notes.",
      "imageRegions: array of up to 6 major raster/illustration/product/logo regions in normalized percentages with keys name, x, y, width, height, notes.",
      "visibleTexts: array of up to 18 exact visible labels, chip texts, headings, CTA text, and search placeholder text that should be reproduced when legible.",
      "colorPalette: array of up to 8 short bullets naming key colors or gradients and where they appear.",
      "implementationSteps: array of up to 5 imperative instructions for the coding agent, ordered by what to build first.",
      "criticalAssets: array of up to 5 concrete image-generation prompts for only the score-critical visible raster assets that must be present in the first draft. Each prompt should describe one asset with scale, crop, viewpoint, and background-removal needs. Return an empty array if bespoke generated assets are not needed.",
      "All x, y, width, and height values must be percentages of the viewport from 0 to 100.",
      "Focus heavily on relative size and positioning of major images/illustrations/products.",
      `User intent: ${request.prompt.text || "Recreate the screenshot faithfully."}`,
    ].join(" "),
    inlineAssets: [
      {
        mimeType: source.mimeType,
        data: source.buffer.toString("base64"),
      },
    ],
  })) as ScreenshotGroundingResult | null;

  if (!payload) {
    return null;
  }

  const sections = [
    payload.overallLayout
      ? `Visual grounding: ${payload.overallLayout}`
      : null,
    payload.assetPlacement?.length
      ? `Image asset placement:\n- ${payload.assetPlacement.join("\n- ")}`
      : null,
    payload.criticalGeometry?.length
      ? `Critical geometry:\n- ${payload.criticalGeometry.join("\n- ")}`
      : null,
    formatRegions("Major layout regions", payload.majorRegions),
    formatRegions("Raster asset anchor boxes", payload.imageRegions),
    payload.visibleTexts?.length
      ? `Visible text to preserve when legible:\n- ${payload.visibleTexts.join("\n- ")}`
      : null,
    payload.colorPalette?.length
      ? `Key colors and gradients:\n- ${payload.colorPalette.join("\n- ")}`
      : null,
    payload.criticalAssets?.length
      ? `Critical first-draft assets:\n- ${payload.criticalAssets.join("\n- ")}`
      : null,
    payload.implementationSteps?.length
      ? `Implementation order:\n- ${payload.implementationSteps.join("\n- ")}`
      : null,
    payload.fidelityRisks?.length
      ? `Failure risks:\n- ${payload.fidelityRisks.join("\n- ")}`
      : null,
  ].filter(Boolean);

  if (!sections.length) {
    return null;
  }

  return [
    "Use this screenshot-specific grounding brief before you write code.",
    ...sections,
    "Do not replace readable UI copy with generic substitute text.",
    "Match the relative size, anchor position, and overlap of large image assets before polishing minor details.",
  ].join("\n\n");
}

export async function generateVisualCritique({
  sourcePngBuffer,
  candidatePngBuffer,
  request,
  score,
}: {
  sourcePngBuffer: Buffer;
  candidatePngBuffer: Buffer;
  request: GenerationRequest;
  score: number;
}) {
  const apiKey = getGeminiApiKey(request);
  if (!apiKey) {
    return null;
  }

  const payload = (await generateJson({
    apiKey,
    model: CRITIQUE_MODEL,
    prompt: [
      "Compare the reference UI screenshot with the candidate recreation.",
      "Return strict JSON with keys priorityFixes and phaseRecommendation.",
      "phaseRecommendation must be one of: layout, assets, polish.",
      "Choose layout when geometry, section sizing, alignment, and relative positioning are still wrong enough that generating more assets would be premature.",
      "Choose assets when the layout is mostly right and the biggest remaining mismatch is bespoke imagery, transparent cutouts, or logos.",
      "Choose polish when the page is structurally correct and only targeted fine-tuning remains.",
      "Focus on layout geometry first, especially major image size, anchor position, overlap, crop, and alignment.",
      "If the biggest issue is a large product/hero image being too large, too small, too high, too low, too far left/right, or wrongly layered, say so explicitly.",
      "Avoid generic advice like 'improve fidelity'.",
      `Current visual score: ${(score * 100).toFixed(1)}%.`,
      `User intent: ${request.prompt.text || "Recreate the reference faithfully."}`,
    ].join(" "),
    inlineAssets: [
      {
        mimeType: "image/png",
        data: sourcePngBuffer.toString("base64"),
      },
      {
        mimeType: "image/png",
        data: candidatePngBuffer.toString("base64"),
      },
    ],
  })) as VisualCritiqueResult | null;

  const fixes = payload?.priorityFixes?.filter(Boolean).slice(0, 5) || [];
  const phaseRecommendation =
    payload?.phaseRecommendation === "layout" ||
    payload?.phaseRecommendation === "assets" ||
    payload?.phaseRecommendation === "polish"
      ? payload.phaseRecommendation
      : null;

  if (!fixes.length && !phaseRecommendation) {
    return null;
  }

  return {
    fixes,
    phaseRecommendation,
  };
}
