import { create } from "zustand";
import { HTTP_BACKEND_URL } from "../config";

// ---- Types ----

export interface AuthUser {
  id: string;
  email: string;
}

interface AuthState {
  user: AuthUser | null;
  token: string | null;
  isLoading: boolean;
  isLoggedIn: boolean;
  setAuth: (user: AuthUser, token: string) => void;
  clearAuth: () => void;
  setLoading: (loading: boolean) => void;
}

// ---- Store ----

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  token: null,
  isLoading: true,
  isLoggedIn: false,
  setAuth: (user, token) => {
    localStorage.setItem("mirrorfast_token", token);
    localStorage.setItem("mirrorfast_user", JSON.stringify(user));
    set({ user, token, isLoggedIn: true, isLoading: false });
  },
  clearAuth: () => {
    localStorage.removeItem("mirrorfast_token");
    localStorage.removeItem("mirrorfast_user");
    set({ user: null, token: null, isLoggedIn: false, isLoading: false });
  },
  setLoading: (loading) => set({ isLoading: loading }),
}));

// ---- Initialize from localStorage ----

export function initAuth() {
  const token = localStorage.getItem("mirrorfast_token");
  const userStr = localStorage.getItem("mirrorfast_user");

  if (token && userStr) {
    try {
      const user = JSON.parse(userStr) as AuthUser;
      // Verify token is still valid
      fetch(`${HTTP_BACKEND_URL}/api/auth/verify`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((res) => res.json())
        .then((data) => {
          if (data.ok) {
            useAuthStore.getState().setAuth(user, token);
          } else {
            useAuthStore.getState().clearAuth();
          }
        })
        .catch(() => {
          // Backend unreachable — trust local token for now
          useAuthStore.getState().setAuth(user, token);
        });
    } catch {
      useAuthStore.getState().clearAuth();
    }
  } else {
    useAuthStore.getState().setLoading(false);
  }
}

// ---- API calls ----

export async function login(
  email: string,
  password: string,
  isConfirming?: boolean,
): Promise<{ ok: boolean; needsConfirm?: boolean; error?: string }> {
  const res = await fetch(`${HTTP_BACKEND_URL}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, isConfirming }),
  });

  const data = await res.json();

  if (data.ok && data.token && data.user) {
    useAuthStore.getState().setAuth(data.user, data.token);
    return { ok: true };
  }

  if (data.needsConfirm) {
    return { ok: false, needsConfirm: true };
  }

  return { ok: false, error: data.error || "Login failed" };
}

export function logout() {
  useAuthStore.getState().clearAuth();
}

// ---- Project persistence ----

export interface ProjectInfo {
  id: string;
  title: string;
  stack: string;
  createdAt: string;
  updatedAt: string;
  inputMode?: "image" | "video" | "text" | null;
  previewImage?: string | null;
  taskStatus?: TaskInfo["status"] | null;
  pendingTaskId?: string | null;
}

export interface TaskInfo {
  taskId: string;
  userId: string | null;
  status: "pending" | "running" | "completed" | "error" | "cancelled";
  request: unknown;
  messages: unknown[];
  startedAt: number;
  updatedAt: number;
  closeCode: number;
  closeReason: string;
  expiresAt: string;
}

function authHeaders(): Record<string, string> {
  const token = useAuthStore.getState().token;
  return token
    ? { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
    : { "Content-Type": "application/json" };
}

export async function fetchProjects(): Promise<ProjectInfo[]> {
  const res = await fetch(`${HTTP_BACKEND_URL}/api/projects`, {
    headers: authHeaders(),
  });
  if (!res.ok) return [];
  const data = await res.json();
  return data.projects || [];
}

export async function saveProjectState(
  projectId: string | null,
  title: string,
  stack: string,
  state: unknown,
): Promise<string | null> {
  const res = await fetch(`${HTTP_BACKEND_URL}/api/projects`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ projectId, title, stack, state }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data.projectId || null;
}

export async function loadProjectState(
  projectId: string,
): Promise<{ project: ProjectInfo; state: unknown } | null> {
  const res = await fetch(`${HTTP_BACKEND_URL}/api/projects/${projectId}`, {
    headers: authHeaders(),
  });
  if (!res.ok) return null;
  return res.json();
}

export async function deleteProjectApi(projectId: string): Promise<boolean> {
  const res = await fetch(`${HTTP_BACKEND_URL}/api/projects/${projectId}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  return res.ok;
}

export async function fetchTasks(): Promise<TaskInfo[]> {
  const res = await fetch(`${HTTP_BACKEND_URL}/api/tasks`, {
    headers: authHeaders(),
  });
  if (!res.ok) return [];
  const data = await res.json();
  return data.tasks || [];
}

export async function loadTaskState(
  taskId: string,
): Promise<TaskInfo | null> {
  const res = await fetch(`${HTTP_BACKEND_URL}/api/tasks/${taskId}`, {
    headers: authHeaders(),
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data.task || null;
}
