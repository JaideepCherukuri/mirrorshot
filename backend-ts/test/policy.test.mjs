import test from "node:test";
import assert from "node:assert/strict";

test("simple screenshot create uses image generation from the first pass and deeper refinement", async () => {
  const { deriveGenerationStrategy } = await import("../dist/policy.js");

  const strategy = deriveGenerationStrategy({
    generationType: "create",
    inputMode: "image",
    generatedCodeConfig: "html_tailwind",
    isImageGenerationEnabled: true,
    prompt: { text: "", images: ["data:image/png;base64,abc"], videos: [] },
  });

  assert.equal(strategy.kind, "simple-clone");
  assert.equal(strategy.variantPlans.length, 2);
  assert.equal(strategy.variantPlans[0].attempts.length, 2);
  assert.equal(strategy.variantPlans[1].attempts.length, 2);
  assert.match(strategy.variantPlans[0].attempts[0].modelId, /pro/);
  assert.match(strategy.variantPlans[1].attempts[0].modelId, /flash-lite/);
  assert.match(strategy.variantPlans[0].attempts[1].modelId, /pro/);
  assert.match(strategy.variantPlans[1].attempts[1].modelId, /pro/);
  assert.equal(strategy.variantPlans[0].attempts[0].thinkingBudget, 8192);
  assert.equal(strategy.variantPlans[1].attempts[0].thinkingBudget, 12288);
  assert.equal(strategy.variantPlans[0].attempts[0].imageGenerationEnabled, true);
  assert.equal(strategy.variantPlans[1].attempts[0].imageGenerationEnabled, true);
  assert.equal(strategy.variantPlans[0].attempts[1].imageGenerationEnabled, true);
  assert.equal(strategy.variantPlans[1].attempts[1].imageGenerationEnabled, true);
  assert.equal(strategy.variantPlans[0].attempts[0].maxRefinementPasses, 2);
  assert.equal(strategy.variantPlans[1].attempts[0].maxRefinementPasses, 2);
  assert.equal(strategy.variantPlans[0].attempts[1].maxRefinementPasses, 4);
  assert.equal(strategy.variantPlans[1].attempts[1].maxRefinementPasses, 4);
  assert.equal(strategy.variantPlans[0].attempts[1].thinkingBudget, 12288);
  assert.equal(strategy.variantPlans[1].attempts[1].thinkingBudget, 12288);
  assert.equal(strategy.visualEvaluationMode, "fast-precheck");
  assert.equal(strategy.minimumVisualScore, 0.9);
  assert.equal(strategy.fastRejectVisualScore, 0.72);
});

test("video clone uses two visible variants and higher effort", async () => {
  const { deriveGenerationStrategy } = await import("../dist/policy.js");

  const strategy = deriveGenerationStrategy({
    generationType: "create",
    inputMode: "video",
    generatedCodeConfig: "html_tailwind",
    isImageGenerationEnabled: true,
    prompt: { text: "", images: [], videos: ["data:video/mp4;base64,abc"] },
  });

  assert.equal(strategy.kind, "complex-clone");
  assert.equal(strategy.variantPlans.length, 2);
  assert.ok(strategy.minimumVisualScore >= 0.82);
  assert.ok(
    strategy.variantPlans[0].attempts[0].thinkingBudget >= 6144,
    "video tasks should keep high reasoning budget",
  );
});

test("update requests stay in complex mode", async () => {
  const { deriveGenerationStrategy } = await import("../dist/policy.js");

  const strategy = deriveGenerationStrategy({
    generationType: "update",
    inputMode: "image",
    generatedCodeConfig: "react_tailwind",
    isImageGenerationEnabled: true,
    prompt: {
      text: "make the nav sticky and tighten spacing",
      images: ["data:image/png;base64,abc"],
      videos: [],
      selectedElementHtml: "<nav></nav>",
    },
    fileState: {
      path: "index.html",
      content: "<html><body><nav>old</nav></body></html>",
    },
    history: [],
  });

  assert.equal(strategy.kind, "complex-clone");
  assert.equal(strategy.variantPlans.length, 2);
});

test("acceptability gate rejects tiny fragments and accepts full documents", async () => {
  const { isAcceptableGenerationResult } = await import("../dist/policy.js");

  assert.equal(isAcceptableGenerationResult("<div>tiny</div>"), false);
  assert.equal(
    isAcceptableGenerationResult(
      "<!doctype html><html><head><title>x</title></head><body><main>" +
        "x".repeat(450) +
        "</main></body></html>",
    ),
    true,
  );
});
