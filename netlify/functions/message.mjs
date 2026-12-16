// Recipient media access: valid invitation, published experience, and the journey's final step approved.
import { HttpError, handler, limitByIp, findInvitation, logEvent } from "../lib/security.mjs";
import { experienceRef, keyOf, playable } from "../lib/media.mjs";

export default handler(async (body, request, context) => {
  await limitByIp(context, "message", 30);
  const ref = await findInvitation(body.invitation);
  const invitation = (await ref.get()).data();
  const approved = Boolean(invitation.finalSessionId) || invitation.journeyStage === "ready";
  const media = (await experienceRef(invitation.experienceId).get()).data()?.media;
  if (body.action === "skip" && !approved) {
    // Fallback when the AI conversation keeps failing: only after at least two real attempts.
    if ((invitation.tokenCount || 0) < 2) throw new HttpError(409, "Please try the conversation again first.");
    await ref.update({ journeyStage: "ready", finalSessionId: "skipped" });
    logEvent("conversation_skipped", { invitationId: ref.id });
  } else if (!approved) throw new HttpError(409, "The message is not ready yet.");
  if (body.action === "listened") {
    if (!invitation.listenedAt) await ref.update({ listenedAt: Date.now() });
    return { ok: true };
  }
  if (!media?.audio || !keyOf(media.audio)) {
    return { hasAudio: false, listened: Boolean(invitation.listenedAt) };
  }
  return { ...(await playable(media)), hasAudio: true, listened: Boolean(invitation.listenedAt) };
});
