import test from "node:test";
import assert from "node:assert/strict";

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
