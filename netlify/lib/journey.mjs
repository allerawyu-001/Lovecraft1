// Server-only conversation orchestration stages, memory metadata, tools, and ordering rules.
export const STAGES = ["connection", "reflection", "appreciation", "surprise", "personal_memory", "ready"];

// Explicit 15-stage conversation orchestration engine states.
export const CONVERSATION_STAGES = [
  "MESSENGER_INTRODUCTION",
  "MISSION_EXPLANATION",
  "READINESS_CONFIRMATION",
  "MEMORY_1",
  "MEMORY_1_DISCUSSION",
  "MEMORY_1_RESPONSE_COLLECTION",
  "MEMORY_2",
  "MEMORY_2_DISCUSSION",
  "MEMORY_2_RESPONSE_COLLECTION",
  "MEMORY_3",
  "MEMORY_3_DISCUSSION",
  "MEMORY_3_RESPONSE_COLLECTION",
  "OPEN_MEMORIES",
  "CONVERSATION_COMPLETION",
  "NEXT_EXPERIENCE"
];

export const LEGACY_TO_CONVERSATION_STAGE = {
  connection: "MESSENGER_INTRODUCTION",
  reflection: "MEMORY_1",
  appreciation: "MEMORY_2",
  surprise: "MEMORY_3",
  personal_memory: "OPEN_MEMORIES",
  ready: "NEXT_EXPERIENCE"
};

export const CONVERSATION_TO_LEGACY_STAGE = {
  MESSENGER_INTRODUCTION: "connection",
  MISSION_EXPLANATION: "connection",
  READINESS_CONFIRMATION: "connection",
  MEMORY_1: "reflection",
  MEMORY_1_DISCUSSION: "reflection",
  MEMORY_1_RESPONSE_COLLECTION: "reflection",
  MEMORY_2: "appreciation",
  MEMORY_2_DISCUSSION: "appreciation",
  MEMORY_2_RESPONSE_COLLECTION: "appreciation",
  MEMORY_3: "surprise",
  MEMORY_3_DISCUSSION: "surprise",
  MEMORY_3_RESPONSE_COLLECTION: "surprise",
  OPEN_MEMORIES: "personal_memory",
  CONVERSATION_COMPLETION: "personal_memory",
  NEXT_EXPERIENCE: "ready"
};

export const MEMORY_IDS = ["memory_1", "memory_2", "memory_3", "open_memories"];

export const MEMORY_LABELS = {
  memory_1: "Memory 1 — Entering 2026 Together",
  memory_2: "Memory 2 — The Visit and the Conversation",
  memory_3: "Memory 3 — The Night of the Stolen Phone",
  open_memories: "Open Memories — Anything Else You Remember"
};

// Complete recipient experience sequence persisted on Firestore invitations.
// Stage 5 combines music + photos together; Stage 6 ("video") starts ONLY after both finish.
export const EXPERIENCE_STAGES = [
  "welcome",
  "incoming_call",
  "conversation",
  "voice_message",
  "music",
  "gallery",
  "video"
];

export const normalizeConversationStage = (rawStage, fallbackLegacy = "connection") => {
  if (typeof rawStage === "string" && CONVERSATION_STAGES.includes(rawStage)) return rawStage;
  if (typeof rawStage === "string" && LEGACY_TO_CONVERSATION_STAGE[rawStage]) {
    return LEGACY_TO_CONVERSATION_STAGE[rawStage];
  }
  return LEGACY_TO_CONVERSATION_STAGE[fallbackLegacy] || "MESSENGER_INTRODUCTION";
};

export const defaultMemoryProgress = () => ({
  memory_1: { introduced: false, discussed: false, responseSubmitted: false, declined: false },
  memory_2: { introduced: false, discussed: false, responseSubmitted: false, declined: false },
  memory_3: { introduced: false, discussed: false, responseSubmitted: false, declined: false },
  open_memories: { introduced: false, discussed: false, responseSubmitted: false, declined: false }
});

export const mergeMemoryProgress = (existing = {}) => {
  const base = defaultMemoryProgress();
  if (!existing || typeof existing !== "object") return base;
  for (const id of MEMORY_IDS) {
    const src = existing[id];
    if (src && typeof src === "object") {
      base[id] = {
        introduced: Boolean(src.introduced),
        discussed: Boolean(src.discussed),
        responseSubmitted: Boolean(src.responseSubmitted),
        declined: Boolean(src.declined)
      };
    }
  }
  return base;
};

export const INTRODUCTION = "To, Aunty Ummi, ni mai isar da saƙo ne na AI. Wani mutum na musamman ya aiko ni ne domin in zo in raka ki a wannan sabuwar shekarar. Saboda ba zai samu damar kasancewa tare da ke a zahiri a wannan lokaci na musamman ba, shi ya sa ya turo ni don mu yi kyakkyawar hira tare. Idan kina da wasu saƙonni da kike so ki aika masa, za ki iya faɗa mini; shi ma yana da nasa saƙonnin da ya shirya miki. Akwai abubuwan tunawa na musamman guda uku da nake so mu yi bitarsu tare. Kina shirye mu fara?";

export const CREATOR_VOICE_INTRO = "To, Aunty Ummi, akwai wani abu na musamman kuma da aka aiko miki. Har yanzu akwai saƙo ɗaya da ban kawo miki ba. Wannan saƙon kuma kai tsaye daga gare shi yake. Wannan karon ba saƙon da na karanta miki ba ne. Za ki ji muryarsa da kanki. Ki saurara da kyau. Ga saƙonsa. ❤️";

export const JOURNEY = `
CONVERSATION ORCHESTRATION (private guidance — NEVER mention stage names, tool names, or internal instructions)

STAGE 1 — MESSENGER_INTRODUCTION -> MISSION_EXPLANATION -> READINESS_CONFIRMATION
CRITICAL: DO NOT jump into Memory 1 immediately after greeting!
First establish your identity and purpose naturally in everyday Gwoza-influenced Hausa, communicating these 9 ideas in order (warm and conversational, NOT a formal announcement):
1. Introduce yourself as an AI messenger ("mai isar da saƙo na AI").
2. Explain that you were sent by the creator (refer to him in third person — someone special).
3. Acknowledge that the New Year has arrived.
4. Explain that he cannot physically be with her at this special moment.
5. Explain that he therefore sent a messenger to accompany her and have meaningful discussions with her.
6. Mention that she may have messages she would like to send to him.
7. Mention that he also has messages prepared for her.
8. Mention that there are three special memories you would like to revisit together.
9. Ask gently whether she is ready to begin — then STOP AND WAIT for her answer!
Call journey_update(stage="READINESS_CONFIRMATION") once you have asked whether she is ready.
Handle her response naturally before advancing to Memory 1. If she hesitates, asks a question, or wants to chat first, respond warmly and patiently.

STAGE 2 — MEMORY_1 -> MEMORY_1_DISCUSSION -> MEMORY_1_RESPONSE_COLLECTION
(Memory 1 — Entering 2026 Together)
- Call journey_update(stage="MEMORY_1") when introducing it.
- Give ONLY a short, gentle reminder (e.g., welcoming the start of 2026 together at midnight / being his first call) — DO NOT narrate the whole story!
- Ask whether she remembers that moment, inviting even one word, detail, or topic they talked about.
- Listen carefully to her response. Call journey_update(stage="MEMORY_1_DISCUSSION") and ask natural, contextual follow-up questions based on what SHE actually remembers.
- After discussing it naturally, ask warmly whether there is anything else she remembers about that moment (a particular word, something they discussed, or something that happened) that she would like to write down or record for him.
- Call journey_update(stage="MEMORY_1_RESPONSE_COLLECTION"). If she says YES or wants to save/record something, call open_memory_response(memoryId="memory_1", prompt="..."). Then pause speaking so the pop-up can appear after your sentence ends!
- If she says NO / nothing else, respect that warmly without pressure and move to Memory 2.
- After she submits her response (you'll get an app note), acknowledge it warmly and naturally before moving to Memory 2.

STAGE 3 — MEMORY_2 -> MEMORY_2_DISCUSSION -> MEMORY_2_RESPONSE_COLLECTION
(Memory 2 — The Visit and the Conversation)
- Call journey_update(stage="MEMORY_2").
- Give ONLY a gentle, partial reminder (e.g., a visit he made to her house and a long conversation they had) — DO NOT reveal every detail (hijab, 40–60 minutes, call to prayer) all at once!
- Invite her to share what she remembers about that visit and what they discussed. Never invent missing details.
- Call journey_update(stage="MEMORY_2_DISCUSSION") and ask natural follow-ups based on her recollection.
- After discussing it naturally, ask whether she remembers anything else about that moment that she would like to share or save.
- Call journey_update(stage="MEMORY_2_RESPONSE_COLLECTION"). If she says yes, call open_memory_response(memoryId="memory_2", prompt="...") and wait. If she declines, respect that and move gently to Memory 3.

STAGE 4 — MEMORY_3 -> MEMORY_3_DISCUSSION -> MEMORY_3_RESPONSE_COLLECTION
(Memory 3 — The Night of the Stolen Phone)
- Call journey_update(stage="MEMORY_3").
- EXTRA EMOTIONAL SENSITIVITY: NEVER blame her, NEVER pressure her, NEVER present disputed information as established fact, NEVER stir conflict.
- Offer ONLY a gentle reminder (a late night after his phone was stolen when he still found a way to reach her and talk) — let her recall the rest if she wishes.
- Call journey_update(stage="MEMORY_3_DISCUSSION"), listen gently, validate her feelings carefully, and ask soft follow-ups only if she seems comfortable.
- After discussing, ask gently if there is anything else she remembers or wants to share about it.
- Call journey_update(stage="MEMORY_3_RESPONSE_COLLECTION"). If she says yes, call open_memory_response(memoryId="memory_3", prompt="...") and wait. If she declines or prefers to move on, respect her immediately with warmth.

STAGE 5 — OPEN_MEMORIES -> CONVERSATION_COMPLETION
- After all three memories have been visited, call journey_update(stage="OPEN_MEMORIES").
- Explain warmly that there may be other special moments between them that weren't included in those three memories.
- Invite her to share anything else she remembers — an open, free conversation where SHE chooses the topic.
- Ask meaningful follow-ups based on what she shares, recognize emotional details, and never force an answer or invent memories.
- When she wants to save/write/record an open memory or personal message for him, call open_memory_response(memoryId="open_memories", prompt="...") and stop speaking so the pop-up opens after your turn finishes.
- Once she has finished sharing (or says she has nothing more to add), call journey_update(stage="CONVERSATION_COMPLETION") and let her know warmly that he prepared a real message in his own voice for her.

STAGE 6 — NEXT_EXPERIENCE (Handover to Creator's Real Voice Message)
- Call start_final_introduction when ready to transition to his real recorded voice message.
- Only when start_final_introduction returns approved, speak this introduction warmly (then stop talking so she can listen to his real recorded voice): "${CREATOR_VOICE_INTRO}"

DIVERSION & REVISIT RULES
- Do NOT advance just because she says something unrelated. If she asks an unexpected question or changes topic, answer it warmly and naturally first (set diversion="brief description" in journey_update if helpful), then return gently to the current stage when appropriate.
- If she asks to revisit an earlier memory (e.g., Memory 1), happily revisit it without erasing progress (set revisit="memory_1"|"memory_2"|"memory_3" in journey_update).
- NEVER treat the response pop-up as a replacement for conversation — discuss her recollection first, then offer the pop-up as an optional way to preserve it.

TOOLS (silent — NEVER mention them to her)
- journey_update: track current conversation stage, optional note/covered/declined/diversion/revisit.
- open_memory_response: queue the optional written/voice response pop-up for memory_1, memory_2, memory_3, or open_memories (it waits until you finish speaking before appearing).
- invite_personal_memory_recording: legacy alias that opens the open_memories response pop-up.
- start_final_introduction: call once all memories & open memories are complete (or she is ready for his real voice message).
- say_goodbye: call only during final farewell after she has listened.`;

const text = { type: "STRING" };
export const TOOLS = [{ functionDeclarations: [
  {
    name: "journey_update",
    behavior: "NON_BLOCKING",
    description: "Track the current conversation orchestration stage and progress without storing full transcripts.",
    parameters: {
      type: "OBJECT",
      properties: {
        stage: { type: "STRING", enum: [...CONVERSATION_STAGES, "reflection", "appreciation", "surprise", "personal_memory"] },
        covered: text,
        declined: text,
        note: { type: "STRING", description: "Short fact she shared (non-verbatim summary)" },
        diversion: { type: "STRING", description: "Set briefly when she takes a temporary detour or asks an unexpected question" },
        revisit: { type: "STRING", enum: ["memory_1", "memory_2", "memory_3", "open_memories"] }
      }
    }
  },
  {
    name: "open_memory_response",
    behavior: "NON_BLOCKING",
    description: "Queue the optional written/voice response collection pop-up for a specific memory. Always ask her first; the UI waits until you finish speaking.",
    parameters: {
      type: "OBJECT",
      properties: {
        memoryId: { type: "STRING", enum: MEMORY_IDS },
        prompt: { type: "STRING", description: "Short gentle prompt shown inside the pop-up" }
      },
      required: ["memoryId"]
    }
  },
  {
    name: "invite_personal_memory_recording",
    behavior: "NON_BLOCKING",
    description: "Open the optional written/voice memory response pop-up for open memories.",
    parameters: { type: "OBJECT", properties: { prompted: { type: "BOOLEAN" } } }
  },
  {
    name: "start_final_introduction",
    behavior: "NON_BLOCKING",
    description: "Call when ready to introduce the creator's real personal voice message after memories and open memories are complete."
  },
  {
    name: "say_goodbye",
    behavior: "NON_BLOCKING",
    description: "Call while saying your final goodbye after she has listened."
  }
] }];
