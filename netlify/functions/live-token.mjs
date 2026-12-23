import { GoogleGenAI, Modality } from "@google/genai";
import { HttpError, INVALID, TOO_MANY, handler, db, env, optionalEnv, limitByIp, findInvitation, isUsable, isSessionId, logEvent } from "../lib/security.mjs";
import { PERSONA } from "../lib/persona.mjs";
import { JOURNEY, TOOLS, normalizeConversationStage, mergeMemoryProgress } from "../lib/journey.mjs";
import { creatorNotes } from "../lib/experience.mjs";

const MODEL = optionalEnv("GEMINI_LIVE_MODEL") || "gemini-3.8-live";

const LEASE_MS = 2 * 60 * 1000;        // kept alive by the browser's 30-second heartbeat
const TOKEN_LIFE_MS = 15 * 60 * 1000;  // hard ceiling for one Gemini session
const nextWindow = (w, limit, ms, now) => {
  const current = w && now - w.start < ms ? w : { start: now, count: 0 };
  if (current.count >= limit) throw TOO_MANY();
  return { start: current.start, count: current.count + 1 };
};

// Atomically checks the invitation, its limits and the one-session lock.
async function acquire(ref, sessionId, previousSessionId) {
  return db().runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (!isUsable(data)) throw INVALID();
    const now = Date.now();
    const held = data.leaseId && data.leaseExpiresAt > now;
    if (held && data.leaseId !== sessionId && data.leaseId !== previousSessionId) {
      throw new HttpError(409, "This experience is already open. Close it there, or wait two minutes and try again.");
    }
    tx.update(ref, {
      shortWindow: nextWindow(data.shortWindow, 8, 10 * 60 * 1000, now),
      dayWindow: nextWindow(data.dayWindow, 40, 24 * 60 * 60 * 1000, now),
      leaseId: sessionId, leaseExpiresAt: now + LEASE_MS, lastUsedAt: now,
      tokenCount: (data.tokenCount || 0) + 1
    });
    return { expiresAt: data.expiresAt, stage: data.journeyStage || "connection" };
  });
}

export default handler(async (body, request, context) => {
  await limitByIp(context, "token", 20);
  const ref = await findInvitation(body.invitation);
  const { sessionId, previousSessionId } = body;
  if (!isSessionId(sessionId)) throw new HttpError(400, "Bad request.");
  const apiKey = env("GEMINI_API_KEY");
  const { expiresAt: invitationExpires, stage } = await acquire(ref, sessionId, previousSessionId);

  try {
    const invData = (await ref.get()).data() || {};
    const experienceId = invData.experienceId;
    const conversationStage = normalizeConversationStage(invData.conversationStage, stage);
    const memoryProgress = mergeMemoryProgress(invData.memoryProgress);
    const experience = (await db().collection("experiences").doc(experienceId).get()).data();
    const stateContext = `\nCURRENT SESSION STATE (private — do not read aloud): conversationStage=${conversationStage}. memoryProgress=${JSON.stringify(memoryProgress)}.`;
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { apiVersion: "v1alpha" }
    });

    const liveVoiceId = experience?.liveConversationVoice?.voiceId || experience?.voiceName || "Kore";
    const now = Date.now();
    const token = await ai.authTokens.create({
      config: {
        uses: 1,
        expireTime: new Date(Math.min(now + TOKEN_LIFE_MS, invitationExpires)).toISOString(),
        newSessionExpireTime: new Date(Math.min(now + 60 * 1000, invitationExpires)).toISOString(),
        liveConnectConstraints: {
          model: MODEL,
          config: {
            responseModalities: [Modality.AUDIO],
            systemInstruction: PERSONA + "\n" + JOURNEY + "\n" + creatorNotes(experience) + stateContext,
            tools: TOOLS,
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: liveVoiceId }
              }
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {}
          }
        }
      }
    });

    if (!token.name) throw new Error("Google returned an empty ephemeral token.");
    logEvent("token_issued", { invitationId: ref.id });
    return { token: token.name, model: MODEL, stage, conversationStage, memoryProgress, voiceName: liveVoiceId };
  } catch (error) {
    await db().runTransaction(async (tx) => {
      if ((await tx.get(ref)).data()?.leaseId === sessionId) tx.update(ref, { leaseId: null, leaseExpiresAt: 0 });
    });
    throw error;
  }
});
