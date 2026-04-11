import test from "node:test";
import assert from "node:assert/strict";

test("extractGeneratedHtml unwraps file tags and markdown fences", async () => {
  const { extractGeneratedHtml } = await import("../dist/agent.js");

  const html = extractGeneratedHtml(`
Here is the page:

\`\`\`html
<file path="index.html">
<!doctype html>
<html lang="en">
  <body>
    <main>Spotify clone</main>
  </body>
</html>
</file>
\`\`\`
  `);

  assert.match(html, /<!doctype html>/i);
  assert.match(html, /<html lang="en">/i);
  assert.match(html, /Spotify clone/);
  assert.doesNotMatch(html, /<file path=/i);
  assert.doesNotMatch(html, /```/);
});

test("extractGeneratedHtml returns bare html when the assistant omits tool calls", async () => {
  const { extractGeneratedHtml } = await import("../dist/agent.js");

  const html = extractGeneratedHtml(`
Sure — here is the implementation.
<!doctype html><html><body><main><section>Landing page</section></main></body></html>
  `);

  assert.equal(
    html,
    "<!doctype html><html><body><main><section>Landing page</section></main></body></html>",
  );
});
