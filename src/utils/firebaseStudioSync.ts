import type { User as FirebaseUser } from 'firebase/auth';
import { signInWithPopup, signOut } from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import type { UserAccount } from '../types/studio';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import type { StudioWorkspaceSnapshot } from './stationPersistenceLogic';
import { sanitizeStudioStationsForVault } from './stationPersistenceLogic';

export function formatFirebaseAuthError(error: unknown): string {
  const code =
    typeof error === 'object' && error && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  const message = error instanceof Error ? error.message : String(error || '');

  switch (code) {
    case 'auth/popup-closed-by-user':
      return 'Google Sign-In window was closed before completing login. Please try again.';
    case 'auth/popup-blocked':
      return 'Pop-up window was blocked by your browser or WebView. Allow pop-ups for this site and try again.';
    case 'auth/cancelled-popup-request':
      return 'Another Google Sign-In window is already open.';
    case 'auth/unauthorized-domain':
      return 'This domain is not yet authorized in Firebase Authentication settings. Open Firebase Console → Authentication → Authorized domains, or sign in with Phone / Email or Offline Android Studio.';
    case 'auth/network-request-failed':
      return 'Network connection interrupted while contacting Google Sign-In. Check your internet connection or use Offline Android Studio.';
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists with this email using a different sign-in method.';
    default:
      return message || 'Google Sign-In failed. Please try again.';
  }
}

function stripUndefinedForFirestore<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export async function ensureFirestoreCreatorDocs(params: {
  firebaseUser: FirebaseUser;
  displayName?: string;
  phone?: string;
  stationsCreatedCount?: number;
  legacyUserId?: string;
}): Promise<number> {
  const fbUser = params.firebaseUser;
  if (!fbUser?.uid || !fbUser.emailVerified) {
    return params.stationsCreatedCount ?? 0;
  }

  const uid = fbUser.uid;
  const safeDisplayName = (
    params.displayName ||
    fbUser.displayName ||
    fbUser.email?.split('@')[0] ||
    'Broadcaster'
  )
    .trim()
    .slice(0, 60) || 'Broadcaster';
  const safeEmail = (fbUser.email || '').trim().toLowerCase().slice(0, 160);
  const safePhone = (params.phone || fbUser.phoneNumber || '').trim().slice(0, 32);
  const safeCount = Math.max(
    0,
    Math.min(500, Math.floor(Number(params.stationsCreatedCount) || 0))
  );

  const userPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);
  let resolvedCount = safeCount;

  try {
    const existingSnap = await getDoc(userRef);
    if (!existingSnap.exists()) {
      await setDoc(userRef, {
        uid,
        displayName: safeDisplayName,
        stationsCreatedCount: safeCount,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existingData = existingSnap.data();
      const prevCount = Number(existingData?.stationsCreatedCount) || 0;
      resolvedCount = Math.max(prevCount, safeCount);
      await updateDoc(userRef, {
        displayName: safeDisplayName,
        stationsCreatedCount: resolvedCount,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }

  const contactPath = `users/${uid}/private/contact`;
  const contactRef = doc(db, 'users', uid, 'private', 'contact');
  try {
    const existingContact = await getDoc(contactRef);
    const contactUpdate: Record<string, unknown> = {
      email: safeEmail,
      phone: safePhone,
      updatedAt: serverTimestamp(),
    };
    if (params.legacyUserId) {
      contactUpdate.legacyUserId = params.legacyUserId.slice(0, 64);
    }

    if (!existingContact.exists()) {
      await setDoc(contactRef, {
        ownerUid: uid,
        email: safeEmail,
        phone: safePhone,
        ...(params.legacyUserId ? { legacyUserId: params.legacyUserId.slice(0, 64) } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(contactRef, contactUpdate);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, contactPath);
  }

  return resolvedCount;
}

export async function triggerGoogleSignInPopup(): Promise<{
  firebaseUser: FirebaseUser;
  idToken: string;
}> {
  const result = await signInWithPopup(auth, googleProvider);
  const idToken = await result.user.getIdToken();
  return { firebaseUser: result.user, idToken };
}

export async function signOutFirebaseSession(): Promise<void> {
  if (auth.currentUser) {
    await signOut(auth).catch(() => {});
  }
}

export function buildFallbackUserFromFirebase(
  fbUser: FirebaseUser,
  stationsCreatedCount = 0
): UserAccount {
  const email = (fbUser.email || '').trim().toLowerCase();
  const displayName =
    (fbUser.displayName || email.split('@')[0] || 'Google Broadcaster').trim().slice(0, 60);
  return {
    id: fbUser.uid,
    name: displayName,
    email: email || `${fbUser.uid}@users.firebase.local`,
    phone: fbUser.phoneNumber || '',
    createdAt: fbUser.metadata?.creationTime || new Date().toISOString(),
    stationsCreatedCount,
  };
}

export async function saveStudioWorkspaceToFirestore(
  snapshot: StudioWorkspaceSnapshot
): Promise<boolean> {
  const fbUser = auth.currentUser;
  if (!fbUser?.uid || !fbUser.emailVerified) return false;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return false;

  const uid = fbUser.uid;
  const userRef = doc(db, 'users', uid);
  const wsPath = `users/${uid}/studio/workspace`;
  const wsRef = doc(db, 'users', uid, 'studio', 'workspace');

  const sanitizedStations = stripUndefinedForFirestore(
    sanitizeStudioStationsForVault(snapshot.stations).slice(0, 20)
  );
  const activeStationId = (snapshot.activeStationId || sanitizedStations[0]?.id || '').slice(
    0,
    64
  );
  const workspaceMode = snapshot.workspaceMode === 'station' ? 'station' : 'live';

  // Firestore rules require /users/{uid} to exist before writing /users/{uid}/studio/workspace
  try {
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      await ensureFirestoreCreatorDocs({
        firebaseUser: fbUser,
        legacyUserId: snapshot.ownerUid !== uid ? snapshot.ownerUid : undefined,
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/${uid}`);
  }

  try {
    const wsSnap = await getDoc(wsRef);
    if (!wsSnap.exists()) {
      await setDoc(wsRef, {
        ownerUid: uid,
        activeStationId,
        workspaceMode,
        stations: sanitizedStations,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(wsRef, {
        activeStationId,
        workspaceMode,
        stations: sanitizedStations,
        updatedAt: serverTimestamp(),
      });
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, wsPath);
  }
}

export async function loadStudioWorkspaceFromFirestore(
  fallbackOwnerUid: string
): Promise<StudioWorkspaceSnapshot | null> {
  const fbUser = auth.currentUser;
  if (!fbUser?.uid || !fbUser.emailVerified) return null;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;

  const uid = fbUser.uid;
  const wsPath = `users/${uid}/studio/workspace`;
  const wsRef = doc(db, 'users', uid, 'studio', 'workspace');

  try {
    const snap = await getDoc(wsRef);
    if (!snap.exists()) return null;
    const data = snap.data();
    if (!Array.isArray(data?.stations) || data.stations.length === 0) return null;
    const updatedRaw = data.updatedAt as { toDate?: () => Date } | string | undefined;
    const updatedAt =
      updatedRaw && typeof updatedRaw === 'object' && typeof updatedRaw.toDate === 'function'
        ? updatedRaw.toDate().toISOString()
        : typeof updatedRaw === 'string'
          ? updatedRaw
          : new Date().toISOString();

    return {
      ownerUid: fallbackOwnerUid || uid,
      activeStationId: String(data.activeStationId || ''),
      workspaceMode: data.workspaceMode === 'station' ? 'station' : 'live',
      stations: data.stations,
      updatedAt,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, wsPath);
  }
}
