import { HttpError, handler, db, limitByIp, requireCreatorAccess, logEvent } from "../lib/security.mjs";
import { validate, view } from "../lib/experience.mjs";
import { publishProblem, removeAll } from "../lib/media.mjs";

const NOT_FOUND = () => new HttpError(404, "Not found.");
const STALE = () => new HttpError(409, "This was changed somewhere else. Reload before saving.");

// Public Firebase Web SDK configuration for project lovecraft-4852a.
// These are public client identifiers, not Admin credentials; authorization is enforced server-side.
const FIREBASE_WEB_CONFIG = {
  apiKey: "AIzaSyDuy18axbL7WkwyW-TW9ak7MpyJJHVM-UU",
  authDomain: "lovecraft-4852a.firebaseapp.com",
  projectId: "lovecraft-4852a",
  storageBucket: "lovecraft-4852a.firebasestorage.app",
  messagingSenderId: "291824505983",
  appId: "1:291824505983:web:f35aef18a6c11719bddb4a",
  measurementId: "G-10C8B57WZH"
};

export default handler(async (body, request, context) => {
  // Returned before any Firebase Admin or Firestore work, so sign-in can start even while the
  // server's Firebase credentials or database are still being verified.
  if (body.action === "config") return FIREBASE_WEB_CONFIG;
  await limitByIp(context, "creator", 120);
  const access = await requireCreatorAccess(request);
  const { uid, authorizedUids, owns } = access;
  const all = db().collection("experiences");

  if (body.action === "list") {
    const snaps = await Promise.all(authorizedUids.map((ownerUid) => all.where("ownerUid", "==", ownerUid).limit(20).get()));
    const byId = new Map();
    for (const snap of snaps) {
      for (const d of snap.docs) byId.set(d.ref.id, view(d.ref.id, d.data()));
    }
    return { experiences: [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 20) };
  }
  if (body.action === "delete") {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(body.id || "")) throw NOT_FOUND();
    const old = (await all.doc(body.id).get()).data();
    if (!owns(old?.ownerUid)) throw NOT_FOUND();
    if (old.status === "published") throw new HttpError(409, "Disable the experience before deleting it.");
    const storageOwner = old.ownerUid || uid;
    await removeAll(`invitations/${body.id}/`); // new invitation-scoped images & audio
    await removeAll(`creators/${storageOwner}/${body.id}/`); // legacy files, including abandoned uploads
    if (storageOwner !== uid) await removeAll(`creators/${uid}/${body.id}/`);
    const links = await db().collection("invitations").where("experienceId", "==", body.id).limit(200).get();
    for (const link of links.docs) await link.ref.delete();
    await all.doc(body.id).delete();
    logEvent("experience_delete", { experienceId: body.id });
    return { deleted: true };
  }
  if (!["save", "publish", "disable"].includes(body.action)) throw new HttpError(400, "Unknown action.");
  if (body.id !== undefined && !/^[A-Za-z0-9_-]{1,40}$/.test(body.id)) throw NOT_FOUND();
  if (body.id === undefined && body.action !== "save") throw NOT_FOUND();
  const fields = body.action === "save" ? validate(body.data) : null;
  const ref = body.id === undefined ? all.doc() : all.doc(body.id);

  return db().runTransaction(async (tx) => {
    const old = (await tx.get(ref)).data();
    if (body.id !== undefined && !owns(old?.ownerUid)) throw NOT_FOUND();
    const now = Math.max(Date.now(), (old?.updatedAt || 0) + 1); // doubles as the version number
    if (old?.updatedAt && body.version !== old.updatedAt) throw STALE();
    const status = old?.status || "draft";
    let change;
    if (body.action === "save") {
      if (status === "published" && !fields.recipientName) throw new HttpError(400, "A published experience needs her name.");
      change = { ...fields, status, updatedAt: now };
    } else if (body.action === "publish") {
      if (!old.recipientName) throw new HttpError(400, "Add her name and save before publishing.");
      const problem = await publishProblem(old.media);
      if (problem) throw new HttpError(400, problem);
      change = { status: "published", publishedAt: now, updatedAt: now };
    } else {
      if (status !== "published") throw new HttpError(409, "Only a published experience can be disabled.");
      change = { status: "disabled", updatedAt: now };
    }
    const next = old ? { ...old, ...change } : { ownerUid: uid, createdAt: now, ...change };
    tx.set(ref, next);
    logEvent(`experience_${body.action}`, { experienceId: ref.id });
    return { experience: view(ref.id, next) };
  });
});
