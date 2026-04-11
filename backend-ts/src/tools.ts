import { tool } from "ai";
import { z } from "zod";
import { GoogleGenAI } from "@google/genai";
import type { AgentFileState } from "./types.js";

// Tool definitions for the AI SDK
export function createTools(
  fileState: AgentFileState,
  imageGenerationEnabled: boolean,
  geminiApiKey: string,
  onCodeUpdate: (code: string) => void,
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
      execute: async ({ prompts }) => {
        const results: Record<string, string | null> = {};
        const genai = new GoogleGenAI({ apiKey: geminiApiKey });

        for (const prompt of prompts) {
          try {
            const response = await genai.models.generateContent({
              model: "gemini-3.1-flash-image-preview",
              contents: `Generate an image based on this description. Output only the image, no text. Description: ${prompt}`,
              config: {
                responseModalities: ["IMAGE"],
              },
            });
            const parts = response.candidates?.[0]?.content?.parts;
            if (parts) {
              for (const part of parts) {
                if (part.inlineData?.data) {
                  const mime = part.inlineData.mimeType || "image/jpeg";
                  results[prompt] = `data:${mime};base64,${part.inlineData.data}`;
                  break;
                }
              }
            }
            if (!results[prompt]) results[prompt] = null;
          } catch (e) {
            console.error(`Image generation failed for "${prompt}":`, e);
            results[prompt] = null;
          }
        }

        // Return the actual data URLs to the model so it can use them in <img src="...">
        return {
          images: Object.entries(results).map(([prompt, url]) => ({
            prompt,
            url: url || null,
            status: url ? "generated" : "failed",
          })),
          instruction: "Use the exact data URLs provided above in your img src attributes. Do not modify or shorten them.",
        };
      },
    });
  }

  return tools;
}
