import {
  MAX_CREATOR_ACCOUNTS,
  HttpError,
  handler,
  db,
  app,
  optionalEnv,
  extractAuthorizedUids,
  limitByIp,
  logEvent
} from "../lib/security.mjs";
import { getAuth } from "firebase-admin/auth";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function buildNextRegistry(existingData, newEntry, preExistingAuthUsers = []) {
  const existingUids = [];
  const existingAccounts = [];
  const addAccount = (uid, email = "", registeredAt = Date.now(), method = "registered") => {
    if (typeof uid !== "string" || !uid.trim() || existingUids.includes(uid.trim())) return;
    const cleanUid = uid.trim();
    existingUids.push(cleanUid);
    existingAccounts.push({ uid: cleanUid, email, registeredAt, method });
  };

  if (Array.isArray(existingData?.accounts)) {
    for (const acc of existingData.accounts) {
      addAccount(acc?.uid, acc?.email || "", acc?.registeredAt || existingData.initializedAt || Date.now(), acc?.method || existingData.method || "registered");
    }
  }
  if (Array.isArray(existingData?.uids)) {
    for (const u of existingData.uids) addAccount(u, u === existingData?.uid ? existingData?.email || "" : "", existingData?.initializedAt || Date.now(), existingData?.method || "legacy");
  }
  if (existingData?.uid) {
    addAccount(existingData.uid, existingData.email || "", existingData.initializedAt || Date.now(), existingData.method || "legacy");
  }
  // If an account was already created in Firebase Console before system/creator existed,
  // preserve it in slot 1 so registering a second account still honors existing data & the 2-account max.
  if (!existingData) {
    for (const pre of preExistingAuthUsers) {
      addAccount(pre.uid, pre.email || "", Date.now(), "existing-firebase-user");
    }
  }

  if (newEntry && !existingUids.includes(newEntry.uid)) {
    if (existingUids.length >= MAX_CREATOR_ACCOUNTS) {
      throw new HttpError(409, "Two creator accounts are already registered. A third creator account cannot be created.");
    }
    addAccount(newEntry.uid, newEntry.email, newEntry.registeredAt, newEntry.method);
  }

  return {
    uid: existingUids[0] || newEntry?.uid || "",
    email: existingAccounts[0]?.email || newEntry?.email || "",
    uids: existingUids,
    accounts: existingAccounts,
    initializedAt: existingData?.initializedAt || Date.now(),
    updatedAt: Date.now(),
    method: existingUids.length > 1 ? "dual-creator" : (existingAccounts[0]?.method || newEntry?.method || "creator-setup")
  };
}

// Creator account setup & registration (strictly limited to 2 authorized accounts).
export default handler(async (body, request, context) => {
  const action = body.action || "initialize";
  const auth = getAuth(app());
  const creatorRef = db().collection("system").doc("creator");

  if (action === "register") {
    await limitByIp(context, "creator_register", 15, 60 * 60 * 1000);
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
      throw new HttpError(400, "Enter a valid email address.");
    }
    if (password.length < 8 || password.length > 128) {
      throw new HttpError(400, "Password must be between 8 and 128 characters.");
    }

    const systemSnap = await creatorRef.get();
    const systemData = systemSnap.exists ? systemSnap.data() : null;
    const registeredUids = extractAuthorizedUids(systemData, "");
    if (registeredUids.length >= MAX_CREATOR_ACCOUNTS) {
      throw new HttpError(409, "Two creator accounts are already registered. Sign in or reset your password instead.");
    }

    // Inspect Firebase Auth users when system/creator is not yet full to enforce the project-wide 2-account limit.
    const listed = await auth.listUsers(MAX_CREATOR_ACCOUNTS + 1);
    const preExisting = systemSnap.exists ? [] : listed.users;
    if (!systemSnap.exists && (listed.users.length >= MAX_CREATOR_ACCOUNTS || listed.pageToken)) {
      throw new HttpError(409, "Two creator accounts already exist in Firebase Authentication. Sign in with an existing account or contact the project owner.");
    }

    let createdUser;
    try {
      createdUser = await auth.createUser({ email, password, emailVerified: false });
    } catch (error) {
      const code = error?.code || error?.errorInfo?.code || "";
      if (code === "auth/email-already-exists") {
        throw new HttpError(409, "An account with this email already exists. Sign in or use Forgot password.");
      }
      if (code === "auth/invalid-password") {
        throw new HttpError(400, "Password is too weak. Use at least 8 characters.");
      }
      if (code === "auth/invalid-email") {
        throw new HttpError(400, "Enter a valid email address.");
      }
      throw error;
    }

    try {
      await db().runTransaction(async (tx) => {
        const snap = await tx.get(creatorRef);
        const nextDoc = buildNextRegistry(
          snap.exists ? snap.data() : null,
          { uid: createdUser.uid, email, registeredAt: Date.now(), method: "registered" },
          preExisting
        );
        tx.set(creatorRef, nextDoc);
      });
    } catch (err) {
      // Never leave an orphan 3rd Auth user if a concurrent registration took slot 2.
      await auth.deleteUser(createdUser.uid).catch(() => {});
      throw err;
    }

    logEvent("creator_registered", { uidSuffix: createdUser.uid.slice(-6) });
    return { registered: true, email, message: "Creator account created. Signing you in…" };
  }

  if (action !== "initialize") throw new HttpError(400, "Unknown action.");

  // Legacy/manual Firebase Console account activation: allows signing in and claiming slot 1 or 2.
  await limitByIp(context, "creator_init", 10, 60 * 60 * 1000);
  const match = /^Bearer (.+)$/.exec(request.headers.get("authorization") || "");
  if (!match) throw new HttpError(401, "Sign in with your Firebase email and password first.");

  let user;
  try { user = await auth.verifyIdToken(match[1], true); }
  catch { throw new HttpError(401, "Your sign-in expired. Please sign in again."); }
  if (!user.email || user.firebase?.sign_in_provider !== "password") {
    throw new HttpError(403, "Use an email/password account created for LOVECRAFT.");
  }

  const configured = optionalEnv("CREATOR_UIDS").split(",").map((v) => v.trim()).filter(Boolean);
  const allowlisted = configured.includes(user.uid);
  const listed = allowlisted ? null : await auth.listUsers(MAX_CREATOR_ACCOUNTS + 1);
  if (!allowlisted && (listed.users.length > MAX_CREATOR_ACCOUNTS || listed.pageToken)) {
    throw new HttpError(409, "First-time setup allows at most two Firebase Authentication users. Remove extra accounts or configure CREATOR_UIDS.");
  }
  if (!allowlisted && !listed.users.some((u) => u.uid === user.uid)) {
    throw new HttpError(403, "Account was not found in this Firebase project.");
  }

  await db().runTransaction(async (tx) => {
    const existing = await tx.get(creatorRef);
    const data = existing.exists ? existing.data() : null;
    const currentUids = extractAuthorizedUids(data, "");
    if (currentUids.includes(user.uid)) return; // safe idempotent retry
    const nextDoc = buildNextRegistry(
      data,
      { uid: user.uid, email: user.email, registeredAt: Date.now(), method: allowlisted ? "creator-uids-allowlist" : "firebase-auth-claim" },
      []
    );
    tx.set(creatorRef, nextDoc);
  });

  logEvent("creator_initialized", { uidSuffix: user.uid.slice(-6) });
  return { initialized: true, message: "Creator account initialized. You can now use the dashboard." };
});
