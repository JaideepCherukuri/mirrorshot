const PENDING_TASK_STORAGE_KEY = "mirrorfast_pending_task";

export interface PendingTaskSession {
  taskId: string;
  commitHash: string;
  startedAt: number;
  projectId?: string | null;
}

export function savePendingTaskSession(session: PendingTaskSession) {
  localStorage.setItem(PENDING_TASK_STORAGE_KEY, JSON.stringify(session));
}

export function loadPendingTaskSession(): PendingTaskSession | null {
  const raw = localStorage.getItem(PENDING_TASK_STORAGE_KEY);
  if (!raw) return null;

  try {
    return JSON.parse(raw) as PendingTaskSession;
  } catch {
    localStorage.removeItem(PENDING_TASK_STORAGE_KEY);
    return null;
  }
}

export function clearPendingTaskSession() {
  localStorage.removeItem(PENDING_TASK_STORAGE_KEY);
}
