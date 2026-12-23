import { HttpError, handler, db, optionalEnv, limitByIp, requireCreatorAccess, newToken, sha256, isUsable, logEvent } from "../lib/security.mjs";

const isId = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(v);
const NOT_FOUND = () => new HttpError(404, "Not found.");

function resolveOrigin(request) {
  const configured = optionalEnv("APP_ORIGIN").trim() || optionalEnv("URL").trim();
  if (configured) {
    const withScheme = /^https?:\/\//i.test(configured) ? configured : `https://${configured}`;
    return new URL(withScheme).origin;
  }
  const proto = (request.headers.get("x-forwarded-proto") || "https").split(",")[0].trim();
  const host = (request.headers.get("x-forwarded-host") || request.headers.get("host") || "").split(",")[0].trim();
  if (!host) throw new Error("Missing environment variable APP_ORIGIN");
  return new URL(`${proto}://${host}`).origin;
}

export default handler(async (body, request, context) => {
  await limitByIp(context, "admin", 120);
  const access = await requireCreatorAccess(request);
  const { uid, owns } = access;

  if (body.action === "create") {
    const days = body.expiresInDays ?? 30;
    if (!Number.isInteger(days) || days < 1 || days > 90) throw new HttpError(400, "expiresInDays must be 1 to 90.");
    const origin = resolveOrigin(request);
    const now = Date.now();
    if (!isId(body.experienceId)) throw NOT_FOUND();
    const experience = db().collection("experiences").doc(body.experienceId);
    const found = (await experience.get()).data();
    if (!owns(found?.ownerUid)) throw NOT_FOUND();
    if (found.status !== "published") throw new HttpError(409, "Publish the experience before creating a link.");
    const token = newToken();
    const ref = db().collection("invitations").doc(); // random ID, unrelated to the secret
    const expiresAt = now + days * 24 * 60 * 60 * 1000;
    await ref.set({
      tokenHash: sha256(token), experienceId: experience.id, createdBy: uid,
      createdAt: now, expiresAt, status: "active", revokedAt: null,
      tokenCount: 0, lastUsedAt: null, leaseId: null, leaseExpiresAt: 0
    });
    logEvent("invitation_created", { invitationId: ref.id });
    // The only time the raw token exists outside the recipient's link. "#" keeps it out of server logs.
    return { invitationId: ref.id, experienceId: experience.id, expiresAt, url: `${origin}/journey#invite=${token}` };
  }

  if (body.action === "list") {
    if (!isId(body.experienceId)) throw NOT_FOUND();
    if (!owns((await db().collection("experiences").doc(body.experienceId).get()).data()?.ownerUid)) throw NOT_FOUND();
    const found = await db().collection("invitations").where("experienceId", "==", body.experienceId).limit(50).get();
    return {
      invitations: found.docs.filter((d) => owns(d.data().createdBy)).map((d) => ({
        invitationId: d.ref.id,
        createdAt: d.data().createdAt,
        expiresAt: d.data().expiresAt,
        lastUsedAt: d.data().lastUsedAt,
        journeyStage: d.data().journeyStage || "connection",
        conversationStage: d.data().conversationStage || null,
        experienceStage: d.data().experienceStage || null,
        memoryResponseCount: d.data().memoryResponseCount || 0,
        memoryProgress: d.data().memoryProgress || null,
        listened: Boolean(d.data().listenedAt),
        recipientRecording: d.data().recipientRecording ? {
          duration: d.data().recipientRecording.duration,
          createdAt: d.data().recipientRecording.createdAt,
          status: d.data().recipientRecording.status
        } : null,
        status: d.data().status === "revoked" ? "revoked" : isUsable(d.data()) ? "active" : "expired"
      })).sort((a, b) => b.createdAt - a.createdAt)
    };
  }

  if (body.action !== "status" && body.action !== "revoke") throw new HttpError(400, "Unknown action.");
  if (!isId(body.invitationId)) throw NOT_FOUND();
  const ref = db().collection("invitations").doc(body.invitationId);
  const data = (await ref.get()).data();
  if (!data || !owns(data.createdBy)) throw NOT_FOUND();

  if (body.action === "revoke") {
    await ref.update({ status: "revoked", revokedAt: Date.now(), leaseId: null, leaseExpiresAt: 0 });
    logEvent("invitation_revoked", { invitationId: ref.id });
    return { invitationId: ref.id, status: "revoked" };
  }
  return {
    invitationId: ref.id, experienceId: data.experienceId,
    status: data.status === "revoked" ? "revoked" : isUsable(data) ? "active" : "expired",
    createdAt: data.createdAt, expiresAt: data.expiresAt, lastUsedAt: data.lastUsedAt,
    journeyStage: data.journeyStage || "connection",
    listened: Boolean(data.listenedAt),
    tokenCount: data.tokenCount, sessionActive: data.leaseExpiresAt > Date.now()
  };
});
