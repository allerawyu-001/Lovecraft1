// Trusted server code. The Admin SDK bypasses Firestore rules, so every check is made here.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

export const MAX_CREATOR_ACCOUNTS = 2;
const DEFAULT_FIREBASE_PROJECT_ID = "lovecraft-4852a";

export class HttpError extends Error {
  constructor(status, message, meta = {}) {
    super(message);
    this.status = status;
    if (meta.stage) this.stage = meta.stage;
    if (meta.code) this.code = meta.code;
  }
}
export class MissingEnvError extends HttpError {
  constructor(name) {
    super(503, `Server configuration is incomplete (missing ${name}). Configure it in your Netlify environment variables.`);
    this.name = "MissingEnvError";
    this.missingEnv = name;
  }
}
export const INVALID = () => new HttpError(403, "This invitation link is not valid.");
export const TOO_MANY = () => new HttpError(429, "Too many attempts. Please wait a few minutes and try again.");

function readEnv(name) {
  const netlifyVal = typeof globalThis.Netlify !== "undefined" ? globalThis.Netlify?.env?.get?.(name) : undefined;
  return (netlifyVal !== undefined && netlifyVal !== "" ? netlifyVal : process.env[name]) || "";
}

export function env(name) {
  const value = readEnv(name);
  if (!value) throw new MissingEnvError(name);
  return value;
}

export function optionalEnv(name) {
  return readEnv(name);
}

function normalizePrivateKey(raw) {
  let key = String(raw || "").trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1);
  }
  return key.replace(/\\n/g, "\n").replace(/\r\n/g, "\n");
}

export function firebaseProjectId() {
  return optionalEnv("FIREBASE_PROJECT_ID").trim() || DEFAULT_FIREBASE_PROJECT_ID;
}

export function storageBucket() {
  const configured = optionalEnv("FIREBASE_STORAGE_BUCKET").trim().replace(/^gs:\/\//i, "").replace(/\/+$/, "");
  return configured || `${firebaseProjectId()}.firebasestorage.app`;
}

export function app() {
  if (getApps().length) return getApps()[0];
  const projectId = firebaseProjectId();
  const clientEmail = env("FIREBASE_CLIENT_EMAIL").trim();
  const privateKey = normalizePrivateKey(env("FIREBASE_PRIVATE_KEY"));
  return initializeApp({
    credential: cert({ projectId, clientEmail, privateKey }),
    storageBucket: storageBucket()
  });
}

export const db = () => getFirestore(app());
export const sha256 = (value) => createHash("sha256").update(value).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url"); // 256 bits

// Never pass tokens, keys, emails or raw IP addresses to this.
export const logEvent = (event, details = {}) => console.log(JSON.stringify({ event, ...details }));

const json = (body, status) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const sanitizeLogText = (value) =>
  String(value || "")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/K00[A-Za-z0-9+/=_-]{16,}/g, "[REDACTED_KEY]")
    .replace(/AIza[A-Za-z0-9_-]{20,}/g, "[REDACTED_KEY]")
    .replace(/cloudinary:\/\/[^\s"']+/gi, "cloudinary://[REDACTED]")
    .replace(/(X-Amz-Signature|X-Amz-Credential|Signature|AWSAccessKeyId|api_secret|api_key|__cld_token__)=[^&\s"']+/gi, "$1=[REDACTED]")
    .replace(/s--[A-Za-z0-9_-]{6,}--/g, "s--[REDACTED]--")
    .replace(/-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g, "[REDACTED_PEM]")
    .slice(0, 240);

export function handler(run) {
  return async (request, context) => {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    try {
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== "object") throw new HttpError(400, "Bad request.");
      return json(await run(body, request, context), 200);
    } catch (error) {
      if (error instanceof HttpError) {
        logEvent(error.missingEnv ? "service_unavailable" : "request_rejected", {
          status: error.status,
          ...(error.stage && { stage: error.stage }),
          ...(error.code && { code: error.code }),
          ...(error.missingEnv && { missingEnv: error.missingEnv }),
          reason: sanitizeLogText(error.message)
        });
        return json({
          error: error.message,
          ...(error.stage && { stage: error.stage }),
          ...(error.code && { code: error.code })
        }, error.status);
      }
      const errCode = error?.Code ?? error?.status ?? error?.code ?? error?.$metadata?.httpStatusCode;
      logEvent("server_error", {
        name: error?.name,
        code: errCode,
        httpStatus: error?.$metadata?.httpStatusCode,
        ...(error?.stage && { stage: error.stage }),
        ...(error?.missingEnv && { missingEnv: error.missingEnv }),
        reason: sanitizeLogText(error?.message)
      });
      const message = error?.missingEnv
        ? `Server configuration is incomplete (missing ${error.missingEnv}).`
        : "Something went wrong. Please try again later.";
      return json({
        error: message,
        ...(error?.stage && { stage: error.stage }),
        ...(errCode && { code: String(errCode) })
      }, 500);
    }
  };
}

const FALLBACK_RATE_SECRET = randomBytes(32);

// Fixed-window counter stored in Firestore, updated atomically.
export async function limitByIp(context, bucket, limit, windowMs = 10 * 60 * 1000) {
  const rateSecret = optionalEnv("RATE_LIMIT_SECRET") || FALLBACK_RATE_SECRET;
  const ip = createHmac("sha256", rateSecret).update(context?.ip || "unknown").digest("hex");
  const ref = db().collection("rateLimits").doc(`${bucket}_${ip}`);
  await db().runTransaction(async (tx) => {
    const now = Date.now();
    let data = (await tx.get(ref)).data();
    if (!data || now - data.start >= windowMs) data = { start: now, count: 0 };
    if (data.count >= limit) throw TOO_MANY();
    tx.set(ref, { start: data.start, count: data.count + 1, expiresAt: new Date(data.start + windowMs) });
  });
}

export const isUsable = (data) =>
  Boolean(data) && data.status === "active" && !data.revokedAt && data.expiresAt > Date.now();

export async function resolveInvitation(token) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw INVALID();
  const found = await db().collection("invitations").where("tokenHash", "==", sha256(token)).limit(1).get();
  const doc = found.docs[0];
  const invitation = doc?.data();
  if (!doc || !isUsable(invitation)) throw INVALID();
  // Drafts and disabled experiences look exactly like a bad link.
  const experienceSnap = await db().collection("experiences").doc(invitation.experienceId).get();
  const experience = experienceSnap.data();
  if (experience?.status !== "published") throw INVALID();
  return { ref: doc.ref, invitation, experience };
}

export async function findInvitation(token) {
  return (await resolveInvitation(token)).ref;
}

export const isSessionId = (value) => typeof value === "string" && /^[0-9a-f-]{36}$/.test(value);

// Combines system/creator UIDs (up to MAX_CREATOR_ACCOUNTS) with optional CREATOR_UIDS env allowlist.
export function extractAuthorizedUids(systemData, configuredEnv = optionalEnv("CREATOR_UIDS")) {
  const result = [];
  const push = (value) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed && !result.includes(trimmed)) result.push(trimmed);
  };
  if (Array.isArray(systemData?.uids)) {
    for (const u of systemData.uids) push(u);
  }
  push(systemData?.uid);
  const systemOnlyCount = result.length;
  // Cap system/creator-registered accounts at MAX_CREATOR_ACCOUNTS even if Firestore was edited manually,
  // while preserving any explicitly configured CREATOR_UIDS environment overrides.
  const capped = result.slice(0, MAX_CREATOR_ACCOUNTS);
  for (const u of configuredEnv.split(",")) push(u);
  for (const u of configuredEnv.split(",").map((v) => v.trim()).filter(Boolean)) {
    if (!capped.includes(u)) capped.push(u);
  }
  return systemOnlyCount > 0 || capped.length > 0 ? capped : [];
}

export async function requireCreatorAccess(request) {
  const match = /^Bearer (.+)$/.exec(request.headers.get("authorization") || "");
  if (!match) throw new HttpError(401, "Unauthorized");
  const auth = getAuth(app()); // configuration errors surface as 500, not 401
  let user;
  try { user = await auth.verifyIdToken(match[1], true); } catch { throw new HttpError(401, "Unauthorized"); }
  if (user.firebase?.sign_in_provider !== "password") throw new HttpError(403, "Forbidden");
  const initialized = await db().collection("system").doc("creator").get();
  const authorizedUids = extractAuthorizedUids(initialized.exists ? initialized.data() : null);
  if (authorizedUids.includes(user.uid)) {
    return {
      uid: user.uid,
      authorizedUids,
      owns: (ownerUid) => typeof ownerUid === "string" && authorizedUids.includes(ownerUid)
    };
  }
  if (!initialized.exists && authorizedUids.length === 0) {
    throw new HttpError(403, "Creator setup is not complete yet. Create a creator account or complete first-time setup.");
  }
  throw new HttpError(403, "This account is not authorized as a LOVECRAFT creator.");
}

export async function requireCreator(request) {
  return (await requireCreatorAccess(request)).uid;
}
