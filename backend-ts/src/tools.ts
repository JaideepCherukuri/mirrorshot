import { tool } from "ai";
import { z } from "zod";
import { GoogleGenAI } from "@google/genai";
import type { AgentFileState } from "./types.js";
import { GEMINI_IMAGE_MODEL } from "./image-models.js";
import {
  BACKGROUND_REMOVAL_MODEL,
  bufferToDataUrl,
  removeBackgroundWithDualBackgroundMatting,
  sourceToBuffer,
} from "./background-removal.js";

const IMAGE_GENERATION_MODEL = GEMINI_IMAGE_MODEL;
const DEFAULT_IMAGE_GENERATION_CONCURRENCY = 3;
const sharedGeneratedImageCache = new Map<string, string>();
const sharedRemovedBackgroundCache = new Map<string, string>();
const PREVIEW_EMIT_STEP = 120;

export interface ToolProgressUpdate {
  toolCallId: string;
  toolName: string;
  message: string;
  completed: number;
  total: number;
  prompt?: string;
  status?: "cache-hit" | "started" | "generated" | "failed";
}

export interface CreateToolsOptions {
  onToolProgress?: (update: ToolProgressUpdate) => void;
  imageGenerator?: (input: {
    prompt: string;
    abortSignal?: AbortSignal;
  }) => Promise<string | null>;
  normalizeImageUrl?: (input: {
    prompt: string;
    source: string;
    abortSignal?: AbortSignal;
  }) => Promise<string | null>;
  imageCache?: Map<string, string>;
  openAiApiKey?: string;
  openAiBaseUrl?: string | null;
  removeBackgroundEditor?: (input: {
    prompt: string;
    source: string;
    abortSignal?: AbortSignal;
  }) => Promise<string | null>;
  allowedToolNames?: string[];
}

function extractPartialJsonStringField(input: string, fieldName: string) {
  const fieldIndex = input.indexOf(`"${fieldName}"`);
  if (fieldIndex === -1) {
    return null;
  }

  let cursor = fieldIndex + fieldName.length + 2;
  while (cursor < input.length && /\s/.test(input[cursor])) {
    cursor += 1;
  }
  if (input[cursor] !== ":") {
    return null;
  }

  cursor += 1;
  while (cursor < input.length && /\s/.test(input[cursor])) {
    cursor += 1;
  }
  if (input[cursor] !== "\"") {
    return null;
  }

  cursor += 1;
  let value = "";
  let escaping = false;

  while (cursor < input.length) {
    const char = input[cursor++];

    if (escaping) {
      switch (char) {
        case "n":
          value += "\n";
          break;
        case "r":
          value += "\r";
          break;
        case "t":
          value += "\t";
          break;
        case "\"":
          value += "\"";
          break;
        case "\\":
          value += "\\";
          break;
        case "/":
          value += "/";
          break;
        case "b":
          value += "\b";
          break;
        case "f":
          value += "\f";
          break;
        case "u": {
          const hex = input.slice(cursor, cursor + 4);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            value += String.fromCharCode(parseInt(hex, 16));
            cursor += 4;
          }
          break;
        }
        default:
          value += char;
          break;
      }
      escaping = false;
      continue;
    }

    if (char === "\\") {
      escaping = true;
      continue;
    }

    if (char === "\"") {
      return value;
    }

    value += char;
  }

  return value;
}

function buildImageCacheKey(provider: string, prompt: string) {
  return `${provider}:${prompt.trim()}`;
}

async function generateImageWithGemini({
  prompt,
  apiKey,
}: {
  prompt: string;
  apiKey: string;
}) {
  const genai = new GoogleGenAI({ apiKey });
  const response = await genai.models.generateContent({
    model: IMAGE_GENERATION_MODEL,
    contents: `Generate an image based on this description. Output only the image, no text. Description: ${prompt}`,
    config: {
      responseModalities: ["IMAGE"],
    },
  });
  const parts = response.candidates?.[0]?.content?.parts;
  if (!parts) {
    return null;
  }

  for (const part of parts) {
    if (part.inlineData?.data) {
      const mime = part.inlineData.mimeType || "image/jpeg";
      return `data:${mime};base64,${part.inlineData.data}`;
    }
  }

  return null;
}

async function editImageWithGemini({
  prompt,
  source,
  apiKey,
}: {
  prompt: string;
  source: string;
  apiKey: string;
}) {
  const genai = new GoogleGenAI({ apiKey });
  const input = await sourceToBuffer(source);
  const response = await genai.models.generateContent({
    model: BACKGROUND_REMOVAL_MODEL,
    contents: [
      { text: prompt },
      {
        inlineData: {
          mimeType: input.mimeType,
          data: input.buffer.toString("base64"),
        },
      },
    ],
    config: {
      responseModalities: ["IMAGE"],
    },
  });
  const parts = response.candidates?.[0]?.content?.parts;
  if (!parts) {
    return null;
  }

  for (const part of parts) {
    if (part.inlineData?.data) {
      const mime = part.inlineData.mimeType || "image/png";
      return `data:${mime};base64,${part.inlineData.data}`;
    }
  }

  return null;
}

function buildOpenAiImageEndpoint(baseUrl?: string | null) {
  if (!baseUrl) {
    return "https://api.openai.com/v1/images/generations";
  }

  const trimmed = baseUrl.replace(/\/$/, "");
  if (trimmed.endsWith("/v1")) {
    return `${trimmed}/images/generations`;
  }
  return `${trimmed}/v1/images/generations`;
}

async function generateImageWithOpenAi({
  prompt,
  apiKey,
  baseUrl,
  abortSignal,
}: {
  prompt: string;
  apiKey: string;
  baseUrl?: string | null;
  abortSignal?: AbortSignal;
}) {
  const response = await fetch(buildOpenAiImageEndpoint(baseUrl), {
    method: "POST",
    signal: abortSignal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: "dall-e-3",
      prompt,
      size: "1024x1024",
      quality: "standard",
      style: "natural",
      n: 1,
      response_format: "url",
    }),
  });

  if (!response.ok) {
    const message = await response.text();
    throw new Error(`OpenAI image generation failed: ${response.status} ${message}`);
  }

  const data = (await response.json()) as {
    data?: Array<{ url?: string | null }>;
  };
  return data.data?.[0]?.url || null;
}

async function mapWithConcurrency<TInput, TOutput>(
  items: TInput[],
  limit: number,
  worker: (item: TInput, index: number) => Promise<TOutput>,
) {
  if (items.length === 0) {
    return [] as TOutput[];
  }

  const results = new Array<TOutput>(items.length);
  let nextIndex = 0;
  const concurrency = Math.max(1, Math.min(limit, items.length));

  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (nextIndex < items.length) {
        const currentIndex = nextIndex++;
        results[currentIndex] = await worker(items[currentIndex], currentIndex);
      }
    }),
  );

  return results;
}

// Tool definitions for the AI SDK
export function createTools(
  fileState: AgentFileState,
  imageGenerationEnabled: boolean,
  geminiApiKey: string,
  onCodeUpdate: (code: string) => void,
  options: CreateToolsOptions = {},
) {
  const toolInputBuffers = new Map<string, string>();
  const toolPreviewLengths = new Map<string, number>();

  const maybeEmitDraftPreview = (toolCallId: string) => {
    const bufferedInput = toolInputBuffers.get(toolCallId);
    if (!bufferedInput) {
      return;
    }

    const previewContent = extractPartialJsonStringField(bufferedInput, "content");
    if (!previewContent || previewContent.trim().length < 80) {
      return;
    }

    const previousLength = toolPreviewLengths.get(toolCallId) || 0;
    const delta = previewContent.length - previousLength;
    if (previousLength > 0 && delta < PREVIEW_EMIT_STEP) {
      return;
    }

    toolPreviewLengths.set(toolCallId, previewContent.length);
    onCodeUpdate(previewContent);
  };

  const tools: Record<string, any> = {
    create_file: tool({
      description:
        "Create or fully rewrite the main HTML file for the app. Prefer getting the full page on screen quickly over chasing perfect asset fidelity before anything is visible. During refinement passes, you may use this to replace the full file when edit_file becomes too brittle. Returns a success message and file metadata.",
      inputSchema: z.object({
        path: z
          .string()
          .optional()
          .describe("Path for the main HTML file. Use index.html if unsure."),
        content: z.string().describe("Full HTML for the single-file app."),
      }),
      onInputStart: async ({ toolCallId }) => {
        toolInputBuffers.set(toolCallId, "");
        toolPreviewLengths.set(toolCallId, 0);
      },
      onInputDelta: async ({ toolCallId, inputTextDelta }) => {
        const nextBuffer = (toolInputBuffers.get(toolCallId) || "") + inputTextDelta;
        toolInputBuffers.set(toolCallId, nextBuffer);
        maybeEmitDraftPreview(toolCallId);
      },
      execute: async ({ path, content }, execOptions) => {
        fileState.path = path || "index.html";
        fileState.content = content;
        onCodeUpdate(content);
        toolInputBuffers.delete(execOptions.toolCallId);
        toolPreviewLengths.delete(execOptions.toolCallId);
        return {
          path: fileState.path,
          size: content.length,
          status: "created",
        };
      },
    }),

    edit_file: tool({
      description:
        "Edit the main HTML file using exact string replacements. Do not regenerate the entire file. Returns a success message plus edit details.",
      inputSchema: z.object({
        path: z
          .string()
          .optional()
          .describe("Path for the main HTML file."),
        old_text: z
          .string()
          .optional()
          .describe("Exact text to replace. Must match the file contents."),
        new_text: z
          .string()
          .optional()
          .describe("Replacement text."),
        edits: z
          .array(
            z.object({
              old_text: z.string(),
              new_text: z.string(),
            }),
          )
          .optional()
          .describe("Array of edits to apply."),
      }),
      execute: async ({ old_text, new_text, edits }) => {
        let editCount = 0;
        if (edits && edits.length > 0) {
          for (const edit of edits) {
            if (fileState.content.includes(edit.old_text)) {
              fileState.content = fileState.content.replace(
                edit.old_text,
                edit.new_text,
              );
              editCount++;
            }
          }
        } else if (old_text && new_text !== undefined) {
          if (fileState.content.includes(old_text)) {
            fileState.content = fileState.content.replace(old_text, new_text);
            editCount = 1;
          }
        }
        onCodeUpdate(fileState.content);
        return {
          path: fileState.path,
          edits_applied: editCount,
          new_size: fileState.content.length,
          status: editCount > 0 ? "edited" : "no_match",
        };
      },
    }),
  };

  const hasImageProvider = Boolean(geminiApiKey || options.openAiApiKey);
  const hasBackgroundRemovalProvider = Boolean(
    geminiApiKey || options.removeBackgroundEditor,
  );

  if (imageGenerationEnabled && hasImageProvider) {
    tools.generate_images = tool({
      description:
        "Generate image URLs from prompts. Use sparingly and only for a small number of critical, distinctive assets that materially affect fidelity. Do not block the first complete page on decorative image generation. You can pass multiple prompts at once.",
      inputSchema: z.object({
        prompts: z
          .array(z.string().describe("Prompt describing a single image to generate."))
          .describe("Array of image generation prompts."),
      }),
      execute: async ({ prompts }, execOptions) => {
        const normalizedPrompts = prompts
          .map((prompt) => prompt.trim())
          .filter(Boolean);

        if (normalizedPrompts.length === 0) {
          return {
            images: [],
            stats: {
              total: 0,
              generated: 0,
              failed: 0,
              cacheHits: 0,
            },
            instruction: "No image prompts were provided.",
          };
        }

        const imageCache = options.imageCache ?? sharedGeneratedImageCache;
        const providerKey = options.openAiApiKey
          ? "openai:dall-e-3"
          : `gemini:${IMAGE_GENERATION_MODEL}`;
        const imageGenerator =
          options.imageGenerator ??
          (options.openAiApiKey
            ? ((input: { prompt: string; abortSignal?: AbortSignal }) =>
                generateImageWithOpenAi({
                  prompt: input.prompt,
                  apiKey: options.openAiApiKey!,
                  baseUrl: options.openAiBaseUrl,
                  abortSignal: input.abortSignal,
                }))
            : ((input: { prompt: string }) =>
                generateImageWithGemini({
                  prompt: input.prompt,
                  apiKey: geminiApiKey,
                })));

        const uniquePrompts = [...new Set(normalizedPrompts)];
        const results = new Map<
          string,
          { url: string | null; status: "generated" | "failed"; cached: boolean }
        >();
        let completed = 0;
        let cacheHits = 0;

        const emitProgress = (update: Omit<ToolProgressUpdate, "toolCallId" | "toolName">) => {
          options.onToolProgress?.({
            toolCallId: execOptions.toolCallId,
            toolName: "generate_images",
            ...update,
          });
        };

        await mapWithConcurrency(
          uniquePrompts,
          DEFAULT_IMAGE_GENERATION_CONCURRENCY,
          async (prompt) => {
            const cacheKey = buildImageCacheKey(providerKey, prompt);
            const cachedUrl = imageCache.get(cacheKey);

            if (cachedUrl) {
              completed += 1;
              cacheHits += 1;
              results.set(prompt, {
                url: cachedUrl,
                status: "generated",
                cached: true,
              });
              emitProgress({
                message: `Using cached asset ${completed}/${uniquePrompts.length}: ${prompt}`,
                completed,
                total: uniquePrompts.length,
                prompt,
                status: "cache-hit",
              });
              return;
            }

            emitProgress({
              message: `Generating image ${completed + 1}/${uniquePrompts.length}: ${prompt}`,
              completed,
              total: uniquePrompts.length,
              prompt,
              status: "started",
            });

            try {
              const rawSource = await imageGenerator({
                prompt,
                abortSignal: execOptions.abortSignal,
              });
              const url =
                rawSource && options.normalizeImageUrl
                  ? await options.normalizeImageUrl({
                      prompt,
                      source: rawSource,
                      abortSignal: execOptions.abortSignal,
                    })
                  : rawSource;

              completed += 1;

              if (url) {
                imageCache.set(cacheKey, url);
                results.set(prompt, {
                  url,
                  status: "generated",
                  cached: false,
                });
                emitProgress({
                  message: `Generated image ${completed}/${uniquePrompts.length}: ${prompt}`,
                  completed,
                  total: uniquePrompts.length,
                  prompt,
                  status: "generated",
                });
                return;
              }

              results.set(prompt, {
                url: null,
                status: "failed",
                cached: false,
              });
              emitProgress({
                message: `Image generation failed ${completed}/${uniquePrompts.length}: ${prompt}`,
                completed,
                total: uniquePrompts.length,
                prompt,
                status: "failed",
              });
            } catch (e) {
              completed += 1;
              console.error(`Image generation failed for "${prompt}":`, e);
              results.set(prompt, {
                url: null,
                status: "failed",
                cached: false,
              });
              emitProgress({
                message: `Image generation failed ${completed}/${uniquePrompts.length}: ${prompt}`,
                completed,
                total: uniquePrompts.length,
                prompt,
                status: "failed",
              });
            }
          },
        );

        // Return the actual data URLs to the model so it can use them in <img src="...">
        const images = normalizedPrompts.map((prompt) => {
          const result = results.get(prompt) || {
            url: null,
            status: "failed" as const,
            cached: false,
          };
          return {
            prompt,
            url: result.url,
            status: result.status,
            cached: result.cached,
          };
        });

        return {
          images,
          stats: {
            total: images.length,
            generated: images.filter((image) => image.status === "generated")
              .length,
            failed: images.filter((image) => image.status === "failed").length,
            cacheHits,
          },
          instruction: "Use the exact image URLs provided above in your img src attributes. Do not modify or shorten them.",
        };
      },
    });

  }

  if (imageGenerationEnabled && hasBackgroundRemovalProvider) {
    tools.remove_background = tool({
      description:
        "Remove backgrounds from existing image URLs and return transparent PNG URLs. Pass multiple image URLs at once when several assets need background removal. This works best when the source asset is already isolated on a pure solid white background; if you generated the asset yourself, make the generation prompt request a pure white background first.",
      inputSchema: z.object({
        image_urls: z
          .array(z.string().describe("Image URL or data URL to make transparent."))
          .describe("Images that need transparent backgrounds."),
      }),
      execute: async ({ image_urls }, execOptions) => {
        const normalizedUrls = image_urls.map((url) => url.trim()).filter(Boolean);

        if (normalizedUrls.length === 0) {
          return {
            images: [],
            stats: {
              total: 0,
              generated: 0,
              failed: 0,
              cacheHits: 0,
            },
            instruction: "No image URLs were provided.",
          };
        }

        const backgroundEditor =
          options.removeBackgroundEditor ??
          ((input: { prompt: string; source: string; abortSignal?: AbortSignal }) =>
            editImageWithGemini({
              prompt: input.prompt,
              source: input.source,
              apiKey: geminiApiKey,
            }));

        const emitProgress = (update: Omit<ToolProgressUpdate, "toolCallId" | "toolName">) => {
          options.onToolProgress?.({
            toolCallId: execOptions.toolCallId,
            toolName: "remove_background",
            ...update,
          });
        };

        let completed = 0;
        let cacheHits = 0;
        const results = new Map<
          string,
          { resultUrl: string | null; status: "generated" | "failed"; cached: boolean }
        >();

        await mapWithConcurrency(
          normalizedUrls,
          Math.min(2, DEFAULT_IMAGE_GENERATION_CONCURRENCY),
          async (imageUrl) => {
            const cacheKey = buildImageCacheKey("remove-background", imageUrl);
            const cachedUrl = sharedRemovedBackgroundCache.get(cacheKey);

            if (cachedUrl) {
              completed += 1;
              cacheHits += 1;
              results.set(imageUrl, {
                resultUrl: cachedUrl,
                status: "generated",
                cached: true,
              });
              emitProgress({
                message: `Using cached transparent asset ${completed}/${normalizedUrls.length}`,
                completed,
                total: normalizedUrls.length,
                prompt: imageUrl,
                status: "cache-hit",
              });
              return;
            }

            emitProgress({
              message: `Removing background ${completed + 1}/${normalizedUrls.length}`,
              completed,
              total: normalizedUrls.length,
              prompt: imageUrl,
              status: "started",
            });

            try {
              const removal = await removeBackgroundWithDualBackgroundMatting({
                source: imageUrl,
                editImage: backgroundEditor,
                abortSignal: execOptions.abortSignal,
              });
              const rawSource = bufferToDataUrl(removal.transparentPng, "image/png");
              const resultUrl =
                options.normalizeImageUrl
                  ? await options.normalizeImageUrl({
                      prompt: "transparent-background",
                      source: rawSource,
                      abortSignal: execOptions.abortSignal,
                    })
                  : rawSource;

              completed += 1;

              if (resultUrl) {
                sharedRemovedBackgroundCache.set(cacheKey, resultUrl);
                results.set(imageUrl, {
                  resultUrl,
                  status: "generated",
                  cached: false,
                });
                emitProgress({
                  message: `Removed background ${completed}/${normalizedUrls.length}`,
                  completed,
                  total: normalizedUrls.length,
                  prompt: imageUrl,
                  status: "generated",
                });
                return;
              }

              results.set(imageUrl, {
                resultUrl: null,
                status: "failed",
                cached: false,
              });
              emitProgress({
                message: `Background removal failed ${completed}/${normalizedUrls.length}`,
                completed,
                total: normalizedUrls.length,
                prompt: imageUrl,
                status: "failed",
              });
            } catch (error) {
              completed += 1;
              console.error(`Background removal failed for "${imageUrl}":`, error);
              results.set(imageUrl, {
                resultUrl: null,
                status: "failed",
                cached: false,
              });
              emitProgress({
                message: `Background removal failed ${completed}/${normalizedUrls.length}`,
                completed,
                total: normalizedUrls.length,
                prompt: imageUrl,
                status: "failed",
              });
            }
          },
        );

        const images = normalizedUrls.map((imageUrl) => {
          const result = results.get(imageUrl) || {
            resultUrl: null,
            status: "failed" as const,
            cached: false,
          };
          return {
            image_url: imageUrl,
            result_url: result.resultUrl,
            status: result.status,
            cached: result.cached,
          };
        });

        return {
          images,
          stats: {
            total: images.length,
            generated: images.filter((image) => image.status === "generated").length,
            failed: images.filter((image) => image.status === "failed").length,
            cacheHits,
          },
          instruction:
            "Use only the transparent PNG URLs returned above directly in your img src attributes. Do not keep using the original image_url entries once a result_url is available.",
        };
      },
    });
  }

  if (!options.allowedToolNames?.length) {
    return tools;
  }

  return Object.fromEntries(
    Object.entries(tools).filter(([toolName]) =>
      options.allowedToolNames!.includes(toolName),
    ),
  );
}
