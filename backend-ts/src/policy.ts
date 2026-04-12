import type { GenerationRequest, ModelVariant } from "./types.js";
import { MODEL_CATALOG } from "./types.js";

const FLASH = MODEL_CATALOG.find((model) =>
  model.modelId.includes("flash-lite"),
)!;
const PRO = MODEL_CATALOG.find((model) => model.modelId.includes("pro"))!;

export interface VariantAttemptPlan extends ModelVariant {
  maxToolTurns: number;
  maxStepCount: number;
  maxOutputTokens: number;
  imageGenerationEnabled: boolean;
  maxRefinementPasses: number;
}

export interface VariantExecutionPlan {
  displayName: string;
  attempts: VariantAttemptPlan[];
}

export interface GenerationStrategy {
  kind: "simple-clone" | "guided-clone" | "complex-clone";
  variantPlans: VariantExecutionPlan[];
  visualEvaluationMode: "fast-precheck" | "always";
  minimumVisualScore: number;
  fastRejectVisualScore?: number;
}

function cloneModel(
  base: ModelVariant,
  overrides: Partial<VariantAttemptPlan>,
): VariantAttemptPlan {
  return {
    ...base,
    maxToolTurns: 8,
    maxStepCount: 4,
    maxOutputTokens: 32768,
    imageGenerationEnabled: true,
    maxRefinementPasses: 1,
    ...overrides,
  };
}

function hasLongPrompt(request: GenerationRequest) {
  return (request.prompt.text || "").trim().length > 120;
}

function hasMultipleImages(request: GenerationRequest) {
  return (request.prompt.images || []).length > 1;
}

function hasHistory(request: GenerationRequest) {
  return Boolean(request.history?.length || request.fileState?.content);
}

function isSelectedElementUpdate(request: GenerationRequest) {
  return Boolean(request.prompt.selectedElementHtml);
}

function isSimpleClone(request: GenerationRequest) {
  return (
    request.generationType === "create" &&
    request.inputMode === "image" &&
    !hasLongPrompt(request) &&
    !hasMultipleImages(request)
  );
}

function isGuidedClone(request: GenerationRequest) {
  if (request.inputMode === "video") return false;
  if (request.generationType === "update") return false;
  return hasLongPrompt(request) || hasMultipleImages(request);
}

export function deriveGenerationStrategy(
  request: GenerationRequest,
): GenerationStrategy {
  if (isSimpleClone(request)) {
    return {
      kind: "simple-clone",
      variantPlans: [
        {
          displayName: `${PRO.displayName} Low Thinking`,
          attempts: [
            cloneModel(PRO, {
              displayName: `${PRO.displayName} Low Thinking`,
              thinkingBudget: 8192,
              maxToolTurns: 10,
              maxStepCount: 5,
              maxOutputTokens: 49152,
              imageGenerationEnabled: true,
              maxRefinementPasses: 2,
            }),
            cloneModel(PRO, {
              displayName: `${PRO.displayName} Recovery`,
              thinkingBudget: 12288,
              maxToolTurns: 12,
              maxStepCount: 5,
              maxOutputTokens: 65536,
              imageGenerationEnabled: true,
              maxRefinementPasses: 4,
            }),
          ],
        },
        {
          displayName: `${FLASH.displayName} High Thinking`,
          attempts: [
            cloneModel(FLASH, {
              displayName: `${FLASH.displayName} High Thinking`,
              thinkingBudget: 12288,
              maxToolTurns: 10,
              maxStepCount: 5,
              maxOutputTokens: 49152,
              imageGenerationEnabled: true,
              maxRefinementPasses: 2,
            }),
            cloneModel(PRO, {
              displayName: `${PRO.displayName} Recovery`,
              thinkingBudget: 12288,
              maxToolTurns: 12,
              maxStepCount: 5,
              maxOutputTokens: 65536,
              imageGenerationEnabled: true,
              maxRefinementPasses: 4,
            }),
          ],
        },
      ],
      visualEvaluationMode: "fast-precheck",
      minimumVisualScore: 0.9,
      fastRejectVisualScore: 0.72,
    };
  }

  if (isGuidedClone(request)) {
    return {
      kind: "guided-clone",
      variantPlans: [
        {
          displayName: PRO.displayName,
          attempts: [
            cloneModel(PRO, {
              thinkingBudget: 4096,
              maxToolTurns: 8,
              maxStepCount: 4,
              maxRefinementPasses: 2,
            }),
          ],
        },
        {
          displayName: FLASH.displayName,
          attempts: [
            cloneModel(FLASH, {
              thinkingBudget: 2048,
              maxToolTurns: 6,
              maxStepCount: 3,
              maxRefinementPasses: 2,
            }),
            cloneModel(PRO, {
              thinkingBudget: 4096,
              maxToolTurns: 8,
              maxStepCount: 4,
              maxRefinementPasses: 2,
            }),
          ],
        },
      ],
      visualEvaluationMode: "always",
      minimumVisualScore: 0.8,
    };
  }

  const needsHighEffort =
    request.inputMode === "video" ||
    hasHistory(request) ||
    isSelectedElementUpdate(request) ||
    request.generationType === "update";

  if (needsHighEffort) {
    return {
      kind: "complex-clone",
      variantPlans: [
        {
          displayName: PRO.displayName,
          attempts: [
            cloneModel(PRO, {
              thinkingBudget: request.inputMode === "video" ? 8192 : 6144,
              maxToolTurns: request.inputMode === "video" ? 14 : 10,
              maxStepCount: 5,
              maxOutputTokens: 49152,
              maxRefinementPasses: request.inputMode === "video" ? 5 : 4,
            }),
          ],
        },
        {
          displayName: FLASH.displayName,
          attempts: [
            cloneModel(FLASH, {
              thinkingBudget: 3072,
              maxToolTurns: 8,
              maxStepCount: 4,
              maxRefinementPasses: 3,
            }),
            cloneModel(PRO, {
              thinkingBudget: 6144,
              maxToolTurns: 10,
              maxStepCount: 5,
              maxOutputTokens: 49152,
              maxRefinementPasses: 4,
            }),
          ],
        },
      ],
      visualEvaluationMode: "always",
      minimumVisualScore: 0.82,
    };
  }

  return {
    kind: "guided-clone",
    variantPlans: [
      {
        displayName: FLASH.displayName,
        attempts: [
            cloneModel(FLASH, {
              thinkingBudget: 2048,
              maxToolTurns: 6,
              maxStepCount: 3,
              maxRefinementPasses: 2,
            }),
            cloneModel(PRO, {
              thinkingBudget: 4096,
              maxToolTurns: 8,
              maxStepCount: 4,
              maxRefinementPasses: 2,
            }),
          ],
        },
    ],
    visualEvaluationMode: "always",
    minimumVisualScore: 0.8,
  };
}

export function isAcceptableGenerationResult(code: string) {
  const trimmed = code.trim();
  if (trimmed.length < 400) return false;
  const hasHtmlScaffold =
    /<html[\s>]/i.test(trimmed) ||
    /<!doctype html>/i.test(trimmed) ||
    /<body[\s>]/i.test(trimmed);
  const hasRenderableRoot =
    /<main[\s>]/i.test(trimmed) ||
    /<div[\s>]/i.test(trimmed) ||
    /ReactDOM\.render|createRoot\(/.test(trimmed);
  return hasHtmlScaffold || hasRenderableRoot;
}
