import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { evaluateVisualFidelity } from "../dist/evaluator.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "../..");
const fixturesRoot = path.join(repoRoot, "frontend/src/tests/fixtures");

const DEFAULT_WS_URL =
  process.env.TARGET_WS_URL ||
  "wss://mirrorshot-backend-thohgh4kka-uc.a.run.app/generate-code";
const TIMEOUT_MS = Number.parseInt(process.env.REGRESSION_TIMEOUT_MS || "0", 10);

function now() {
  return Date.now();
}

async function fileToDataUrl(filePath) {
  const buffer = await fs.readFile(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mimeType =
    ext === ".png"
      ? "image/png"
      : ext === ".jpg" || ext === ".jpeg"
        ? "image/jpeg"
        : "application/octet-stream";
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}

function createTaskId(name) {
  return `reg-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function runScenario(scenario) {
  const taskId = createTaskId(scenario.name);
  const startedAt = now();
  const variantSummaries = new Map();
  let firstPreviewAt = null;
  let finished = false;
  let expectedVariantCount = null;

  const summary = {
    name: scenario.name,
    taskId,
    wsUrl: DEFAULT_WS_URL,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: null,
    firstPreviewMs: null,
    variantCount: null,
    variantModels: [],
    success: false,
    variants: [],
    timedOut: false,
  };

  const deadline = TIMEOUT_MS > 0 ? startedAt + TIMEOUT_MS : null;

  const finishIfDone = () => {
    const expectedCount = expectedVariantCount ?? summary.variantCount ?? 0;
    const doneCount = Array.from(variantSummaries.values()).filter(
      (variant) => variant.status === "complete" || variant.status === "error",
    ).length;
    if (expectedCount > 0 && doneCount >= expectedCount) {
      finished = true;
      return true;
    }
    return false;
  };

  const applyMessage = (message) => {
    const variantIndex = Number(message.variantIndex ?? 0);
    const variant =
      variantSummaries.get(variantIndex) ||
      {
        variantIndex,
        model: null,
        status: "running",
        codeLength: 0,
        previewCount: 0,
        lastStatus: null,
        error: null,
        code: "",
        visualScore: null,
        visualAccepted: null,
        completedMs: null,
      };

    if (message.type === "variantCount") {
      expectedVariantCount = Number.parseInt(message.value || "0", 10);
      summary.variantCount = expectedVariantCount;
    } else if (message.type === "variantModels") {
      summary.variantModels = message.data?.models || [];
    } else if (message.type === "status") {
      variant.lastStatus = message.value || null;
    } else if (message.type === "setCode") {
      variant.code = message.value || "";
      variant.codeLength = variant.code.length;
      variant.previewCount += 1;
      if (firstPreviewAt === null && variant.code.trim().length > 0) {
        firstPreviewAt = now();
        summary.firstPreviewMs = firstPreviewAt - startedAt;
      }
    } else if (message.type === "variantComplete") {
      variant.status = "complete";
      variant.completedMs = now() - startedAt;
    } else if (message.type === "variantError") {
      variant.status = "error";
      variant.error = message.value || "Unknown error";
      variant.completedMs = now() - startedAt;
    }

    if (summary.variantModels[variantIndex]) {
      variant.model = summary.variantModels[variantIndex];
    }

    variantSummaries.set(variantIndex, variant);
    finishIfDone();
  };

  let nextAction = "start";
  while (!finished) {
    if (deadline && now() >= deadline) {
      summary.timedOut = true;
      throw new Error(`Scenario timed out after ${TIMEOUT_MS}ms`);
    }

    const remainingTimeout =
      deadline === null ? 0 : Math.max(1, deadline - now());

    const closedNormally = await new Promise((resolve, reject) => {
      const ws = new WebSocket(DEFAULT_WS_URL);
      const timeout =
        remainingTimeout > 0
          ? setTimeout(() => {
              summary.timedOut = true;
              try {
                ws.terminate();
              } catch {}
              reject(new Error(`Scenario timed out after ${TIMEOUT_MS}ms`));
            }, remainingTimeout)
          : null;

      const clearScenarioTimeout = () => {
        if (timeout) {
          clearTimeout(timeout);
        }
      };

      ws.on("open", () => {
        ws.send(
          JSON.stringify(
            nextAction === "start"
              ? {
                  action: "start",
                  taskId,
                  request: scenario.request,
                }
              : {
                  action: "resume",
                  taskId,
                },
          ),
        );
      });

      ws.on("message", (raw) => {
        applyMessage(JSON.parse(String(raw)));
        if (finished) {
          clearScenarioTimeout();
          try {
            ws.close(1000);
          } catch {}
        }
      });

      ws.on("error", (error) => {
        clearScenarioTimeout();
        reject(error);
      });

      ws.on("close", (code) => {
        clearScenarioTimeout();
        resolve(code === 1000 || finished);
      });
    });

    if (finished) {
      break;
    }

    nextAction = "resume";
    if (closedNormally) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    } else {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  summary.durationMs = now() - startedAt;
  summary.variants = Array.from(variantSummaries.values()).sort(
    (left, right) => left.variantIndex - right.variantIndex,
  );

  if (scenario.evaluateVisual) {
    for (const variant of summary.variants) {
      if (!variant.code) {
        continue;
      }
      try {
        const evaluation = await evaluateVisualFidelity(
          scenario.request,
          variant.code,
          { profile: "full", threshold: 0.88 },
        );
        variant.visualScore = evaluation?.score ?? null;
        variant.visualAccepted = evaluation?.accepted ?? null;
      } catch (error) {
        variant.visualScore = null;
        variant.visualAccepted = null;
        variant.visualError = String(error);
      }
    }
  }

  summary.success = summary.variants.some(
    (variant) => variant.status === "complete" && variant.codeLength > 200,
  );
  return summary;
}

async function buildScenarios() {
  const simpleButtonImage = await fileToDataUrl(
    path.join(fixturesRoot, "simple_button.png"),
  );
  const uiWithImage = await fileToDataUrl(
    path.join(fixturesRoot, "simple_ui_with_image.png"),
  );

  return [
    {
      name: "image-simple-button",
      evaluateVisual: true,
      request: {
        generationType: "create",
        inputMode: "image",
        generatedCodeConfig: "react_tailwind",
        isImageGenerationEnabled: true,
        prompt: {
          text: "",
          images: [simpleButtonImage],
          videos: [],
        },
      },
    },
    {
      name: "image-ui-with-image",
      evaluateVisual: true,
      request: {
        generationType: "create",
        inputMode: "image",
        generatedCodeConfig: "react_tailwind",
        isImageGenerationEnabled: true,
        prompt: {
          text: "",
          images: [uiWithImage],
          videos: [],
        },
      },
    },
    {
      name: "text-spotify-home",
      evaluateVisual: false,
      request: {
        generationType: "create",
        inputMode: "text",
        generatedCodeConfig: "react_tailwind",
        isImageGenerationEnabled: true,
        prompt: {
          text: "Create a single page Spotify home screen clone with hero, sidebar, playlists, and a sticky bottom player.",
          images: [],
          videos: [],
        },
      },
    },
  ];
}

async function main() {
  const scenarios = await buildScenarios();
  const results = [];

  for (const scenario of scenarios) {
    console.error(`Running ${scenario.name} against ${DEFAULT_WS_URL}`);
    try {
      const result = await runScenario(scenario);
      results.push(result);
      console.error(
        `${scenario.name}: success=${result.success} firstPreviewMs=${result.firstPreviewMs} durationMs=${result.durationMs}`,
      );
    } catch (error) {
      results.push({
        name: scenario.name,
        wsUrl: DEFAULT_WS_URL,
        success: false,
        fatalError: String(error),
      });
      console.error(`${scenario.name}: fatal error ${String(error)}`);
    }
  }

  const aggregate = {
    ranAt: new Date().toISOString(),
    wsUrl: DEFAULT_WS_URL,
    timeoutMs: TIMEOUT_MS,
    successCount: results.filter((result) => result.success).length,
    scenarioCount: results.length,
    avgFirstPreviewMs:
      results
        .filter((result) => typeof result.firstPreviewMs === "number")
        .reduce((sum, result) => sum + result.firstPreviewMs, 0) /
        Math.max(
          1,
          results.filter((result) => typeof result.firstPreviewMs === "number")
            .length,
        ),
    avgDurationMs:
      results
        .filter((result) => typeof result.durationMs === "number")
        .reduce((sum, result) => sum + result.durationMs, 0) /
        Math.max(
          1,
          results.filter((result) => typeof result.durationMs === "number")
            .length,
        ),
    results,
  };

  console.log(JSON.stringify(aggregate, null, 2));
}

await main();
