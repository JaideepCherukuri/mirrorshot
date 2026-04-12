import sharp from "sharp";
import { GEMINI_IMAGE_MODEL } from "./image-models.js";

export const BACKGROUND_REMOVAL_MODEL = GEMINI_IMAGE_MODEL;

const WHITE_BACKGROUND_PROMPT = [
  "Edit this image by replacing the entire background with a pure solid white #FFFFFF background.",
  "Preserve the foreground subject exactly, including composition, position, scale, silhouette, semi-transparent edges, internal holes, and soft shadows.",
  "Do not crop, zoom, rotate, restyle, redraw, or redesign the subject.",
].join(" ");

const BLACK_BACKGROUND_PROMPT = [
  "Edit this image by changing only the white background to a pure solid black #000000 background.",
  "Keep the foreground subject absolutely identical and pixel-aligned.",
  "Do not alter the subject colors, shape, composition, edges, shadows, or translucency.",
].join(" ");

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

    const alpha = Math.max(
      0,
      Math.min(
        1,
        1 - Math.max(whiteR - blackR, whiteG - blackG, whiteB - blackB),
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

    output[rgbaIndex] = Math.round(unpremultiplied[0] * 255);
    output[rgbaIndex + 1] = Math.round(unpremultiplied[1] * 255);
    output[rgbaIndex + 2] = Math.round(unpremultiplied[2] * 255);
    output[rgbaIndex + 3] = Math.round(alpha * 255);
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

  const whiteVersion = await editImage({
    prompt: WHITE_BACKGROUND_PROMPT,
    source,
    abortSignal,
  });
  if (!whiteVersion) {
    throw new Error("Failed to generate white background edit.");
  }

  const blackVersion = await editImage({
    prompt: BLACK_BACKGROUND_PROMPT,
    source: whiteVersion,
    abortSignal,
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
