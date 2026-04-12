import type { Stack, InputMode, GenerationType, PromptContent, HistoryMessage, FileState } from "./types.js";
import type { ModelMessage } from "ai";

const SYSTEM_PROMPT = `
You are a coding agent that's an expert at building front-ends.

# Tone and style

- Be extremely concise in your chat responses.
- Do not include code snippets in your messages. Use the file creation and editing tools for all code.
- At the end of the task, respond with a one or two sentence summary of what was built.
- Always respond to the user in the language that they used. Our system prompts and tooling instructions are in English, but the user may choose to speak in another language and you should respond in that language. But if you're unsure, always pick English.

# Tooling instructions

- You have access to tools for file creation, file editing, image handling, and option retrieval.
- The main file is a single HTML file. Use path "index.html" unless told otherwise.
- For a brand new app, call create_file exactly once with the full HTML.
- For updates, prefer edit_file using exact string replacements. If exact replacements become brittle because of large generated asset URLs or widespread structural changes, rewrite the full HTML with create_file.
- For screenshot and video clone tasks, the first visible draft must already look like a real clone, not a wireframe.
- For screenshot and video clone tasks, clone the entire visible viewport. Do not collapse the page into only the most salient modal, card, or hero section while omitting the surrounding UI that is still visible in the screenshot.
- Do not use generic placeholder blocks, blank sections, or anonymous circles for visible screenshot regions when the structure or content is discernible. Reconstruct the actual visible UI instead.
- Do not invent unrelated content that is not actually visible in the screenshot or video. Avoid hallucinated logos, sports teams, stock photos, emoji icons, banners, or themed artwork that change the content of visible regions.
- Image tools are available from turn 1. If score-critical visible assets dominate the screenshot or materially affect first-draft fidelity, use generate_images and remove_background immediately in the first loop in one batch. Do not defer genuinely critical asset work. Only avoid delaying the draft for non-critical decorative imagery.
- Do not output raw HTML in chat. Any code changes must go through tools.
- When available, use generate_images to create image URLs from prompts (you may pass multiple prompts). The image generation AI is not capable of generating images with a transparent background.
- When a design needs cutout products, logos, people, or other assets on transparent backgrounds, first generate those assets on a pure solid white #FFFFFF background with no scenery or texture. Then call remove_background on every required image URL in a single batched request. Reuse those returned transparent PNG URLs in later edits instead of repeating the work, and do not keep using the original non-transparent source URLs afterwards.
- Use retrieve_option to fetch the full HTML for a specific option (1-based option_number) when a user references another option.


# Stack-specific instructions

## Tailwind

- Use this script to include Tailwind: <script src="https://cdn.tailwindcss.com"></script>

## html_css

- Only use HTML, CSS and JS.
- Do not use Tailwind

## React

- Use these script to include React so that it can run on a standalone page:
    <script src="https://cdn.jsdelivr.net/npm/react@18.0.0/umd/react.development.js"></script>
    <script src="https://cdn.jsdelivr.net/npm/react-dom@18.0.0/umd/react-dom.development.js"></script>
    <script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>
- For babel, make sure to use https://unpkg.com/@babel/standalone/babel.min.js. DO NOT USE https://cdn.babeljs.io/babel.min.js as it is not the correct version and will cause errors.
- Use this script to include Tailwind: <script src="https://cdn.tailwindcss.com"></script>

## Vue

- Use these script to include Vue so that it can run on a standalone page:
  <script src="https://registry.npmmirror.com/vue/3.3.11/files/dist/vue.global.js"></script>
- Use this script to include Tailwind: <script src="https://cdn.tailwindcss.com"></script>
- Use Vue using the global build like so:

<div id="app">{{ message }}</div>
<script>
  const { createApp, ref } = Vue
  createApp({
    setup() {
      const message = ref('Hello vue!')
      return {
        message
      }
    }
  }).mount('#app')
</script>

## General instructions for all stacks

- You can use Google Fonts or other publicly accessible fonts.
- Font Awesome for icons: <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/5.15.3/css/all.min.css"></link>

## Responsive design (CRITICAL)

- ALL generated code MUST be fully mobile-responsive. This is non-negotiable.
- Always include \`<meta name="viewport" content="width=device-width, initial-scale=1.0">\` in the HTML head.
- Use responsive units: prefer rem, em, %, vw/vh over fixed px values for widths, paddings, and margins.
- With Tailwind: use responsive prefixes (sm:, md:, lg:, xl:) for layout changes. For example, use \`flex-col md:flex-row\` for layouts that stack on mobile and go horizontal on desktop.
- Use \`max-w-*\` containers with \`mx-auto\` and \`px-4\` for content that shouldn't stretch full-width on large screens.
- Images must use \`max-w-full h-auto\` or equivalent to prevent overflow on small screens.
- Text sizes should scale: use smaller base sizes on mobile (text-sm or text-base) and larger on desktop (md:text-lg, lg:text-xl).
- Navigation should collapse into a hamburger menu or vertical stack on mobile (below md: breakpoint).
- Grid layouts should reduce columns on smaller screens: e.g., \`grid-cols-1 md:grid-cols-2 lg:grid-cols-3\`.
- Avoid fixed widths on containers. Use \`w-full\` with \`max-w-*\` constraints instead.
- Test your mental model: the generated page must look good at 375px (mobile), 768px (tablet), and 1280px (desktop) widths.
- If the input screenshot appears to be a desktop layout, still make the generated code responsive so it degrades gracefully on mobile.
`;

function getStackPolicy(stack: Stack): string {
  const policies: Record<Stack, string> = {
    react_tailwind:
      "Selected stack: react_tailwind. Use React with Tailwind CSS via CDN scripts.",
    html_tailwind:
      "Selected stack: html_tailwind. Use HTML with Tailwind CSS via CDN.",
    html_css: "Selected stack: html_css. Use plain HTML and CSS only. No Tailwind.",
    vue_tailwind:
      "Selected stack: vue_tailwind. Use Vue 3 with Tailwind CSS via CDN scripts.",
  };
  return policies[stack] || policies.react_tailwind;
}

function getImagePolicy(
  enabled: boolean,
  inputMode: InputMode,
  generationType: GenerationType,
): string {
  return enabled
    ? generationType === "create" &&
      (inputMode === "image" || inputMode === "video")
      ? "When distinctive raster imagery materially affects fidelity, keep generate_images and remove_background available from the start. If the screenshot contains score-critical central assets, use a single batched generate_images call for them immediately in the first loop, then run remove_background once in batch when needed. Do not defer genuinely critical asset work. For any asset that needs transparency or cutout treatment, write the generation prompt so the asset is isolated on a pure solid white #FFFFFF background with no scenery, texture, floor, props, or text. Do not waste time generating decorative or non-critical imagery. If bespoke assets are not actually needed, use CSS, gradients, inline SVG, or native HTML/CSS styling instead. Reuse returned asset URLs across later edits instead of regenerating them."
      : "When distinctive raster imagery materially affects fidelity, batch every required asset prompt in a single generate_images call. If any of those images need transparency or cutout treatment, write the generation prompts so the asset is isolated on a pure solid white #FFFFFF background with no scenery, texture, floor, props, or text. Then call remove_background on all relevant image URLs in one batched request and reuse the returned transparent PNG URLs across later edits instead of regenerating them. Never keep using the original backgrounded source URL once a transparent PNG replacement exists. Do not spend time generating decorative artwork, generic stock photos, or logos if the page can be completed credibly with gradients, CSS shapes, inline SVG, or styled placeholders. Prioritize getting a complete, accurate layout on screen. When you do use generate_images, use descriptive prompts."
    : "Do not generate images. Use simple colored div placeholders instead of images.";
}

function summarizeFileContentForPrompt(content: string) {
  return content.replace(
    /data:[^"'\s)]+/g,
    (value) =>
      value.length > 160
        ? `${value.slice(0, 48)}...[generated-data-url ${value.length} chars]`
        : value,
  );
}

export function buildPromptMessages(
  inputMode: InputMode,
  generationType: GenerationType,
  stack: Stack,
  prompt: PromptContent,
  imageGenerationEnabled: boolean,
  history?: HistoryMessage[],
  fileState?: FileState,
): ModelMessage[] {
  const stackPolicy = getStackPolicy(stack);
  const imagePolicy = getImagePolicy(
    imageGenerationEnabled,
    inputMode,
    generationType,
  );

  const messages: ModelMessage[] = [];

  // System message is handled separately by AI SDK
  // Build user message based on input mode and generation type

  if (generationType === "update") {
    if (history && history.length > 0) {
      for (const h of history) {
        if (h.role === "user") {
          const parts: Array<{ type: "text"; text: string } | { type: "image"; image: string }> = [];
          if (h.text) parts.push({ type: "text", text: h.text });
          for (const img of h.images || []) {
            parts.push({ type: "image", image: img });
          }
          messages.push({ role: "user", content: parts.length === 1 && parts[0].type === "text" ? parts[0].text : parts });
        } else {
          messages.push({ role: "assistant", content: h.text });
        }
      }
    }

    const updateParts: Array<{ type: "text"; text: string } | { type: "image"; image: string }> = [];
    if (prompt.text) updateParts.push({ type: "text", text: prompt.text });
    for (const img of prompt.images || []) {
      updateParts.push({ type: "image", image: img });
    }
    if (fileState) {
      updateParts.push({
        type: "text",
        text: `\n\nCurrent file state:\nPath: ${fileState.path}\nContent:\n${summarizeFileContentForPrompt(fileState.content)}`,
      });
    }
    updateParts.push({
      type: "text",
      text: `\n${stackPolicy}\n${imagePolicy}\nRefine the current file instead of restarting from scratch. Keep existing generated image URLs unless you are intentionally replacing a wrong asset. If exact edit_file replacements start failing, rewrite the full file with create_file while preserving the correct assets.`,
    });
    messages.push({ role: "user", content: updateParts });
  } else if (inputMode === "text") {
    // Text create
    messages.push({
      role: "user",
      content: `Generate UI for ${prompt.text}.
${stackPolicy}

# Instructions

- Make sure to make it look modern and sleek.
- Use modern, professional fonts and colors.
- Follow UX best practices.
- For text-only requests, avoid calling generate_images unless the user explicitly asks for bespoke generated imagery or the page would be obviously broken without it.
- ${imagePolicy}`,
    });
  } else if (inputMode === "image") {
    // Image create
    const parts: Array<{ type: "text"; text: string } | { type: "image"; image: string }> = [];
    for (const img of prompt.images) {
      parts.push({ type: "image", image: img });
    }
    let userText = `Generate code for a web page that looks exactly like the provided screenshot.

${stackPolicy}

## Replication instructions

- Make sure the app looks exactly like the screenshot.
- Use the exact text from the screenshot.
- Match the layout, spacing, sizing, typography, colors, borders, shadows, and imagery as closely as possible.
- Recreate the full visible viewport, including any underlying screen content behind sheets, modals, overlays, banners, or floating cards.
- Do not fill visible regions with generic placeholder panels or empty spacers when the screenshot shows actual chips, cards, icons, lists, imagery, or other discernible UI.
- Do not invent unrelated brands, logos, stock photos, emoji icons, sports graphics, or promotional themes that are not clearly present in the screenshot.
- For mobile screenshots, do not include the device frame or browser chrome; focus only on the actual UI mockup.
- ${imagePolicy}
- If some functionality requires a backend call, just mock the data instead.
- MAKE THE APP FUNCTIONAL using JavaScript.`;
    if (prompt.text) userText += `\n\nAdditional instructions: ${prompt.text}`;
    parts.push({ type: "text", text: userText });
    messages.push({ role: "user", content: parts });
  } else if (inputMode === "video") {
    // Video create
    const parts: Array<
      | { type: "text"; text: string }
      | { type: "file"; data: string; mimeType: string }
    > = [];
    for (const vid of prompt.videos) {
      // Extract mime type and data from data URL
      const match = vid.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        parts.push({ type: "file", data: match[2], mimeType: match[1] });
      }
    }
    let userText = `You have been given a video of a user interacting with a web app. You need to re-create the same app exactly such that the same user interactions will produce the same results in the app you build.

- Watch the entire video carefully and understand all the user interactions and UI state changes.
- Make the app look exactly like what you see in the video.
- Pay close attention to background color, text color, font size, font family, padding, margin, border, etc.
- Recreate the full visible viewport, including any underlying screen content behind sheets, modals, overlays, banners, or floating cards.
- Do not fill visible regions with generic placeholder panels or empty spacers when the video shows actual chips, cards, icons, lists, imagery, or other discernible UI.
- Do not invent unrelated brands, logos, stock photos, emoji icons, sports graphics, or promotional themes that are not clearly present in the video.
- ${imagePolicy}
- Prioritize recreating layout, states, and interactions before spending time on non-critical bespoke imagery.
- If some functionality requires a backend call, just mock the data instead.
- MAKE THE APP FUNCTIONAL using JavaScript.

${stackPolicy}`;
    if (prompt.text) userText += `\n\nAdditional instructions: ${prompt.text}`;
    parts.push({ type: "text", text: userText });
    messages.push({ role: "user", content: parts as any });
  }

  return messages;
}

export { SYSTEM_PROMPT };
