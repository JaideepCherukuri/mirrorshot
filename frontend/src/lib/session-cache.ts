import type { ProjectInfo } from "./auth";

const SESSION_INDEX_KEY = "mirrorfast_sessions_index";
const PROJECT_CACHE_PREFIX = "mirrorfast_project_cache:";
const MAX_CACHED_SESSIONS = 20;

export interface CachedProjectState<State = unknown> {
  project: ProjectInfo;
  state: State;
  cachedAt: number;
}

function isBrowser() {
  return typeof window !== "undefined" && typeof localStorage !== "undefined";
}

function sortProjects(projects: ProjectInfo[]) {
  return [...projects].sort(
    (left, right) =>
      new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime()
  );
}

export function loadCachedProjects(): ProjectInfo[] {
  if (!isBrowser()) {
    return [];
  }

  try {
    const raw = localStorage.getItem(SESSION_INDEX_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as ProjectInfo[];
    return Array.isArray(parsed) ? sortProjects(parsed) : [];
  } catch {
    localStorage.removeItem(SESSION_INDEX_KEY);
    return [];
  }
}

export function saveCachedProjects(projects: ProjectInfo[]) {
  if (!isBrowser()) {
    return;
  }

  localStorage.setItem(
    SESSION_INDEX_KEY,
    JSON.stringify(sortProjects(projects).slice(0, MAX_CACHED_SESSIONS))
  );
}

export function upsertCachedProject(project: ProjectInfo) {
  const projects = loadCachedProjects().filter((entry) => entry.id !== project.id);
  projects.push(project);
  saveCachedProjects(projects);
}

export function removeCachedProject(projectId: string) {
  const projects = loadCachedProjects().filter((entry) => entry.id !== projectId);
  saveCachedProjects(projects);
  if (isBrowser()) {
    localStorage.removeItem(`${PROJECT_CACHE_PREFIX}${projectId}`);
  }
}

export function loadCachedProjectState<State = unknown>(
  projectId: string
): CachedProjectState<State> | null {
  if (!isBrowser()) {
    return null;
  }

  try {
    const raw = localStorage.getItem(`${PROJECT_CACHE_PREFIX}${projectId}`);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as CachedProjectState<State>;
  } catch {
    localStorage.removeItem(`${PROJECT_CACHE_PREFIX}${projectId}`);
    return null;
  }
}

export function saveCachedProjectState<State = unknown>(
  projectId: string,
  payload: CachedProjectState<State>
) {
  if (!isBrowser()) {
    return;
  }

  localStorage.setItem(
    `${PROJECT_CACHE_PREFIX}${projectId}`,
    JSON.stringify(payload)
  );
  upsertCachedProject(payload.project);
}
