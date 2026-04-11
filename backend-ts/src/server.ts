import { createServer, IncomingMessage, ServerResponse } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { runAgent } from "./agent.js";
import type { GenerationRequest, WsMessage } from "./types.js";
import { MODEL_VARIANTS } from "./types.js";
import {
  loginOrRegister,
  verifyToken,
  saveProject,
  listProjects,
  loadProject,
  deleteProject,
} from "./auth.js";

const PORT = parseInt(process.env.PORT || "7001", 10);
const NUM_VARIANTS = 2;

function sendWsMessage(ws: WebSocket, msg: WsMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

async function handleGeneration(ws: WebSocket, request: GenerationRequest) {
  const variants = MODEL_VARIANTS.slice(0, NUM_VARIANTS);

  sendWsMessage(ws, {
    type: "variantCount",
    value: String(variants.length),
    variantIndex: 0,
  });

  sendWsMessage(ws, {
    type: "variantModels",
    data: { models: variants.map((v) => v.displayName) },
    variantIndex: 0,
  });

  for (let i = 0; i < variants.length; i++) {
    sendWsMessage(ws, {
      type: "status",
      value: "Generating code...",
      variantIndex: i,
    });
  }

  const tasks = variants.map(async (variant, index) => {
    try {
      const result = await runAgent(request, variant, {
        sendMessage: (msg) => sendWsMessage(ws, msg),
        variantIndex: index,
      });

      sendWsMessage(ws, {
        type: "variantComplete",
        value: "Variant generation complete",
        variantIndex: index,
      });

      return result;
    } catch (error: any) {
      const errorMsg = error?.message || String(error);
      console.error(`Error in variant ${index}:`, errorMsg.substring(0, 300));

      sendWsMessage(ws, {
        type: "variantError",
        value: errorMsg.substring(0, 500),
        variantIndex: index,
      });

      return null;
    }
  });

  const results = await Promise.allSettled(tasks);
  const successes = results.filter(
    (r) => r.status === "fulfilled" && r.value,
  ).length;

  if (successes === 0) {
    sendWsMessage(ws, {
      type: "error",
      value: "Error generating code. Please contact support.",
      variantIndex: 0,
    });
  }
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

  // Health check
  if (path === "/" || path === "/health") {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<h3>Mirrorfast backend is running correctly.</h3>");
    return;
  }

  // ---- Auth endpoints ----

  if (path === "/api/auth/login" && req.method === "POST") {
    try {
      const body = JSON.parse(await readBody(req));
      const result = await loginOrRegister(
        body.email,
        body.password,
        body.isConfirming,
      );
      json(res, result.ok ? 200 : result.needsConfirm ? 200 : 401, result);
    } catch (e: any) {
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

  // ---- Project endpoints (all require auth) ----

  if (path === "/api/projects" && req.method === "GET") {
    const user = getUserFromReq(req);
    if (!user) { json(res, 401, { error: "Unauthorized" }); return; }
    const projects = await listProjects(user.id);
    json(res, 200, { projects });
    return;
  }

  if (path === "/api/projects" && req.method === "POST") {
    const user = getUserFromReq(req);
    if (!user) { json(res, 401, { error: "Unauthorized" }); return; }
    try {
      const body = JSON.parse(await readBody(req));
      const projectId = await saveProject(
        user.id,
        body.projectId || null,
        body.title || "Untitled",
        body.stack || "react_tailwind",
        body.state,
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
    if (!user) { json(res, 401, { error: "Unauthorized" }); return; }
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
    if (!user) { json(res, 401, { error: "Unauthorized" }); return; }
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
  // Extract token from query string for user identification
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  const token = url.searchParams.get("token");
  const user = token ? verifyToken(token) : null;

  console.log(
    `Incoming websocket connection... userId=${user?.id || "anonymous"}`,
  );

  ws.on("message", async (data) => {
    try {
      const request: GenerationRequest = JSON.parse(data.toString());
      console.log(
        `[REQUEST] type=${request.generationType} mode=${request.inputMode} stack=${request.generatedCodeConfig} text=${(request.prompt?.text || "").length}chars images=${(request.prompt?.images || []).length}`,
      );
      await handleGeneration(ws, request);
    } catch (error: any) {
      console.error("Error handling request:", error?.message || error);
      sendWsMessage(ws, {
        type: "error",
        value: "Internal server error",
        variantIndex: 0,
      });
    }

    try {
      ws.close(1000);
    } catch {}
  });

  ws.on("close", () => console.log("Connection closed"));
  ws.on("error", (error) => console.error("WebSocket error:", error.message));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Mirrorfast backend running on port ${PORT}`);
  console.log(
    `GEMINI_API_KEY: ${process.env.GEMINI_API_KEY ? "set" : "NOT SET"}`,
  );
});
