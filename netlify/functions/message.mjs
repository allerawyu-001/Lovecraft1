// Recipient media access and sequential 6-stage progress tracking.
// Every action verifies a valid invitation and enforces stage order server-side.
import { HttpError, handler, db, limitByIp, findInvitation, logEvent } from "../lib/security.mjs";
import { experienceRef, isCloudinaryAsset, signedAssetUrl, mediaFlagsFor, playable } from "../lib/media.mjs";
import { EXPERIENCE_STAGES } from "../lib/journey.mjs";

const completedSetFrom = (invitation = {}) => {
  const set = new Set(Array.isArray(invitation.completedStages) ? invitation.completedStages.filter((s) => EXPERIENCE_STAGES.includes(s)) : []);
  if (invitation.finalSessionId || invitation.journeyStage === "ready") {
    set.add("welcome");
    set.add("incoming_call");
    set.add("conversation");
  }
  if (invitation.listenedAt) {
    set.add("voice_message");
  }
  return set;
};

const nextStageAfter = (completed) => {
  for (const stage of EXPERIENCE_STAGES) {
    if (!completed.has(stage)) return stage;
  }
  return "gallery";
};

export default handler(async (body, request, context) => {
  await limitByIp(context, "message", 60);
  const ref = await findInvitation(body.invitation);
  const invitation = (await ref.get()).data();
  const experience = (await experienceRef(invitation.experienceId).get()).data() || {};
  const media = experience.media || {};
  const flags = mediaFlagsFor(media);

  // Stage 2: Incoming call ringtone URL (available after invitation check, before mic/AI).
  if (body.action === "ringtone") {
    if (isCloudinaryAsset(media.ringtone)) {
      return {
        hasRingtone: true,
        url: signedAssetUrl(media.ringtone),
        duration: media.ringtone.duration ?? null,
        mimeType: media.ringtone.mimeType || "audio/mpeg"
      };
    }
    return { hasRingtone: false };
  }

  // Server-enforced sequential stage completion persisted on the invitation.
  if (body.action === "completeStage") {
    const stage = String(body.stage || "");
    const idx = EXPERIENCE_STAGES.indexOf(stage);
    if (idx < 0) throw new HttpError(400, "Unknown stage.");

    let result;
    await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.data() || {};
      const completed = completedSetFrom(data);
      const approved = Boolean(data.finalSessionId) || data.journeyStage === "ready";

      // Stage 3 ("conversation") can only be marked complete by the conversation/skip flow.
      if (stage === "conversation" && !approved) {
        throw new HttpError(409, "Please complete the conversation first.");
      }

      // Check predecessor stage is completed.
      if (idx > 0) {
        const prev = EXPERIENCE_STAGES[idx - 1];
        if (!completed.has(prev)) {
          throw new HttpError(409, "Please complete the previous step first.");
        }
      }

      completed.add(stage);
      const orderedCompleted = EXPERIENCE_STAGES.filter((s) => completed.has(s));
      const nextStage = nextStageAfter(completed);
      const patch = {
        completedStages: orderedCompleted,
        experienceStage: nextStage
      };
      if (stage === "voice_message" && !data.listenedAt) {
        patch.listenedAt = Date.now();
      }
      tx.update(ref, patch);
      result = { ok: true, completedStages: orderedCompleted, experienceStage: nextStage };
    });
    logEvent("stage_completed", { invitationId: ref.id, stage });
    return result;
  }

  const approved = Boolean(invitation.finalSessionId) || invitation.journeyStage === "ready";
  if (body.action === "skip" && !approved) {
    // Fallback when the AI conversation keeps failing: only after at least two real attempts.
    if ((invitation.tokenCount || 0) < 2) throw new HttpError(409, "Please try the conversation again first.");
    const completed = completedSetFrom(invitation);
    completed.add("welcome");
    completed.add("incoming_call");
    completed.add("conversation");
    const orderedCompleted = EXPERIENCE_STAGES.filter((s) => completed.has(s));
    await ref.update({
      journeyStage: "ready",
      finalSessionId: "skipped",
      completedStages: orderedCompleted,
      experienceStage: nextStageAfter(completed)
    });
    logEvent("conversation_skipped", { invitationId: ref.id });
  } else if (!approved) {
    throw new HttpError(409, "The message is not ready yet.");
  }

  if (body.action === "listened") {
    const completed = completedSetFrom(invitation);
    completed.add("voice_message");
    const orderedCompleted = EXPERIENCE_STAGES.filter((s) => completed.has(s));
    const patch = {
      completedStages: orderedCompleted,
      experienceStage: nextStageAfter(completed)
    };
    if (!invitation.listenedAt) patch.listenedAt = Date.now();
    await ref.update(patch);
    return { ok: true, completedStages: orderedCompleted, experienceStage: patch.experienceStage };
  }

  const payload = await playable(media);
  const completed = completedSetFrom(invitation);
  const orderedCompleted = EXPERIENCE_STAGES.filter((s) => completed.has(s));
  const experienceStage = EXPERIENCE_STAGES.includes(invitation.experienceStage)
    ? invitation.experienceStage
    : nextStageAfter(completed);

  return {
    ...(payload || { hasAudio: false, voiceMessage: null, musicTracks: [], audioFiles: [], videos: [], photos: [] }),
    mediaFlags: flags,
    finalMessage: typeof experience.finalMessage === "string" ? experience.finalMessage : "",
    listened: Boolean(invitation.listenedAt),
    completedStages: orderedCompleted,
    experienceStage
  };
});
