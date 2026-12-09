import { initializeApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const SCOPES = ['https://www.googleapis.com/auth/drive.readonly'];

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

function createProvider(options?: { switchAccount?: boolean; loginHint?: string | null }) {
  const provider = new GoogleAuthProvider();
  for (const scope of SCOPES) {
    provider.addScope(scope);
  }
  const params: Record<string, string> = {};
  if (options?.switchAccount) {
    params.prompt = 'select_account';
  }
  if (options?.loginHint && !options?.switchAccount) {
    params.login_hint = options.loginHint;
  }
  if (Object.keys(params).length > 0) {
    provider.setCustomParameters(params);
  }
  return provider;
}

let isSigningIn = false;
// Strictly in-memory OAuth access token cache (never persisted to localStorage/sessionStorage)
let cachedAccessToken: string | null = null;
let tokenExpiresAt = 0;

function isTokenFresh(): boolean {
  if (!cachedAccessToken) return false;
  if (tokenExpiresAt > 0 && Date.now() >= tokenExpiresAt) {
    cachedAccessToken = null;
    tokenExpiresAt = 0;
    return false;
  }
  return true;
}

export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: (user: User | null) => void
) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (isTokenFresh() && cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        // Never attempt background popup calls without a user click;
        // public folders load without OAuth and private access can be reconnected on click.
        cachedAccessToken = null;
        tokenExpiresAt = 0;
        onAuthFailure?.(user);
      }
    } else {
      cachedAccessToken = null;
      tokenExpiresAt = 0;
      onAuthFailure?.(null);
    }
  });
};

// Must only be called directly from a user click/gesture
export const googleSignIn = async (options?: {
  switchAccount?: boolean;
}): Promise<{ user: User; accessToken: string }> => {
  try {
    isSigningIn = true;
    const provider = createProvider({
      switchAccount: options?.switchAccount,
      loginHint: auth.currentUser?.email,
    });
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Could not obtain Google Drive access token. Please try signing in again.');
    }
    cachedAccessToken = credential.accessToken;
    tokenExpiresAt = Date.now() + 50 * 60 * 1000;
    return { user: result.user, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = (): string | null => {
  return isTokenFresh() ? cachedAccessToken : null;
};

export const getFreshAccessToken = async (): Promise<string | null> => {
  return isTokenFresh() ? cachedAccessToken : null;
};

export const clearAccessToken = (): void => {
  cachedAccessToken = null;
  tokenExpiresAt = 0;
};

export const logout = async (): Promise<void> => {
  cachedAccessToken = null;
  tokenExpiresAt = 0;
  await auth.signOut();
};
