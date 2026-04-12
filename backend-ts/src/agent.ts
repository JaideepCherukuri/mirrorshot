import { streamText, stepCountIs, type ModelMessage, type LanguageModel } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createTools } from "./tools.js";
import { buildPromptMessages, SYSTEM_PROMPT } from "./prompts.js";
import { storeAssetFromSource } from "./asset-store.js";
import type {
  AgentFileState,
  GenerationRequest,
  ModelVariant,
  TokenUsage,
  WsMessage,
} from "./types.js";

const MAX_TOOL_TURNS = 20;
const CHARS_PER_TOKEN = 4;
const MAX_OUTPUT_TOKENS = 32768;
const MAX_STEP_COUNT = 3;

export function extractGeneratedHtml(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return "";
  }

  const fileMatch = trimmed.match(
    /<file\s+path="[^"]+">\s*([\s\S]*?)\s*<\/file>/i,
  );
  if (fileMatch?.[1]) {
    return extractGeneratedHtml(fileMatch[1]);
  }

  const withoutFences = trimmed
    .replace(/^```(?:html?)?\s*\n?/i, "")
    .replace(/\n?```\s*$/i, "")
    .trim();

  const doctypeHtmlMatch = withoutFences.match(
    /(<!doctype\s+html[^>]*>[\s\S]*?<html[\s\S]*?<\/html>)/i,
  );
  if (doctypeHtmlMatch?.[1]) {
    return doctypeHtmlMatch[1].trim();
  }

  const htmlMatch = withoutFences.match(/(<html[\s\S]*?<\/html>)/i);
  if (htmlMatch?.[1]) {
    return htmlMatch[1].trim();
  }

  const htmlStartMatch = withoutFences.match(/<html[^>]*>/i);
  if (htmlStartMatch) {
    const startIndex = withoutFences.lastIndexOf(htmlStartMatch[0]);
    const endIndex = withoutFences.indexOf("</html>", startIndex);
    if (startIndex !== -1 && endIndex !== -1) {
      return withoutFences
        .slice(startIndex, endIndex + "</html>".length)
        .trim();
    }
    if (startIndex !== -1) {
      return withoutFences.slice(startIndex).trim();
    }
  }

  return withoutFences;
}

function summarizeDataUrl(url: string) {
  const match = url.match(/^data:([^;]+);base64,(.+)$/);
  const base64 = match?.[2] || "";
  return {
    type: "data-url",
    mimeType: match?.[1] || "application/octet-stream",
    bytes: Math.floor((base64.length * 3) / 4),
  };
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === "string") {
    if (value.startsWith("data:")) {
      return summarizeDataUrl(value);
    }
    return value.length > 400 ? `${value.slice(0, 400)}...` : value;
  }

  if (typeof value !== "object") {
    return value;
  }

  if (depth >= 3) {
    return "[truncated]";
  }

  if (Array.isArray(value)) {
    return value.slice(0, 12).map((item) => sanitizeValue(item, depth + 1));
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, nextValue]) => [
      key,
      sanitizeValue(nextValue, depth + 1),
    ]),
  );
}

function sanitizeToolInput(toolName: string, input: unknown) {
  if (toolName === "create_file") {
    const value = (input || {}) as Record<string, unknown>;
    return {
      path: value.path || "index.html",
      contentLength: typeof value.content === "string" ? value.content.length : 0,
    };
  }

  if (toolName === "edit_file") {
    const value = (input || {}) as Record<string, unknown>;
    const edits = Array.isArray(value.edits) ? value.edits.length : 0;
    return {
      path: value.path || "index.html",
      edits,
      hasSingleReplace:
        typeof value.old_text === "string" && typeof value.new_text === "string",
    };
  }

  if (toolName === "generate_images") {
    const value = (input || {}) as Record<string, unknown>;
    const prompts = Array.isArray(value.prompts)
      ? value.prompts.map((prompt) => String(prompt))
      : [];
    return {
      count: prompts.length,
      prompts,
    };
  }

  if (toolName === "remove_background") {
    const value = (input || {}) as Record<string, unknown>;
    const imageUrls = Array.isArray(value.image_urls)
      ? value.image_urls.map((url) => String(url))
      : [];
    return {
      count: imageUrls.length,
      image_urls: imageUrls,
    };
  }

  return sanitizeValue(input);
}

function sanitizeToolOutput(toolName: string, output: unknown) {
  if (toolName === "generate_images") {
    const value = (output || {}) as Record<string, unknown>;
    const images = Array.isArray(value.images)
      ? value.images.map((image) => {
          const next = image as Record<string, unknown>;
          const rawUrl =
            typeof next.url === "string" ? next.url : null;
          return {
            prompt: typeof next.prompt === "string" ? next.prompt : "",
            status: next.status,
            cached: next.cached === true,
            url:
              rawUrl && /^https?:\/\//i.test(rawUrl)
                ? rawUrl
                : null,
            asset:
              rawUrl && !/^https?:\/\//i.test(rawUrl)
                ? summarizeDataUrl(rawUrl)
                : null,
          };
        })
      : [];
    return {
      images,
      stats: sanitizeValue(value.stats),
    };
  }

  if (toolName === "remove_background") {
    const value = (output || {}) as Record<string, unknown>;
    const images = Array.isArray(value.images)
      ? value.images.map((image) => {
          const next = image as Record<string, unknown>;
          return {
            image_url:
              typeof next.image_url === "string" ? next.image_url : null,
            result_url:
              typeof next.result_url === "string" ? next.result_url : null,
            status: next.status,
            cached: next.cached === true,
          };
        })
      : [];
    return {
      images,
      stats: sanitizeValue(value.stats),
    };
  }

  return sanitizeValue(output);
}

// Estimate tokens from text
function estimateTokens(text: string): number {
  return Math.max(0, Math.round((text || "").length / CHARS_PER_TOKEN));
}

// Estimate total tokens in message history
function estimateMessageTokens(messages: ModelMessage[]): number {
  let total = 0;
  for (const msg of messages) {
    if (typeof msg.content === "string") {
      total += estimateTokens(msg.content);
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if ("text" in part && typeof part.text === "string") {
          total += estimateTokens(part.text);
        }
        // Images/files are counted approximately
        if ("image" in part) total += 1000;
        if ("data" in part) total += 2000;
      }
    }
  }
  return total;
}

// Context compaction: summarize old turns to free up context
async function compactContext(
  messages: ModelMessage[],
  model: LanguageModel,
  systemPrompt: string,
): Promise<ModelMessage[]> {
  if (messages.length <= 4) return messages; // Nothing to compact

  console.log(
    `[COMPACTION] Compacting ${messages.length} messages, ~${estimateMessageTokens(messages)} tokens`,
  );

  // Strategy 1: Prune old tool results (keep last 2 turns)
  const pruned: ModelMessage[] = [];
  const protectFrom = Math.max(0, messages.length - 4);

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (i < protectFrom && msg.role === "tool") {
      // Replace old tool results with summary
      if (Array.isArray(msg.content)) {
        const summarized = msg.content.map((part: any) => {
          if (part.type === "tool-result") {
            const resultStr =
              typeof part.result === "string"
                ? part.result
                : JSON.stringify(part.result);
            if (resultStr.length > 200) {
              return {
                ...part,
                result: resultStr.substring(0, 200) + "... [compacted]",
              };
            }
          }
          return part;
        });
        pruned.push({ ...msg, content: summarized } as ModelMessage);
      } else {
        pruned.push(msg);
      }
    } else {
      pruned.push(msg);
    }
  }

  const prunedTokens = estimateMessageTokens(pruned);
  console.log(`[COMPACTION] After pruning: ~${prunedTokens} tokens`);

  // If pruning was enough, return
  if (prunedTokens < 800000) return pruned;

  // Strategy 2: Full compaction - summarize entire conversation
  console.log("[COMPACTION] Running full compaction with summary agent...");

  try {
    const summaryResult = await streamText({
      model,
      system:
        "You are a summarization agent. Summarize the following conversation history into a concise summary that preserves: 1) What the user asked for, 2) What was built so far (key UI elements, features), 3) Current file state, 4) Any pending tasks. Be very concise.",
      messages: [
        {
          role: "user",
          content: `Summarize this conversation:\n${pruned
            .map((m) => {
              const content =
                typeof m.content === "string"
                  ? m.content
                  : JSON.stringify(m.content).substring(0, 500);
              return `[${m.role}]: ${content}`;
            })
            .join("\n")}`,
        },
      ],
      maxOutputTokens: 2000,
    });

    let summaryText = "";
    for await (const chunk of summaryResult.textStream) {
      summaryText += chunk;
    }

    console.log(`[COMPACTION] Summary: ${summaryText.substring(0, 200)}...`);

    // Return compacted: summary + last 2 messages
    const lastMessages = messages.slice(-2);
    return [
      {
        role: "user",
        content: `[Conversation summary from earlier turns]\n${summaryText}`,
      },
      { role: "assistant", content: "Understood, continuing from the summary." },
      ...lastMessages,
    ];
  } catch (e) {
    console.error("[COMPACTION] Summary failed, falling back to pruned:", e);
    return pruned;
  }
}

export interface AgentCallbacks {
  sendMessage: (msg: WsMessage) => void;
  variantIndex: number;
}

export interface RunAgentOptions {
  abortSignal?: AbortSignal;
  maxToolTurns?: number;
  maxStepCount?: number;
  maxOutputTokens?: number;
  taskId?: string;
  allowedToolNames?: string[];
}

export async function runAgent(
  request: GenerationRequest,
  variant: ModelVariant,
  callbacks: AgentCallbacks,
  options: RunAgentOptions = {},
): Promise<string> {
  const geminiApiKey =
    request.geminiApiKey || process.env.GEMINI_API_KEY || "";
  const openAiApiKey =
    request.openAiApiKey || process.env.OPENAI_API_KEY || "";
  const openAiBaseUrl =
    request.openAiBaseURL || process.env.OPENAI_BASE_URL || null;

  // Create Gemini provider
  const google = createGoogleGenerativeAI({
    apiKey: geminiApiKey,
  });

  const model = google(variant.modelId);

  // File state tracking
  const fileState: AgentFileState = {
    path: request.fileState?.path || "index.html",
    content: request.fileState?.content || "",
  };

  // Code update callback
  const onCodeUpdate = (code: string) => {
    callbacks.sendMessage({
      type: "setCode",
      value: code,
      variantIndex: callbacks.variantIndex,
    });
  };

  // Create tools
  const tools = createTools(
    fileState,
    request.isImageGenerationEnabled,
    geminiApiKey,
    onCodeUpdate,
    {
      onToolProgress: (update) => {
        callbacks.sendMessage({
          type: "toolProgress",
          data: update,
          eventId: `tool-${callbacks.variantIndex}-${update.toolCallId}`,
          variantIndex: callbacks.variantIndex,
        });
      },
      normalizeImageUrl: async ({ prompt, source }) =>
        storeAssetFromSource(source, {
          prefix: `generated/${options.taskId || "adhoc"}/variant-${callbacks.variantIndex + 1}`,
          nameHint: prompt.slice(0, 40),
        }),
      openAiApiKey,
      openAiBaseUrl,
      allowedToolNames: options.allowedToolNames,
    },
  );

  // Build initial messages
  let messages = buildPromptMessages(
    request.inputMode,
    request.generationType,
    request.generatedCodeConfig,
    request.prompt,
    request.isImageGenerationEnabled,
    request.history,
    request.fileState,
  );

  const systemPrompt = SYSTEM_PROMPT;
  let totalUsage: TokenUsage = { input: 0, output: 0, reasoning: 0, total: 0 };
  let eventCounter = 0;
  let latestAssistantText = "";

  const nextEventId = (prefix: string) =>
    `${prefix}-${callbacks.variantIndex}-${++eventCounter}`;

  // Agent loop with tool calling
  const maxToolTurns = Math.min(MAX_TOOL_TURNS, options.maxToolTurns ?? 8);
  const maxStepCount = options.maxStepCount ?? MAX_STEP_COUNT;
  const maxOutputTokens = options.maxOutputTokens ?? MAX_OUTPUT_TOKENS;

  for (let turn = 0; turn < maxToolTurns; turn++) {
    // Check if context needs compaction before each turn
    const estimatedTokens =
      estimateTokens(systemPrompt) + estimateMessageTokens(messages);
    if (estimatedTokens > 900000) {
      console.log(
        `[AGENT] Context at ~${estimatedTokens} tokens, compacting...`,
      );
      messages = await compactContext(messages, model, systemPrompt);
    }

      console.log(
      `[AGENT] Turn ${turn + 1}/${maxToolTurns} | model=${variant.modelId} | messages=${messages.length} | ~${estimateMessageTokens(messages)} tokens`,
      );

    try {
      const result = streamText({
        model,
        system: systemPrompt,
        messages,
        tools,
        maxOutputTokens,
        stopWhen: stepCountIs(maxStepCount),
        abortSignal: options.abortSignal,
        providerOptions: {
          google: {
            thinkingConfig: {
              thinkingBudget: variant.thinkingBudget,
              includeThoughts: true,
            },
          },
        },
        onStepFinish: (step) => {
          if (step.usage) {
            totalUsage.input += step.usage.inputTokens ?? 0;
            totalUsage.output += step.usage.outputTokens ?? 0;
            totalUsage.total +=
              (step.usage.inputTokens ?? 0) + (step.usage.outputTokens ?? 0);
          }
        },
      });

      // Stream events to frontend
      let currentThinkingId: string | null = null;
      let currentAssistantId: string | null = null;
      let assistantText = "";
      let hasToolCalls = false;
      const toolEventIds = new Map<string, string>();

      for await (const event of result.fullStream) {
        switch (event.type) {
          case "reasoning-start":
            if (!currentThinkingId) {
              currentThinkingId = nextEventId("thinking");
            }
            break;

          case "reasoning-delta":
            if (!currentThinkingId) {
              currentThinkingId = nextEventId("thinking");
            }
            callbacks.sendMessage({
              type: "thinking",
              value: event.text,
              eventId: currentThinkingId,
              variantIndex: callbacks.variantIndex,
            });
            break;

          case "text-delta":
            if (!currentAssistantId) {
              currentAssistantId = nextEventId("assistant");
            }
            assistantText += event.text;
            callbacks.sendMessage({
              type: "assistant",
              value: event.text,
              eventId: currentAssistantId,
              variantIndex: callbacks.variantIndex,
            });
            break;

          case "tool-call": {
            hasToolCalls = true;
            const toolEventId = `tool-${callbacks.variantIndex}-${event.toolCallId}`;
            toolEventIds.set(event.toolCallId, toolEventId);
            callbacks.sendMessage({
              type: "toolStart",
              data: {
                name: event.toolName,
                input: sanitizeToolInput(event.toolName, event.input),
              },
              eventId: toolEventId,
              variantIndex: callbacks.variantIndex,
            });
            break;
          }

          case "tool-result": {
            const toolEventId =
              toolEventIds.get(event.toolCallId) ||
              `tool-${callbacks.variantIndex}-${event.toolCallId}`;
            callbacks.sendMessage({
              type: "toolResult",
              data: {
                name: event.toolName,
                output: sanitizeToolOutput(event.toolName, event.output),
                ok: true,
              },
              eventId: toolEventId,
              variantIndex: callbacks.variantIndex,
            });
            toolEventIds.delete(event.toolCallId);
            break;
          }

          case "finish-step":
            currentThinkingId = null;
            currentAssistantId = null;
            break;
        }
      }

      // Get the final result values (stream properties are PromiseLike)
      const finalUsage = await result.usage;
      const finalFinishReason = await result.finishReason;
      const finalResponse = await result.response;
      if (assistantText.trim()) {
        latestAssistantText = assistantText;
      }

      // Log token usage
      if (finalUsage) {
        console.log(
          `[TOKEN USAGE] model=${variant.modelId} | input=${finalUsage.inputTokens} output=${finalUsage.outputTokens} total=${finalUsage.totalTokens}`,
        );
      }

      // If no tool calls were made in this iteration, we're done
      if (!hasToolCalls && finalFinishReason === "stop") {
        break;
      }

      // If streamText handled all steps internally (maxSteps), check if we need to continue
      if (finalFinishReason === "stop") {
        break;
      }

      // Update messages for next turn (AI SDK handles multi-step internally via maxSteps)
      // If we get here, the model wants to continue
      messages = finalResponse.messages as ModelMessage[];
    } catch (error: any) {
      const errorMsg = error?.message || String(error);
      console.error(`[AGENT] Error on turn ${turn + 1}:`, errorMsg.substring(0, 300));

      if (options.abortSignal?.aborted) {
        throw error;
      }

      // Check for retryable errors
      if (
        errorMsg.includes("429") ||
        errorMsg.includes("rate") ||
        errorMsg.includes("overloaded")
      ) {
        const retryDelay = Math.min(2000 * Math.pow(2, turn), 30000);
        console.log(`[AGENT] Rate limited, retrying in ${retryDelay}ms...`);
        await new Promise((r) => setTimeout(r, retryDelay));
        continue;
      }

      // Context overflow - try compaction
      if (
        errorMsg.includes("token") &&
        (errorMsg.includes("exceed") || errorMsg.includes("limit"))
      ) {
        console.log("[AGENT] Context overflow, attempting compaction...");
        messages = await compactContext(messages, model, systemPrompt);
        continue;
      }

      throw error;
    }
  }

  if (!fileState.content && latestAssistantText) {
    fileState.content = extractGeneratedHtml(latestAssistantText);
  }

  // Send final code
  if (fileState.content) {
    onCodeUpdate(fileState.content);
  }

  return fileState.content;
}
