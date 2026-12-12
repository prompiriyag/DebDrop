import { initializeApp } from "firebase/app";
import { ReCaptchaEnterpriseProvider, getToken, initializeAppCheck, type AppCheck } from "firebase/app-check";
import { connectAuthEmulator, getAuth } from "firebase/auth";
import { connectFirestoreEmulator, disableNetwork, enableNetwork, initializeFirestore } from "firebase/firestore";
import { isAppleWebKit } from "../lib/platform";

const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID as string;
const useEmulator = import.meta.env.VITE_USE_EMULATOR === "true";

const app = initializeApp({
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
});

/**
 * App Check proves each request comes from this site in a real browser (reCAPTCHA Enterprise,
 * invisible), so scripts cannot use the Firebase config to burn the free quota. It is on only when
 * VITE_RECAPTCHA_SITE_KEY is set, and never against the local emulators used by the tests.
 * During `npm run dev` it uses a debug token instead of reCAPTCHA: the browser console prints the
 * token once, and it has to be registered in the Firebase console (App Check, Manage debug tokens).
 * Must start before Auth and Firestore are used.
 */
const recaptchaSiteKey = import.meta.env.VITE_RECAPTCHA_SITE_KEY as string | undefined;
let appCheck: AppCheck | null = null;
if (recaptchaSiteKey && !useEmulator) {
  if (import.meta.env.DEV) {
    (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  }
  appCheck = initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(recaptchaSiteKey),
    isTokenAutoRefreshEnabled: true,
  });
}

/** Headers for a request made outside the Firebase SDK (see leaveOnUnload): the App Check token, if on. */
export async function appCheckHeaders(): Promise<Record<string, string>> {
  if (!appCheck) return {};
  try {
    const { token } = await getToken(appCheck);
    return { "X-Firebase-AppCheck": token };
  } catch {
    return {};
  }
}

export const auth = getAuth(app);
// On Safari's engine (Safari, and every browser on iPhone and iPad) Firestore's streaming connection
// can stall so that updates stop arriving until a reload. Long polling is steadier there.
export const db = initializeFirestore(app, isAppleWebKit() ? { experimentalForceLongPolling: true } : {});

// Used by the end-to-end tests: `VITE_USE_EMULATOR=true` points the app at local emulators.
if (useEmulator) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
}

/** Drop and reopen the connection to Firestore, so listeners catch up after the page was asleep. */
export async function reconnectFirestore(): Promise<void> {
  await disableNetwork(db);
  await enableNetwork(db);
}

/** Firestore's REST address for this project, for requests that must outlive the page (see leaveOnUnload). */
export const firestoreRestBase = `${useEmulator ? "http://127.0.0.1:8080" : "https://firestore.googleapis.com"}/v1/projects/${projectId}/databases/(default)/documents`;
