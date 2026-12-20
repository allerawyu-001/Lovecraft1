// Recipient endpoint for Stage 1 Welcome Audio.
// Prefers the creator's uploaded Cloudinary welcome audio first; falls back to Gemini TTS
// ONLY when no custom welcome audio has been uploaded yet.
import { HttpError, handler, env, limitByIp, resolveInvitation, logEvent } from "../lib/security.mjs";
import { isCloudinaryAsset, signedAssetUrl } from "../lib/media.mjs";
import { synthesizeGeminiSpeech, WELCOME_TEXT, ANNOUNCEMENT_TEXT } from "../lib/tts.mjs";

export default handler(async (body, request, context) => {
  await limitByIp(context, "welcome-audio", 60);
  const { ref, experience } = await resolveInvitation(body.invitation);
  if (!experience) throw new HttpError(404, "Experience not found.");

  const part = body.part === "announcement" ? "announcement" : "welcome";

  // Stage 1 Welcome Audio: prefer creator's uploaded recording when available.
  if (part === "welcome" && isCloudinaryAsset(experience.media?.welcomeAudio)) {
    const asset = experience.media.welcomeAudio;
    const url = signedAssetUrl(asset);
    logEvent("welcome_audio_served", { invitationId: ref.id, source: "uploaded", part });
    return {
      part: "welcome",
      source: "uploaded",
      text: WELCOME_TEXT,
      url,
      mimeType: asset.mimeType || asset.contentType || "audio/mpeg",
      duration: asset.duration ?? null
    };
  }

  // Fallback: synthesize using welcomeVoice (never liveConversationVoice)
  const welcomeVoiceId = experience.welcomeVoice?.voiceId || experience.voiceName || "Kore";
  const welcomeVoiceName = experience.welcomeVoice?.voiceName || welcomeVoiceId;
  const text = part === "announcement" ? ANNOUNCEMENT_TEXT : WELCOME_TEXT;

  const apiKey = env("GEMINI_API_KEY");
  try {
    const result = await synthesizeGeminiSpeech(apiKey, welcomeVoiceId, text);
    logEvent("welcome_audio_served", { invitationId: ref.id, source: "tts", voiceId: welcomeVoiceId, part, cached: result.cached });
    return {
      part,
      source: "tts",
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
