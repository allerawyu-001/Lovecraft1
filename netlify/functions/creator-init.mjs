import { handler, db, app, optionalEnv, HttpError, limitByIp, logEvent } from "../lib/security.mjs";
import { getAuth } from "firebase-admin/auth";

// One-time bootstrap for a Firebase project with exactly one manually-created user.
// Public Firebase sign-up must remain disabled. The server never accepts a UID from the browser.
export default handler(async (_body, request, context) => {
  await limitByIp(context, "creator_init", 5, 60 * 60 * 1000);
  const match = /^Bearer (.+)$/.exec(request.headers.get("authorization") || "");
  if (!match) throw new HttpError(401, "Sign in with your Firebase email and password first.");

  const auth = getAuth(app());
  let user;
  try { user = await auth.verifyIdToken(match[1], true); }
  catch { throw new HttpError(401, "Your sign-in expired. Please sign in again."); }
  if (!user.email || user.firebase?.sign_in_provider !== "password") {
    throw new HttpError(403, "Use the email/password account created by the project owner.");
  }

  const configured = optionalEnv("CREATOR_UIDS").split(",").map((v) => v.trim()).filter(Boolean);
  const allowlisted = configured.includes(user.uid);
  const creatorRef = db().collection("system").doc("creator");

  if (!allowlisted) {
    // This deployment path deliberately avoids UID copying. To prevent an arbitrary first claimant,
    // only bootstrap when the Firebase project contains exactly one Auth user and public sign-up is off.
    const listed = await auth.listUsers(2);
    if (listed.users.length !== 1 || listed.pageToken) {
      throw new HttpError(409, "First-time setup requires exactly one Firebase Authentication user. Remove unintended test accounts or configure CREATOR_UIDS manually.");
    }
    if (listed.users[0].uid !== user.uid) throw new HttpError(403, "This is not the only account in the Firebase project.");
  }

  await db().runTransaction(async (tx) => {
    const existing = await tx.get(creatorRef);
    if (existing.exists) {
      if (existing.data()?.uid !== user.uid) throw new HttpError(409, "LOVECRAFT creator setup has already been completed.");
      return; // safe retry by the already initialized owner
    }
    tx.create(creatorRef, {
      uid: user.uid,
      email: user.email,
      initializedAt: Date.now(),
      method: allowlisted ? "creator-uids-allowlist" : "single-existing-firebase-user"
    });
  });

  logEvent("creator_initialized", { uidSuffix: user.uid.slice(-6) });
  return { initialized: true, message: "Creator account initialized. You can now use the dashboard." };
});
