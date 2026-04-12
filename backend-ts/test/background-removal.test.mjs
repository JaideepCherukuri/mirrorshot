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
  ]);

  const base = sharp(rgba, {
    raw: {
      width: 2,
      height: 1,
      channels: 4,
    },
  });

  const white = await base.clone().flatten({ background: "#ffffff" }).png().toBuffer();
  const black = await base.clone().flatten({ background: "#000000" }).png().toBuffer();
  const recovered = await recoverTransparentPngFromWhiteBlack(white, black, 2, 1);
  const { data } = await sharp(recovered).raw().toBuffer({ resolveWithObject: true });

  assert.ok(data[0] >= 250 && data[1] <= 5 && data[2] <= 5);
  assert.ok(data[3] >= 250);

  assert.ok(data[4] <= 10 && data[5] <= 10 && data[6] >= 245);
  assert.ok(Math.abs(data[7] - 128) <= 12);
});
