import sharp from "sharp";
import { GEMINI_IMAGE_MODEL } from "./image-models.js";

export const BACKGROUND_REMOVAL_MODEL = GEMINI_IMAGE_MODEL;
const MAX_BACKGROUND_EDIT_ATTEMPTS = 3;
const BORDER_SAMPLE_THICKNESS = 12;
const BACKGROUND_COLOR_TOLERANCE = 18;
const MIN_BORDER_MATCH_RATIO = 0.94;
const MIN_ALPHA_BYTE = 24;
const MAX_ALPHA_BYTE = 245;

const WHITE_BACKGROUND_PROMPT = [
  "Edit this image by replacing the entire background with a pure solid white #FFFFFF background.",
  "The background must be perfectly flat and uniform edge-to-edge with no gradient, vignette, floor, props, reflections, scenery, text, or texture.",
  "Preserve the foreground subject exactly, including composition, position, scale, silhouette, semi-transparent edges, internal holes, and soft shadows.",
  "Do not crop, zoom, rotate, restyle, redraw, or redesign the subject.",
].join(" ");

const BLACK_BACKGROUND_PROMPT = [
  "Edit this image by changing only the white background to a pure solid black #000000 background.",
  "The background must be perfectly flat and uniform edge-to-edge with no gradient, vignette, floor, props, reflections, scenery, text, or texture.",
  "Keep the foreground subject absolutely identical and pixel-aligned.",
  "Do not alter the subject colors, shape, composition, edges, shadows, or translucency.",
].join(" ");

function clampByte(value: number) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

async function ensureRgbBuffer(buffer: Buffer) {
  return sharp(buffer)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
}

export async function measureBorderBackgroundMatch(
  buffer: Buffer,
  target: { r: number; g: number; b: number },
) {
  const { data, info } = await ensureRgbBuffer(buffer);
  const thickness = Math.max(
    1,
    Math.min(BORDER_SAMPLE_THICKNESS, Math.floor(Math.min(info.width, info.height) / 4) || 1),
  );
  let total = 0;
  let matching = 0;

  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const isBorder =
        x < thickness ||
        y < thickness ||
        x >= info.width - thickness ||
        y >= info.height - thickness;
      if (!isBorder) {
        continue;
      }

      total += 1;
      const offset = (y * info.width + x) * 3;
      const r = data[offset];
      const g = data[offset + 1];
      const b = data[offset + 2];
      if (
        Math.abs(r - target.r) <= BACKGROUND_COLOR_TOLERANCE &&
        Math.abs(g - target.g) <= BACKGROUND_COLOR_TOLERANCE &&
        Math.abs(b - target.b) <= BACKGROUND_COLOR_TOLERANCE
      ) {
        matching += 1;
      }
    }
  }

  return {
    ratio: total > 0 ? matching / total : 0,
    total,
    matching,
  };
}

async function createSolidBackgroundEdit({
  source,
  basePrompt,
  targetColor,
  editImage,
  abortSignal,
}: {
  source: string;
  basePrompt: string;
  targetColor: { r: number; g: number; b: number };
  editImage: (input: {
    prompt: string;
    source: string;
    abortSignal?: AbortSignal;
  }) => Promise<string | null>;
  abortSignal?: AbortSignal;
}) {
  let bestSource: string | null = null;
  let bestScore = -1;

  for (let attempt = 1; attempt <= MAX_BACKGROUND_EDIT_ATTEMPTS; attempt++) {
    const prompt =
      attempt === 1
        ? basePrompt
        : [
            basePrompt,
            "Retry because the previous result still had a non-solid background.",
            "The subject must stay unchanged, but the background must be perfectly uniform and featureless all the way to the image borders.",
          ].join(" ");

    const candidate = await editImage({
      prompt,
      source,
      abortSignal,
    });
    if (!candidate) {
      continue;
    }

    const candidateBuffer = (await sourceToBuffer(candidate)).buffer;
    const borderMatch = await measureBorderBackgroundMatch(
      candidateBuffer,
      targetColor,
    );

    if (borderMatch.ratio > bestScore) {
      bestScore = borderMatch.ratio;
      bestSource = candidate;
    }

    if (borderMatch.ratio >= MIN_BORDER_MATCH_RATIO) {
      return candidate;
    }
  }

  return bestSource;
}

function parseDataUrl(source: string) {
  const match = source.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    return null;
  }

  return {
    mimeType: match[1] || "application/octet-stream",
    buffer: Buffer.from(match[2], "base64"),
  };
}

export async function sourceToBuffer(source: string) {
  const dataUrl = parseDataUrl(source);
  if (dataUrl) {
    return dataUrl;
  }

  const response = await fetch(source);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch image source: ${response.status} ${response.statusText}`,
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  return {
    mimeType:
      response.headers.get("content-type") || "application/octet-stream",
    buffer: Buffer.from(arrayBuffer),
  };
}

export function bufferToDataUrl(buffer: Buffer, mimeType: string) {
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}

async function resizeToMatch(buffer: Buffer, width: number, height: number) {
  return sharp(buffer)
    .resize(width, height, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer();
}

export async function recoverTransparentPngFromWhiteBlack(
  whiteBackgroundBuffer: Buffer,
  blackBackgroundBuffer: Buffer,
  width: number,
  height: number,
) {
  const white = await resizeToMatch(whiteBackgroundBuffer, width, height);
  const black = await resizeToMatch(blackBackgroundBuffer, width, height);
  const output = Buffer.alloc(width * height * 4);

  for (let index = 0; index < width * height; index++) {
    const rgbIndex = index * 3;
    const rgbaIndex = index * 4;

    const whiteR = white[rgbIndex] / 255;
    const whiteG = white[rgbIndex + 1] / 255;
    const whiteB = white[rgbIndex + 2] / 255;
    const blackR = black[rgbIndex] / 255;
    const blackG = black[rgbIndex + 1] / 255;
    const blackB = black[rgbIndex + 2] / 255;

    const deltaR = whiteR - blackR;
    const deltaG = whiteG - blackG;
    const deltaB = whiteB - blackB;
    const alpha = Math.max(
      0,
      Math.min(
        1,
        1 - Math.sqrt(deltaR * deltaR + deltaG * deltaG + deltaB * deltaB) / Math.sqrt(3),
      ),
    );

    if (alpha <= 0.001) {
      output[rgbaIndex] = 0;
      output[rgbaIndex + 1] = 0;
      output[rgbaIndex + 2] = 0;
      output[rgbaIndex + 3] = 0;
      continue;
    }

    const unpremultiplied = [
      Math.max(0, Math.min(1, blackR / alpha)),
      Math.max(0, Math.min(1, blackG / alpha)),
      Math.max(0, Math.min(1, blackB / alpha)),
    ];

    const alphaByte = clampByte(alpha * 255);

    if (alphaByte < MIN_ALPHA_BYTE) {
      output[rgbaIndex] = 0;
      output[rgbaIndex + 1] = 0;
      output[rgbaIndex + 2] = 0;
      output[rgbaIndex + 3] = 0;
      continue;
    }

    output[rgbaIndex] = clampByte(unpremultiplied[0] * 255);
    output[rgbaIndex + 1] = clampByte(unpremultiplied[1] * 255);
    output[rgbaIndex + 2] = clampByte(unpremultiplied[2] * 255);
    output[rgbaIndex + 3] =
      alphaByte > MAX_ALPHA_BYTE ? 255 : alphaByte;
  }

  return sharp(output, {
    raw: {
      width,
      height,
      channels: 4,
    },
  })
    .png()
    .toBuffer();
}

export async function removeBackgroundWithDualBackgroundMatting({
  source,
  editImage,
  abortSignal,
}: {
  source: string;
  editImage: (input: {
    prompt: string;
    source: string;
    abortSignal?: AbortSignal;
  }) => Promise<string | null>;
  abortSignal?: AbortSignal;
}) {
  const original = await sourceToBuffer(source);
  const metadata = await sharp(original.buffer).metadata();

  if (!metadata.width || !metadata.height) {
    throw new Error("Could not determine input image dimensions.");
  }

  const whiteVersion = await createSolidBackgroundEdit({
    source,
    basePrompt: WHITE_BACKGROUND_PROMPT,
    targetColor: { r: 255, g: 255, b: 255 },
    abortSignal,
    editImage,
  });
  if (!whiteVersion) {
    throw new Error("Failed to generate white background edit.");
  }

  const blackVersion = await createSolidBackgroundEdit({
    source: whiteVersion,
    basePrompt: BLACK_BACKGROUND_PROMPT,
    targetColor: { r: 0, g: 0, b: 0 },
    abortSignal,
    editImage,
  });
  if (!blackVersion) {
    throw new Error("Failed to generate black background edit.");
  }

  const whiteBuffer = (await sourceToBuffer(whiteVersion)).buffer;
  const blackBuffer = (await sourceToBuffer(blackVersion)).buffer;
  const transparentPng = await recoverTransparentPngFromWhiteBlack(
    whiteBuffer,
    blackBuffer,
    metadata.width,
    metadata.height,
  );

  return {
    whiteVersion,
    blackVersion,
    transparentPng,
  };
}
