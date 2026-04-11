import { Firestore } from "@google-cloud/firestore";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.JWT_SECRET || "mirrorfast-jwt-secret-change-in-prod";
const JWT_EXPIRY = "30d"; // Login persists for 30 days

// Firestore client — uses Application Default Credentials on Cloud Run
const db = new Firestore({
  projectId: process.env.GCLOUD_PROJECT || "gen-lang-client-0105190198",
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

      // Upsert snapshot (one per project, replace old one)
      const existingSnaps = await snapshotsCollection
        .where("projectId", "==", projectId)
        .limit(1)
        .get();

      if (!existingSnaps.empty) {
        await existingSnaps.docs[0].ref.update({
          state,
          updatedAt: now,
          expiresAt,
        });
      } else {
        await snapshotsCollection.add({
          projectId,
          userId,
          state,
          createdAt: now,
          updatedAt: now,
          expiresAt,
        });
      }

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

  await snapshotsCollection.add({
    projectId: newProject.id,
    userId,
    state,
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

  return snapshot.docs.map((doc) => ({
    id: doc.id,
    title: doc.data().title || "Untitled",
    stack: doc.data().stack || "react_tailwind",
    createdAt: doc.data().createdAt,
    updatedAt: doc.data().updatedAt,
  }));
}

export async function loadProject(
  userId: string,
  projectId: string,
): Promise<{ project: ProjectInfo; state: unknown } | null> {
  const projectDoc = await projectsCollection.doc(projectId).get();
  if (!projectDoc.exists || projectDoc.data()?.userId !== userId) {
    return null;
  }

  // Get latest snapshot
  const snapshots = await snapshotsCollection
    .where("projectId", "==", projectId)
    .limit(1)
    .get();

  if (snapshots.empty) return null;

  const data = projectDoc.data()!;
  return {
    project: {
      id: projectDoc.id,
      title: data.title || "Untitled",
      stack: data.stack || "react_tailwind",
      createdAt: data.createdAt,
      updatedAt: data.updatedAt,
    },
    state: snapshots.docs[0].data().state,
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
  const snapshots = await snapshotsCollection
    .where("projectId", "==", projectId)
    .get();
  const batch = db.batch();
  for (const snap of snapshots.docs) {
    batch.delete(snap.ref);
  }
  batch.delete(projectsCollection.doc(projectId));
  await batch.commit();

  return true;
}

// ---- Task Persistence ----

export async function saveTaskSnapshot(
  snapshot: PersistedTaskSnapshot,
): Promise<void> {
  await tasksCollection.doc(snapshot.taskId).set(snapshot, { merge: true });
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
