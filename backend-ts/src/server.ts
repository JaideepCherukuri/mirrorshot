import { randomUUID } from "crypto";
import { createServer, IncomingMessage, ServerResponse } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { runAgent } from "./agent.js";
import {
  buildVisualCorrectionPrompt,
  evaluateVisualFidelity,
} from "./evaluator.js";
import { buildScreenshotGroundingInstruction } from "./visual-analysis.js";
import {
  deriveGenerationStrategy,
  isAcceptableGenerationResult,
  type GenerationStrategy,
} from "./policy.js";
import {
  normalizeGenerationRequestAssets,
  normalizeProjectStateAssets,
} from "./asset-store.js";
import type {
  ClientWsRequest,
  GenerationRequest,
  WsMessage,
} from "./types.js";
import {
  loginOrRegister,
  verifyToken,
  saveProject,
  listProjects,
  loadProject,
  deleteProject,
  saveTaskSnapshot,
  loadTaskSnapshot,
  listTaskSnapshots,
  type PersistedTaskSnapshot,
} from "./auth.js";

const PORT = parseInt(process.env.PORT || "7001", 10);
const DEFAULT_NUM_VARIANTS = 2;
const APP_ERROR_WEB_SOCKET_CODE = 4332;
const USER_CLOSE_WEB_SOCKET_CODE = 4333;
const TASK_HEARTBEAT_MS = 15_000;
const TASK_HEARTBEAT_IDLE_MS = 45_000;
const TASK_RETENTION_MS = 24 * 60 * 60 * 1000;
const REMOTE_TASK_POLL_MS = 2000;

type TaskStatus = "pending" | "running" | "completed" | "error" | "cancelled";

interface GenerationTask {
  id: string;
  userId: string | null;
  request: GenerationRequest;
  status: TaskStatus;
  messages: WsMessage[];
  subscribers: Set<WebSocket>;
  startedAt: number;
  updatedAt: number;
  abortController: AbortController;
  closeCode: number;
  closeReason: string;
  cleanupTimer: NodeJS.Timeout | null;
  heartbeatTimer: NodeJS.Timeout | null;
  messageSequence: number;
  lastProgressAt: number;
  lastHeartbeatAt: number;
  persistTimer: NodeJS.Timeout | null;
}

const activeTasks = new Map<string, GenerationTask>();
const socketTaskIds = new WeakMap<WebSocket, string>();

function sendWsMessage(ws: WebSocket, msg: WsMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function compactPersistedMessages(messages: WsMessage[]) {
  const latestSetCodeByVariant = new Map<number, WsMessage>();
  const retained: WsMessage[] = [];

  for (const message of messages) {
    if (message.type === "setCode") {
      latestSetCodeByVariant.set(message.variantIndex, message);
      continue;
    }
    retained.push(message);
  }

  const compacted = [
    ...retained.slice(-300),
    ...Array.from(latestSetCodeByVariant.values()),
  ];
  return compacted;
}

function toTaskSnapshot(task: GenerationTask): PersistedTaskSnapshot {
  return {
    taskId: task.id,
    userId: task.userId,
    status: task.status,
    request: task.request,
    messages: compactPersistedMessages(task.messages),
    startedAt: task.startedAt,
    updatedAt: task.updatedAt,
    closeCode: task.closeCode,
    closeReason: task.closeReason,
    expiresAt: new Date(Date.now() + TASK_RETENTION_MS).toISOString(),
  };
}

async function persistTask(task: GenerationTask) {
  try {
    await saveTaskSnapshot(toTaskSnapshot(task));
  } catch (error: any) {
    console.error(
      `[TASK] persist failure taskId=${task.id} error=${(error?.message || String(error)).substring(0, 300)}`,
    );
  }
}

function scheduleTaskPersist(task: GenerationTask) {
  if (task.persistTimer) {
    return;
  }

  task.persistTimer = setTimeout(() => {
    task.persistTimer = null;
    void persistTask(task);
  }, 500);

  task.persistTimer.unref?.();
}

function isHeartbeatMessage(msg: WsMessage) {
  return (
    msg.type === "status" &&
    msg.value === "Task is still running in the background."
  );
}

function broadcastTaskMessage(task: GenerationTask, msg: WsMessage) {
  if (task.status === "cancelled") {
    return;
  }

  const normalizedMsg: WsMessage = {
    ...msg,
    eventId: msg.eventId || `${task.id}-msg-${++task.messageSequence}`,
  };
  const now = Date.now();
  task.messages.push(normalizedMsg);
  task.updatedAt = now;

  if (isHeartbeatMessage(normalizedMsg)) {
    task.lastHeartbeatAt = now;
  } else {
    task.lastProgressAt = now;
  }

  for (const subscriber of task.subscribers) {
    sendWsMessage(subscriber, normalizedMsg);
  }

  scheduleTaskPersist(task);
}

function closeTaskSubscribers(task: GenerationTask, code: number, reason = "") {
  const subscribers = Array.from(task.subscribers);
  task.subscribers.clear();

  for (const subscriber of subscribers) {
    if (
      subscriber.readyState === WebSocket.OPEN ||
      subscriber.readyState === WebSocket.CONNECTING
    ) {
      try {
        subscriber.close(code, reason);
      } catch {}
    }
  }
}

function scheduleTaskCleanup(task: GenerationTask) {
  if (task.cleanupTimer) {
    clearTimeout(task.cleanupTimer);
  }
  if (task.persistTimer) {
    clearTimeout(task.persistTimer);
    task.persistTimer = null;
  }

  task.cleanupTimer = setTimeout(() => {
    activeTasks.delete(task.id);
  }, TASK_RETENTION_MS);

  task.cleanupTimer.unref?.();
}

function startTaskHeartbeat(task: GenerationTask) {
  if (task.heartbeatTimer) {
    clearInterval(task.heartbeatTimer);
  }

  task.heartbeatTimer = setInterval(() => {
    if (task.status !== "running") {
      return;
    }

    const now = Date.now();
    if (now - task.lastProgressAt < TASK_HEARTBEAT_IDLE_MS) {
      return;
    }

    if (now - task.lastHeartbeatAt < TASK_HEARTBEAT_IDLE_MS) {
      return;
    }

    const strategy = deriveGenerationStrategy(task.request);
    for (let variantIndex = 0; variantIndex < strategy.variantPlans.length; variantIndex++) {
      broadcastTaskMessage(task, {
        type: "status",
        value: "Task is still running in the background.",
        variantIndex,
      });
    }
  }, TASK_HEARTBEAT_MS);

  task.heartbeatTimer.unref?.();
}

function stopTaskHeartbeat(task: GenerationTask) {
  if (task.heartbeatTimer) {
    clearInterval(task.heartbeatTimer);
    task.heartbeatTimer = null;
  }
}

function finalizeTask(
  task: GenerationTask,
  status: Exclude<TaskStatus, "pending" | "running">,
  closeCode = 1000,
  closeReason = "",
) {
  if (task.status === "completed" || task.status === "error" || task.status === "cancelled") {
    return;
  }

  task.status = status;
  task.updatedAt = Date.now();
  task.closeCode = closeCode;
  task.closeReason = closeReason;

  stopTaskHeartbeat(task);
  closeTaskSubscribers(task, closeCode, closeReason);
  scheduleTaskCleanup(task);
  void persistTask(task);

  console.log(
    `[TASK] finalized taskId=${task.id} status=${status} closeCode=${closeCode}`,
  );
}

function attachSubscriber(task: GenerationTask, ws: WebSocket) {
  task.subscribers.add(ws);
  socketTaskIds.set(ws, task.id);

  for (const msg of task.messages) {
    sendWsMessage(ws, { ...msg, replay: true });
  }

  if (task.status === "completed" || task.status === "error" || task.status === "cancelled") {
    try {
      ws.close(task.closeCode, task.closeReason);
    } catch {}
  }
}

function attachPersistedTaskSubscriber(
  taskId: string,
  snapshot: PersistedTaskSnapshot,
  ws: WebSocket,
) {
  const seenEventIds = new Set<string>();
  const sendSnapshotMessages = (messages: WsMessage[]) => {
    for (const rawMessage of messages) {
      const message = rawMessage as WsMessage;
      const eventId = message.eventId || `${taskId}-persisted`;
      if (seenEventIds.has(eventId)) {
        continue;
      }
      seenEventIds.add(eventId);
      sendWsMessage(ws, { ...message, replay: true });
    }
  };

  sendSnapshotMessages((snapshot.messages || []) as WsMessage[]);

  const closeIfTerminal = (status: TaskStatus, closeCode: number, closeReason: string) => {
    if (status === "completed" || status === "error" || status === "cancelled") {
      try {
        ws.close(closeCode || 1000, closeReason || "");
      } catch {}
      return true;
    }
    return false;
  };

  if (closeIfTerminal(snapshot.status, snapshot.closeCode, snapshot.closeReason)) {
    return;
  }

  const interval = setInterval(async () => {
    if (ws.readyState !== WebSocket.OPEN) {
      clearInterval(interval);
      return;
    }

    const latest = await loadTaskSnapshot(taskId);
    if (!latest) {
      clearInterval(interval);
      try {
        ws.close(APP_ERROR_WEB_SOCKET_CODE, "Generation session expired");
      } catch {}
      return;
    }

    sendSnapshotMessages((latest.messages || []) as WsMessage[]);
    if (closeIfTerminal(latest.status, latest.closeCode, latest.closeReason)) {
      clearInterval(interval);
    }
  }, REMOTE_TASK_POLL_MS);

  interval.unref?.();

  ws.on("close", () => {
    clearInterval(interval);
  });
}

function appendAttemptGuidance(
  request: GenerationRequest,
  extraInstruction: string | null,
): GenerationRequest {
  if (!extraInstruction) {
    return request;
  }

  return {
    ...request,
    prompt: {
      ...request.prompt,
      text: request.prompt.text
        ? `${request.prompt.text}\n\n${extraInstruction}`
        : extraInstruction,
    },
  };
}

function buildRefinementRequest(
  request: GenerationRequest,
  currentCode: string,
  extraInstruction: string | null,
): GenerationRequest {
  const refinedRequest = appendAttemptGuidance(request, extraInstruction);
  const fileState = currentCode.trim()
    ? {
        path: request.fileState?.path || "index.html",
        content: currentCode,
      }
    : request.fileState;

  return {
    ...refinedRequest,
    generationType: "update",
    fileState,
  };
}

function applyAttemptControls(
  request: GenerationRequest,
  imageGenerationEnabled: boolean,
): GenerationRequest {
  return {
    ...request,
    isImageGenerationEnabled:
      request.isImageGenerationEnabled && imageGenerationEnabled,
  };
}

function shouldEnableAssetToolsForRequest(
  request: GenerationRequest,
  strategy: GenerationStrategy,
  currentCode: string,
  phaseRecommendation: "layout" | "assets" | "polish" | null = null,
) {
  if (!request.isImageGenerationEnabled) {
    return false;
  }

  if (phaseRecommendation === "layout") {
    return false;
  }

  const hasDraft =
    currentCode.trim().length > 0 ||
    Boolean(request.fileState?.content && request.fileState.content.trim().length > 0);
  const isVisualCreate =
    request.generationType === "create" &&
    (request.inputMode === "image" || request.inputMode === "video");

  if (isVisualCreate && !hasDraft) {
    return false;
  }

  if (strategy.kind === "simple-clone" && request.inputMode === "image" && !hasDraft) {
    return false;
  }

  return true;
}

function buildIncompleteOutputPrompt() {
  return [
    "The previous attempt was incomplete and could not be accepted.",
    "Return a complete, runnable page instead of a partial fragment.",
    "Finish the full visible viewport with all required structure, styles, and content.",
    "Lock the layout geometry first, then batch any truly required bespoke assets after the page is complete.",
  ].join(" ");
}

function buildStagnationPrompt(score: number) {
  return [
    `The last revision stalled around ${(score * 100).toFixed(1)}% visual fidelity.`,
    "Do not make another tiny edit.",
    "Make a material correction to layout, spacing, and typography.",
    "If the current generated image is inaccurate, regenerate it with a more specific prompt instead of reusing the same asset.",
    "If exact edit_file replacements are failing, rewrite the full file with create_file while preserving any correct asset URLs.",
  ].join(" ");
}

function buildNearThresholdPrompt(targetScore: number, currentScore: number) {
  return [
    `The current draft is already close at ${(currentScore * 100).toFixed(1)}% visual fidelity.`,
    `Preserve the working structure and cross the ${(targetScore * 100).toFixed(0)}% threshold with targeted corrections.`,
    "Do not rewrite stable sections.",
    "Tighten only the specific spacing, typography, sizing, and image placement mismatches that are still visible.",
    "Reuse any correct generated image URLs exactly as-is unless the image itself is the mismatch.",
  ].join(" ");
}

function buildBootstrapDraftPrompt(targetScore: number) {
  return [
    `Bootstrap draft goal: deliver one complete first viewport draft that is strong enough to plausibly clear ${(targetScore * 100).toFixed(0)}% visual fidelity without any later rescue.`,
    "This is a clone-first pass.",
    "Use create_file exactly once with a full page.",
    "If the screenshot grounding brief identifies critical first-draft assets, call generate_images exactly once with those prompts before create_file.",
    "If any of those generated assets need transparency, call remove_background exactly once in batch before create_file.",
    "Do not use edit_file in this bootstrap pass.",
    "Replicate readable copy exactly when visible.",
    "Make the first draft look like the same product, not a scaffold or wireframe.",
    "Match the dominant overlay, banner, card, sheet, and chip geometry together with the score-critical visible assets.",
  ].join(" ");
}

function shouldEnableBootstrapAssetTools(request: GenerationRequest) {
  if (!request.isImageGenerationEnabled) {
    return false;
  }

  return (
    request.generationType === "create" &&
    (request.inputMode === "image" || request.inputMode === "video")
  );
}

async function resolveOptionalInstruction(
  instructionPromise: Promise<string | null>,
  state: { value: string | null | undefined },
  timeoutMs = 0,
) {
  if (state.value !== undefined) {
    return state.value;
  }

  if (timeoutMs <= 0) {
    return null;
  }

  const timeoutPromise = new Promise<null>((resolve) => {
    setTimeout(() => resolve(null), timeoutMs);
  });

  const resolved = await Promise.race([instructionPromise, timeoutPromise]);
  return resolved ?? null;
}

interface DraftCandidate {
  code: string;
  score: number | null;
}

function getLatestVariantCode(task: GenerationTask, variantIndex: number) {
  for (let index = task.messages.length - 1; index >= 0; index--) {
    const message = task.messages[index];
    if (
      message.type === "setCode" &&
      message.variantIndex === variantIndex &&
      typeof message.value === "string"
    ) {
      return message.value;
    }
  }

  return "";
}

function chooseBetterDraft(
  current: DraftCandidate | null,
  next: DraftCandidate | null,
) {
  if (!next || next.code.trim().length < 200) {
    return current;
  }

  if (!current) {
    return next;
  }

  const currentScore = current.score ?? -1;
  const nextScore = next.score ?? -1;
  if (nextScore > currentScore + 0.015) {
    return next;
  }
  if (currentScore > nextScore + 0.015) {
    return current;
  }

  return next.code.length >= current.code.length ? next : current;
}

async function handleGeneration(
  task: GenerationTask,
  request: GenerationRequest,
  abortSignal: AbortSignal,
) {
  const screenshotGroundingState: { value: string | null | undefined } = {
    value: undefined,
  };
  const screenshotGroundingInstructionPromise = buildScreenshotGroundingInstruction(
    request,
  )
    .then((instruction) => {
      screenshotGroundingState.value = instruction;
      return instruction;
    })
    .catch((error) => {
      console.error(
        `[TASK] screenshot grounding failed taskId=${task.id} error=${String(error).substring(0, 300)}`,
      );
      screenshotGroundingState.value = null;
      return null;
    });
  const initialGroundingInstruction = await resolveOptionalInstruction(
    screenshotGroundingInstructionPromise,
    screenshotGroundingState,
    2500,
  );
  let enrichedRequest = appendAttemptGuidance(
    request,
    initialGroundingInstruction,
  );
  const strategy = deriveGenerationStrategy(request);
  const variants = strategy.variantPlans.slice(0, DEFAULT_NUM_VARIANTS);

  console.log(
    `[TASK] strategy taskId=${task.id} kind=${strategy.kind} variants=${variants.length}`,
  );

  broadcastTaskMessage(task, {
    type: "variantCount",
    value: String(variants.length),
    variantIndex: 0,
  });

  broadcastTaskMessage(task, {
    type: "variantModels",
    data: { models: variants.map((variant) => variant.displayName) },
    variantIndex: 0,
  });

  for (let i = 0; i < variants.length; i++) {
    broadcastTaskMessage(task, {
      type: "status",
      value: "Generating code...",
      variantIndex: i,
    });
  }

  const tasks = variants.map(async (variantPlan, index) => {
    let lastError: string | null = null;
    let feedbackInstruction: string | null = null;
    let bestDraft: DraftCandidate | null = null;
    let latestDraftCode = request.fileState?.content || "";
    let lastRejectedVisualScore: number | null = null;

    const rememberDraft = (code: string, score: number | null = null) => {
      if (code.trim()) {
        latestDraftCode = code;
      }
      bestDraft = chooseBetterDraft(bestDraft, {
        code,
        score,
      });
    };

    for (let attemptIndex = 0; attemptIndex < variantPlan.attempts.length; attemptIndex++) {
      const attempt = variantPlan.attempts[attemptIndex];
      const isFinalAttempt = attemptIndex === variantPlan.attempts.length - 1;
      const maxRefinementPasses = isFinalAttempt
        ? Number.POSITIVE_INFINITY
        : Math.max(1, attempt.maxRefinementPasses);

      if (
        attemptIndex === 0 &&
        !latestDraftCode.trim() &&
        request.generationType === "create" &&
        request.inputMode === "image"
      ) {
        const bootstrapGroundingInstruction = await resolveOptionalInstruction(
          screenshotGroundingInstructionPromise,
          screenshotGroundingState,
          3500,
        );
        if (
          bootstrapGroundingInstruction &&
          !enrichedRequest.prompt.text.includes(bootstrapGroundingInstruction)
        ) {
          enrichedRequest = appendAttemptGuidance(
            request,
            bootstrapGroundingInstruction,
          );
        }

        const bootstrapImageToolsEnabled = shouldEnableBootstrapAssetTools(
          enrichedRequest,
        );

        const bootstrapRequest = applyAttemptControls(
          appendAttemptGuidance(
            enrichedRequest,
            buildBootstrapDraftPrompt(strategy.minimumVisualScore),
          ),
          bootstrapImageToolsEnabled,
        );

        broadcastTaskMessage(task, {
          type: "status",
          value: `Bootstrapping first draft with ${attempt.displayName}...`,
          variantIndex: index,
        });

        try {
          const bootstrapResult = await runAgent(
            bootstrapRequest,
            attempt,
            {
              sendMessage: (msg) => broadcastTaskMessage(task, msg),
              variantIndex: index,
            },
            {
              taskId: task.id,
              abortSignal,
              maxToolTurns: bootstrapImageToolsEnabled ? 3 : 1,
              maxStepCount: 4,
              maxOutputTokens: attempt.maxOutputTokens,
              allowedToolNames: bootstrapImageToolsEnabled
                ? [
                    "create_file",
                    "generate_images",
                    "remove_background",
                  ]
                : ["create_file"],
            },
          );

          if (bootstrapResult.trim()) {
            rememberDraft(bootstrapResult, null);
            latestDraftCode = bootstrapResult;
          }
        } catch (error: any) {
          console.error(
            `[TASK] bootstrap failure taskId=${task.id} variant=${index} model=${attempt.modelId} error=${String(error?.message || error).substring(0, 300)}`,
          );
        }
      }

        let attemptRequest = applyAttemptControls(
          latestDraftCode.trim()
            ? buildRefinementRequest(enrichedRequest, latestDraftCode, feedbackInstruction)
            : appendAttemptGuidance(enrichedRequest, feedbackInstruction),
        attempt.imageGenerationEnabled &&
          shouldEnableAssetToolsForRequest(
            latestDraftCode.trim()
              ? buildRefinementRequest(enrichedRequest, latestDraftCode, feedbackInstruction)
              : appendAttemptGuidance(enrichedRequest, feedbackInstruction),
            strategy,
            latestDraftCode,
          ),
        );

      for (let refinementPass = 0; refinementPass < maxRefinementPasses; refinementPass++) {
        try {
          if (attemptIndex > 0 && refinementPass === 0) {
            broadcastTaskMessage(task, {
              type: "status",
              value: `Escalating to ${attempt.displayName}...`,
              variantIndex: index,
            });
          } else if (refinementPass > 0) {
            broadcastTaskMessage(task, {
              type: "status",
              value:
                isFinalAttempt && refinementPass > 0 && refinementPass % 3 === 0
                  ? `Continuing refinement with ${attempt.displayName} until visual score reaches ${(strategy.minimumVisualScore * 100).toFixed(0)}%...`
                  : `Refining with ${attempt.displayName}...`,
              variantIndex: index,
            });
          }

          console.log(
            `[TASK] variant attempt taskId=${task.id} variant=${index} attempt=${attemptIndex + 1}/${variantPlan.attempts.length} pass=${refinementPass + 1}/${Number.isFinite(maxRefinementPasses) ? maxRefinementPasses : "unbounded"} model=${attempt.modelId} budget=${attempt.thinkingBudget}`,
          );

          const result = await runAgent(
            attemptRequest,
            attempt,
          {
            sendMessage: (msg) => broadcastTaskMessage(task, msg),
            variantIndex: index,
          },
          {
            taskId: task.id,
            abortSignal,
            maxToolTurns: attempt.maxToolTurns,
            maxStepCount: attempt.maxStepCount,
            maxOutputTokens: attempt.maxOutputTokens,
            },
          );

          if (!isAcceptableGenerationResult(result)) {
            lastError = "Generation output was too incomplete to accept.";
            rememberDraft(result, null);
            feedbackInstruction = buildIncompleteOutputPrompt();
            attemptRequest = applyAttemptControls(
              buildRefinementRequest(
                enrichedRequest,
                latestDraftCode || result,
                feedbackInstruction,
              ),
              attempt.imageGenerationEnabled,
            );
            console.warn(
              `[TASK] variant result rejected taskId=${task.id} variant=${index} model=${attempt.modelId}`,
            );
            continue;
          }

          rememberDraft(result, null);
          latestDraftCode = result;
          const useFastPrecheck =
            strategy.visualEvaluationMode === "fast-precheck" &&
            attemptIndex === 0 &&
            refinementPass === 0;

          if (useFastPrecheck) {
            broadcastTaskMessage(task, {
              type: "status",
              value: "Running fast visual precheck...",
              variantIndex: index,
            });

            try {
              const quickEvaluation = await evaluateVisualFidelity(request, result, {
                profile: "fast",
                threshold: strategy.fastRejectVisualScore,
              });
              if (quickEvaluation) {
                const scorePercent = (quickEvaluation.score * 100).toFixed(1);
                if (!quickEvaluation.accepted) {
                  lastError = quickEvaluation.summary;
                  rememberDraft(result, quickEvaluation.score);
                  feedbackInstruction = buildVisualCorrectionPrompt(quickEvaluation);
                  attemptRequest = applyAttemptControls(
                    buildRefinementRequest(
                      enrichedRequest,
                      result,
                      feedbackInstruction,
                    ),
                    attempt.imageGenerationEnabled &&
                      shouldEnableAssetToolsForRequest(
                        buildRefinementRequest(
                          enrichedRequest,
                          result,
                          feedbackInstruction,
                        ),
                        strategy,
                        result,
                        "layout",
                      ),
                  );
                  broadcastTaskMessage(task, {
                    type: "status",
                    value: `Fast visual score ${scorePercent}%, refining...`,
                    variantIndex: index,
                  });
                  console.warn(
                    `[TASK] fast visual precheck rejected taskId=${task.id} variant=${index} score=${quickEvaluation.score.toFixed(4)}`,
                  );
                  continue;
                }

                broadcastTaskMessage(task, {
                  type: "status",
                  value: `Fast visual score ${scorePercent}%, running full check...`,
                  variantIndex: index,
                });
              }
            } catch (error: any) {
              const errorMsg = error?.message || String(error);
              console.error(
                `[TASK] fast visual precheck failure taskId=${task.id} variant=${index} error=${errorMsg.substring(0, 300)}`,
              );
            }
          }

          broadcastTaskMessage(task, {
            type: "status",
            value: "Evaluating visual fidelity...",
            variantIndex: index,
          });

          try {
            const evaluation = await evaluateVisualFidelity(enrichedRequest, result, {
              profile: "full",
              threshold: strategy.minimumVisualScore,
            });
            if (evaluation) {
              const scorePercent = (evaluation.score * 100).toFixed(1);
              if (!evaluation.accepted) {
                lastError = evaluation.summary;
                rememberDraft(result, evaluation.score);
                const isPlateau =
                  lastRejectedVisualScore !== null &&
                  Math.abs(lastRejectedVisualScore - evaluation.score) < 0.003;
                const nearThreshold =
                  evaluation.score >= strategy.minimumVisualScore - 0.015;
                const priorDraft = bestDraft as DraftCandidate | null;
                const strongerPriorDraft =
                  priorDraft &&
                  (priorDraft.score ?? -1) > evaluation.score + 0.01
                    ? priorDraft.code
                    : result;
                const resolvedGroundingInstruction =
                  screenshotGroundingState.value !== undefined
                    ? screenshotGroundingState.value
                    : await screenshotGroundingInstructionPromise;
                if (resolvedGroundingInstruction && !enrichedRequest.prompt.text.includes(resolvedGroundingInstruction)) {
                  enrichedRequest = appendAttemptGuidance(
                    request,
                    resolvedGroundingInstruction,
                  );
                }
                lastRejectedVisualScore = evaluation.score;
                if (nearThreshold) {
                  feedbackInstruction = `${buildVisualCorrectionPrompt(evaluation)} ${buildNearThresholdPrompt(strategy.minimumVisualScore, evaluation.score)}`;
                } else if (isPlateau) {
                  feedbackInstruction = `${buildVisualCorrectionPrompt(evaluation)} ${buildStagnationPrompt(evaluation.score)}`;
                } else {
                  feedbackInstruction = buildVisualCorrectionPrompt(evaluation);
                }
                attemptRequest = applyAttemptControls(
                  buildRefinementRequest(
                    enrichedRequest,
                    strongerPriorDraft,
                    feedbackInstruction,
                  ),
                  attempt.imageGenerationEnabled &&
                    shouldEnableAssetToolsForRequest(
                      buildRefinementRequest(
                        enrichedRequest,
                        strongerPriorDraft,
                        feedbackInstruction,
                      ),
                      strategy,
                      strongerPriorDraft,
                      evaluation.phaseRecommendation,
                    ),
                );
                broadcastTaskMessage(task, {
                  type: "status",
                  value: `Visual score ${scorePercent}%, refining...`,
                  variantIndex: index,
                });
                console.warn(
                  `[TASK] visual eval rejected taskId=${task.id} variant=${index} score=${evaluation.score.toFixed(4)}`,
                );
                continue;
              }

              broadcastTaskMessage(task, {
                type: "status",
                value: `Visual score ${scorePercent}%, accepted.`,
                variantIndex: index,
              });
            }
          } catch (error: any) {
            const errorMsg = error?.message || String(error);
            console.error(
              `[TASK] visual eval failure taskId=${task.id} variant=${index} error=${errorMsg.substring(0, 300)}`,
            );
          }

          broadcastTaskMessage(task, {
            type: "variantComplete",
            value: "Variant generation complete",
            variantIndex: index,
          });

          return result;
        } catch (error: any) {
          const errorMsg = error?.message || String(error);
          if (abortSignal.aborted) {
            throw error;
          }
          lastError = errorMsg;
          rememberDraft(getLatestVariantCode(task, index), null);
          if (latestDraftCode.trim()) {
            attemptRequest = applyAttemptControls(
              buildRefinementRequest(
                enrichedRequest,
                latestDraftCode,
                feedbackInstruction || lastError,
              ),
              attempt.imageGenerationEnabled &&
                shouldEnableAssetToolsForRequest(
                  buildRefinementRequest(
                    enrichedRequest,
                    latestDraftCode,
                    feedbackInstruction || lastError,
                  ),
                  strategy,
                  latestDraftCode,
                ),
            );
          }
          const logError = lastError ?? errorMsg;

          console.error(
            `[TASK] variant failure taskId=${task.id} variant=${index} model=${attempt.modelId} error=${logError.substring(0, 300)}`,
          );
        }
      }
    }

    const normalizedError = abortSignal.aborted
      ? lastError || "Generation cancelled."
      : lastError || "All model attempts failed.";

    const fallbackCode =
      bestDraft && typeof (bestDraft as DraftCandidate).code === "string"
        ? (bestDraft as DraftCandidate).code
        : "";
    if (!abortSignal.aborted && fallbackCode) {
      broadcastTaskMessage(task, {
        type: "status",
        value: "Returning best available draft for further iteration.",
        variantIndex: index,
      });
      broadcastTaskMessage(task, {
        type: "setCode",
        value: fallbackCode,
        variantIndex: index,
      });
      broadcastTaskMessage(task, {
        type: "variantComplete",
        value: "Returned best available draft",
        variantIndex: index,
      });
      return fallbackCode;
    }

    const errorText = normalizedError.substring(0, 500);
    broadcastTaskMessage(task, {
      type: "variantError",
      value: errorText,
      variantIndex: index,
    });

    return null;
  });

  const results = await Promise.allSettled(tasks);
  const successes = results.filter(
    (result) => result.status === "fulfilled" && result.value,
  ).length;

  if (successes === 0) {
    if (abortSignal.aborted) {
      return successes;
    }
    broadcastTaskMessage(task, {
      type: "error",
      value: "Generation ended unexpectedly before any option produced a usable draft.",
      variantIndex: 0,
    });
  }

  return successes;
}

async function startTask(task: GenerationTask) {
  if (task.status !== "pending") {
    return;
  }

  task.status = "running";
  task.updatedAt = Date.now();
  startTaskHeartbeat(task);
  void persistTask(task);

  console.log(
    `[TASK] starting taskId=${task.id} mode=${task.request.generationType} input=${task.request.inputMode}`,
  );

  try {
    const successes = await handleGeneration(
      task,
      task.request,
      task.abortController.signal,
    );

    if (task.abortController.signal.aborted) {
      finalizeTask(
        task,
        "cancelled",
        USER_CLOSE_WEB_SOCKET_CODE,
        "Generation cancelled",
      );
      return;
    }

    finalizeTask(task, successes > 0 ? "completed" : "error");
  } catch (error: any) {
    const errorMsg = error?.message || String(error);
    console.error(`[TASK] task crash taskId=${task.id} error=${errorMsg.substring(0, 300)}`);

    broadcastTaskMessage(task, {
      type: "error",
      value: errorMsg.substring(0, 500) || "Internal server error",
      variantIndex: 0,
    });

    finalizeTask(task, "error", APP_ERROR_WEB_SOCKET_CODE, "Internal server error");
  }
}

function createTask(
  taskId: string,
  userId: string | null,
  request: GenerationRequest,
): GenerationTask {
  const now = Date.now();
  const task: GenerationTask = {
    id: taskId,
    userId,
    request,
    status: "pending",
    messages: [],
    subscribers: new Set(),
    startedAt: now,
    updatedAt: now,
    abortController: new AbortController(),
    closeCode: 1000,
    closeReason: "",
    cleanupTimer: null,
    heartbeatTimer: null,
    messageSequence: 0,
    lastProgressAt: now,
    lastHeartbeatAt: 0,
    persistTimer: null,
  };

  activeTasks.set(taskId, task);
  scheduleTaskCleanup(task);
  void persistTask(task);
  return task;
}

function parseClientRequest(raw: string): ClientWsRequest {
  const parsed = JSON.parse(raw) as Record<string, unknown>;

  if (
    parsed.action === "start" &&
    parsed.request &&
    typeof parsed.request === "object"
  ) {
    return {
      action: "start",
      taskId: typeof parsed.taskId === "string" ? parsed.taskId : undefined,
      request: parsed.request as GenerationRequest,
    };
  }

  if (parsed.action === "resume" && typeof parsed.taskId === "string") {
    return { action: "resume", taskId: parsed.taskId };
  }

  if (parsed.action === "cancel" && typeof parsed.taskId === "string") {
    return { action: "cancel", taskId: parsed.taskId };
  }

  return {
    action: "start",
    taskId: randomUUID(),
    request: parsed as unknown as GenerationRequest,
  };
}

// ---- HTTP helpers ----

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => resolve(body));
  });
}

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

function getUserFromReq(req: IncomingMessage) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) return null;
  return verifyToken(authHeader.slice(7));
}

// ---- HTTP server ----

const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "*");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  const path = url.pathname;

  if (path === "/" || path === "/health") {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<h3>Mirrorfast backend is running correctly.</h3>");
    return;
  }

  if (path === "/api/auth/login" && req.method === "POST") {
    try {
      const body = JSON.parse(await readBody(req));
      const result = await loginOrRegister(
        body.email,
        body.password,
        body.isConfirming,
      );
      json(res, result.ok ? 200 : result.needsConfirm ? 200 : 401, result);
    } catch {
      json(res, 500, { ok: false, error: "Server error" });
    }
    return;
  }

  if (path === "/api/auth/verify" && req.method === "GET") {
    const user = getUserFromReq(req);
    if (user) {
      json(res, 200, { ok: true, user });
    } else {
      json(res, 401, { ok: false, error: "Invalid token" });
    }
    return;
  }

  if (path === "/api/projects" && req.method === "GET") {
    const user = getUserFromReq(req);
    if (!user) {
      json(res, 401, { error: "Unauthorized" });
      return;
    }
    const projects = await listProjects(user.id);
    json(res, 200, { projects });
    return;
  }

  if (path === "/api/tasks" && req.method === "GET") {
    const user = getUserFromReq(req);
    if (!user) {
      json(res, 401, { error: "Unauthorized" });
      return;
    }
    const tasks = await listTaskSnapshots(user.id);
    json(res, 200, { tasks });
    return;
  }

  if (path.startsWith("/api/tasks/") && req.method === "GET") {
    const user = getUserFromReq(req);
    if (!user) {
      json(res, 401, { error: "Unauthorized" });
      return;
    }
    const taskId = path.split("/api/tasks/")[1];
    const task = await loadTaskSnapshot(taskId);
    if (!task || task.userId !== user.id) {
      json(res, 404, { error: "Task not found" });
      return;
    }
    json(res, 200, { task });
    return;
  }

  if (path === "/api/projects" && req.method === "POST") {
    const user = getUserFromReq(req);
    if (!user) {
      json(res, 401, { error: "Unauthorized" });
      return;
    }
    try {
      const body = JSON.parse(await readBody(req));
      const normalizedState = await normalizeProjectStateAssets(
        body.state,
        user.id,
        body.projectId || null,
      );
      const projectId = await saveProject(
        user.id,
        body.projectId || null,
        body.title || "Untitled",
        body.stack || "react_tailwind",
        normalizedState,
      );
      json(res, 200, { ok: true, projectId });
    } catch (e: any) {
      console.error("Save project error:", e.message);
      json(res, 500, { ok: false, error: "Failed to save project" });
    }
    return;
  }

  if (path.startsWith("/api/projects/") && req.method === "GET") {
    const user = getUserFromReq(req);
    if (!user) {
      json(res, 401, { error: "Unauthorized" });
      return;
    }
    const projectId = path.split("/api/projects/")[1];
    const result = await loadProject(user.id, projectId);
    if (result) {
      json(res, 200, result);
    } else {
      json(res, 404, { error: "Project not found or expired" });
    }
    return;
  }

  if (path.startsWith("/api/projects/") && req.method === "DELETE") {
    const user = getUserFromReq(req);
    if (!user) {
      json(res, 401, { error: "Unauthorized" });
      return;
    }
    const projectId = path.split("/api/projects/")[1];
    const deleted = await deleteProject(user.id, projectId);
    json(res, deleted ? 200 : 404, { ok: deleted });
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

// ---- WebSocket server ----

const wss = new WebSocketServer({ server, path: "/generate-code" });

wss.on("connection", (ws, req) => {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  const token = url.searchParams.get("token");
  const user = token ? verifyToken(token) : null;

  console.log(
    `[WS] connection opened userId=${user?.id || "anonymous"}`,
  );

  ws.on("message", async (data) => {
    try {
      const message = parseClientRequest(data.toString());

      if (message.action === "cancel") {
        const task = activeTasks.get(message.taskId);
        if (task) {
          console.log(`[TASK] cancel requested taskId=${message.taskId}`);
          task.abortController.abort(new Error("Generation cancelled by user."));
        }
        return;
      }

      if (message.action === "resume") {
        const task = activeTasks.get(message.taskId);
        if (!task) {
          const persistedTask = await loadTaskSnapshot(message.taskId);
          if (!persistedTask) {
            ws.close(APP_ERROR_WEB_SOCKET_CODE, "Generation session expired");
            return;
          }
          if (persistedTask.userId && !user?.id) {
            ws.close(APP_ERROR_WEB_SOCKET_CODE, "Unauthorized");
            return;
          }
          if (persistedTask.userId && user?.id && persistedTask.userId !== user.id) {
            ws.close(APP_ERROR_WEB_SOCKET_CODE, "Generation session not found");
            return;
          }

          console.log(`[TASK] remote resume requested taskId=${message.taskId}`);
          attachPersistedTaskSubscriber(message.taskId, persistedTask, ws);
          return;
        }

        console.log(`[TASK] resume requested taskId=${message.taskId}`);
        attachSubscriber(task, ws);
        return;
      }

      const taskId = message.taskId || randomUUID();
      const normalizedRequest = await normalizeGenerationRequestAssets(
        message.request,
        taskId,
        user?.id || null,
      );
      const existingTask = activeTasks.get(taskId);
      const task =
        existingTask ||
        createTask(taskId, user?.id || null, normalizedRequest);

      console.log(
        `[TASK] start requested taskId=${task.id} existing=${Boolean(existingTask)} userId=${user?.id || "anonymous"}`,
      );

      attachSubscriber(task, ws);

      if (!existingTask) {
        void startTask(task);
      }
    } catch (error: any) {
      console.error("Error handling request:", error?.message || error);
      sendWsMessage(ws, {
        type: "error",
        value: "Internal server error",
        variantIndex: 0,
      });

      try {
        ws.close(APP_ERROR_WEB_SOCKET_CODE, "Internal server error");
      } catch {}
    }
  });

  ws.on("close", (code) => {
    const taskId = socketTaskIds.get(ws);
    if (taskId) {
      const task = activeTasks.get(taskId);
      task?.subscribers.delete(ws);

      if (code === USER_CLOSE_WEB_SOCKET_CODE && task) {
        task.abortController.abort(new Error("Generation cancelled by user."));
      }
    }

    console.log(`[WS] connection closed code=${code} taskId=${taskId || "none"}`);
  });

  ws.on("error", (error) => console.error("WebSocket error:", error.message));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Mirrorfast backend running on port ${PORT}`);
  console.log(
    `GEMINI_API_KEY: ${process.env.GEMINI_API_KEY ? "set" : "NOT SET"}`,
  );
});
