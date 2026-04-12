import test from "node:test";
import assert from "node:assert/strict";
import { PNG } from "pngjs";

function createSolidPngBuffer(width, height, rgba) {
  const png = new PNG({ width, height });

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (width * y + x) << 2;
      png.data[idx] = rgba[0];
      png.data[idx + 1] = rgba[1];
      png.data[idx + 2] = rgba[2];
      png.data[idx + 3] = rgba[3];
    }
  }

  return PNG.sync.write(png);
}

test("visual scorer returns perfect score for identical images", async () => {
  const { scorePngBuffers } = await import("../dist/evaluator.js");
  const original = createSolidPngBuffer(8, 8, [255, 255, 255, 255]);

  const result = scorePngBuffers(original, original);

  assert.equal(result.score, 1);
  assert.equal(result.mismatchPixels, 0);
  assert.equal(result.totalPixels, 64);
});

test("visual scorer penalizes materially different images", async () => {
  const { scorePngBuffers, buildVisualCorrectionPrompt } = await import(
    "../dist/evaluator.js"
  );
  const white = createSolidPngBuffer(8, 8, [255, 255, 255, 255]);
  const black = createSolidPngBuffer(8, 8, [0, 0, 0, 255]);

  const result = scorePngBuffers(white, black);

  assert.ok(result.score < 0.1, "completely different images should score poorly");
  assert.ok(result.mismatchRatio > 0.9);

  const prompt = buildVisualCorrectionPrompt({
    applicable: true,
    accepted: false,
    score: result.score,
    mismatchRatio: result.mismatchRatio,
    mismatchPixels: result.mismatchPixels,
    totalPixels: result.totalPixels,
    viewport: result.viewport,
    summary: "too different",
    critique: ["hero image is too large and shifted right"],
    phaseRecommendation: "layout",
  });
  assert.match(prompt, /visual fidelity score/i);
  assert.match(prompt, /layout geometry/i);
  assert.match(prompt, /hero image is too large and shifted right/i);
  assert.match(prompt, /layout repair/i);
});

test("fast profile requires a stricter visual score than full profile", async () => {
  const { getVisualScoreThreshold } = await import("../dist/evaluator.js");

  assert.ok(getVisualScoreThreshold("fast") > getVisualScoreThreshold("full"));
});
