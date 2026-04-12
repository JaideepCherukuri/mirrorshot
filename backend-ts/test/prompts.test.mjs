import test from "node:test";
import assert from "node:assert/strict";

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
