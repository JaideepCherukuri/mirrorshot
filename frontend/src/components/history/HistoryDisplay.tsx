import { useCallback, useEffect, useMemo, useState } from "react";
import {
  fetchProjects,
  useAuthStore,
  type ProjectInfo,
} from "../../lib/auth";
import {
  loadCachedProjects,
  saveCachedProjects,
} from "../../lib/session-cache";
import {
  LuFilm,
  LuImage,
  LuRefreshCw,
  LuTextCursor,
  LuTrash2,
} from "react-icons/lu";

interface HistoryDisplayProps {
  currentProjectId: string | null;
  onOpenSavedProject: (projectId: string) => Promise<boolean> | boolean;
  onDeleteSavedProject: (projectId: string) => Promise<boolean> | boolean;
}

function formatTaskLabel(status: ProjectInfo["taskStatus"]) {
  if (status === "running" || status === "pending") {
    return "Running";
  }
  if (status === "error") {
    return "Failed";
  }
  if (status === "cancelled") {
    return "Stopped";
  }
  return "Saved";
}

function InputModeIcon({ mode }: { mode?: ProjectInfo["inputMode"] }) {
  if (mode === "video") {
    return <LuFilm className="h-4 w-4" />;
  }
  if (mode === "text") {
    return <LuTextCursor className="h-4 w-4" />;
  }
  return <LuImage className="h-4 w-4" />;
}

function SessionPreview({ project }: { project: ProjectInfo }) {
  if (project.previewImage) {
    return (
      <img
        src={project.previewImage}
        alt={project.title}
        className="h-14 w-14 rounded-xl object-cover"
        draggable={false}
      />
    );
  }

  return (
    <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-black/5 text-gray-500 dark:bg-white/5 dark:text-gray-400">
      <InputModeIcon mode={project.inputMode} />
    </div>
  );
}

export default function HistoryDisplay({
  currentProjectId,
  onOpenSavedProject,
  onDeleteSavedProject,
}: HistoryDisplayProps) {
  const isLoggedIn = useAuthStore((state) => state.isLoggedIn);
  const [savedProjects, setSavedProjects] = useState<ProjectInfo[]>(
    () => loadCachedProjects()
  );
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [openingProjectId, setOpeningProjectId] = useState<string | null>(null);
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);

  const refreshProjects = useCallback(async () => {
    if (!isLoggedIn) {
      setSavedProjects([]);
      return;
    }

    setLoadingProjects(true);
    try {
      const projects = await fetchProjects();
      saveCachedProjects(projects);
      setSavedProjects(projects);
    } finally {
      setLoadingProjects(false);
    }
  }, [isLoggedIn]);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  useEffect(() => {
    if (!isLoggedIn) {
      return;
    }

    const interval = window.setInterval(() => {
      void refreshProjects();
    }, 60000);

    return () => window.clearInterval(interval);
  }, [isLoggedIn, refreshProjects]);

  const runningCount = useMemo(
    () =>
      savedProjects.filter(
        (project) =>
          project.taskStatus === "running" || project.taskStatus === "pending"
      ).length,
    [savedProjects]
  );

  const handleOpenProject = useCallback(
    async (projectId: string) => {
      setOpeningProjectId(projectId);
      try {
        await onOpenSavedProject(projectId);
        await refreshProjects();
      } finally {
        setOpeningProjectId(null);
      }
    },
    [onOpenSavedProject, refreshProjects]
  );

  const handleDeleteProject = useCallback(
    async (projectId: string) => {
      const confirmed = window.confirm(
        "Delete this session permanently?"
      );
      if (!confirmed) {
        return;
      }

      setDeletingProjectId(projectId);
      try {
        const deleted = await onDeleteSavedProject(projectId);
        if (deleted) {
          setSavedProjects((projects) =>
            projects.filter((project) => project.id !== projectId)
          );
        }
      } finally {
        setDeletingProjectId(null);
      }
    },
    [onDeleteSavedProject]
  );

  if (!isLoggedIn) {
    return null;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="rounded-2xl border border-gray-200 bg-white/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/40">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-gray-900 dark:text-white">
              Sessions
            </div>
            <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {runningCount > 0
                ? `${runningCount} session${runningCount === 1 ? "" : "s"} currently running`
                : "Open, resume, or delete saved sessions"}
            </div>
          </div>
          {loadingProjects && (
            <LuRefreshCw className="mt-0.5 h-4 w-4 animate-spin text-gray-400 dark:text-gray-500" />
          )}
        </div>
      </div>

      <div className="mt-3 flex min-h-0 flex-1 flex-col gap-2">
        {loadingProjects && savedProjects.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-gray-200 bg-white/60 px-4 py-8 text-center text-sm text-gray-500 dark:border-zinc-800 dark:bg-zinc-900/30 dark:text-gray-400">
            Loading sessions...
          </div>
        ) : savedProjects.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-gray-200 bg-white/60 px-4 py-8 text-center text-sm text-gray-500 dark:border-zinc-800 dark:bg-zinc-900/30 dark:text-gray-400">
            No saved sessions yet.
          </div>
        ) : (
          savedProjects.map((project) => {
            const isCurrent = project.id === currentProjectId;
            const isRunning =
              project.taskStatus === "running" || project.taskStatus === "pending";
            const isBusy =
              openingProjectId !== null || deletingProjectId !== null;

            return (
              <div
                key={project.id}
                className={`rounded-2xl border p-3 transition-colors ${
                  isCurrent
                    ? "border-blue-200 bg-blue-50/70 dark:border-blue-900/60 dark:bg-blue-950/20"
                    : "border-gray-200 bg-white/70 dark:border-zinc-800 dark:bg-zinc-900/40"
                }`}
              >
                <div className="flex items-start gap-3">
                  <SessionPreview project={project} />

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="truncate text-sm font-semibold text-gray-900 dark:text-white">
                        {project.title}
                      </div>
                      {isCurrent && (
                        <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-blue-700 dark:bg-blue-900/40 dark:text-blue-300">
                          Current
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                          isRunning
                            ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300"
                            : project.taskStatus === "error"
                              ? "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300"
                              : "bg-gray-100 text-gray-600 dark:bg-zinc-800 dark:text-gray-300"
                        }`}
                      >
                        {isRunning && (
                          <LuRefreshCw className="h-3 w-3 animate-spin" />
                        )}
                        {formatTaskLabel(project.taskStatus)}
                      </span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
                      <span>{new Date(project.updatedAt).toLocaleString()}</span>
                      <span className="uppercase tracking-wide">
                        {(project.inputMode || "image").replace("_", " ")}
                      </span>
                      <span className="uppercase tracking-wide">
                        {project.stack.replace("_", " ")}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => handleDeleteProject(project.id)}
                    disabled={isBusy}
                    className="inline-flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-medium text-gray-500 transition-colors hover:bg-black/5 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-50 dark:text-gray-400 dark:hover:bg-white/5 dark:hover:text-red-300"
                  >
                    <LuTrash2 className="h-3.5 w-3.5" />
                    {deletingProjectId === project.id ? "Deleting" : "Delete"}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenProject(project.id)}
                    disabled={isBusy}
                    className={`rounded-xl px-3 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                      isCurrent
                        ? "bg-black/5 text-gray-700 hover:bg-black/10 dark:bg-white/5 dark:text-gray-200 dark:hover:bg-white/10"
                        : "bg-[#155dfc] text-white hover:bg-[#155dfc]/90"
                    }`}
                  >
                    {openingProjectId === project.id
                      ? "Opening"
                      : isCurrent
                        ? "Open current"
                        : "Open session"}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
