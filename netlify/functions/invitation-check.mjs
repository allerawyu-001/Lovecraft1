import { handler, limitByIp, resolveInvitation } from "../lib/security.mjs";
import { EXPERIENCE_STAGES, normalizeConversationStage, mergeMemoryProgress } from "../lib/journey.mjs";
import { mediaFlagsFor } from "../lib/media.mjs";

export default handler(async (body, request, context) => {
  await limitByIp(context, "check", 30);
  const { invitation, experience } = await resolveInvitation(body.invitation);
  const stage = invitation?.journeyStage || "connection";
  const conversationStage = normalizeConversationStage(invitation?.conversationStage, stage);
  const memoryProgress = mergeMemoryProgress(invitation?.memoryProgress);
  const completedRaw = Array.isArray(invitation?.completedStages) ? invitation.completedStages : [];
  const completedSet = new Set(completedRaw.filter((s) => EXPERIENCE_STAGES.includes(s)));

  // Infer completed earlier stages cleanly for existing pre-upgrade invitations.
  if (stage === "ready" || Boolean(invitation?.finalSessionId) || Boolean(invitation?.recipientRecording)) {
    completedSet.add("welcome");
    completedSet.add("incoming_call");
    completedSet.add("conversation");
  } else if (stage !== "connection" || conversationStage !== "MESSENGER_INTRODUCTION") {
    completedSet.add("welcome");
    completedSet.add("incoming_call");
  }

  let experienceStage = EXPERIENCE_STAGES.includes(invitation?.experienceStage)
    ? invitation.experienceStage
    : (completedSet.has("conversation") ? "voice_message" : "welcome");

  // Ensure an approved/completed conversation never falls back to welcome/call on refresh.
  if (completedSet.has("conversation") && EXPERIENCE_STAGES.indexOf(experienceStage) < EXPERIENCE_STAGES.indexOf("voice_message")) {
    experienceStage = "voice_message";
  }

  const welcomeVoice = experience?.welcomeVoice?.voiceId || experience?.voiceName || "Kore";
  const mediaFlags = mediaFlagsFor(experience?.media || {});

  return {
    valid: true,
    stage,
    conversationStage,
    memoryProgress,
    memoryResponseCount: invitation?.memoryResponseCount || 0,
    experienceStage,
    completedStages: EXPERIENCE_STAGES.filter((s) => completedSet.has(s)),
    welcomeVoice,
    mediaFlags,
    listened: Boolean(invitation?.listenedAt),
    hasFinalMessage: Boolean(experience?.finalMessage && experience.finalMessage.trim())
  };
});
