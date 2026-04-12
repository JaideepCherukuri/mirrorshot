import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";

test("background removal and image generation use the same Gemini image model", async () => {
  const { BACKGROUND_REMOVAL_MODEL } = await import(
    "../dist/background-removal.js"
  );
  const { GEMINI_IMAGE_MODEL } = await import("../dist/image-models.js");

  assert.equal(BACKGROUND_REMOVAL_MODEL, GEMINI_IMAGE_MODEL);
  assert.equal(GEMINI_IMAGE_MODEL, "gemini-3.1-flash-image-preview");
});

test("recoverTransparentPngFromWhiteBlack reconstructs alpha from white/black composites", async () => {
  const { recoverTransparentPngFromWhiteBlack } = await import(
    "../dist/background-removal.js"
  );

  const rgba = Buffer.from([
    255, 0, 0, 255,
    0, 0, 255, 128,
    0, 255, 0, 10,
  ]);

  const base = sharp(rgba, {
    raw: {
      width: 3,
      height: 1,
      channels: 4,
    },
  });

  const white = await base.clone().flatten({ background: "#ffffff" }).png().toBuffer();
  const black = await base.clone().flatten({ background: "#000000" }).png().toBuffer();
  const recovered = await recoverTransparentPngFromWhiteBlack(white, black, 3, 1);
  const { data } = await sharp(recovered).raw().toBuffer({ resolveWithObject: true });

  assert.ok(data[0] >= 250 && data[1] <= 5 && data[2] <= 5);
  assert.ok(data[3] >= 250);

  assert.ok(data[4] <= 10 && data[5] <= 10 && data[6] >= 245);
  assert.ok(Math.abs(data[7] - 128) <= 12);

  assert.equal(data[8], 0);
  assert.equal(data[9], 0);
  assert.equal(data[10], 0);
  assert.equal(data[11], 0);
});

test("measureBorderBackgroundMatch detects solid borders", async () => {
  const { measureBorderBackgroundMatch } = await import(
    "../dist/background-removal.js"
  );

  const white = await sharp({
    create: {
      width: 32,
      height: 32,
      channels: 3,
      background: { r: 255, g: 255, b: 255 },
    },
  })
    .png()
    .toBuffer();

  const noisy = await sharp({
    create: {
      width: 32,
      height: 32,
      channels: 3,
      background: { r: 210, g: 210, b: 210 },
    },
  })
    .png()
    .toBuffer();

  const pureScore = await measureBorderBackgroundMatch(white, {
    r: 255,
    g: 255,
    b: 255,
  });
  const noisyScore = await measureBorderBackgroundMatch(noisy, {
    r: 255,
    g: 255,
    b: 255,
  });

  assert.equal(pureScore.ratio, 1);
  assert.ok(noisyScore.ratio < 0.2);
});
