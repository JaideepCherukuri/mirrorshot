import test from "node:test";
import assert from "node:assert/strict";

test("sanitizeForPersistence removes undefined values recursively", async () => {
  const { sanitizeForPersistence } = await import("../dist/persistence.js");

  const sanitized = sanitizeForPersistence({
    request: {
      history: [
        {
          role: "user",
          text: "clone this",
          images: ["https://storage.googleapis.com/a.png"],
          videos: [],
          ignored: undefined,
        },
        undefined,
      ],
      optionCodes: [undefined, "<html></html>"],
    },
    messages: [
      {
        type: "toolResult",
        data: {
          output: {
            images: [{ url: undefined, prompt: "hero" }],
          },
        },
      },
    ],
    closeReason: undefined,
  });

  assert.deepEqual(sanitized, {
    request: {
      history: [
        {
          role: "user",
          text: "clone this",
          images: ["https://storage.googleapis.com/a.png"],
          videos: [],
        },
      ],
      optionCodes: ["<html></html>"],
    },
    messages: [
      {
        type: "toolResult",
        data: {
          output: {
            images: [{ prompt: "hero" }],
          },
        },
      },
    ],
  });
});
