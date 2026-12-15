import { HttpError, INVALID, handler, db, limitByIp, findInvitation, isUsable, isSessionId } from "../lib/security.mjs";

// Keeps the one-session lock alive, or releases it.
export default handler(async (body, request, context) => {
  await limitByIp(context, "session", 120);
  const { action, sessionId } = body;
  if (!isSessionId(sessionId) || !["heartbeat", "release"].includes(action)) throw new HttpError(400, "Bad request.");
  const ref = await findInvitation(body.invitation);
  await db().runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (!isUsable(data)) throw INVALID();
    const mine = data.leaseId === sessionId;
    if (action === "release") { if (mine) tx.update(ref, { leaseId: null, leaseExpiresAt: 0 }); return; }
    if (!mine) throw new HttpError(409, "This session is no longer active.");
    tx.update(ref, { leaseExpiresAt: Date.now() + 2 * 60 * 1000 });
  });
  return { ok: true };
});
