// Recipient endpoint that synthesizes the spoken welcome message using ONLY the experience's configured welcomeVoice.
import { HttpError, handler, db, env, limitByIp, findInvitation, logEvent } from "../lib/security.mjs";
import { synthesizeGeminiSpeech, WELCOME_TEXT } from "../lib/tts.mjs";

export default handler(async (body, request, context) => {
  await limitByIp(context, "welcome-audio", 40);
  const ref = await findInvitation(body.invitation);
  const invitationData = (await ref.get()).data();
  const experienceId = invitationData?.experienceId;
  if (!experienceId) throw new HttpError(404, "Experience not found.");

  const experience = (await db().collection("experiences").doc(experienceId).get()).data() || {};
  // Strictly resolve welcomeVoice (never liveConversationVoice)
  const welcomeVoiceId = experience.welcomeVoice?.voiceId || experience.voiceName || "Kore";
  const welcomeVoiceName = experience.welcomeVoice?.voiceName || welcomeVoiceId;

  const apiKey = env("GEMINI_API_KEY");
  try {
    const result = await synthesizeGeminiSpeech(apiKey, welcomeVoiceId, WELCOME_TEXT);
    logEvent("welcome_audio_served", { invitationId: ref.id, voiceId: welcomeVoiceId });
    return {
      voiceId: welcomeVoiceId,
      voiceName: welcomeVoiceName,
      audio: result.audio,
      mimeType: result.mimeType,
      model: result.model,
      cached: result.cached
    };
  } catch (err) {
    console.error(`[LOVECRAFT] Recipient welcome synthesis failed for ${welcomeVoiceId}:`, err);
    throw new HttpError(502, `Welcome voice generation failed: ${err.message}`);
  }
});
