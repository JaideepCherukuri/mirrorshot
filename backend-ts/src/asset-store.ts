import { createHash, randomUUID } from "crypto";
import { Storage } from "@google-cloud/storage";
import type { GenerationRequest } from "./types.js";

const PROJECT_ID = process.env.GCLOUD_PROJECT || "gen-lang-client-0105190198";
const ASSET_BUCKET_NAME =
  process.env.ASSET_BUCKET_NAME || `mirrorfast-assets-${PROJECT_ID.split("-").pop() || PROJECT_ID}`;
const ASSET_STORAGE_ENABLED = process.env.ASSET_STORAGE_ENABLED !== "false";

let storageClient: Storage | null = null;

function getStorageClient() {
  if (!storageClient) {
    storageClient = new Storage({ projectId: PROJECT_ID });
  }
  return storageClient;
}

function getBucket() {
  return getStorageClient().bucket(ASSET_BUCKET_NAME);
}

function sha256(input: Buffer | string) {
  return createHash("sha256").update(input).digest("hex");
}

function detectExtension(mimeType: string) {
  const normalized = mimeType.toLowerCase();
  if (normalized.includes("png")) return "png";
  if (normalized.includes("jpeg") || normalized.includes("jpg")) return "jpg";
  if (normalized.includes("webp")) return "webp";
  if (normalized.includes("gif")) return "gif";
  if (normalized.includes("svg")) return "svg";
  if (normalized.includes("mp4")) return "mp4";
  if (normalized.includes("webm")) return "webm";
  return "bin";
}

function parseDataUrl(value: string) {
  const match = value.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    return null;
  }

  return {
    mimeType: match[1],
    buffer: Buffer.from(match[2], "base64"),
  };
}

function isHttpUrl(value: string) {
  return /^https?:\/\//i.test(value);
}

function isManagedAssetUrl(value: string) {
  return value.startsWith(`https://storage.googleapis.com/${ASSET_BUCKET_NAME}/`);
}

async function fetchRemoteAsset(url: string) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch remote asset: ${response.status} ${response.statusText}`);
  }

  const contentType =
    response.headers.get("content-type") || "application/octet-stream";
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    mimeType: contentType.split(";")[0],
    buffer,
  };
}

async function uploadAssetBuffer(
  buffer: Buffer,
  mimeType: string,
  objectPath: string,
) {
  const bucket = getBucket();
  const file = bucket.file(objectPath);
  const [exists] = await file.exists();

  if (!exists) {
    await file.save(buffer, {
      resumable: false,
      metadata: {
        contentType: mimeType,
        cacheControl: "public, max-age=31536000, immutable",
      },
    });
  }

  return file.publicUrl();
}

export async function storeAssetFromSource(
  source: string,
  options: {
    prefix: string;
    nameHint?: string;
  },
) {
  if (!ASSET_STORAGE_ENABLED || !source) {
    return source;
  }

  if (isHttpUrl(source) && isManagedAssetUrl(source)) {
    return source;
  }

  const parsedDataUrl = parseDataUrl(source);
  const asset = parsedDataUrl || (await fetchRemoteAsset(source));
  const digest = sha256(asset.buffer);
  const extension = detectExtension(asset.mimeType);
  const sanitizedHint = (options.nameHint || randomUUID())
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const objectPath = `${options.prefix}/${digest}-${sanitizedHint || "asset"}.${extension}`;

  return uploadAssetBuffer(asset.buffer, asset.mimeType, objectPath);
}

export async function normalizeGenerationRequestAssets(
  request: GenerationRequest,
  taskId: string,
  userId: string | null,
): Promise<GenerationRequest> {
  if (!ASSET_STORAGE_ENABLED) {
    return request;
  }

  const prefixBase = userId
    ? `users/${userId}/tasks/${taskId}`
    : `anonymous/tasks/${taskId}`;
  const normalizeList = async (values: string[], kind: "images" | "videos") =>
    Promise.all(
      values.map((value, index) =>
        storeAssetFromSource(value, {
          prefix: `${prefixBase}/${kind}`,
          nameHint: `${kind}-${index + 1}`,
        }),
      ),
    );

  const normalizedHistory = request.history
    ? await Promise.all(
        request.history.map(async (entry, historyIndex) => ({
          ...entry,
          images: await Promise.all(
            (entry.images || []).map((value, index) =>
              storeAssetFromSource(value, {
                prefix: `${prefixBase}/history/${historyIndex + 1}/images`,
                nameHint: `image-${index + 1}`,
              }),
            ),
          ),
          videos: await Promise.all(
            (entry.videos || []).map((value, index) =>
              storeAssetFromSource(value, {
                prefix: `${prefixBase}/history/${historyIndex + 1}/videos`,
                nameHint: `video-${index + 1}`,
              }),
            ),
          ),
        })),
      )
    : request.history;

  return {
    ...request,
    prompt: {
      ...request.prompt,
      images: await normalizeList(request.prompt.images || [], "images"),
      videos: await normalizeList(request.prompt.videos || [], "videos"),
    },
    history: normalizedHistory,
  };
}

export async function normalizeProjectStateAssets(
  state: unknown,
  userId: string,
  projectId: string | null,
) {
  if (!ASSET_STORAGE_ENABLED || !state || typeof state !== "object") {
    return state;
  }

  const source = state as Record<string, any>;
  const projectStore = source.projectStore;
  if (!projectStore || typeof projectStore !== "object") {
    return state;
  }

  const prefixBase = `users/${userId}/projects/${projectId || "draft"}`;
  const normalizedProjectStore = { ...projectStore };

  if (Array.isArray(projectStore.referenceImages)) {
    normalizedProjectStore.referenceImages = await Promise.all(
      projectStore.referenceImages.map((value: string, index: number) =>
        typeof value === "string"
          ? storeAssetFromSource(value, {
              prefix: `${prefixBase}/references`,
              nameHint: `reference-${index + 1}`,
            })
          : value,
      ),
    );
  }

  if (
    normalizedProjectStore.assetsById &&
    typeof normalizedProjectStore.assetsById === "object"
  ) {
    const entries = await Promise.all(
      Object.entries(normalizedProjectStore.assetsById).map(
        async ([assetId, assetValue]) => {
          const asset = assetValue as Record<string, any>;
          if (!asset || typeof asset.dataUrl !== "string") {
            return [assetId, assetValue] as const;
          }

          const kind = asset.type === "video" ? "videos" : "images";
          return [
            assetId,
            {
              ...asset,
              dataUrl: await storeAssetFromSource(asset.dataUrl, {
                prefix: `${prefixBase}/prompt-assets/${kind}`,
                nameHint: assetId,
              }),
            },
          ] as const;
        },
      ),
    );

    normalizedProjectStore.assetsById = Object.fromEntries(entries);
  }

  return {
    ...source,
    projectStore: normalizedProjectStore,
  };
}
