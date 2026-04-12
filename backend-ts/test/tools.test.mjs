import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";

test("generate_images runs unique prompts once, preserves duplicates, and reuses cache", async () => {
  const { createTools } = await import("../dist/tools.js");

  const progress = [];
  const seenPrompts = [];
  const imageCache = new Map();
  const tools = createTools(
    { path: "index.html", content: "" },
    true,
    "test-api-key",
    () => {},
    {
      imageCache,
      onToolProgress: (update) => progress.push(update),
      imageGenerator: async ({ prompt }) => {
        seenPrompts.push(prompt);
        return `data:image/png;base64,${Buffer.from(prompt).toString("base64")}`;
      },
      normalizeImageUrl: async ({ prompt, source }) =>
        `https://storage.googleapis.com/test-bucket/${Buffer.from(
          `${prompt}:${source.length}`,
        ).toString("hex")}.png`,
    },
  );

  const first = await tools.generate_images.execute(
    { prompts: ["hero image", "feature shot", "hero image"] },
    { toolCallId: "tool-1", messages: [] },
  );

  assert.deepEqual(seenPrompts, ["hero image", "feature shot"]);
  assert.equal(first.images.length, 3);
  assert.equal(first.stats.generated, 3);
  assert.equal(first.stats.cacheHits, 0);
  assert.equal(imageCache.size, 2);
  assert.match(first.images[0].url, /^https:\/\/storage\.googleapis\.com\//);

  const second = await tools.generate_images.execute(
    { prompts: ["feature shot"] },
    { toolCallId: "tool-2", messages: [] },
  );

  assert.deepEqual(seenPrompts, ["hero image", "feature shot"]);
  assert.equal(second.images.length, 1);
  assert.equal(second.images[0].cached, true);
  assert.equal(second.stats.cacheHits, 1);
  assert.ok(progress.some((entry) => entry.status === "cache-hit"));
  assert.ok(progress.some((entry) => entry.status === "generated"));
});

test("create_file streams draft previews from partial tool input", async () => {
  const { createTools } = await import("../dist/tools.js");

  const previews = [];
  const tools = createTools(
    { path: "index.html", content: "" },
    false,
    "",
    (code) => previews.push(code),
    {},
  );

  const html =
    '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><main><section><div class="hero">Streaming preview smoke test content with enough length to emit a draft.</div></section></main></body></html>';
  const payload = JSON.stringify({ path: "index.html", content: html });

  await tools.create_file.onInputStart({
    toolCallId: "preview-call",
    messages: [],
  });
  await tools.create_file.onInputDelta({
    toolCallId: "preview-call",
    inputTextDelta: payload.slice(0, 140),
    messages: [],
  });
  await tools.create_file.onInputDelta({
    toolCallId: "preview-call",
    inputTextDelta: payload.slice(140),
    messages: [],
  });

  assert.ok(previews.length >= 1);
  assert.ok(previews[0].startsWith("<!doctype html>"));
  assert.ok(previews[previews.length - 1].includes("Streaming preview smoke test"));
});

test("remove_background uses two-pass editing and caches results", async () => {
  const { createTools } = await import("../dist/tools.js");

  const sourceRgba = Buffer.from([
    255, 0, 0, 255,
    0, 0, 255, 128,
  ]);
  const sourcePng = await sharp(sourceRgba, {
    raw: { width: 2, height: 1, channels: 4 },
  })
    .png()
    .toBuffer();
  const sourceUrl = `data:image/png;base64,${sourcePng.toString("base64")}`;

  const whitePng = await sharp(sourceRgba, {
    raw: { width: 2, height: 1, channels: 4 },
  })
    .flatten({ background: "#ffffff" })
    .png()
    .toBuffer();
  const blackPng = await sharp(sourceRgba, {
    raw: { width: 2, height: 1, channels: 4 },
  })
    .flatten({ background: "#000000" })
    .png()
    .toBuffer();

  const editCalls = [];
  const progress = [];
  const tools = createTools(
    { path: "index.html", content: "" },
    true,
    "test-api-key",
    () => {},
    {
      onToolProgress: (update) => progress.push(update),
      removeBackgroundEditor: async ({ prompt, source }) => {
        editCalls.push({ prompt, source });
        if (prompt.includes("pure solid white")) {
          return `data:image/png;base64,${whitePng.toString("base64")}`;
        }
        if (prompt.includes("pure solid black")) {
          assert.match(source, /^data:image\/png;base64,/);
          return `data:image/png;base64,${blackPng.toString("base64")}`;
        }
        return null;
      },
      normalizeImageUrl: async ({ source }) =>
        `https://storage.googleapis.com/test-bucket/${source.length}.png`,
    },
  );

  const first = await tools.remove_background.execute(
    { image_urls: [sourceUrl] },
    { toolCallId: "rb-1", messages: [] },
  );

  assert.equal(first.images.length, 1);
  assert.match(first.images[0].result_url, /^https:\/\/storage\.googleapis\.com\//);
  assert.equal(first.images[0].cached, false);
  assert.equal(editCalls.length, 2);

  const second = await tools.remove_background.execute(
    { image_urls: [sourceUrl] },
    { toolCallId: "rb-2", messages: [] },
  );

  assert.equal(second.images[0].cached, true);
  assert.equal(editCalls.length, 2);
  assert.ok(progress.some((entry) => entry.status === "cache-hit"));
});
