// Recipient endpoint that synthesizes either the spoken welcome message OR the announcement
// using ONLY the experience's configured welcomeVoice, so welcome starts immediately without
// waiting for the announcement to synthesize or download.
import { HttpError, handler, env, limitByIp, resolveInvitation, logEvent } from "../lib/security.mjs";
import { synthesizeGeminiSpeech, WELCOME_TEXT, ANNOUNCEMENT_TEXT } from "../lib/tts.mjs";

export default handler(async (body, request, context) => {
  await limitByIp(context, "welcome-audio", 60);
  const { ref, experience } = await resolveInvitation(body.invitation);
  if (!experience) throw new HttpError(404, "Experience not found.");

  // Strictly resolve welcomeVoice (never liveConversationVoice)
  const welcomeVoiceId = experience.welcomeVoice?.voiceId || experience.voiceName || "Kore";
  const welcomeVoiceName = experience.welcomeVoice?.voiceName || welcomeVoiceId;
  const part = body.part === "announcement" ? "announcement" : "welcome";
  const text = part === "announcement" ? ANNOUNCEMENT_TEXT : WELCOME_TEXT;

  const apiKey = env("GEMINI_API_KEY");
  try {
    const result = await synthesizeGeminiSpeech(apiKey, welcomeVoiceId, text);
    logEvent("welcome_audio_served", { invitationId: ref.id, voiceId: welcomeVoiceId, part, cached: result.cached });
    return {
      part,
      voiceId: welcomeVoiceId,
      voiceName: welcomeVoiceName,
      text,
      audio: result.audio,
      mimeType: result.mimeType,
      model: result.model,
      cached: result.cached,
      duration: result.duration ?? null,
      timing: result.timing ?? null
    };
  } catch (err) {
    console.error(`[LOVECRAFT] Recipient ${part} synthesis failed for ${welcomeVoiceId}:`, err);
    throw new HttpError(502, `Welcome voice generation failed: ${err.message}`);
  }
});
