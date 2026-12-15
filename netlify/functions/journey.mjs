import { HttpError, INVALID, handler, db, limitByIp, findInvitation, isUsable, isSessionId } from "../lib/security.mjs";
import { STAGES } from "../lib/journey.mjs";

// The stored stage is the only journey data kept. No words from the conversation are accepted.
export default handler(async (body, request, context) => {
  await limitByIp(context, "journey", 60);
  const { action, stage, sessionId } = body;
  if (!isSessionId(sessionId) || !["advance", "final", "ready"].includes(action)) throw new HttpError(400, "Bad request.");
  const ref = await findInvitation(body.invitation);
  return db().runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (!isUsable(data)) throw INVALID();
    const current = data.journeyStage || "connection";
    const at = STAGES.indexOf(current);
    // "ready" may arrive just after the lock is released, so it is tied to the approved session instead.
    if (action === "ready") {
      if (data.finalSessionId !== sessionId) throw new HttpError(409, "Not approved.");
      tx.update(ref, { journeyStage: "ready" });
      return { approved: true, stage: "ready" };
    }
    if (data.leaseId !== sessionId) throw new HttpError(409, "This session is no longer active.");
    if (action === "final") {
      if (current !== "surprise") return { approved: false, stage: current };
      tx.update(ref, { finalSessionId: sessionId });
      return { approved: true, stage: current };
    }
    const to = STAGES.indexOf(stage);
    if (stage === "ready" || to < 0 || to > at + 1) return { approved: false, stage: current };
    if (to === at + 1) tx.update(ref, { journeyStage: stage });
    return { approved: true, stage: to > at ? stage : current };
  });
});
