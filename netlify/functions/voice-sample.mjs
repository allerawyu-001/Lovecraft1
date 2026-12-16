// Creator Voice Studio preview endpoint for Welcome Message Voice.
// Uses the exact same Gemini TTS service (netlify/lib/tts.mjs) as the recipient's welcome message.
import { HttpError, handler, env, limitByIp, requireCreatorAccess } from "../lib/security.mjs";
import { VALID_VOICE_IDS } from "../lib/experience.mjs";
import { synthesizeGeminiSpeech, WELCOME_TEXT } from "../lib/tts.mjs";

export const VALID_VOICES = VALID_VOICE_IDS;
export const DEMO_TEXT = WELCOME_TEXT;

export default handler(async (body, request, context) => {
  await limitByIp(context, "voice-sample", 60);
  await requireCreatorAccess(request);

  const voiceName = String(body.voiceName || "").trim();
  if (!VALID_VOICES.includes(voiceName)) {
    throw new HttpError(400, `Unknown voice "${voiceName}". Supported voices: ${VALID_VOICES.join(", ")}.`);
  }

  const text = typeof body.text === "string" && body.text.trim()
    ? body.text.trim().slice(0, 400)
    : WELCOME_TEXT;

  const apiKey = env("GEMINI_API_KEY");

  try {
    const result = await synthesizeGeminiSpeech(apiKey, voiceName, text);
    return {
      voiceName,
      audio: result.audio,
      mimeType: result.mimeType,
      cached: result.cached,
      model: result.model,
      text
    };
  } catch (err) {
    console.error(`[LOVECRAFT] Welcome voice preview failed for ${voiceName}:`, err);
    throw new HttpError(502, `Could not generate Gemini welcome preview for "${voiceName}": ${err.message}`);
  }
});
