import { useCallback, useEffect, useRef, useState } from "react";
import { generateCode } from "./generateCode";
import { AppState, AppTheme, EditorTheme, Settings } from "./types";
import { IS_RUNNING_ON_CLOUD } from "./config";
import { OnboardingNote } from "./components/messages/OnboardingNote";
import { usePersistedState } from "./hooks/usePersistedState";
import {
  useAuthStore,
  initAuth,
  fetchProjects,
  deleteProjectApi,
  loadProjectState,
  saveProjectState,
} from "./lib/auth";
import {
  clearPendingTaskSession,
  loadPendingTaskSession,
  savePendingTaskSession,
  type PendingTaskSession,
} from "./lib/task-session";
import {
  loadCachedProjectState,
  loadCachedProjects,
  removeCachedProject,
  saveCachedProjectState,
} from "./lib/session-cache";
import LoginDialog from "./components/auth/LoginDialog";
import { USER_CLOSE_WEB_SOCKET_CODE } from "./constants";
import toast from "react-hot-toast";
import { nanoid } from "nanoid";
import { Stack } from "./lib/stacks";
import { CodeGenerationModel } from "./lib/models";
import useBrowserTabIndicator from "./hooks/useBrowserTabIndicator";
import { LuChevronLeft } from "react-icons/lu";
import {
  buildAssistantHistoryMessage,
  buildUserHistoryMessage,
  cloneVariantHistory,
  GenerationRequest,
  registerAssetIds,
  toRequestHistory,
} from "./lib/prompt-history";
// import TipLink from "./components/messages/TipLink";
import { useAppStore } from "./store/app-store";
import { useProjectStore } from "./store/project-store";
import { useActivityStore } from "./store/activity-store";
import { removeHighlight } from "./components/select-and-edit/utils";
import Sidebar from "./components/sidebar/Sidebar";
import IconStrip from "./components/sidebar/IconStrip";
import HistoryDisplay from "./components/history/HistoryDisplay";
import VersionHistory from "./components/history/VersionHistory";
import PreviewPane from "./components/preview/PreviewPane";
import StartPane from "./components/start-pane/StartPane";
import SettingsTab from "./components/settings/SettingsTab";
import { Commit } from "./components/commits/types";
import { createCommit } from "./components/commits/utils";

interface PersistedProjectState {
  projectStore?: {
    inputMode?: "image" | "video" | "text";
    referenceImages?: string[];
    initialPrompt?: string;
    assetsById?: Record<string, any>;
    commits?: Record<string, Commit>;
    head?: string | null;
    latestCommitHash?: string | null;
    executionConsoles?: Record<number, string[]>;
  };
  appStore?: {
    appState?: AppState;
    updateInstruction?: string;
    updateImages?: string[];
    inSelectAndEditMode?: boolean;
  };
  pendingTaskSession?: PendingTaskSession | null;
  savedAt?: number;
}

function normalizePersistedCommits(
  commits: Record<string, Commit> | undefined
): Record<string, Commit> {
  return Object.fromEntries(
    Object.entries(commits || {}).map(([hash, commit]) => [
      hash,
      {
        ...commit,
        dateCreated: new Date(commit.dateCreated),
        selectedVariantIndex: Math.max(
          0,
          Math.min(commit.selectedVariantIndex ?? 0, (commit.variants?.length || 1) - 1)
        ),
        variants: (commit.variants || []).map((variant) => ({
          ...variant,
          history: variant.history || [],
          agentEvents: variant.agentEvents || [],
        })),
      },
    ])
  );
}

function buildProjectTitle(commits: Record<string, Commit>, latestCommitHash: string | null) {
  if (!latestCommitHash || !commits[latestCommitHash]) {
    return "Untitled";
  }

  const latestCommit = commits[latestCommitHash];
  if (latestCommit.type === "code_create") {
    return "Imported project";
  }

  if (latestCommit.type === "ai_create") {
    const prompt = latestCommit.inputs.text?.trim();
    return prompt ? prompt.slice(0, 80) : "Screenshot session";
  }

  return latestCommit.inputs.text?.trim().slice(0, 80) || "Edited session";
}

function App() {
  // Auth
  const { isLoggedIn, isLoading: authLoading } = useAuthStore();

  useEffect(() => {
    initAuth();
  }, []);

  const {
    // Inputs
    inputMode,
    setInputMode,
    referenceImages,
    setReferenceImages,
    initialPrompt,
    setInitialPrompt,
    upsertPromptAssets,
    resetPromptAssets,

    head,
    commits,
    addCommit,
    removeCommit,
    setHead,
    appendCommitCode,
    setCommitCode,
    resetCommits,
    resetHead,
    updateVariantStatus,
    resizeVariants,
    setVariantModels,
    resumeCommitGenerationState,
    appendVariantHistoryMessage,
    updateSelectedVariantIndex,
    startAgentEvent,
    appendAgentEventContent,
    finishAgentEvent,

    // Outputs
    appendExecutionConsole,
    resetExecutionConsoles,
  } = useProjectStore();

  const {
    disableInSelectAndEditMode,
    setUpdateInstruction,
    updateImages,
    setUpdateImages,
    appState,
    setAppState,
    selectedElement,
    setSelectedElement,
  } = useAppStore();

  // Settings
  const [settings, setSettings] = usePersistedState<Settings>(
    {
      openAiApiKey: null,
      openAiBaseURL: null,
      anthropicApiKey: null,
      geminiApiKey: null,
      screenshotOneApiKey: null,
      isImageGenerationEnabled: true,
      editorTheme: EditorTheme.COBALT,
      generatedCodeConfig: Stack.REACT_TAILWIND,
      codeGenerationModel: CodeGenerationModel.CLAUDE_4_5_OPUS_2025_11_01,
      // Only relevant for hosted version
      isTermOfServiceAccepted: false,
    },
    "setting"
  );
  const [appTheme, setAppTheme] = usePersistedState<AppTheme>(
    AppTheme.SYSTEM,
    "app-theme"
  );
  const [currentProjectId, setCurrentProjectId] = usePersistedState<string | null>(
    null,
    "current-project-id"
  );

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimeoutRef = useRef<number | null>(null);
  const activeTaskIdRef = useRef<string | null>(null);
  const hasHydratedRemoteProjectRef = useRef(false);
  const saveProjectTimeoutRef = useRef<number | null>(null);
  const localCacheTimeoutRef = useRef<number | null>(null);
  const currentProjectIdRef = useRef<string | null>(currentProjectId);
  const saveInFlightRef = useRef(false);
  const saveQueuedRef = useRef(false);
  const lastThinkingEventIdRef = useRef<Record<number, string>>({});
  const lastAssistantEventIdRef = useRef<Record<number, string>>({});
  const lastToolEventIdRef = useRef<Record<number, string>>({});

  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isVersionHistoryOpen, setIsVersionHistoryOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<"preview" | "chat">("chat");
  const showSelectAndEditFeature =
    settings.generatedCodeConfig === Stack.REACT_TAILWIND ||
    settings.generatedCodeConfig === Stack.HTML_CSS;

  // Indicate coding state using the browser tab's favicon and title
  useBrowserTabIndicator(appState === AppState.CODING);

  // When the user already has the settings in local storage, newly added keys
  // do not get added to the settings so if it's falsy, we populate it with the default
  // value
  useEffect(() => {
    if (!settings.generatedCodeConfig) {
      setSettings((prev) => ({
        ...prev,
        generatedCodeConfig: Stack.REACT_TAILWIND,
      }));
    }
  }, [settings.generatedCodeConfig, setSettings]);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const applyTheme = () => {
      const isDark =
        appTheme === AppTheme.DARK ||
        (appTheme === AppTheme.SYSTEM && mediaQuery.matches);
      document.documentElement.classList.toggle("dark", isDark);
      document.body.classList.toggle("dark", isDark);
    };

    applyTheme();

    if (appTheme !== AppTheme.SYSTEM) {
      return;
    }

    const onChange = () => applyTheme();
    mediaQuery.addEventListener("change", onChange);

    return () => {
      mediaQuery.removeEventListener("change", onChange);
    };
  }, [appTheme]);

  const getAssetsById = () => useProjectStore.getState().assetsById;
  const clearActiveTask = () => {
    activeTaskIdRef.current = null;
    clearPendingTaskSession();
    if (reconnectTimeoutRef.current !== null) {
      window.clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
  };

  const applyPersistedProjectState = useCallback(
    (
      projectId: string,
      persisted: PersistedProjectState
    ): PendingTaskSession | null => {
      const persistedProjectStore = persisted.projectStore || {};
      const persistedAppStore = persisted.appStore || {};
      const normalizedCommits = normalizePersistedCommits(
        persistedProjectStore.commits
      );
      const nextHead =
        persistedProjectStore.head ??
        persistedProjectStore.latestCommitHash ??
        Object.values(normalizedCommits)
          .sort(
            (left, right) =>
              new Date(right.dateCreated).getTime() -
              new Date(left.dateCreated).getTime()
          )[0]?.hash ??
        null;
      const hasCommits = Object.keys(normalizedCommits).length > 0;
      const pendingTaskSession = persisted.pendingTaskSession
        ? {
            ...persisted.pendingTaskSession,
            projectId,
          }
        : null;

      useProjectStore.setState({
        inputMode: persistedProjectStore.inputMode || "image",
        referenceImages: persistedProjectStore.referenceImages || [],
        initialPrompt: persistedProjectStore.initialPrompt || "",
        assetsById: persistedProjectStore.assetsById || {},
        commits: normalizedCommits,
        head: nextHead,
        latestCommitHash:
          persistedProjectStore.latestCommitHash ?? nextHead,
        executionConsoles: persistedProjectStore.executionConsoles || {},
      });

      useAppStore.setState({
        appState: pendingTaskSession
          ? AppState.CODING
          : hasCommits
            ? persistedAppStore.appState || AppState.CODE_READY
            : AppState.INITIAL,
        updateInstruction: persistedAppStore.updateInstruction || "",
        updateImages: persistedAppStore.updateImages || [],
        inSelectAndEditMode: false,
        selectedElement: null,
      });

      useActivityStore.getState().clearEvents();
      currentProjectIdRef.current = projectId;
      setCurrentProjectId(projectId);

      if (pendingTaskSession) {
        savePendingTaskSession(pendingTaskSession);
      } else {
        clearPendingTaskSession();
      }

      return pendingTaskSession;
    },
    [setCurrentProjectId]
  );

  const preserveCompletedCommit = (commitHash: string) => {
    const latestCommit = useProjectStore.getState().commits[commitHash];
    if (!latestCommit) {
      return false;
    }

    const hasCompletedVariant = latestCommit.variants.some(
      (variant) => variant.status === "complete"
    );
    if (!hasCompletedVariant) {
      return false;
    }

    latestCommit.variants.forEach((variant, variantIndex) => {
      if (variant.status === "generating") {
        updateVariantStatus(commitHash, variantIndex, "cancelled");
      }
    });

    setAppState(AppState.CODE_READY);
    return true;
  };

  const buildCachedProjectInfo = useCallback(
    (
      projectId: string,
      state: PersistedProjectState,
      overrides?: Partial<import("./lib/auth").ProjectInfo>
    ) => {
      const projectStore = state.projectStore || {};
      const appStore = state.appStore || {};
      const existing =
        loadCachedProjects().find((project) => project.id === projectId) || null;
      const title =
        overrides?.title ||
        buildProjectTitle(
          projectStore.commits || {},
          projectStore.latestCommitHash || projectStore.head || null
        );
      const updatedAt = overrides?.updatedAt || new Date().toISOString();
      const pendingTaskId =
        overrides?.pendingTaskId ??
        state.pendingTaskSession?.taskId ??
        existing?.pendingTaskId ??
        null;
      const taskStatus =
        overrides?.taskStatus ??
        (appStore.appState === AppState.CODING
          ? "running"
          : existing?.taskStatus ?? null);

      return {
        id: projectId,
        title,
        stack:
          overrides?.stack ||
          existing?.stack ||
          settings.generatedCodeConfig,
        createdAt: overrides?.createdAt || existing?.createdAt || updatedAt,
        updatedAt,
        inputMode:
          overrides?.inputMode ??
          projectStore.inputMode ??
          existing?.inputMode ??
          null,
        previewImage:
          overrides?.previewImage ??
          projectStore.referenceImages?.[0] ??
          existing?.previewImage ??
          null,
        taskStatus,
        pendingTaskId,
      };
    },
    [settings.generatedCodeConfig]
  );

  const cacheProjectSnapshot = useCallback(
    (
      projectId: string,
      state: PersistedProjectState,
      overrides?: Partial<import("./lib/auth").ProjectInfo>
    ) => {
      saveCachedProjectState(projectId, {
        project: buildCachedProjectInfo(projectId, state, overrides),
        state,
        cachedAt: Date.now(),
      });
    },
    [buildCachedProjectInfo]
  );

  // Functions
  const reset = () => {
    clearActiveTask();
    currentProjectIdRef.current = null;
    setCurrentProjectId(null);
    wsRef.current = null;
    setAppState(AppState.INITIAL);
    setUpdateInstruction("");
    setUpdateImages([]);
    disableInSelectAndEditMode();
    resetExecutionConsoles();
    useActivityStore.getState().clearEvents();

    resetCommits();
    resetHead();
    resetPromptAssets();

    // Inputs
    setInputMode("image");
    setReferenceImages([]);
  };

  const regenerate = () => {
    if (head === null) {
      toast.error(
        "No current version set. Please contact support via chat or Github."
      );
      throw new Error("Regenerate called with no head");
    }

    // Retrieve the previous command
    const currentCommit = commits[head];
    if (currentCommit.type !== "ai_create") {
      toast.error("Only the first version can be regenerated.");
      return;
    }

    // Re-run the create
    if (inputMode === "image" || inputMode === "video") {
      doCreate(referenceImages, inputMode);
    } else {
      // TODO: Fix this
      doCreateFromText(initialPrompt);
    }
  };

  // Used when the user cancels the code generation
  const cancelCodeGeneration = () => {
    if (wsRef.current?.readyState === WebSocket.OPEN && activeTaskIdRef.current) {
      wsRef.current.send(
        JSON.stringify({
          action: "cancel",
          taskId: activeTaskIdRef.current,
        })
      );
    }
    wsRef.current?.close?.(USER_CLOSE_WEB_SOCKET_CODE);
  };

  const stopRemainingGenerations = () => {
    cancelCodeGeneration();
  };

  // Used for user-initiated cancellation and failed edit rollbacks
  const cancelCodeGenerationAndReset = (commit: Commit) => {
    // When the current commit is the first version, reset the entire app state
    if (commit.type === "ai_create") {
      reset();
    } else {
      // Otherwise, remove current commit from commits
      removeCommit(commit.hash);

      // Revert to parent commit
      const parentCommitHash = commit.parentHash;
      if (parentCommitHash) {
        setHead(parentCommitHash);
      } else {
        throw new Error("Parent commit not found");
      }

      setAppState(AppState.CODE_READY);
    }
  };

  function connectGenerationTask(
    commit: Commit,
    mode: "start" | "resume",
    taskId: string,
    params?: Omit<GenerationRequest, "variantHistory">
  ) {
    const pendingSession = loadPendingTaskSession();
    const existingCommitState = useProjectStore.getState().commits[commit.hash];
    const preexistingAgentEventIds = new Set<string>();
    for (const variant of existingCommitState?.variants || []) {
      for (const event of variant.agentEvents || []) {
        preexistingAgentEventIds.add(event.id);
      }
    }
    const preexistingActivityEventIds = new Set(
      useActivityStore.getState().events.map((event) => event.id)
    );
    const earliestRequestStartedAt = commit.variants.reduce<number | undefined>(
      (earliest, variant) => {
        if (variant.requestStartedAt === undefined) {
          return earliest;
        }
        return earliest === undefined
          ? variant.requestStartedAt
          : Math.min(earliest, variant.requestStartedAt);
      },
      undefined
    );
    const resumedStartedAt =
      pendingSession?.taskId === taskId
        ? pendingSession.startedAt
        : earliestRequestStartedAt;

    if (mode === "resume") {
      resumeCommitGenerationState(commit.hash, resumedStartedAt);
      resetExecutionConsoles();
    }

    setAppState(AppState.CODING);
    activeTaskIdRef.current = taskId;
    savePendingTaskSession({
      taskId,
      commitHash: commit.hash,
      projectId: currentProjectId,
      startedAt:
        resumedStartedAt ??
        earliestRequestStartedAt ??
        new Date(commit.dateCreated).getTime(),
    });

    lastThinkingEventIdRef.current = {};
    lastAssistantEventIdRef.current = {};
    lastToolEventIdRef.current = {};

    const finishThinkingEvent = (
      variantIndex: number,
      status: "complete" | "error"
    ) => {
      const eventId = lastThinkingEventIdRef.current[variantIndex];
      if (!eventId) return;
      finishAgentEvent(commit.hash, variantIndex, eventId, {
        status,
        endedAt: Date.now(),
      });
      delete lastThinkingEventIdRef.current[variantIndex];
    };

    const finishAssistantEvent = (
      variantIndex: number,
      status: "complete" | "error"
    ) => {
      const eventId = lastAssistantEventIdRef.current[variantIndex];
      if (!eventId) return;
      finishAgentEvent(commit.hash, variantIndex, eventId, {
        status,
        endedAt: Date.now(),
      });
      delete lastAssistantEventIdRef.current[variantIndex];
    };

    const finishToolEvent = (
      variantIndex: number,
      status: "complete" | "error"
    ) => {
      const eventId = lastToolEventIdRef.current[variantIndex];
      if (!eventId) return;
      finishAgentEvent(commit.hash, variantIndex, eventId, {
        status,
        endedAt: Date.now(),
      });
      delete lastToolEventIdRef.current[variantIndex];
    };

    const finishInFlightEvents = (status: "complete" | "error") => {
      Object.keys(lastThinkingEventIdRef.current).forEach((key) => {
        finishThinkingEvent(Number(key), status);
      });
      Object.keys(lastAssistantEventIdRef.current).forEach((key) => {
        finishAssistantEvent(Number(key), status);
      });
      Object.keys(lastToolEventIdRef.current).forEach((key) => {
        finishToolEvent(Number(key), status);
      });
    };

    const activityThinkingIds: Record<number, string> = {};
    const activityAssistantIds: Record<number, string> = {};

    const hadAgentEventBeforeResume = (eventId: string) =>
      mode === "resume" && preexistingAgentEventIds.has(eventId);
    const hadActivityEventBeforeResume = (eventId: string) =>
      mode === "resume" && preexistingActivityEventIds.has(eventId);

    generateCode(
      wsRef,
      mode === "start" && params
        ? {
            action: "start",
            taskId,
            params: { ...params, ...settings },
          }
        : {
            action: "resume",
            taskId,
          },
      {
        onChange: (token, variantIndex) => {
          appendCommitCode(commit.hash, variantIndex, token);
        },
        onSetCode: (code, variantIndex) => {
          setCommitCode(commit.hash, variantIndex, code);
        },
        onStatusUpdate: (line, variantIndex, eventId, replay) => {
          const isHeartbeatLine =
            line === "Task is still running in the background.";
          if (isHeartbeatLine) {
            return;
          }
          const activityEventId = eventId || `status-${variantIndex}-${line}`;
          if (!(replay && hadActivityEventBeforeResume(activityEventId))) {
            appendExecutionConsole(variantIndex, line);
          }
          useActivityStore.getState().addEvent({
            id: activityEventId,
            type: "status",
            label: line,
            content: "",
            variantIndex,
            createdAt: Date.now(),
            isStreaming: false,
          });
        },
        onVariantComplete: (variantIndex, eventId, replay) => {
          updateVariantStatus(commit.hash, variantIndex, "complete");
          const liveCommit = useProjectStore.getState().commits[commit.hash];
          const selectedIndex = liveCommit?.selectedVariantIndex ?? 0;
          const selectedStatus = liveCommit?.variants[selectedIndex]?.status;
          if (selectedStatus !== "complete") {
            updateSelectedVariantIndex(commit.hash, variantIndex);
          }
          const thinkingId = activityThinkingIds[variantIndex];
          if (thinkingId) {
            useActivityStore.getState().finishEvent(thinkingId);
            delete activityThinkingIds[variantIndex];
          }
          const assistantId = activityAssistantIds[variantIndex];
          if (assistantId) {
            useActivityStore.getState().finishEvent(assistantId);
            delete activityAssistantIds[variantIndex];
          }
          const activityEventId = eventId || `vc-${variantIndex}`;
          useActivityStore.getState().addEvent({
            id: activityEventId,
            type: "variantComplete",
            label: `Option ${variantIndex + 1} complete`,
            content: "",
            variantIndex,
            createdAt: Date.now(),
            isStreaming: false,
          });
          if (!(replay && hadActivityEventBeforeResume(activityEventId))) {
            toast.success(`Option ${variantIndex + 1} is ready`);
          }
          const currentCode =
            useProjectStore.getState().commits[commit.hash]?.variants[variantIndex]
              ?.code || "";
          if (currentCode.trim().length > 0) {
            appendVariantHistoryMessage(
              commit.hash,
              variantIndex,
              buildAssistantHistoryMessage(currentCode)
            );
          }
          finishThinkingEvent(variantIndex, "complete");
          finishAssistantEvent(variantIndex, "complete");
          finishToolEvent(variantIndex, "complete");
          if (commit.type === "ai_edit") {
            const {
              updateInstruction: currentInstruction,
              updateImages: currentImages,
            } = useAppStore.getState();
            const instructionUnchanged =
              currentInstruction === commit.inputs.text;
            const imagesUnchanged =
              currentImages.length === commit.inputs.images.length &&
              currentImages.every(
                (image, index) => image === commit.inputs.images[index]
              );

            if (instructionUnchanged && imagesUnchanged) {
              setUpdateInstruction("");
              setUpdateImages([]);
            }
          }
        },
        onVariantError: (variantIndex, error, eventId, replay) => {
          updateVariantStatus(commit.hash, variantIndex, "error", error);
          finishThinkingEvent(variantIndex, "error");
          finishAssistantEvent(variantIndex, "error");
          finishToolEvent(variantIndex, "error");
          const thinkingId = activityThinkingIds[variantIndex];
          if (thinkingId) {
            useActivityStore.getState().finishEvent(thinkingId);
            delete activityThinkingIds[variantIndex];
          }
          const assistantId = activityAssistantIds[variantIndex];
          if (assistantId) {
            useActivityStore.getState().finishEvent(assistantId);
            delete activityAssistantIds[variantIndex];
          }
          const activityEventId = eventId || `ve-${variantIndex}-${error.slice(0, 20)}`;
          if (!(replay && hadActivityEventBeforeResume(activityEventId))) {
            useActivityStore.getState().addEvent({
              id: activityEventId,
              type: "variantError",
              label: `Option ${variantIndex + 1} failed: ${error.slice(0, 80)}`,
              content: "",
              variantIndex,
              createdAt: Date.now(),
              isStreaming: false,
            });
          }
        },
        onVariantCount: (count) => {
          resizeVariants(commit.hash, count);
        },
        onVariantModels: (models) => {
          setVariantModels(commit.hash, models);
        },
        onThinking: (content, variantIndex, eventId, replay) => {
          if (!eventId) return;
          lastThinkingEventIdRef.current[variantIndex] = eventId;
          startAgentEvent(commit.hash, variantIndex, {
            id: eventId,
            type: "thinking",
            status: "running",
            startedAt: Date.now(),
          });
          if (!(replay && hadAgentEventBeforeResume(eventId))) {
            appendAgentEventContent(commit.hash, variantIndex, eventId, content);
          }
          const existingId = activityThinkingIds[variantIndex];
          if (
            existingId &&
            existingId === `activity-think-${variantIndex}-${eventId}`
          ) {
            if (!(replay && hadActivityEventBeforeResume(existingId))) {
              useActivityStore.getState().appendContent(existingId, content);
            }
          } else {
            if (existingId) {
              useActivityStore.getState().finishEvent(existingId);
            }
            const actId = `activity-think-${variantIndex}-${eventId}`;
            activityThinkingIds[variantIndex] = actId;
            if (!(replay && hadActivityEventBeforeResume(actId))) {
              useActivityStore.getState().addEvent({
                id: actId,
                type: "thinking",
                label: "Thinking...",
                content,
                variantIndex,
                createdAt: Date.now(),
                isStreaming: !replay,
              });
            }
          }
        },
        onAssistant: (content, variantIndex, eventId, replay) => {
          if (!eventId) return;
          lastAssistantEventIdRef.current[variantIndex] = eventId;
          startAgentEvent(commit.hash, variantIndex, {
            id: eventId,
            type: "assistant",
            status: "running",
            startedAt: Date.now(),
          });
          if (!(replay && hadAgentEventBeforeResume(eventId))) {
            appendAgentEventContent(commit.hash, variantIndex, eventId, content);
          }
          const existingId = activityAssistantIds[variantIndex];
          if (
            existingId &&
            existingId === `activity-asst-${variantIndex}-${eventId}`
          ) {
            if (!(replay && hadActivityEventBeforeResume(existingId))) {
              useActivityStore.getState().appendContent(existingId, content);
            }
          } else {
            if (existingId) {
              useActivityStore.getState().finishEvent(existingId);
            }
            const actId = `activity-asst-${variantIndex}-${eventId}`;
            activityAssistantIds[variantIndex] = actId;
            if (!(replay && hadActivityEventBeforeResume(actId))) {
              useActivityStore.getState().addEvent({
                id: actId,
                type: "assistant",
                label: "Assistant",
                content,
                variantIndex,
                createdAt: Date.now(),
                isStreaming: !replay,
              });
            }
          }
        },
        onToolStart: (data, variantIndex, eventId, replay) => {
          if (!eventId) return;
          const lastThinking = lastThinkingEventIdRef.current[variantIndex];
          if (lastThinking && lastThinking !== eventId) {
            finishThinkingEvent(variantIndex, "complete");
          }
          const lastAssistant = lastAssistantEventIdRef.current[variantIndex];
          if (lastAssistant && lastAssistant !== eventId) {
            finishAssistantEvent(variantIndex, "complete");
          }
          startAgentEvent(commit.hash, variantIndex, {
            id: eventId,
            type: "tool",
            status: "running",
            toolName: data?.name,
            input: data?.input,
            startedAt: Date.now(),
          });
          lastToolEventIdRef.current[variantIndex] = eventId;
          const thinkingId = activityThinkingIds[variantIndex];
          if (thinkingId) {
            useActivityStore.getState().finishEvent(thinkingId, {
              label: "Thought",
            });
            delete activityThinkingIds[variantIndex];
          }
          const assistantId = activityAssistantIds[variantIndex];
          if (assistantId) {
            useActivityStore.getState().finishEvent(assistantId);
            delete activityAssistantIds[variantIndex];
          }
          const actToolId = `activity-tool-${variantIndex}-${eventId}`;
          if (!(replay && hadActivityEventBeforeResume(actToolId))) {
            useActivityStore.getState().addEvent({
              id: actToolId,
              type: "toolStart",
              label: data?.name ? `Running ${data.name}` : "Running tool",
              content: "",
              variantIndex,
              createdAt: Date.now(),
              isStreaming: !replay,
            });
          }
        },
        onToolProgress: (data, variantIndex, eventId, replay) => {
          if (!eventId || !data?.message) return;
          if (!(replay && hadAgentEventBeforeResume(eventId))) {
            appendAgentEventContent(
              commit.hash,
              variantIndex,
              eventId,
              `${data.message}\n`
            );
          }
          const actToolId = `activity-tool-${variantIndex}-${eventId}`;
          if (!(replay && hadActivityEventBeforeResume(actToolId))) {
            useActivityStore.getState().appendContent(
              actToolId,
              `${data.message}\n`
            );
          }
        },
        onToolResult: (data, variantIndex, eventId, replay) => {
          if (!eventId) return;
          finishAgentEvent(commit.hash, variantIndex, eventId, {
            status: data?.ok === false ? "error" : "complete",
            output: data?.output,
            endedAt: Date.now(),
          });
          if (lastToolEventIdRef.current[variantIndex] === eventId) {
            delete lastToolEventIdRef.current[variantIndex];
          }
          const actToolId = `activity-tool-${variantIndex}-${eventId}`;
          const isError = data?.ok === false;
          if (!(replay && hadActivityEventBeforeResume(actToolId))) {
            useActivityStore.getState().finishEvent(actToolId, {
              type: isError ? "toolError" : "toolComplete",
              label: isError ? "Tool failed" : "Tool completed",
            });
          }
        },
        onCancel: (reason, errorMessage) => {
          clearActiveTask();
          finishInFlightEvents(reason === "request_failed" ? "error" : "complete");

          if (
            (reason === "user_cancelled" || reason === "request_failed") &&
            preserveCompletedCommit(commit.hash)
          ) {
            return;
          }

          if (reason === "request_failed" && commit.type === "ai_create") {
            const latestCreateCommit =
              useProjectStore.getState().commits[commit.hash];
            latestCreateCommit?.variants.forEach((variant, variantIndex) => {
              if (variant.status === "generating") {
                updateVariantStatus(
                  commit.hash,
                  variantIndex,
                  "error",
                  errorMessage || "Generation failed. Please retry."
                );
              }
            });
            setAppState(AppState.CODE_READY);
            return;
          }

          cancelCodeGenerationAndReset(commit);
        },
        onDisconnect: (interruptedTaskId) => {
          if (activeTaskIdRef.current !== interruptedTaskId) {
            return;
          }

          if (reconnectTimeoutRef.current !== null) {
            window.clearTimeout(reconnectTimeoutRef.current);
          }

          useActivityStore.getState().addEvent({
            id: `resume-${interruptedTaskId}`,
            type: "status",
            label: "Connection interrupted. Resuming task...",
            content: "",
            variantIndex: 0,
            createdAt: Date.now(),
            isStreaming: false,
          });

          if (document.visibilityState === "visible") {
            reconnectTimeoutRef.current = window.setTimeout(() => {
              const pending = loadPendingTaskSession();
              const latestCommit =
                useProjectStore.getState().commits[commit.hash];
              if (!pending || !latestCommit) {
                clearActiveTask();
                return;
              }
              connectGenerationTask(
                latestCommit,
                "resume",
                interruptedTaskId
              );
            }, 1500);
          }
        },
        onComplete: () => {
          clearActiveTask();
          finishInFlightEvents("complete");
          setAppState(AppState.CODE_READY);
        },
      }
    );
  }

  const openSavedProject = useCallback(async (projectId: string) => {
    if (
      wsRef.current &&
      wsRef.current.readyState !== WebSocket.CLOSED
    ) {
      try {
        wsRef.current.close(USER_CLOSE_WEB_SOCKET_CODE);
      } catch {}
    }
    wsRef.current = null;
    clearActiveTask();

    const cached = loadCachedProjectState<PersistedProjectState>(projectId);
    const useCachedOnly =
      cached &&
      cached.project.taskStatus !== "running" &&
      cached.project.taskStatus !== "pending" &&
      Date.now() - cached.cachedAt < 60_000;

    let pendingTaskSession: PendingTaskSession | null = null;

    if (cached) {
      pendingTaskSession = applyPersistedProjectState(projectId, cached.state);
    }

    let loaded = null;
    if (!useCachedOnly) {
      loaded = await loadProjectState(projectId);
      if (!loaded && !cached) {
        toast.error("Could not open that saved session.");
        return false;
      }
      if (loaded) {
        pendingTaskSession = applyPersistedProjectState(
          projectId,
          loaded.state as PersistedProjectState
        );
        cacheProjectSnapshot(
          projectId,
          loaded.state as PersistedProjectState,
          loaded.project
        );
      }
    }

    hasHydratedRemoteProjectRef.current = true;
    setIsHistoryOpen(false);
    setIsVersionHistoryOpen(false);
    setIsSettingsOpen(false);
    setMobilePane("preview");

    if (pendingTaskSession) {
      const pendingCommit =
        useProjectStore.getState().commits[pendingTaskSession.commitHash];
      if (pendingCommit) {
        connectGenerationTask(pendingCommit, "resume", pendingTaskSession.taskId);
      }
    }

    toast.success("Opened saved session");
    return true;
  }, [applyPersistedProjectState, cacheProjectSnapshot]);

  const deleteSavedProject = useCallback(async (projectId: string) => {
    const deleted = await deleteProjectApi(projectId);
    if (!deleted) {
      toast.error("Could not delete that session.");
      return false;
    }
    removeCachedProject(projectId);

    if (currentProjectId === projectId) {
      if (
        wsRef.current &&
        wsRef.current.readyState !== WebSocket.CLOSED
      ) {
        try {
          wsRef.current.close(USER_CLOSE_WEB_SOCKET_CODE);
        } catch {}
      }
      reset();
      setIsHistoryOpen(true);
      setIsVersionHistoryOpen(false);
      setIsSettingsOpen(false);
      setMobilePane("chat");
    }

    toast.success("Deleted session");
    return true;
  }, [currentProjectId]);

  function doGenerateCode(params: GenerationRequest) {
    resetExecutionConsoles();
    useActivityStore.getState().clearEvents();
    setAppState(AppState.CODING);

    const { variantHistory, ...requestParams } = params;

    const initialVariantCount =
      requestParams.generationType === "create" ? 4 : 2;
    const baseCommitObject = {
      variants: Array(initialVariantCount)
        .fill(null)
        .map(() => ({
          code: "",
          history: cloneVariantHistory(variantHistory),
        })),
    };

    const commitInputObject =
      requestParams.generationType === "create"
        ? {
            ...baseCommitObject,
            type: "ai_create" as const,
            parentHash: null,
            inputs: requestParams.prompt,
          }
        : {
            ...baseCommitObject,
            type: "ai_edit" as const,
            parentHash: head,
            inputs: requestParams.prompt,
          };

    const commit = createCommit(commitInputObject);
    addCommit(commit);
    setHead(commit.hash);

    connectGenerationTask(commit, "start", nanoid(), requestParams);
  }

  useEffect(() => {
    if (authLoading || !isLoggedIn || hasHydratedRemoteProjectRef.current) {
      return;
    }

    const localCommits = Object.keys(useProjectStore.getState().commits);
    if (localCommits.length > 0) {
      hasHydratedRemoteProjectRef.current = true;
      return;
    }

    let cancelled = false;

    void (async () => {
      const cachedProjects = loadCachedProjects();
      const cachedCurrent =
        (currentProjectId
          ? loadCachedProjectState<PersistedProjectState>(currentProjectId)
          : null) ||
        (cachedProjects[0]
          ? loadCachedProjectState<PersistedProjectState>(cachedProjects[0].id)
          : null);

      if (cachedCurrent && !cancelled) {
        const pendingTaskSession = applyPersistedProjectState(
          cachedCurrent.project.id,
          cachedCurrent.state
        );
        if (pendingTaskSession) {
          const pendingCommit =
            useProjectStore.getState().commits[pendingTaskSession.commitHash];
          if (pendingCommit) {
            connectGenerationTask(
              pendingCommit,
              "resume",
              pendingTaskSession.taskId
            );
          }
        }
      }

      const shouldFetchRemote =
        !cachedCurrent ||
        Date.now() - cachedCurrent.cachedAt > 60_000 ||
        cachedCurrent.project.taskStatus === "running" ||
        cachedCurrent.project.taskStatus === "pending";

      if (!shouldFetchRemote) {
        hasHydratedRemoteProjectRef.current = true;
        return;
      }

      const projects = await fetchProjects();
      if (cancelled) return;

      const latestProject = [...projects].sort((a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      )[0];

      if (!latestProject) {
        hasHydratedRemoteProjectRef.current = true;
        return;
      }

      const loaded = await loadProjectState(latestProject.id);
      if (cancelled || !loaded) {
        hasHydratedRemoteProjectRef.current = true;
        return;
      }
      const pendingTaskSession = applyPersistedProjectState(
        latestProject.id,
        loaded.state as PersistedProjectState
      );
      cacheProjectSnapshot(
        latestProject.id,
        loaded.state as PersistedProjectState,
        latestProject
      );
      if (pendingTaskSession) {
        const pendingCommit =
          useProjectStore.getState().commits[pendingTaskSession.commitHash];
        if (pendingCommit) {
          connectGenerationTask(
            pendingCommit,
            "resume",
            pendingTaskSession.taskId
          );
        }
      }

      hasHydratedRemoteProjectRef.current = true;
    })();

    return () => {
      cancelled = true;
    };
  }, [applyPersistedProjectState, authLoading, cacheProjectSnapshot, currentProjectId, isLoggedIn]);

  useEffect(() => {
    const resumePendingTask = () => {
      if (authLoading || document.visibilityState === "hidden") {
        return;
      }

      if (
        wsRef.current &&
        wsRef.current.readyState !== WebSocket.CLOSED
      ) {
        return;
      }

      const pendingTask = loadPendingTaskSession();
      if (!pendingTask) {
        return;
      }

      const pendingCommit =
        useProjectStore.getState().commits[pendingTask.commitHash];

      if (!pendingCommit) {
        clearActiveTask();
        return;
      }

      connectGenerationTask(
        pendingCommit,
        "resume",
        pendingTask.taskId
      );
    };

    resumePendingTask();
    window.addEventListener("focus", resumePendingTask);
    document.addEventListener("visibilitychange", resumePendingTask);

    return () => {
      window.removeEventListener("focus", resumePendingTask);
      document.removeEventListener("visibilitychange", resumePendingTask);
      if (reconnectTimeoutRef.current !== null) {
        window.clearTimeout(reconnectTimeoutRef.current);
      }
    };
  }, [authLoading]);

  useEffect(() => {
    currentProjectIdRef.current = currentProjectId;
  }, [currentProjectId]);

  const persistCurrentProject = useCallback(async () => {
    if (authLoading || !isLoggedIn) {
      return;
    }

    const latestProjectState = useProjectStore.getState();
    const commitCount = Object.keys(latestProjectState.commits).length;
    if (commitCount === 0) {
      return;
    }

    if (saveInFlightRef.current) {
      saveQueuedRef.current = true;
      return;
    }

    saveInFlightRef.current = true;
    try {
      const latestAppState = useAppStore.getState();
      const pendingTaskSession = loadPendingTaskSession();
      const effectiveProjectId =
        currentProjectIdRef.current ?? pendingTaskSession?.projectId ?? null;
      const state: PersistedProjectState = {
        projectStore: {
          inputMode: latestProjectState.inputMode,
          referenceImages: latestProjectState.referenceImages,
          initialPrompt: latestProjectState.initialPrompt,
          assetsById: latestProjectState.assetsById,
          commits: latestProjectState.commits,
          head: latestProjectState.head,
          latestCommitHash: latestProjectState.latestCommitHash,
          executionConsoles: latestProjectState.executionConsoles,
        },
        appStore: {
          appState: latestAppState.appState,
          updateInstruction: latestAppState.updateInstruction,
          updateImages: latestAppState.updateImages,
          inSelectAndEditMode: latestAppState.inSelectAndEditMode,
        },
        pendingTaskSession,
        savedAt: Date.now(),
      };

      if (effectiveProjectId) {
        cacheProjectSnapshot(effectiveProjectId, state);
      }

      const projectId = await saveProjectState(
        effectiveProjectId,
        buildProjectTitle(
          latestProjectState.commits,
          latestProjectState.latestCommitHash
        ),
        settings.generatedCodeConfig,
        state
      );

      if (projectId) {
        currentProjectIdRef.current = projectId;
        setCurrentProjectId(projectId);
        cacheProjectSnapshot(projectId, state, {
          taskStatus:
            latestAppState.appState === AppState.CODING ? "running" : null,
          pendingTaskId: pendingTaskSession?.taskId ?? null,
        });
        const currentPendingTask = loadPendingTaskSession();
        if (currentPendingTask && currentPendingTask.projectId !== projectId) {
          savePendingTaskSession({ ...currentPendingTask, projectId });
        }
      }
    } finally {
      saveInFlightRef.current = false;
      if (saveQueuedRef.current) {
        saveQueuedRef.current = false;
        void persistCurrentProject();
      }
    }
  }, [
    authLoading,
    cacheProjectSnapshot,
    isLoggedIn,
    settings.generatedCodeConfig,
    setCurrentProjectId,
  ]);

  useEffect(() => {
    if (authLoading || !isLoggedIn) {
      return;
    }

    const projectState = useProjectStore.getState();
    const commitCount = Object.keys(projectState.commits).length;
    if (commitCount === 0) {
      return;
    }

    if (saveProjectTimeoutRef.current !== null) {
      window.clearTimeout(saveProjectTimeoutRef.current);
    }
    if (localCacheTimeoutRef.current !== null) {
      window.clearTimeout(localCacheTimeoutRef.current);
    }

    localCacheTimeoutRef.current = window.setTimeout(() => {
      const pendingTaskSession = loadPendingTaskSession();
      const effectiveProjectId =
        currentProjectIdRef.current ?? pendingTaskSession?.projectId ?? null;
      if (!effectiveProjectId) {
        return;
      }

      const latestProjectState = useProjectStore.getState();
      const latestAppState = useAppStore.getState();
      const state: PersistedProjectState = {
        projectStore: {
          inputMode: latestProjectState.inputMode,
          referenceImages: latestProjectState.referenceImages,
          initialPrompt: latestProjectState.initialPrompt,
          assetsById: latestProjectState.assetsById,
          commits: latestProjectState.commits,
          head: latestProjectState.head,
          latestCommitHash: latestProjectState.latestCommitHash,
          executionConsoles: latestProjectState.executionConsoles,
        },
        appStore: {
          appState: latestAppState.appState,
          updateInstruction: latestAppState.updateInstruction,
          updateImages: latestAppState.updateImages,
          inSelectAndEditMode: latestAppState.inSelectAndEditMode,
        },
        pendingTaskSession,
        savedAt: Date.now(),
      };
      cacheProjectSnapshot(effectiveProjectId, state);
    }, 600);

    const remoteSaveDelay =
      currentProjectIdRef.current || loadPendingTaskSession()?.projectId
        ? appState === AppState.CODING
          ? 12000
          : 4000
        : 2000;

    saveProjectTimeoutRef.current = window.setTimeout(() => {
      void persistCurrentProject();
    }, remoteSaveDelay);

    return () => {
      if (saveProjectTimeoutRef.current !== null) {
        window.clearTimeout(saveProjectTimeoutRef.current);
        saveProjectTimeoutRef.current = null;
      }
      if (localCacheTimeoutRef.current !== null) {
        window.clearTimeout(localCacheTimeoutRef.current);
        localCacheTimeoutRef.current = null;
      }
    };
  }, [
    authLoading,
    isLoggedIn,
    commits,
    head,
    appState,
    currentProjectId,
    cacheProjectSnapshot,
    persistCurrentProject,
  ]);

  // Initial version creation
  function doCreate(
    referenceImages: string[],
    inputMode: "image" | "video",
    textPrompt: string = ""
  ) {
    // Reset any existing state
    reset();

    // Set the input states
    setReferenceImages(referenceImages);
    setInputMode(inputMode);

    // Kick off the code generation
    if (referenceImages.length > 0) {
      const media =
        inputMode === "video" ? [referenceImages[0]] : referenceImages;
      const imageAssetIds =
        inputMode === "image"
          ? registerAssetIds(
              "image",
              media,
              getAssetsById,
              upsertPromptAssets,
              nanoid
            )
          : [];
      const videoAssetIds =
        inputMode === "video"
          ? registerAssetIds(
              "video",
              media,
              getAssetsById,
              upsertPromptAssets,
              nanoid
            )
          : [];
      const variantHistory = [
        buildUserHistoryMessage(textPrompt, imageAssetIds, videoAssetIds),
      ];
      doGenerateCode({
        generationType: "create",
        inputMode,
        prompt: {
          text: textPrompt,
          images: inputMode === "image" ? media : [],
          videos: inputMode === "video" ? media : [],
        },
        variantHistory,
      });
    }
  }

  function doCreateFromText(text: string) {
    // Reset any existing state
    reset();

    setInputMode("text");
    setInitialPrompt(text);
    doGenerateCode({
      generationType: "create",
      inputMode: "text",
      prompt: { text, images: [], videos: [] },
      variantHistory: [buildUserHistoryMessage(text)],
    });
  }

  // Subsequent updates
  async function doUpdate(updateInstruction: string) {
    if (updateInstruction.trim() === "") {
      toast.error("Please include some instructions for AI on what to update.");
      return;
    }

    if (head === null) {
      toast.error(
        "No current version set. Contact support or open a Github issue."
      );
      throw new Error("Update called with no head");
    }

    const currentCommit = commits[head];
    const currentCode =
      currentCommit?.variants[currentCommit.selectedVariantIndex]?.code || "";
    const optionCodes = currentCommit?.variants.map(
      (variant) => variant.code || ""
    );

    let modifiedUpdateInstruction = updateInstruction;
    let selectedElementHtml: string | undefined;

    // Send in a reference to the selected element if it exists
    if (selectedElement) {
      const elementHtml = removeHighlight(selectedElement).outerHTML;
      selectedElementHtml = elementHtml;
      modifiedUpdateInstruction =
        updateInstruction +
        " referring to this element specifically: " +
        elementHtml;
      setSelectedElement(null);
    }

    const selectedVariant = currentCommit.variants[currentCommit.selectedVariantIndex];
    const baseVariantHistory = selectedVariant.history;
    const updateImageAssetIds = registerAssetIds(
      "image",
      updateImages,
      getAssetsById,
      upsertPromptAssets,
      nanoid
    );
    const updatedVariantHistory = [
      ...cloneVariantHistory(baseVariantHistory),
      buildUserHistoryMessage(modifiedUpdateInstruction, updateImageAssetIds),
    ];
    const shouldBootstrapFromFileState =
      baseVariantHistory.length === 0 && currentCode.trim().length > 0;
    const updatedHistory = shouldBootstrapFromFileState
      ? []
      : toRequestHistory(updatedVariantHistory, getAssetsById);

    doGenerateCode({
      generationType: "update",
      inputMode,
      prompt: {
        text: updateInstruction,
        images: updateImages,
        videos: [],
        selectedElementHtml,
      },
      history: updatedHistory,
      optionCodes,
      variantHistory: updatedVariantHistory,
      fileState: currentCode
        ? {
            path: "index.html",
            content: currentCode,
          }
        : undefined,
    });
  }


  function setStack(stack: Stack) {
    setSettings((prev) => ({
      ...prev,
      generatedCodeConfig: stack,
    }));
  }

  function importFromCode(code: string, stack: Stack) {
    // Reset any existing state
    reset();

    // Set up this project
    setStack(stack);

    // Create a new commit and set it as the head
    const commit = createCommit({
      type: "code_create",
      parentHash: null,
      variants: [{ code, history: [] }],
      inputs: null,
    });
    addCommit(commit);
    setHead(commit.hash);

    // Set the app state
    setAppState(AppState.CODE_READY);
  }

  const showContentPanel =
    appState === AppState.CODING ||
    appState === AppState.CODE_READY ||
    isHistoryOpen ||
    isVersionHistoryOpen;
  const isCodingOrReady =
    appState === AppState.CODING || appState === AppState.CODE_READY;
  const showMobileChatPane = showContentPanel && mobilePane === "chat";

  // Show login dialog if not authenticated
  if (authLoading) {
    return (
      <div className="flex h-[100svh] items-center justify-center bg-[#f5f5f5] dark:bg-[#0d1424]">
        <div className="text-gray-400 dark:text-gray-500 text-sm font-sans">Loading...</div>
      </div>
    );
  }

  return (
    <div className="dark:text-[#f4f6ff] text-[#222222] mirrorfast-bg glass-root flex h-[100svh] min-h-[100svh] w-full min-w-0 flex-col overflow-hidden font-sans lg:h-screen lg:flex-row">
      <LoginDialog open={!isLoggedIn} />
      <div
        aria-hidden={!isLoggedIn}
        className={
          isLoggedIn
            ? "contents"
            : "contents pointer-events-none select-none opacity-35 blur-[2px]"
        }
      >
        {/* Icon strip - always visible */}
        <div className="z-50 shrink-0 lg:flex lg:h-full lg:w-16 lg:flex-col">
          <IconStrip
            isHistoryOpen={isHistoryOpen}
            isEditorOpen={!isHistoryOpen && !isVersionHistoryOpen && !isSettingsOpen}
            isSettingsOpen={isSettingsOpen}
            showHistory={isLoggedIn}
            showEditor={isCodingOrReady}
            onToggleHistory={() => {
              setIsHistoryOpen((prev) => !prev);
              setIsVersionHistoryOpen(false);
              setIsSettingsOpen(false);
              setMobilePane("chat");
            }}
            onToggleEditor={() => {
              setIsHistoryOpen(false);
              setIsVersionHistoryOpen(false);
              setIsSettingsOpen(false);
              setMobilePane("preview");
            }}
            onLogoClick={() => {
              setIsHistoryOpen(false);
              setIsVersionHistoryOpen(false);
              setIsSettingsOpen(false);
              setMobilePane("preview");
            }}
            onNewProject={() => {
              reset();
              setIsHistoryOpen(false);
              setIsVersionHistoryOpen(false);
              setIsSettingsOpen(false);
              setMobilePane("preview");
            }}
            onOpenSettings={() => {
              setIsSettingsOpen(true);
              setIsHistoryOpen(false);
              setIsVersionHistoryOpen(false);
            }}
          />
        </div>

        {isCodingOrReady && !isSettingsOpen && !isHistoryOpen && !isVersionHistoryOpen && (
          <div className="border-b border-white/10 dark:border-white/5 bg-white/60 dark:bg-[#131b2b]/80 backdrop-blur-lg px-4 py-2 lg:hidden">
            <div className="grid grid-cols-2 rounded-xl bg-gray-100/80 p-1 dark:bg-[#1b2435]/80">
              <button
                onClick={() => setMobilePane("chat")}
                className={`rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  mobilePane === "chat"
                    ? "bg-white text-[#222222] shadow-sm dark:bg-[#222d41] dark:text-[#e8ecff]"
                    : "text-gray-500 dark:text-gray-400"
                }`}
              >
                Chat
              </button>
              <button
                onClick={() => {
                  setIsHistoryOpen(false);
                  setMobilePane("preview");
                }}
                className={`rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  mobilePane === "preview"
                    ? "bg-white text-[#222222] shadow-sm dark:bg-[#222d41] dark:text-[#e8ecff]"
                    : "text-gray-500 dark:text-gray-400"
                }`}
              >
                Preview
              </button>
            </div>
          </div>
        )}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
        {/* Content panel - shows sidebar, history, or editor */}
        {showContentPanel && !isSettingsOpen && (
          <aside
            className={`border-b border-white/10 dark:border-white/5 bg-white/80 dark:bg-[#1b2435]/80 backdrop-blur-xl dark:text-[#f4f6ff] shadow-[0_8px_20px_-2px_#1d21291a,0_32px_48px_-12px_#1d21291f] ${
              showMobileChatPane
                ? "flex min-h-0 min-w-0 flex-1 flex-col lg:max-w-[27rem] lg:basis-[27rem] lg:border-b-0 lg:border-r"
                : "hidden lg:flex lg:min-h-0 lg:w-[27rem] lg:shrink-0 lg:flex-col lg:border-r"
            } lg:border-white/10 lg:dark:border-white/5`}
          >
            {isHistoryOpen ? (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <div className="flex items-center justify-between border-b border-white/10 px-4 py-3 dark:border-white/5">
                  <h2 className="text-xs font-medium uppercase tracking-wider text-gray-400 dark:text-gray-500">
                    Sessions
                  </h2>
                  <button
                    onClick={() => setIsHistoryOpen(false)}
                    className="flex items-center gap-1 text-xs text-gray-500 transition-colors hover:text-gray-700 dark:text-gray-400 dark:hover:text-[#e8ecff]"
                  >
                    <LuChevronLeft className="h-3.5 w-3.5" />
                    Back to editor
                  </button>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 eigent-scrollbar">
                  <HistoryDisplay
                    currentProjectId={currentProjectId}
                    onOpenSavedProject={openSavedProject}
                    onDeleteSavedProject={deleteSavedProject}
                  />
                </div>
              </div>
            ) : isVersionHistoryOpen ? (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <div className="flex items-center justify-between border-b border-white/10 px-4 py-3 dark:border-white/5">
                  <h2 className="text-xs font-medium uppercase tracking-wider text-gray-400 dark:text-gray-500">
                    Versions
                  </h2>
                  <button
                    onClick={() => setIsVersionHistoryOpen(false)}
                    className="flex items-center gap-1 text-xs text-gray-500 transition-colors hover:text-gray-700 dark:text-gray-400 dark:hover:text-[#e8ecff]"
                  >
                    <LuChevronLeft className="h-3.5 w-3.5" />
                    Back to editor
                  </button>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 eigent-scrollbar">
                  <VersionHistory />
                </div>
              </div>
            ) : (
              <>
                {IS_RUNNING_ON_CLOUD && !settings.openAiApiKey && (
                  <div className="mt-4 px-6">
                    <OnboardingNote />
                  </div>
                )}

                {(appState === AppState.CODING ||
                  appState === AppState.CODE_READY) && (
                  <Sidebar
                    showSelectAndEditFeature={showSelectAndEditFeature}
                    doUpdate={doUpdate}
                    regenerate={regenerate}
                    cancelCodeGeneration={cancelCodeGeneration}
                    stopRemainingGenerations={stopRemainingGenerations}
                    onOpenVersions={() => {
                      setIsVersionHistoryOpen(true);
                      setIsHistoryOpen(false);
                      setMobilePane("chat");
                    }}
                  />
                )}
              </>
            )}
          </aside>
        )}

        <main
          className={`min-h-0 min-w-0 flex-1 ${
            isCodingOrReady && !isSettingsOpen && mobilePane === "chat"
              ? "hidden lg:flex"
              : "flex flex-col"
          }`}
        >
          {isSettingsOpen ? (
            <SettingsTab
              settings={settings}
              setSettings={setSettings}
              appTheme={appTheme}
              setAppTheme={setAppTheme}
            />
          ) : (
            <>
              {appState === AppState.INITIAL && (
                <StartPane
                  doCreate={doCreate}
                  doCreateFromText={doCreateFromText}
                  importFromCode={importFromCode}
                  settings={settings}
                  setSettings={setSettings}
                />
              )}

              {isCodingOrReady && (
                <PreviewPane
                  settings={settings}
                  onOpenVersions={() => {
                    setIsVersionHistoryOpen(true);
                    setIsHistoryOpen(false);
                    setMobilePane("chat");
                  }}
                />
              )}
            </>
          )}
        </main>
      </div>
      </div>
    </div>
  );
}

export default App;
