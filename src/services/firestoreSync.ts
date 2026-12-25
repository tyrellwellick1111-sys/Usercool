import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  canSyncToCloud,
  FIRESTORE_MAX_MEMORIES,
  FIRESTORE_MAX_NOTES,
  FIRESTORE_MAX_ROUTINES,
  FIRESTORE_MAX_SESSIONS,
  FIRESTORE_MAX_TASKS,
  sanitizeMemoryForCloud,
  sanitizeNoteForCloud,
  sanitizeRoutineForCloud,
  sanitizeSessionForCloud,
  sanitizeSettingsForCloud,
  sanitizeTaskForCloud,
  type CloudWorkspaceData,
} from '../shared/firestoreSyncUtils';
import type {
  AutomationRoutine,
  ConversationSession,
  MemoryItem,
  NoteItem,
  NudgeSettings,
  SecuritySettings,
  TaskItem,
  VoiceSettings,
  WorkspaceState,
} from '../shared/types';
import { db, handleFirestoreError, OperationType } from './firebaseClient';

function timestampToIso(val: unknown): string {
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (typeof val === 'string' && val) {
    return val;
  }
  return new Date().toISOString();
}

export interface CloudSyncCounts {
  memories: number;
  tasks: number;
  notes: number;
  routines: number;
  sessions: number;
  syncedAt: string;
}

async function ensureUserProfileDoc(
  user: User,
  lastBackupAt: string | null | undefined
): Promise<void> {
  const userPath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName: (user.displayName ?? '').slice(0, 120) || null,
        lastBackupAt: lastBackupAt ? lastBackupAt.slice(0, 64) : null,
        lastSyncedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(
        ref,
        {
          displayName: (user.displayName ?? '').slice(0, 120) || null,
          lastBackupAt: lastBackupAt ? lastBackupAt.slice(0, 64) : null,
          lastSyncedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

export async function pushWorkspaceToFirestore(
  workspace: WorkspaceState,
  user: User,
  options: { privateMode: boolean }
): Promise<CloudSyncCounts | null> {
  if (
    !canSyncToCloud({
      privateMode: options.privateMode,
      userUid: user.uid,
      emailVerified: user.emailVerified,
    })
  ) {
    return null;
  }

  const uid = user.uid;
  await ensureUserProfileDoc(user, workspace.lastBackupAt);

  // Save workspace settings doc
  const settingsPath = `users/${uid}/workspace/settings`;
  try {
    const settingsRef = doc(db, 'users', uid, 'workspace', 'settings');
    const existingSettings = await getDoc(settingsRef);
    const settingsPayload = sanitizeSettingsForCloud(workspace, uid);
    if (!existingSettings.exists()) {
      await setDoc(settingsRef, {
        ...settingsPayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(
        settingsRef,
        {
          ...settingsPayload,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, settingsPath);
  }

  // Build bounded sanitized collection payloads
  const memories = (workspace.memories ?? [])
    .slice(0, FIRESTORE_MAX_MEMORIES)
    .map((m) => sanitizeMemoryForCloud(m, uid));
  const tasks = (workspace.tasks ?? [])
    .slice(0, FIRESTORE_MAX_TASKS)
    .map((t) => sanitizeTaskForCloud(t, uid));
  const notes = (workspace.notes ?? [])
    .slice(0, FIRESTORE_MAX_NOTES)
    .map((n) => sanitizeNoteForCloud(n, uid));
  const routines = (workspace.routines ?? [])
    .slice(0, FIRESTORE_MAX_ROUTINES)
    .map((r) => sanitizeRoutineForCloud(r, uid));
  const sessions = (workspace.sessions ?? [])
    .slice(0, FIRESTORE_MAX_SESSIONS)
    .map((s) => sanitizeSessionForCloud(s, uid));

  // Fetch existing doc IDs once per subcollection so creates include createdAt and updates preserve it
  const upsertCollection = async (
    colName: 'memories' | 'tasks' | 'notes' | 'routines' | 'sessions',
    items: Array<{ id: string; data: Record<string, unknown> }>,
    maxLimit: number
  ) => {
    const colPath = `users/${uid}/${colName}`;
    if (items.length === 0) return;

    const existingIds = new Set<string>();
    try {
      const existingSnap = await getDocs(
        query(collection(db, 'users', uid, colName), where('ownerId', '==', uid), limit(maxLimit))
      );
      existingSnap.forEach((d) => existingIds.add(d.id));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, colPath);
    }

    // Firestore batches allow max 500 ops; chunk at 250 for safety
    const CHUNK_SIZE = 250;
    for (let i = 0; i < items.length; i += CHUNK_SIZE) {
      const batch = writeBatch(db);
      const chunk = items.slice(i, i + CHUNK_SIZE);
      for (const item of chunk) {
        const ref = doc(db, 'users', uid, colName, item.id);
        if (existingIds.has(item.id)) {
          batch.set(
            ref,
            {
              ...item.data,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
        } else {
          batch.set(ref, {
            ...item.data,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }
      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, colPath);
      }
    }
  };

  await upsertCollection('memories', memories, FIRESTORE_MAX_MEMORIES);
  await upsertCollection('tasks', tasks, FIRESTORE_MAX_TASKS);
  await upsertCollection('notes', notes, FIRESTORE_MAX_NOTES);
  await upsertCollection('routines', routines, FIRESTORE_MAX_ROUTINES);
  await upsertCollection('sessions', sessions, FIRESTORE_MAX_SESSIONS);

  return {
    memories: memories.length,
    tasks: tasks.length,
    notes: notes.length,
    routines: routines.length,
    sessions: sessions.length,
    syncedAt: new Date().toISOString(),
  };
}

export async function pullWorkspaceFromFirestore(
  user: User,
  options: { privateMode: boolean }
): Promise<CloudWorkspaceData | null> {
  if (
    !canSyncToCloud({
      privateMode: options.privateMode,
      userUid: user.uid,
      emailVerified: user.emailVerified,
    })
  ) {
    return null;
  }

  const uid = user.uid;
  const loadCol = async <T>(
    colName: 'memories' | 'tasks' | 'notes' | 'routines' | 'sessions',
    maxLimit: number,
    mapFn: (id: string, raw: Record<string, unknown>) => T
  ): Promise<T[]> => {
    const colPath = `users/${uid}/${colName}`;
    try {
      const snap = await getDocs(
        query(collection(db, 'users', uid, colName), where('ownerId', '==', uid), limit(maxLimit))
      );
      const out: T[] = [];
      snap.forEach((docSnap) => {
        out.push(mapFn(docSnap.id, docSnap.data() as Record<string, unknown>));
      });
      return out;
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  };

  let settings: CloudWorkspaceData['settings'] = null;
  const settingsPath = `users/${uid}/workspace/settings`;
  try {
    const settingsSnap = await getDoc(doc(db, 'users', uid, 'workspace', 'settings'));
    if (settingsSnap.exists()) {
      const raw = settingsSnap.data() as Record<string, unknown>;
      settings = {
        voiceSettings: raw.voiceSettings as VoiceSettings | undefined,
        securitySettings: raw.securitySettings as SecuritySettings | undefined,
        nudgeSettings: raw.nudgeSettings as NudgeSettings | undefined,
        lastBackupAt: typeof raw.lastBackupAt === 'string' ? raw.lastBackupAt : null,
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, settingsPath);
  }

  const [memories, tasks, notes, routines, sessions] = await Promise.all([
    loadCol<MemoryItem>('memories', FIRESTORE_MAX_MEMORIES, (id, d) => ({
      id,
      title: String(d.title ?? ''),
      content: String(d.content ?? ''),
      tier: (d.tier as MemoryItem['tier']) ?? 'episodic',
      category: (d.category as MemoryItem['category']) ?? 'fact',
      tags: Array.isArray(d.tags) ? d.tags.map(String) : [],
      importance: (Number(d.importance) || 3) as MemoryItem['importance'],
      pinned: Boolean(d.pinned),
      accessCount: Number(d.accessCount) || 0,
      sourceAgent: (String(d.sourceAgent ?? 'user') as MemoryItem['sourceAgent']),
      createdAt: timestampToIso(d.createdAt),
      updatedAt: timestampToIso(d.updatedAt),
    })),
    loadCol<TaskItem>('tasks', FIRESTORE_MAX_TASKS, (id, d) => ({
      id,
      title: String(d.title ?? ''),
      notes: String(d.notes ?? ''),
      priority: (d.priority as TaskItem['priority']) ?? 'medium',
      status: (d.status as TaskItem['status']) ?? 'pending',
      dueLabel: String(d.dueLabel ?? ''),
      kind: (d.kind as TaskItem['kind']) ?? 'task',
      remindAt: typeof d.remindAt === 'string' ? d.remindAt : null,
      repeat: (d.repeat as TaskItem['repeat']) ?? 'none',
      snoozedUntil: typeof d.snoozedUntil === 'string' ? d.snoozedUntil : null,
      triggeredAt: typeof d.triggeredAt === 'string' ? d.triggeredAt : null,
      missed: Boolean(d.missed),
      agentId: String(d.agentId ?? 'user') as TaskItem['agentId'],
      createdAt: timestampToIso(d.createdAt),
      updatedAt: timestampToIso(d.updatedAt),
    })),
    loadCol<NoteItem>('notes', FIRESTORE_MAX_NOTES, (id, d) => ({
      id,
      title: String(d.title ?? ''),
      content: String(d.content ?? ''),
      tags: Array.isArray(d.tags) ? d.tags.map(String) : [],
      sourceAgent: String(d.sourceAgent ?? 'user') as NoteItem['sourceAgent'],
      createdAt: timestampToIso(d.createdAt),
      updatedAt: timestampToIso(d.updatedAt),
    })),
    loadCol<AutomationRoutine>('routines', FIRESTORE_MAX_ROUTINES, (id, d) => ({
      id,
      title: String(d.title ?? ''),
      description: String(d.description ?? ''),
      plainText: String(d.plainText ?? ''),
      steps: Array.isArray(d.steps)
        ? (d.steps as AutomationRoutine['steps'])
        : [],
      voiceTrigger: String(d.voiceTrigger ?? ''),
      scheduleEnabled: Boolean(d.scheduleEnabled),
      scheduleTimeIst: String(d.scheduleTimeIst ?? '09:00'),
      builtIn: Boolean(d.builtIn),
      lastScheduledRunDateIst:
        typeof d.lastScheduledRunDateIst === 'string'
          ? d.lastScheduledRunDateIst
          : null,
      createdAt: timestampToIso(d.createdAt),
      updatedAt: timestampToIso(d.updatedAt),
    })),
    loadCol<ConversationSession>('sessions', FIRESTORE_MAX_SESSIONS, (id, d) => ({
      id,
      title: String(d.title ?? 'Conversation'),
      activeAgentId: 'auto',
      messages: Array.isArray(d.messages)
        ? (d.messages as ConversationSession['messages'])
        : [],
      createdAt: timestampToIso(d.createdAt),
      updatedAt: timestampToIso(d.updatedAt),
    })),
  ]);

  return {
    memories,
    tasks,
    notes,
    routines,
    sessions,
    settings,
  };
}

export async function deleteCloudRecord(
  user: User,
  colName: 'memories' | 'tasks' | 'notes' | 'routines' | 'sessions',
  docId: string,
  options: { privateMode: boolean }
): Promise<boolean> {
  if (
    !canSyncToCloud({
      privateMode: options.privateMode,
      userUid: user.uid,
      emailVerified: user.emailVerified,
    })
  ) {
    return false;
  }
  const path = `users/${user.uid}/${colName}/${docId}`;
  try {
    await deleteDoc(doc(db, 'users', user.uid, colName, docId));
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
