import toast from "react-hot-toast";
import { WS_BACKEND_URL } from "./config";
import {
  APP_ERROR_WEB_SOCKET_CODE,
  USER_CLOSE_WEB_SOCKET_CODE,
} from "./constants";
import { FullGenerationSettings } from "./types";
import { useAuthStore } from "./lib/auth";

const ERROR_MESSAGE =
  "Error generating code. Check the Developer Console AND the backend logs for details. Feel free to open a Github issue.";

const CANCEL_MESSAGE = "Code generation cancelled";

type WebSocketResponse = {
  type:
    | "chunk"
    | "status"
    | "setCode"
    | "error"
    | "variantComplete"
    | "variantError"
    | "variantCount"
    | "variantModels"
    | "thinking"
    | "assistant"
    | "toolStart"
    | "toolProgress"
    | "toolResult";
  value?: string;
  data?: any;
  eventId?: string;
  variantIndex: number;
  replay?: boolean;
};

interface CodeGenerationCallbacks {
  onChange: (chunk: string, variantIndex: number) => void;
  onSetCode: (code: string, variantIndex: number) => void;
  onStatusUpdate: (
    status: string,
    variantIndex: number,
    eventId?: string,
    replay?: boolean
  ) => void;
  onVariantComplete: (
    variantIndex: number,
    eventId?: string,
    replay?: boolean
  ) => void;
  onVariantError: (
    variantIndex: number,
    error: string,
    eventId?: string,
    replay?: boolean
  ) => void;
  onVariantCount: (count: number) => void;
  onVariantModels: (models: string[]) => void;
  onThinking: (
    content: string,
    variantIndex: number,
    eventId?: string,
    replay?: boolean
  ) => void;
  onAssistant: (
    content: string,
    variantIndex: number,
    eventId?: string,
    replay?: boolean
  ) => void;
  onToolStart: (
    data: any,
    variantIndex: number,
    eventId?: string,
    replay?: boolean
  ) => void;
  onToolProgress: (
    data: any,
    variantIndex: number,
    eventId?: string,
    replay?: boolean
  ) => void;
  onToolResult: (
    data: any,
    variantIndex: number,
    eventId?: string,
    replay?: boolean
  ) => void;
  onCancel: (
    reason: "user_cancelled" | "request_failed" | "connection_error",
    errorMessage?: string
  ) => void;
  onDisconnect: (taskId: string) => void;
  onComplete: () => void;
}

type GenerationSocketRequest =
  | {
      action: "start";
      taskId: string;
      params: FullGenerationSettings;
    }
  | {
      action: "resume";
      taskId: string;
    };

export function generateCode(
  wsRef: React.MutableRefObject<WebSocket | null>,
  request: GenerationSocketRequest,
  callbacks: CodeGenerationCallbacks
) {
  const token = useAuthStore.getState().token;
  const wsUrl = token
    ? `${WS_BACKEND_URL}/generate-code?token=${encodeURIComponent(token)}`
    : `${WS_BACKEND_URL}/generate-code`;
  console.log("Connecting to backend @ ", wsUrl.split("?")[0]);

  const ws = new WebSocket(wsUrl);
  wsRef.current = ws;

  ws.addEventListener("open", () => {
    if (request.action === "start") {
      ws.send(
        JSON.stringify({
          action: "start",
          taskId: request.taskId,
          request: request.params,
        })
      );
    } else {
      ws.send(
        JSON.stringify({
          action: "resume",
          taskId: request.taskId,
        })
      );
    }
  });

  ws.addEventListener("message", async (event: MessageEvent) => {
    const response = JSON.parse(event.data) as WebSocketResponse;
    if (response.type === "chunk") {
      callbacks.onChange(response.value || "", response.variantIndex);
    } else if (response.type === "status") {
      callbacks.onStatusUpdate(
        response.value || "",
        response.variantIndex,
        response.eventId,
        response.replay
      );
    } else if (response.type === "setCode") {
      callbacks.onSetCode(response.value || "", response.variantIndex);
    } else if (response.type === "variantComplete") {
      callbacks.onVariantComplete(
        response.variantIndex,
        response.eventId,
        response.replay
      );
    } else if (response.type === "variantError") {
      callbacks.onVariantError(
        response.variantIndex,
        response.value || "",
        response.eventId,
        response.replay
      );
    } else if (response.type === "variantCount") {
      callbacks.onVariantCount(parseInt(response.value || "1"));
    } else if (response.type === "variantModels") {
      callbacks.onVariantModels(response.data?.models || []);
    } else if (response.type === "thinking") {
      callbacks.onThinking(
        response.value || "",
        response.variantIndex,
        response.eventId,
        response.replay
      );
    } else if (response.type === "assistant") {
      callbacks.onAssistant(
        response.value || "",
        response.variantIndex,
        response.eventId,
        response.replay
      );
    } else if (response.type === "toolStart") {
      callbacks.onToolStart(
        response.data,
        response.variantIndex,
        response.eventId,
        response.replay
      );
    } else if (response.type === "toolProgress") {
      callbacks.onToolProgress(
        response.data,
        response.variantIndex,
        response.eventId,
        response.replay
      );
    } else if (response.type === "toolResult") {
      callbacks.onToolResult(
        response.data,
        response.variantIndex,
        response.eventId,
        response.replay
      );
    } else if (response.type === "error") {
      console.error("Error generating code", response.value);
      toast.error(response.value || ERROR_MESSAGE);
    }
  });

  ws.addEventListener("close", (event) => {
    console.log("Connection closed", event.code, event.reason);
    wsRef.current = null;
    if (event.code === USER_CLOSE_WEB_SOCKET_CODE) {
      toast.success(CANCEL_MESSAGE);
      callbacks.onCancel("user_cancelled");
    } else if (event.code === APP_ERROR_WEB_SOCKET_CODE) {
      console.error("Known server error", event);
      callbacks.onCancel("request_failed", event.reason || ERROR_MESSAGE);
    } else if (event.code !== 1000) {
      console.warn("Connection interrupted; attempting to resume task", event);
      callbacks.onDisconnect(request.taskId);
    } else {
      callbacks.onComplete();
    }
  });

  ws.addEventListener("error", (error) => {
    console.error("WebSocket error", error);
  });
}
