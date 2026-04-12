import { GoogleGenAI } from "@google/genai";
import type { GenerationRequest } from "./types.js";
import { sourceToBuffer } from "./background-removal.js";

const GROUNDING_MODEL = "gemini-3.1-flash-lite-preview";
const CRITIQUE_MODEL = "gemini-3.1-flash-lite-preview";

interface ScreenshotGroundingResult {
  overallLayout: string;
  assetPlacement: string[];
  criticalGeometry: string[];
  fidelityRisks: string[];
}

interface VisualCritiqueResult {
  priorityFixes: string[];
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
      "Return strict JSON with one key: priorityFixes, an array of up to 5 concise bullets.",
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

  const fixes = payload?.priorityFixes?.filter(Boolean).slice(0, 5);
  return fixes?.length ? fixes : null;
}
