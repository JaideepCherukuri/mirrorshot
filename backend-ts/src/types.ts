// Types matching the existing frontend WebSocket protocol

export type Stack = "html_css" | "html_tailwind" | "react_tailwind" | "vue_tailwind";
export type InputMode = "image" | "video" | "text";
export type GenerationType = "create" | "update";

export interface PromptContent {
  text: string;
  images: string[];
  videos: string[];
  selectedElementHtml?: string;
}

export interface HistoryMessage {
  role: "user" | "assistant";
  text: string;
  images: string[];
  videos: string[];
}

export interface FileState {
  path: string;
  content: string;
}

export interface GenerationRequest {
  generationType: GenerationType;
  inputMode: InputMode;
  generatedCodeConfig: Stack;
  codeGenerationModel?: string;
  isImageGenerationEnabled: boolean;
  prompt: PromptContent;
  history?: HistoryMessage[];
  fileState?: FileState;
  optionCodes?: string[];
  openAiApiKey?: string;
  openAiBaseURL?: string;
  anthropicApiKey?: string;
  geminiApiKey?: string;
}

export type ClientWsRequest =
  | {
      action: "start";
      taskId?: string;
      request: GenerationRequest;
    }
  | {
      action: "resume";
      taskId: string;
    }
  | {
      action: "cancel";
      taskId: string;
    };

// WebSocket message types sent to the frontend
export type WsMessageType =
  | "variantCount"
  | "variantModels"
  | "status"
  | "thinking"
  | "assistant"
  | "toolStart"
  | "toolProgress"
  | "toolResult"
  | "setCode"
  | "variantComplete"
  | "variantError"
  | "error";

export interface WsMessage {
  type: WsMessageType;
  value?: string;
  data?: unknown;
  eventId?: string;
  variantIndex: number;
  replay?: boolean;
}

// Agent file state
export interface AgentFileState {
  path: string;
  content: string;
}

// Tool result
export interface ToolResult {
  ok: boolean;
  output: string;
  updatedContent?: string;
}

// Token usage tracking
export interface TokenUsage {
  input: number;
  output: number;
  reasoning: number;
  total: number;
}

// Model variant config
export interface ModelVariant {
  modelId: string;
  displayName: string;
  thinkingBudget: number;
}

export const MODEL_CATALOG: ModelVariant[] = [
  {
    modelId: "gemini-3.1-flash-lite-preview",
    displayName: "Gemini 3.1 Flash Lite",
    thinkingBudget: 2048,
  },
  {
    modelId: "gemini-3.1-pro-preview",
    displayName: "Gemini 3.1 Pro",
    thinkingBudget: 8192,
  },
];
