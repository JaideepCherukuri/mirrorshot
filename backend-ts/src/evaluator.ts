import puppeteer, { type Browser } from "puppeteer";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import type { GenerationRequest } from "./types.js";

const DEFAULT_VISUAL_SCORE_THRESHOLD = parseFloat(
  process.env.VISUAL_EVAL_MIN_SCORE || "0.78",
);
const MAX_RENDER_DIMENSION = parseInt(
  process.env.VISUAL_EVAL_MAX_DIMENSION || "1600",
  10,
);
const MAX_RENDER_PIXELS = parseInt(
  process.env.VISUAL_EVAL_MAX_PIXELS || "2400000",
  10,
);
const PAGE_SETTLE_MS = parseInt(process.env.VISUAL_EVAL_SETTLE_MS || "900", 10);
const NAVIGATION_TIMEOUT_MS = parseInt(
  process.env.VISUAL_EVAL_TIMEOUT_MS || "20000",
  10,
);

let browserPromise: Promise<Browser> | null = null;

export interface VisualEvaluationResult {
  applicable: boolean;
  accepted: boolean;
  score: number;
  mismatchRatio: number;
  mismatchPixels: number;
  totalPixels: number;
  viewport: { width: number; height: number };
  summary: string;
}

function clampDimension(value: number) {
  return Math.max(1, Math.round(value));
}

function normalizeViewport(width: number, height: number) {
  const safeWidth = clampDimension(width);
  const safeHeight = clampDimension(height);
  const dimensionScale =
    Math.min(1, MAX_RENDER_DIMENSION / Math.max(safeWidth, safeHeight)) || 1;
  const pixelScale =
    Math.min(1, Math.sqrt(MAX_RENDER_PIXELS / (safeWidth * safeHeight))) || 1;
  const scale = Math.min(1, dimensionScale, pixelScale);

  return {
    width: clampDimension(safeWidth * scale),
    height: clampDimension(safeHeight * scale),
  };
}

function shouldRunVisualEval(request: GenerationRequest) {
  return (
    request.generationType === "create" &&
    request.inputMode === "image" &&
    Boolean(request.prompt.images?.[0])
  );
}

async function getBrowser() {
  if (!browserPromise) {
    browserPromise = puppeteer.launch({
      headless: true,
      args: [
        "--disable-dev-shm-usage",
        "--disable-setuid-sandbox",
        "--font-render-hinting=none",
        "--no-sandbox",
      ],
    });
  }

  return browserPromise;
}

async function waitForAssets(page: Awaited<ReturnType<Browser["newPage"]>>) {
  await page.evaluate(async () => {
    const fontReady =
      "fonts" in document && document.fonts?.ready
        ? document.fonts.ready.catch(() => undefined)
        : Promise.resolve();
    const imageReady = Promise.all(
      Array.from(document.images).map(
        (img) =>
          new Promise<void>((resolve) => {
            if (img.complete) {
              resolve();
              return;
            }
            img.addEventListener("load", () => resolve(), { once: true });
            img.addEventListener("error", () => resolve(), { once: true });
          }),
      ),
    );

    await Promise.all([fontReady, imageReady]);
  });

  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );

  await page.waitForNetworkIdle({
    idleTime: 400,
    timeout: NAVIGATION_TIMEOUT_MS,
  });

  if (PAGE_SETTLE_MS > 0) {
    await new Promise((resolve) => setTimeout(resolve, PAGE_SETTLE_MS));
  }
}

async function renderSourceScreenshot(dataUrl: string) {
  const browser = await getBrowser();
  const page = await browser.newPage();

  try {
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await page.setContent(
      `<style>html,body{margin:0;padding:0;background:#fff;}img{display:block;max-width:none;}</style><img id="source" alt="" src=${JSON.stringify(
        dataUrl,
      )} />`,
      {
        waitUntil: "domcontentloaded",
        timeout: NAVIGATION_TIMEOUT_MS,
      },
    );

    await page.waitForFunction(
      () => {
        const image = document.getElementById("source") as HTMLImageElement | null;
        return Boolean(image?.complete && image.naturalWidth > 0 && image.naturalHeight > 0);
      },
      { timeout: NAVIGATION_TIMEOUT_MS },
    );

    const rawViewport = await page.$eval("#source", (image) => {
      const element = image as HTMLImageElement;
      return {
        width: element.naturalWidth,
        height: element.naturalHeight,
      };
    });
    const viewport = normalizeViewport(rawViewport.width, rawViewport.height);

    await page.setViewport({ ...viewport, deviceScaleFactor: 1 });
    await page.$eval(
      "#source",
      (image, width, height) => {
        const element = image as HTMLImageElement;
        element.style.width = `${width}px`;
        element.style.height = `${height}px`;
      },
      viewport.width,
      viewport.height,
    );

    const sourceElement = await page.$("#source");
    if (!sourceElement) {
      throw new Error("Source screenshot element not found.");
    }

    const buffer = (await sourceElement.screenshot({
      type: "png",
    })) as Buffer;

    return { buffer, viewport };
  } finally {
    await page.close().catch(() => undefined);
  }
}

async function renderCandidateScreenshot(code: string, viewport: { width: number; height: number }) {
  const browser = await getBrowser();
  const page = await browser.newPage();

  try {
    page.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);
    page.setDefaultTimeout(NAVIGATION_TIMEOUT_MS);
    await page.setViewport({ ...viewport, deviceScaleFactor: 1 });
    await page.setContent(code, {
      waitUntil: "networkidle0",
      timeout: NAVIGATION_TIMEOUT_MS,
    });
    await waitForAssets(page);

    return (await page.screenshot({
      type: "png",
      clip: {
        x: 0,
        y: 0,
        width: viewport.width,
        height: viewport.height,
      },
    })) as Buffer;
  } finally {
    await page.close().catch(() => undefined);
  }
}

export function scorePngBuffers(
  sourcePngBuffer: Buffer,
  candidatePngBuffer: Buffer,
) {
  const source = PNG.sync.read(sourcePngBuffer);
  const candidate = PNG.sync.read(candidatePngBuffer);

  if (source.width !== candidate.width || source.height !== candidate.height) {
    throw new Error("PNG dimensions must match for scoring.");
  }

  const totalPixels = source.width * source.height;
  const diff = new PNG({ width: source.width, height: source.height });
  const mismatchPixels = pixelmatch(
    source.data,
    candidate.data,
    diff.data,
    source.width,
    source.height,
    {
      threshold: 0.12,
      includeAA: false,
    },
  );

  const mismatchRatio = totalPixels === 0 ? 1 : mismatchPixels / totalPixels;
  const score = Math.max(0, 1 - mismatchRatio);

  return {
    score,
    mismatchRatio,
    mismatchPixels,
    totalPixels,
    viewport: {
      width: source.width,
      height: source.height,
    },
  };
}

export function buildVisualCorrectionPrompt(result: VisualEvaluationResult) {
  const percent = (result.score * 100).toFixed(1);
  const mismatchPercent = (result.mismatchRatio * 100).toFixed(1);

  return [
    `The previous candidate only achieved a ${percent}% visual fidelity score against the input screenshot.`,
    `Approximately ${mismatchPercent}% of pixels still differ in the ${result.viewport.width}x${result.viewport.height} viewport.`,
    "Rebuild the page so the first viewport matches the screenshot more precisely.",
    "Focus on exact layout geometry, spacing, typography, colors, borders, shadows, alignment, and image treatment.",
    "Do not add or remove sections unless the screenshot clearly shows them.",
  ].join(" ");
}

export async function evaluateVisualFidelity(
  request: GenerationRequest,
  code: string,
): Promise<VisualEvaluationResult | null> {
  if (!shouldRunVisualEval(request)) {
    return null;
  }

  const sourceImage = request.prompt.images?.[0];
  if (!sourceImage) {
    return null;
  }

  const { buffer: sourceBuffer, viewport } =
    await renderSourceScreenshot(sourceImage);
  const candidateBuffer = await renderCandidateScreenshot(code, viewport);
  const score = scorePngBuffers(sourceBuffer, candidateBuffer);
  const accepted = score.score >= DEFAULT_VISUAL_SCORE_THRESHOLD;

  return {
    applicable: true,
    accepted,
    score: score.score,
    mismatchRatio: score.mismatchRatio,
    mismatchPixels: score.mismatchPixels,
    totalPixels: score.totalPixels,
    viewport,
    summary: accepted
      ? `Visual score ${(score.score * 100).toFixed(1)}%, accepted.`
      : `Visual score ${(score.score * 100).toFixed(1)}%, below ${(DEFAULT_VISUAL_SCORE_THRESHOLD * 100).toFixed(0)}% threshold.`,
  };
}
