import { onAuthStateChanged, type User } from 'firebase/auth';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RestoreBackupResult } from '../shared/backupUtils';
import {
  buildCloudBackupPayload,
  canSyncToCloud,
} from '../shared/firestoreSyncUtils';
import type { WorkspaceState } from '../shared/types';
import {
  auth,
  formatFirestoreUserError,
  signInWithGoogleForCloudSync,
  signOutFromCloudSync,
} from '../services/firebaseClient';
import {
  pullWorkspaceFromFirestore,
  pushWorkspaceToFirestore,
  type CloudSyncCounts,
} from '../services/firestoreSync';

const LAST_CLOUD_SYNC_KEY = 'jarvis-last-cloud-sync';
const AUTO_SYNC_DEBOUNCE_MS = 5000;

export interface CloudSyncState {
  authReady: boolean;
  user: User | null;
  busy: boolean;
  lastCounts: CloudSyncCounts | null;
  lastSyncedAt: string | null;
  notice: string | null;
  error: string | null;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  syncNow: () => Promise<void>;
  restoreFromCloud: () => Promise<void>;
}

function buildWorkspaceSignature(workspace: WorkspaceState | null): string {
  if (!workspace) return '';
  return JSON.stringify({
    m: (workspace.memories ?? []).map((x) => `${x.id}:${x.updatedAt}`),
    t: (workspace.tasks ?? []).map((x) => `${x.id}:${x.updatedAt}:${x.status}`),
    n: (workspace.notes ?? []).map((x) => `${x.id}:${x.updatedAt}`),
    r: (workspace.routines ?? []).map((x) => `${x.id}:${x.updatedAt}`),
    s: (workspace.sessions ?? []).map(
      (x) => `${x.id}:${x.updatedAt}:${x.messages?.length ?? 0}`
    ),
    b: workspace.lastBackupAt ?? '',
    v: `${workspace.voiceSettings?.voiceStyle ?? ''}:${workspace.voiceSettings?.voiceName ?? ''}`,
    sec: Boolean(workspace.securitySettings?.liteMode),
  });
}

export function useCloudSync(params: {
  workspace: WorkspaceState | null;
  privateMode: boolean;
  onRestoreFullBackup: (
    rawBackup: unknown,
    mode: 'merge' | 'replace'
  ) => Promise<{
    ok: boolean;
    summary?: RestoreBackupResult;
    error?: string;
  }>;
}): CloudSyncState {
  const { workspace, privateMode, onRestoreFullBackup } = params;
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastCounts, setLastCounts] = useState<CloudSyncCounts | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(() => {
    try {
      return typeof window !== 'undefined'
        ? localStorage.getItem(LAST_CLOUD_SYNC_KEY)
        : null;
    } catch {
      return null;
    }
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const lastSyncedSigRef = useRef<string>('');
  const latestWorkspaceRef = useRef<WorkspaceState | null>(workspace);
  latestWorkspaceRef.current = workspace;

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const persistSyncedAt = useCallback((iso: string) => {
    setLastSyncedAt(iso);
    try {
      localStorage.setItem(LAST_CLOUD_SYNC_KEY, iso);
    } catch {
      // ignore storage errors
    }
  }, []);

  const syncNow = useCallback(async () => {
    const currentWs = latestWorkspaceRef.current;
    if (!currentWs) return;
    if (privateMode) {
      setNotice(null);
      setError('Private Mode is ON. Cloud sync is paused so nothing leaves this device.');
      return;
    }
    if (!user) {
      setError('Sign in with Google first to sync your data to Cloud Firestore.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const counts = await pushWorkspaceToFirestore(currentWs, user, {
        privateMode,
      });
      if (counts) {
        lastSyncedSigRef.current = buildWorkspaceSignature(currentWs);
        setLastCounts(counts);
        persistSyncedAt(counts.syncedAt);
        setNotice(
          `Synced ${counts.memories} memories, ${counts.tasks} tasks, ${counts.notes} notes, ${counts.routines} routines, and ${counts.sessions} chats to Cloud Firestore.`
        );
      }
    } catch (err) {
      setError(formatFirestoreUserError(err));
    } finally {
      setBusy(false);
    }
  }, [persistSyncedAt, privateMode, user]);

  const restoreFromCloud = useCallback(async () => {
    const currentWs = latestWorkspaceRef.current;
    if (!currentWs) return;
    if (privateMode) {
      setError('Turn off Private Mode before restoring cloud data.');
      return;
    }
    if (!user) {
      setError('Sign in with Google first to restore your data from Cloud Firestore.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const cloudData = await pullWorkspaceFromFirestore(user, { privateMode });
      if (!cloudData) return;
      const backupPayload = buildCloudBackupPayload(currentWs, cloudData);
      const restoreRes = await onRestoreFullBackup(backupPayload, 'merge');
      if (!restoreRes.ok) {
        setError(restoreRes.error || 'Could not merge cloud backup into workspace.');
        return;
      }
      const s = restoreRes.summary;
      setNotice(
        s
          ? `Merged from Cloud Firestore: +${s.memoriesAdded} memories, +${s.tasksAdded} tasks, +${s.notesAdded} notes, +${s.routinesAdded} routines (existing data kept).`
          : 'Restored and merged data from Cloud Firestore.'
      );
      lastSyncedSigRef.current = buildWorkspaceSignature(latestWorkspaceRef.current);
    } catch (err) {
      setError(formatFirestoreUserError(err));
    } finally {
      setBusy(false);
    }
  }, [onRestoreFullBackup, privateMode, user]);

  const signIn = useCallback(async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const signedInUser = await signInWithGoogleForCloudSync();
      setUser(signedInUser);
      const currentWs = latestWorkspaceRef.current;
      if (
        currentWs &&
        canSyncToCloud({
          privateMode,
          userUid: signedInUser.uid,
          emailVerified: signedInUser.emailVerified,
        })
      ) {
        // Safely pull & merge any existing cloud records first so nothing is lost after a Cloud Run restart
        const existingCloud = await pullWorkspaceFromFirestore(signedInUser, {
          privateMode,
        });
        const hasCloudData =
          existingCloud &&
          (existingCloud.memories.length > 0 ||
            existingCloud.tasks.length > 0 ||
            existingCloud.notes.length > 0 ||
            existingCloud.routines.length > 0);
        if (hasCloudData && existingCloud) {
          const backupPayload = buildCloudBackupPayload(currentWs, existingCloud);
          await onRestoreFullBackup(backupPayload, 'merge');
        }
        const counts = await pushWorkspaceToFirestore(
          latestWorkspaceRef.current ?? currentWs,
          signedInUser,
          { privateMode }
        );
        if (counts) {
          lastSyncedSigRef.current = buildWorkspaceSignature(
            latestWorkspaceRef.current ?? currentWs
          );
          setLastCounts(counts);
          persistSyncedAt(counts.syncedAt);
          setNotice(
            hasCloudData
              ? 'Connected, merged existing cloud data, and synced your workspace to Cloud Firestore.'
              : 'Connected and backed up your existing workspace to Cloud Firestore.'
          );
        }
      }
    } catch (err) {
      setError(formatFirestoreUserError(err));
    } finally {
      setBusy(false);
    }
  }, [onRestoreFullBackup, persistSyncedAt, privateMode]);

  const signOut = useCallback(async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await signOutFromCloudSync();
      setUser(null);
      setLastCounts(null);
      lastSyncedSigRef.current = '';
      setNotice('Signed out of Cloud Firestore sync. Local workspace data was kept.');
    } catch (err) {
      setError(formatFirestoreUserError(err));
    } finally {
      setBusy(false);
    }
  }, []);

  // Debounced auto-sync when signed in and NOT in Private Mode
  const workspaceSig = buildWorkspaceSignature(workspace);
  useEffect(() => {
    if (!authReady || !workspace || busy) return;
    if (
      !canSyncToCloud({
        privateMode,
        userUid: user?.uid,
        emailVerified: user?.emailVerified,
      })
    ) {
      return;
    }
    if (!workspaceSig || workspaceSig === lastSyncedSigRef.current) return;

    const timer = window.setTimeout(() => {
      if (!user || privateMode) return;
      const ws = latestWorkspaceRef.current;
      if (!ws) return;
      void pushWorkspaceToFirestore(ws, user, { privateMode })
        .then((counts) => {
          if (counts) {
            lastSyncedSigRef.current = buildWorkspaceSignature(ws);
            setLastCounts(counts);
            persistSyncedAt(counts.syncedAt);
          }
        })
        .catch((err) => {
          setError(formatFirestoreUserError(err));
        });
    }, AUTO_SYNC_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [authReady, busy, persistSyncedAt, privateMode, user, workspace, workspaceSig]);

  return {
    authReady,
    user,
    busy,
    lastCounts,
    lastSyncedAt,
    notice,
    error,
    signIn,
    signOut,
    syncNow,
    restoreFromCloud,
  };
}
