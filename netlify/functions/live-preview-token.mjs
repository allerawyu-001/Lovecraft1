// Creator Voice Studio preview endpoint for Live AI Conversation Voice.
// Issues a short-lived single-use Gemini Live ephemeral token configured with the exact auditioned voiceName.
import { GoogleGenAI, Modality } from "@google/genai";
import { HttpError, handler, env, optionalEnv, limitByIp, requireCreatorAccess } from "../lib/security.mjs";
import { VALID_VOICE_IDS } from "../lib/experience.mjs";

const MODEL = optionalEnv("GEMINI_LIVE_MODEL") || "gemini-3.8-live";
const PREVIEW_PASSAGE = "Hello. I'm happy you're here. Let's take our time. I'll listen carefully, and guide you through each step of our conversation.";

export default handler(async (body, request, context) => {
  await limitByIp(context, "live-preview", 40);
  await requireCreatorAccess(request);

  const voiceName = String(body.voiceName || "").trim();
  if (!VALID_VOICE_IDS.includes(voiceName)) {
    throw new HttpError(400, `Unknown voice "${voiceName}". Supported voices: ${VALID_VOICE_IDS.join(", ")}.`);
  }

  const apiKey = env("GEMINI_API_KEY");
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { apiVersion: "v1alpha" }
  });

  const now = Date.now();
  const token = await ai.authTokens.create({
    config: {
      uses: 1,
      expireTime: new Date(now + 2 * 60 * 1000).toISOString(),
      newSessionExpireTime: new Date(now + 60 * 1000).toISOString(),
      liveConnectConstraints: {
        model: MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: `You are providing a brief voice audition for LOVECRAFT. When prompted, speak warmly, naturally, and clearly, reading the exact words requested and nothing more.`,
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName }
            }
          }
        }
      }
    }
  });

  if (!token?.name) {
    throw new HttpError(502, "Google returned an empty ephemeral token for live preview.");
  }

  return {
    token: token.name,
    model: MODEL,
    voiceName,
    text: PREVIEW_PASSAGE
  };
});
