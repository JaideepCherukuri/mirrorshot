import { tool } from "ai";
import { z } from "zod";
import { GoogleGenAI } from "@google/genai";
import type { AgentFileState } from "./types.js";

const IMAGE_GENERATION_MODEL = "gemini-3.1-flash-image-preview";
const DEFAULT_IMAGE_GENERATION_CONCURRENCY = 3;
const sharedGeneratedImageCache = new Map<string, string>();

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
  imageCache?: Map<string, string>;
}

function buildImageCacheKey(prompt: string) {
  return `${IMAGE_GENERATION_MODEL}:${prompt.trim()}`;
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
  const tools: Record<string, any> = {
    create_file: tool({
      description:
        "Create the main HTML file for the app. Use exactly once to write the full HTML. Returns a success message and file metadata.",
      inputSchema: z.object({
        path: z
          .string()
          .optional()
          .describe("Path for the main HTML file. Use index.html if unsure."),
        content: z.string().describe("Full HTML for the single-file app."),
      }),
      execute: async ({ path, content }) => {
        fileState.path = path || "index.html";
        fileState.content = content;
        onCodeUpdate(content);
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

  if (imageGenerationEnabled && geminiApiKey) {
    tools.generate_images = tool({
      description:
        "Generate image URLs from prompts. Use to replace placeholder images. You can pass multiple prompts at once.",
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
        const imageGenerator =
          options.imageGenerator ??
          ((input: { prompt: string }) =>
            generateImageWithGemini({
              prompt: input.prompt,
              apiKey: geminiApiKey,
            }));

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
            const cacheKey = buildImageCacheKey(prompt);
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
              const url = await imageGenerator({
                prompt,
                abortSignal: execOptions.abortSignal,
              });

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
          instruction: "Use the exact data URLs provided above in your img src attributes. Do not modify or shorten them.",
        };
      },
    });
  }

  return tools;
}
