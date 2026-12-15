// Single shared Firebase Web SDK initialization for the Creator Dashboard.
// Contains only public Firebase Web App identifiers (never Admin or Gemini secrets).
import { initializeApp, getApps, getApp } from "firebase/app";
import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  verifyPasswordResetCode,
  confirmPasswordReset,
  signOut,
  onAuthStateChanged
} from "firebase/auth";

export const firebaseConfig = {
  apiKey: "AIzaSyDuy18axbL7WkwyW-TW9ak7MpyJJHVM-UU",
  authDomain: "lovecraft-4852a.firebaseapp.com",
  projectId: "lovecraft-4852a",
  storageBucket: "lovecraft-4852a.firebasestorage.app",
  messagingSenderId: "291824505983",
  appId: "1:291824505983:web:f35aef18a6c11719bddb4a",
  measurementId: "G-10C8B57WZH"
};

export const firebaseApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const firebaseAuth = getAuth(firebaseApp);

const persistenceReady = setPersistence(firebaseAuth, browserLocalPersistence).catch(() => {});

export async function signInCreator(email, password) {
  await persistenceReady;
  const credential = await signInWithEmailAndPassword(firebaseAuth, String(email || "").trim(), String(password || ""));
  return credential.user;
}

export async function sendCreatorPasswordReset(email) {
  const cleanEmail = String(email || "").trim();
  const actionUrl = typeof window !== "undefined" ? `${window.location.origin}/creator` : null;
  if (actionUrl) {
    try {
      await sendPasswordResetEmail(firebaseAuth, cleanEmail, { url: actionUrl, handleCodeInApp: true });
      return;
    } catch (error) {
      // If the deployment domain has not been added to Firebase Authorized Domains yet,
      // fall back cleanly to Firebase Auth's default hosted password-reset handler.
      if (error?.code !== "auth/unauthorized-continue-uri" && error?.code !== "auth/invalid-continue-uri") {
        throw error;
      }
    }
  }
  await sendPasswordResetEmail(firebaseAuth, cleanEmail);
}

export async function verifyCreatorResetCode(oobCode) {
  return verifyPasswordResetCode(firebaseAuth, String(oobCode || "").trim());
}

export async function confirmCreatorPasswordReset(oobCode, newPassword) {
  return confirmPasswordReset(firebaseAuth, String(oobCode || "").trim(), String(newPassword || ""));
}

export async function signOutCreator() {
  await signOut(firebaseAuth);
}

export { onAuthStateChanged };
