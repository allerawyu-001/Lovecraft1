// Trusted server code. The Admin SDK bypasses Firestore rules, so every check is made here.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const INVALID = () => new HttpError(403, "This invitation link is not valid.");
export const TOO_MANY = () => new HttpError(429, "Too many attempts. Please wait a few minutes and try again.");

function readEnv(name) {
  const netlifyVal = typeof globalThis.Netlify !== "undefined" ? globalThis.Netlify?.env?.get?.(name) : undefined;
  return (netlifyVal !== undefined && netlifyVal !== "" ? netlifyVal : process.env[name]) || "";
}

export function env(name) {
  const value = readEnv(name);
  if (!value) {
    const err = new Error(`Missing environment variable ${name}`);
    err.missingEnv = name;
    throw err;
  }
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

export function storageBucket() {
  const configured = optionalEnv("FIREBASE_STORAGE_BUCKET").trim().replace(/^gs:\/\//i, "").replace(/\/+$/, "");
  return configured || `${env("FIREBASE_PROJECT_ID").trim()}.firebasestorage.app`;
}

export function app() {
  if (getApps().length) return getApps()[0];
  return initializeApp({
    credential: cert({
      projectId: env("FIREBASE_PROJECT_ID").trim(),
      clientEmail: env("FIREBASE_CLIENT_EMAIL").trim(),
      privateKey: normalizePrivateKey(env("FIREBASE_PRIVATE_KEY"))
    }),
    storageBucket: storageBucket()
  });
}

export const db = () => getFirestore(app());
export const sha256 = (value) => createHash("sha256").update(value).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url"); // 256 bits

// Never pass tokens, keys, emails or raw IP addresses to this.
export const logEvent = (event, details = {}) => console.log(JSON.stringify({ event, ...details }));

const json = (body, status) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export function handler(run) {
  return async (request, context) => {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    try {
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== "object") throw new HttpError(400, "Bad request.");
      return json(await run(body, request, context), 200);
    } catch (error) {
      if (error instanceof HttpError) {
        logEvent("request_rejected", { status: error.status });
        return json({ error: error.message }, error.status);
      }
      logEvent("server_error", {
        name: error?.name,
        code: error?.status ?? error?.code,
        ...(error?.missingEnv && { missingEnv: error.missingEnv })
      });
      const message = error?.missingEnv
        ? `Server configuration is incomplete (missing ${error.missingEnv}).`
        : "Something went wrong. Please try again later.";
      return json({ error: message }, 500);
    }
  };
}

// Fixed-window counter stored in Firestore, updated atomically.
export async function limitByIp(context, bucket, limit, windowMs = 10 * 60 * 1000) {
  const ip = createHmac("sha256", env("RATE_LIMIT_SECRET")).update(context?.ip || "unknown").digest("hex");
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

export async function findInvitation(token) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw INVALID();
  const found = await db().collection("invitations").where("tokenHash", "==", sha256(token)).limit(1).get();
  const doc = found.docs[0];
  if (!doc || !isUsable(doc.data())) throw INVALID();
  // Drafts and disabled experiences look exactly like a bad link.
  const experience = await db().collection("experiences").doc(doc.data().experienceId).get();
  if (experience.data()?.status !== "published") throw INVALID();
  return doc.ref;
}

export const isSessionId = (value) => typeof value === "string" && /^[0-9a-f-]{36}$/.test(value);

export async function requireCreator(request) {
  const match = /^Bearer (.+)$/.exec(request.headers.get("authorization") || "");
  if (!match) throw new HttpError(401, "Unauthorized");
  const auth = getAuth(app()); // configuration errors surface as 500, not 401
  let user;
  try { user = await auth.verifyIdToken(match[1], true); } catch { throw new HttpError(401, "Unauthorized"); }
  if (user.firebase?.sign_in_provider !== "password") throw new HttpError(403, "Forbidden");
  const configured = optionalEnv("CREATOR_UIDS").split(",").map((v) => v.trim()).filter(Boolean);
  const initialized = await db().collection("system").doc("creator").get();
  if (initialized.exists && initialized.data()?.uid === user.uid) return user.uid;
  // Backward compatibility for deployments that already use the UID allowlist.
  if (configured.includes(user.uid)) return user.uid;
  if (!initialized.exists && configured.length === 0) {
    throw new HttpError(403, "Creator setup is not complete yet. Sign in and choose 'First-time creator setup' (or configure CREATOR_UIDS).");
  }
  throw new HttpError(403, "This account is not authorized as the LOVECRAFT creator.");
}
