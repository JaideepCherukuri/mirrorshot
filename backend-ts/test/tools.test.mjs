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
