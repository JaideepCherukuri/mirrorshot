import test from "node:test";
import assert from "node:assert/strict";

test("create prompts include batched background-removal guidance across all create modes", async () => {
  const { buildPromptMessages } = await import("../dist/prompts.js");

  for (const inputMode of ["text", "image", "video"]) {
    const prompt =
      inputMode === "text"
        ? { text: "Create a product landing page.", images: [], videos: [] }
        : inputMode === "image"
          ? {
              text: "Use floating sneaker cutouts.",
              images: ["data:image/png;base64,abc"],
              videos: [],
            }
          : {
              text: "Use floating sneaker cutouts.",
              images: [],
              videos: ["data:video/mp4;base64,abc"],
            };

    const messages = buildPromptMessages(
      inputMode,
      "create",
      "react_tailwind",
      prompt,
      true,
    );

    assert.equal(messages.length, 1);
    const content = messages[0].content;
    const text = Array.isArray(content)
      ? content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n")
      : content;

    assert.match(
      text,
      /remove_background once in batch|call remove_background on all relevant image URLs in one batched request/i,
      `expected ${inputMode} create prompt to preserve remove_background batching guidance`,
    );
    assert.match(
      text,
      /pure solid white #FFFFFF background/i,
      `expected ${inputMode} create prompt to require white-background source assets for matting`,
    );
    assert.match(
      text,
      /reuse returned asset URLs across later edits|reuse the returned transparent PNG URLs across later edits/i,
      `expected ${inputMode} create prompt to preserve transparent asset reuse guidance`,
    );

    if (inputMode === "image" || inputMode === "video") {
      assert.match(
        text,
        /score-critical central assets|do not defer genuinely critical asset work/i,
        `expected ${inputMode} create prompt to allow immediate critical asset generation in the first loop`,
      );
      assert.match(
        text,
        /single batched generate_images call/i,
        `expected ${inputMode} create prompt to preserve batched asset guidance`,
      );
      assert.match(
        text,
        /full visible viewport|underlying screen content behind sheets, modals, overlays/i,
        `expected ${inputMode} create prompt to require cloning the whole visible viewport`,
      );
      assert.match(
        text,
        /Do not fill visible regions with generic placeholder panels|Do not use generic placeholder blocks/i,
        `expected ${inputMode} create prompt to discourage visible placeholder UI`,
      );
      assert.match(
        text,
        /Do not invent unrelated brands, logos, stock photos, emoji icons, sports graphics/i,
        `expected ${inputMode} create prompt to discourage hallucinated visible content`,
      );
    }
  }
});

test("update prompts include current file state even without prior history", async () => {
  const { buildPromptMessages } = await import("../dist/prompts.js");

  const messages = buildPromptMessages(
    "image",
    "update",
    "react_tailwind",
    {
      text: "Tighten spacing and improve screenshot fidelity.",
      images: ["data:image/png;base64,abc"],
      videos: [],
    },
    true,
    [],
    {
      path: "index.html",
      content: "<!doctype html><html><body><img src=\"https://example.com/a.png\"></body></html>",
    },
  );

  assert.equal(messages.length, 1);
  const content = messages[0].content;
  assert.ok(Array.isArray(content));
  const text = content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");

  assert.match(text, /Current file state:/);
  assert.match(text, /reuse the returned transparent PNG URLs across later edits/i);
  assert.match(text, /Refine the current file instead of restarting from scratch/i);
});

test("update prompts summarize large inline data urls", async () => {
  const { buildPromptMessages } = await import("../dist/prompts.js");

  const messages = buildPromptMessages(
    "image",
    "update",
    "react_tailwind",
    {
      text: "Refine the profile card.",
      images: ["data:image/png;base64,abc"],
      videos: [],
    },
    true,
    [],
    {
      path: "index.html",
      content: `<!doctype html><html><body><img src="data:image/png;base64,${"a".repeat(500)}"></body></html>`,
    },
  );

  const content = messages[0].content;
  assert.ok(Array.isArray(content));
  const text = content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");

  assert.doesNotMatch(text, /a{300}/);
  assert.match(text, /\[generated-data-url \d+ chars\]/);
  assert.match(text, /rewrite the full file with create_file/i);
});
