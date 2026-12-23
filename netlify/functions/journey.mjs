import { HttpError, INVALID, handler, db, limitByIp, findInvitation, isUsable, isSessionId } from "../lib/security.mjs";
import {
  STAGES,
  CONVERSATION_STAGES,
  CONVERSATION_TO_LEGACY_STAGE,
  EXPERIENCE_STAGES,
  MEMORY_IDS,
  normalizeConversationStage,
  mergeMemoryProgress
} from "../lib/journey.mjs";

const mergeCompleted = (existing = [], items = []) => {
  const set = new Set(Array.isArray(existing) ? existing.filter((s) => EXPERIENCE_STAGES.includes(s)) : []);
  for (const item of items) if (EXPERIENCE_STAGES.includes(item)) set.add(item);
  return EXPERIENCE_STAGES.filter((s) => set.has(s));
};

const FINAL_ALLOWED_CONV_STAGES = new Set([
  "MEMORY_3_RESPONSE_COLLECTION",
  "MEMORY_3_DISCUSSION",
  "OPEN_MEMORIES",
  "CONVERSATION_COMPLETION",
  "NEXT_EXPERIENCE"
]);

// Updates explicit orchestration stage and per-memory flags ONLY. No private transcripts are persisted.
export default handler(async (body, request, context) => {
  await limitByIp(context, "journey", 90);
  const { action, stage, sessionId, diversion, revisit } = body;
  if (!isSessionId(sessionId) || !["advance", "final", "ready"].includes(action)) {
    throw new HttpError(400, "Bad request.");
  }
  const ref = await findInvitation(body.invitation);
  return db().runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    if (!isUsable(data)) throw INVALID();

    const currentLegacy = data.journeyStage || "connection";
    const currentConv = normalizeConversationStage(data.conversationStage, currentLegacy);
    const memoryProgress = mergeMemoryProgress(data.memoryProgress);

    // "ready" may arrive just after the lock is released, so it is tied to the approved session instead.
    if (action === "ready") {
      if (data.finalSessionId !== sessionId) throw new HttpError(409, "Not approved.");
      const completedStages = mergeCompleted(data.completedStages, ["welcome", "incoming_call", "conversation"]);
      const curExpIdx = EXPERIENCE_STAGES.indexOf(data.experienceStage || "welcome");
      const nextExpStage = curExpIdx < EXPERIENCE_STAGES.indexOf("voice_message") ? "voice_message" : data.experienceStage;
      tx.update(ref, {
        journeyStage: "ready",
        conversationStage: "NEXT_EXPERIENCE",
        experienceStage: nextExpStage,
        completedStages,
        memoryProgress,
        diversionActive: false
      });
      return {
        approved: true,
        stage: "ready",
        conversationStage: "NEXT_EXPERIENCE",
        memoryProgress,
        experienceStage: nextExpStage,
        completedStages
      };
    }

    if (data.leaseId !== sessionId) throw new HttpError(409, "This session is no longer active.");

    if (action === "final") {
      const legacyOk = currentLegacy === "surprise" || currentLegacy === "personal_memory" || currentLegacy === "ready";
      const convOk = FINAL_ALLOWED_CONV_STAGES.has(currentConv);
      const hasAnyResponse = Boolean(data.recipientRecording) || (data.memoryResponseCount || 0) > 0;
      if (!legacyOk && !convOk && !hasAnyResponse) {
        return { approved: false, stage: currentLegacy, conversationStage: currentConv, memoryProgress };
      }
      tx.update(ref, { finalSessionId: sessionId, conversationStage: "CONVERSATION_COMPLETION" });
      return { approved: true, stage: currentLegacy, conversationStage: "CONVERSATION_COMPLETION", memoryProgress };
    }

    // Handle safe revisit of an earlier memory without erasing progress flags.
    if (typeof revisit === "string" && MEMORY_IDS.includes(revisit)) {
      memoryProgress[revisit].introduced = true;
      tx.update(ref, { memoryProgress, diversionActive: false });
      return {
        approved: true,
        stage: currentLegacy,
        conversationStage: currentConv,
        memoryProgress,
        revisiting: revisit
      };
    }

    // Record temporary diversion without advancing the stage.
    if (typeof diversion === "string" && diversion.trim()) {
      tx.update(ref, { diversionActive: true });
      if (!stage) {
        return {
          approved: true,
          stage: currentLegacy,
          conversationStage: currentConv,
          memoryProgress,
          diversionActive: true
        };
      }
    }

    // Accept either explicit CONVERSATION_STAGES or legacy STAGES.
    const nextConv = normalizeConversationStage(stage, currentLegacy);
    const nextLegacy = CONVERSATION_TO_LEGACY_STAGE[nextConv] || currentLegacy;
    const convIdx = CONVERSATION_STAGES.indexOf(nextConv);
    const curConvIdx = CONVERSATION_STAGES.indexOf(currentConv);
    const isKnownStage = CONVERSATION_STAGES.includes(stage) || STAGES.includes(stage);

    if (!isKnownStage || nextConv === "NEXT_EXPERIENCE" || stage === "ready") {
      return { approved: false, stage: currentLegacy, conversationStage: currentConv, memoryProgress };
    }

    // Mark per-memory flags monotonically so revisiting never loses prior progress.
    if (nextConv.startsWith("MEMORY_1")) {
      memoryProgress.memory_1.introduced = true;
      if (nextConv === "MEMORY_1_DISCUSSION" || nextConv === "MEMORY_1_RESPONSE_COLLECTION") {
        memoryProgress.memory_1.discussed = true;
      }
    } else if (nextConv.startsWith("MEMORY_2")) {
      memoryProgress.memory_2.introduced = true;
      if (nextConv === "MEMORY_2_DISCUSSION" || nextConv === "MEMORY_2_RESPONSE_COLLECTION") {
        memoryProgress.memory_2.discussed = true;
      }
    } else if (nextConv.startsWith("MEMORY_3")) {
      memoryProgress.memory_3.introduced = true;
      if (nextConv === "MEMORY_3_DISCUSSION" || nextConv === "MEMORY_3_RESPONSE_COLLECTION") {
        memoryProgress.memory_3.discussed = true;
      }
    } else if (nextConv === "OPEN_MEMORIES" || nextConv === "CONVERSATION_COMPLETION") {
      memoryProgress.open_memories.introduced = true;
      if (nextConv === "CONVERSATION_COMPLETION") memoryProgress.open_memories.discussed = true;
    }

    // Allow forward progression across orchestration steps (or staying within same/revisited step safely).
    const maxJump = curConvIdx + 4; // allow natural progression across sub-steps without skipping everything
    if (convIdx > maxJump) {
      return { approved: false, stage: currentLegacy, conversationStage: currentConv, memoryProgress };
    }

    const updatedConv = convIdx >= curConvIdx ? nextConv : currentConv;
    const updatedLegacy = CONVERSATION_TO_LEGACY_STAGE[updatedConv] || currentLegacy;
    tx.update(ref, {
      journeyStage: updatedLegacy,
      conversationStage: updatedConv,
      memoryProgress,
      diversionActive: false
    });
    return {
      approved: true,
      stage: updatedLegacy,
      conversationStage: updatedConv,
      memoryProgress
    };
  });
});
