import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

function createFirestoreInstance(): Firestore {
  try {
    // Auto-detect long polling so Cloud Firestore works reliably inside proxied/iframe previews
    return initializeFirestore(
      app,
      { experimentalAutoDetectLongPolling: true },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

// CRITICAL: Pass explicit firestoreDatabaseId (never rely on '(default)')
export const db = createFirestoreInstance();
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionTested = false;

export async function testConnection(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return false;
  }
  if (connectionTested) return true;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error ?? '');
    if (/permission[-_\s]?denied|missing or insufficient permissions/i.test(msg)) {
      // Permission denied on default-deny test doc confirms live server reachability
      return true;
    }
    // Reset so a subsequent user-initiated sync can retry cleanly
    connectionTested = false;
    return false;
  }
}

export async function signInWithGoogleForCloudSync(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutFromCloudSync(): Promise<void> {
  await signOut(auth);
}

export function formatFirestoreUserError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (/quota\s+exceeded/i.test(raw)) {
    return 'Free-tier Firestore daily quota reached. It resets tomorrow at midnight Pacific.';
  }
  if (/auth\/popup-closed-by-user/i.test(raw)) {
    return 'Google sign-in popup was closed before completing.';
  }
  if (/auth\/popup-blocked/i.test(raw)) {
    return 'Browser blocked the Google sign-in popup. Allow popups for this site and try again.';
  }
  if (/client is offline|unavailable|network/i.test(raw)) {
    return 'Cloud Firestore is offline or unreachable. Check your internet connection.';
  }
  if (/permission|insufficient/i.test(raw)) {
    return 'Cloud sync permission denied. Ensure you signed in with a verified Google account.';
  }
  return 'Cloud sync could not complete right now. Your local workspace data is safe.';
}
