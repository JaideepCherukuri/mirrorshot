import { Firestore } from "@google-cloud/firestore";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { sanitizeForPersistence } from "./persistence.js";

const JWT_SECRET = process.env.JWT_SECRET || "mirrorfast-jwt-secret-change-in-prod";
const JWT_EXPIRY = "30d"; // Login persists for 30 days

// Firestore client — uses Application Default Credentials on Cloud Run
const db = new Firestore({
  projectId: process.env.GCLOUD_PROJECT || "gen-lang-client-0105190198",
  ignoreUndefinedProperties: true,
});

const usersCollection = db.collection("mirrorfast_users");
const projectsCollection = db.collection("mirrorfast_projects");
const snapshotsCollection = db.collection("mirrorfast_snapshots");
const tasksCollection = db.collection("mirrorfast_tasks");

// ---- Auth ----

export interface AuthUser {
  id: string;
  email: string;
}

export interface AuthResult {
  ok: boolean;
  token?: string;
  user?: AuthUser;
  error?: string;
  needsConfirm?: boolean;
}

export async function loginOrRegister(
  email: string,
  password: string,
  isConfirming?: boolean,
): Promise<AuthResult> {
  const normalizedEmail = email.trim().toLowerCase();

  if (!normalizedEmail || !password || password.length < 6) {
    return { ok: false, error: "Email and password (min 6 chars) required." };
  }

  // Check if user exists
  const snapshot = await usersCollection
    .where("email", "==", normalizedEmail)
    .limit(1)
    .get();

  if (!snapshot.empty) {
    // User exists — verify password
    const userDoc = snapshot.docs[0];
    const userData = userDoc.data();
    const match = await bcrypt.compare(password, userData.passwordHash);

    if (!match) {
      return { ok: false, error: "Incorrect password." };
    }

    const token = jwt.sign(
      { userId: userDoc.id, email: normalizedEmail },
      JWT_SECRET,
      { expiresIn: JWT_EXPIRY },
    );

    return {
      ok: true,
      token,
      user: { id: userDoc.id, email: normalizedEmail },
    };
  }

  // User doesn't exist
  if (!isConfirming) {
    // First attempt — ask user to confirm password to create account
    return { ok: false, needsConfirm: true };
  }

  // Create new account
  const passwordHash = await bcrypt.hash(password, 10);
  const newUserRef = await usersCollection.add({
    email: normalizedEmail,
    passwordHash,
    createdAt: new Date().toISOString(),
  });

  const token = jwt.sign(
    { userId: newUserRef.id, email: normalizedEmail },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRY },
  );

  return {
    ok: true,
    token,
    user: { id: newUserRef.id, email: normalizedEmail },
  };
}

export function verifyToken(token: string): AuthUser | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as {
      userId: string;
      email: string;
    };
    return { id: decoded.userId, email: decoded.email };
  } catch {
    return null;
  }
}

// ---- Project Persistence ----

export interface ProjectInfo {
  id: string;
  title: string;
  stack: string;
  createdAt: string;
  updatedAt: string;
  inputMode?: "image" | "video" | "text" | null;
  previewImage?: string | null;
  taskStatus?: PersistedTaskSnapshot["status"] | null;
  pendingTaskId?: string | null;
}

export interface PersistedTaskSnapshot {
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

async function getProjectSnapshotDoc(projectId: string) {
  const canonicalSnapshot = await snapshotsCollection.doc(projectId).get();
  if (canonicalSnapshot.exists) {
    return canonicalSnapshot;
  }

  const legacySnapshots = await snapshotsCollection
    .where("projectId", "==", projectId)
    .get();

  if (legacySnapshots.empty) {
    return null;
  }

  return legacySnapshots.docs.sort((left, right) => {
    const leftUpdatedAt = left.data().updatedAt || left.data().createdAt || "";
    const rightUpdatedAt = right.data().updatedAt || right.data().createdAt || "";
    return (
      new Date(rightUpdatedAt).getTime() - new Date(leftUpdatedAt).getTime()
    );
  })[0];
}

async function buildProjectInfo(doc: { id: string; data: () => Record<string, any> }) {
  const data = doc.data();
  const snapshotDoc = await getProjectSnapshotDoc(doc.id);
  const state = (snapshotDoc?.data()?.state || {}) as Record<string, any>;
  const projectStore = (state.projectStore || {}) as Record<string, any>;
  const pendingTaskSession = (state.pendingTaskSession || null) as
    | { taskId?: string | null }
    | null;
  const pendingTaskId = pendingTaskSession?.taskId || null;

  let taskStatus: PersistedTaskSnapshot["status"] | null = null;
  if (pendingTaskId) {
    const taskDoc = await tasksCollection.doc(pendingTaskId).get();
    if (taskDoc.exists) {
      taskStatus =
        ((taskDoc.data()?.status as PersistedTaskSnapshot["status"] | undefined) ||
          null);
    }
  }

  return {
    id: doc.id,
    title: data.title || "Untitled",
    stack: data.stack || "react_tailwind",
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    inputMode:
      projectStore.inputMode === "image" ||
      projectStore.inputMode === "video" ||
      projectStore.inputMode === "text"
        ? projectStore.inputMode
        : null,
    previewImage:
      Array.isArray(projectStore.referenceImages) &&
      typeof projectStore.referenceImages[0] === "string"
        ? projectStore.referenceImages[0]
        : null,
    taskStatus,
    pendingTaskId,
  } satisfies ProjectInfo;
}

export async function saveProject(
  userId: string,
  projectId: string | null,
  title: string,
  stack: string,
  state: unknown,
): Promise<string> {
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  if (projectId) {
    // Update existing project
    const projectRef = projectsCollection.doc(projectId);
    const projectDoc = await projectRef.get();

    if (projectDoc.exists && projectDoc.data()?.userId === userId) {
      await projectRef.update({ title, stack, updatedAt: now });
      const existingCreatedAt = projectDoc.data()?.createdAt || now;
      await snapshotsCollection.doc(projectId).set({
        projectId,
        userId,
        state: sanitizeForPersistence(state),
        createdAt: existingCreatedAt,
        updatedAt: now,
        expiresAt,
      });

      return projectId;
    }
  }

  // Create new project
  const newProject = await projectsCollection.add({
    userId,
    title,
    stack,
    createdAt: now,
    updatedAt: now,
  });

  await snapshotsCollection.doc(newProject.id).set({
    projectId: newProject.id,
    userId,
    state: sanitizeForPersistence(state),
    createdAt: now,
    updatedAt: now,
    expiresAt,
  });

  return newProject.id;
}

export async function listProjects(userId: string): Promise<ProjectInfo[]> {
  const snapshot = await projectsCollection
    .where("userId", "==", userId)
    .limit(20)
    .get();

  const projects = await Promise.all(snapshot.docs.map(buildProjectInfo));
  return projects
    .sort(
      (left, right) =>
        new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime(),
    );
}

export async function loadProject(
  userId: string,
  projectId: string,
): Promise<{ project: ProjectInfo; state: unknown } | null> {
  const projectDoc = await projectsCollection.doc(projectId).get();
  if (!projectDoc.exists || projectDoc.data()?.userId !== userId) {
    return null;
  }

  let state: unknown | null = null;
  const canonicalSnapshot = await snapshotsCollection.doc(projectId).get();
  if (canonicalSnapshot.exists) {
    state = canonicalSnapshot.data()?.state ?? null;
  } else {
    const snapshots = await snapshotsCollection
      .where("projectId", "==", projectId)
      .get();
    if (!snapshots.empty) {
      const latest = snapshots.docs.sort((left, right) => {
        const leftUpdatedAt = left.data().updatedAt || left.data().createdAt || "";
        const rightUpdatedAt =
          right.data().updatedAt || right.data().createdAt || "";
        return (
          new Date(rightUpdatedAt).getTime() - new Date(leftUpdatedAt).getTime()
        );
      })[0];
      state = latest.data().state ?? null;
    }
  }

  if (state === null) return null;

  const data = projectDoc.data()!;
  const info = await buildProjectInfo({
    id: projectDoc.id,
    data: () => data as Record<string, any>,
  });
  return {
    project: info,
    state,
  };
}

export async function deleteProject(
  userId: string,
  projectId: string,
): Promise<boolean> {
  const projectDoc = await projectsCollection.doc(projectId).get();
  if (!projectDoc.exists || projectDoc.data()?.userId !== userId) {
    return false;
  }

  // Delete snapshots
  const batch = db.batch();
  const canonicalSnapshotRef = snapshotsCollection.doc(projectId);
  batch.delete(canonicalSnapshotRef);
  const snapshots = await snapshotsCollection
    .where("projectId", "==", projectId)
    .get();
  for (const snap of snapshots.docs) {
    if (snap.id !== projectId) {
      batch.delete(snap.ref);
    }
  }
  batch.delete(projectsCollection.doc(projectId));
  await batch.commit();

  return true;
}

// ---- Task Persistence ----

export async function saveTaskSnapshot(
  snapshot: PersistedTaskSnapshot,
): Promise<void> {
  await tasksCollection
    .doc(snapshot.taskId)
    .set(sanitizeForPersistence(snapshot), { merge: true });
}

export async function loadTaskSnapshot(
  taskId: string,
): Promise<PersistedTaskSnapshot | null> {
  const doc = await tasksCollection.doc(taskId).get();
  if (!doc.exists) {
    return null;
  }
  return doc.data() as PersistedTaskSnapshot;
}

export async function listTaskSnapshots(
  userId: string,
): Promise<PersistedTaskSnapshot[]> {
  const snapshot = await tasksCollection.where("userId", "==", userId).get();
  return snapshot.docs
    .map((doc) => doc.data() as PersistedTaskSnapshot)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 20);
}
