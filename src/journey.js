// Temporary journey context, explicit conversation orchestration state, and RAM-only rolling memory.
// Recent conversational turns live ONLY in this page's RAM and are never persisted to Firestore.
import { postJourney, known } from "./access.js";

const MAX_RECENT_TURNS = 10;
const MEMORY_IDS = ["memory_1", "memory_2", "memory_3", "open_memories"];

export const createJourney = ({
  isPlaying,
  onStage,
  onIntroducing,
  onReady,
  onGoodbye,
  onPromptMemoryResponse = () => {}
}) => {
  const notes = { covered: new Set(), declined: new Set(), note: new Set() };
  const recentTurns = [];
  let userBuf = "";
  let aiBuf = "";
  let intro = null, said = "", farewell = null, heardAfter = false;
  let pendingPopup = null; // queued until AI finishes speaking (turnDone && !isPlaying())
  let activeTurnDone = false;
  let popupTimer = null;
  let diversionActive = false;
  let revisiting = null;
  const handled = new Set();

  const ensureProgress = () => {
    if (!known.memoryProgress) {
      known.memoryProgress = {
        memory_1: { introduced: false, discussed: false, responseSubmitted: false, declined: false },
        memory_2: { introduced: false, discussed: false, responseSubmitted: false, declined: false },
        memory_3: { introduced: false, discussed: false, responseSubmitted: false, declined: false },
        open_memories: { introduced: false, discussed: false, responseSubmitted: false, declined: false }
      };
    }
    return known.memoryProgress;
  };

  const pushTurn = (role, rawText) => {
    const clean = String(rawText || "").replace(/\s+/g, " ").trim().slice(0, 180);
    if (!clean) return;
    if (recentTurns.length && recentTurns[recentTurns.length - 1].role === role) {
      recentTurns[recentTurns.length - 1].text = `${recentTurns[recentTurns.length - 1].text} ${clean}`.slice(0, 240);
    } else {
      recentTurns.push({ role, text: clean });
      if (recentTurns.length > MAX_RECENT_TURNS) recentTurns.shift();
    }
  };
  const flushBuffers = () => {
    if (userBuf.trim()) { pushTurn("she", userBuf); userBuf = ""; }
    if (aiBuf.trim()) { pushTurn("you", aiBuf); aiBuf = ""; }
  };

  const clearPopupTimer = () => {
    if (popupTimer) { clearTimeout(popupTimer); popupTimer = null; }
  };

  // Show the queued memory response pop-up STRICTLY AFTER the AI finishes speaking.
  const maybeShowPendingPopup = () => {
    if (!pendingPopup) return;
    if (isPlaying() || !activeTurnDone) return;
    const payload = pendingPopup;
    pendingPopup = null;
    clearPopupTimer();
    onPromptMemoryResponse(payload);
  };

  const queuePopup = (memoryId, prompt = "") => {
    const safeId = MEMORY_IDS.includes(memoryId) ? memoryId : "open_memories";
    pendingPopup = { memoryId: safeId, prompt: String(prompt || "").trim() };
    clearPopupTimer();
    // Safety fallback only if turnComplete never arrives after audio drains
    popupTimer = setTimeout(() => {
      if (pendingPopup && !isPlaying()) {
        const payload = pendingPopup;
        pendingPopup = null;
        onPromptMemoryResponse(payload);
      }
    }, 8000);
    if (!isPlaying() && activeTurnDone) maybeShowPendingPopup();
  };

  const markReady = (tries = 3) => postJourney("ready").catch(() => { if (tries > 1) setTimeout(() => markReady(tries - 1), 2000); });
  const leave = () => { if (!farewell) return; clearTimeout(farewell.timer); farewell = null; onGoodbye(); };
  const spoken = () => /sako na musamman|muryarsa/.test(said.toLowerCase().replace(/ƙ/g, "k").replace(/\s+/g, " "));
  const finish = () => {
    if (!intro) return;
    clearTimeout(intro.timer);
    intro = null;
    pendingPopup = null;
    clearPopupTimer();
    markReady();
    known.stage = "ready";
    known.conversationStage = "NEXT_EXPERIENCE";
    onReady();
  };
  const maybeFinish = () => { if (intro?.approved && intro.audio && intro.turnDone && !isPlaying()) finish(); };
  const begin = (approved) => {
    if (intro) intro.approved ||= approved;
    else intro = { approved, audio: false, turnDone: false, timer: null };
    onIntroducing(true);
  };
  const approve = () => {
    begin(true);
    if (spoken()) intro.audio = true;
    intro.timer ??= setTimeout(finish, 25000);
  };
  const cancel = () => {
    clearPopupTimer();
    pendingPopup = null;
    if (intro) { clearTimeout(intro.timer); intro = null; onIntroducing(false); }
  };

  const formatProgressSummary = () => {
    const mp = ensureProgress();
    return MEMORY_IDS.map((id) => {
      const p = mp[id];
      const bits = [];
      if (p.introduced) bits.push("introduced");
      if (p.discussed) bits.push("discussed");
      if (p.responseSubmitted) bits.push("response_submitted");
      else if (p.declined) bits.push("declined");
      return `${id}: ${bits.join("/") || "not_yet"}`;
    }).join(", ");
  };

  return {
    get introducing() { return Boolean(intro); },
    get pendingResponse() { return Boolean(pendingPopup); },
    get conversationStage() { return known.conversationStage || "MESSENGER_INTRODUCTION"; },
    async toolCall(call, reply) {
      const args = call.args || {};
      if (call.id) { if (handled.has(call.id)) return; handled.add(call.id); }

      if (call.name === "say_goodbye") {
        if (!known.listened) return reply({ status: "not_yet", retryable: false, message: "Carry on." }, "SILENT");
        farewell ??= { turnDone: false, timer: setTimeout(leave, 15000) };
        return reply({ status: "ok", retryable: false, message: "Goodbye noted." }, "SILENT");
      }

      if (call.name === "open_memory_response") {
        const memId = MEMORY_IDS.includes(args.memoryId) ? args.memoryId : "open_memories";
        queuePopup(memId, args.prompt || "");
        return reply({
          status: "queued",
          retryable: false,
          message: `The optional response pop-up for ${memId} is queued and will open right after you finish speaking. Finish this warm sentence and pause.`
        }, "SILENT");
      }

      if (call.name === "invite_personal_memory_recording") {
        queuePopup("open_memories", "");
        return reply({
          status: "queued",
          retryable: false,
          message: "The optional response pop-up for open memories is queued and will open right after you finish speaking. Finish your sentence and pause."
        }, "SILENT");
      }

      if (call.name === "start_final_introduction") {
        if (intro) return reply({ status: "already", retryable: false, message: "Already in progress." });
        begin(false);
        const result = await postJourney("final").catch(() => null);
        if (!intro) return;
        if (result?.approved) {
          approve();
          reply({ status: "ok", retryable: false, message: "Approved. Say the introduction now, then stop speaking." });
        } else {
          cancel();
          reply({ status: "not_yet", retryable: false, message: "Not yet. Revisit any remaining memories and open memories first." });
        }
        return;
      }

      for (const key of Object.keys(notes)) {
        if (typeof args[key] === "string" && notes[key].size < 20) notes[key].add(args[key].slice(0, 120));
      }
      if (typeof args.diversion === "string" && args.diversion.trim()) {
        diversionActive = true;
      } else if (args.stage) {
        diversionActive = false;
      }
      if (typeof args.revisit === "string" && MEMORY_IDS.includes(args.revisit)) {
        revisiting = args.revisit;
      }

      const payload = {
        ...(args.stage ? { stage: args.stage } : {}),
        ...(args.diversion ? { diversion: args.diversion } : {}),
        ...(args.revisit ? { revisit: args.revisit } : {})
      };
      const result = Object.keys(payload).length
        ? await postJourney("advance", payload).catch(() => null)
        : { approved: true, stage: known.stage, conversationStage: known.conversationStage };

      if (result?.stage) { known.stage = result.stage; onStage(result.stage); }
      if (result?.conversationStage) known.conversationStage = result.conversationStage;
      if (result?.memoryProgress) known.memoryProgress = result.memoryProgress;

      reply({
        status: result?.approved ? "ok" : "not_recorded",
        retryable: false,
        message: `Current conversationStage: ${known.conversationStage || "MESSENGER_INTRODUCTION"}. Progress: ${formatProgressSummary()}.`
      }, "SILENT");
    },
    rememberUser(chunk) {
      if (!chunk) return;
      userBuf = (userBuf + chunk).slice(-320);
    },
    heard(text) {
      activeTurnDone = false;
      said = (said + text).slice(-600);
      aiBuf = (aiBuf + text).slice(-320);
      if (!intro && (known.conversationStage === "CONVERSATION_COMPLETION" || known.stage === "surprise" || known.stage === "personal_memory") && spoken()) {
        begin(false);
        postJourney("final").then((r) => { if (intro) r?.approved ? (approve(), intro.audio = true, maybeFinish()) : cancel(); }).catch(cancel);
      }
    },
    audio() {
      activeTurnDone = false;
      if (intro?.approved) intro.audio = true;
      if (known.listened) heardAfter = true;
    },
    turnEnded() {
      activeTurnDone = true;
      flushBuffers();
      if (intro) intro.turnDone = true;
      if (farewell) farewell.turnDone = true;
      maybeFinish();
      maybeShowPendingPopup();
      if (farewell?.turnDone && !isPlaying()) leave();
    },
    drained() {
      maybeFinish();
      maybeShowPendingPopup();
      if (farewell?.turnDone && !isPlaying()) leave();
    },
    cancelled() {
      cancel();
      if (farewell) { clearTimeout(farewell.timer); farewell = null; }
      handled.clear();
    },
    disconnect() {
      flushBuffers();
      clearPopupTimer();
      pendingPopup = null;
      if (intro?.approved && spoken()) return finish();
      cancel();
      said = "";
    },
    silenceCue(nudgeNumber = 1) {
      if (nudgeNumber === 1) {
        return "(App note, not spoken by her: it has been quiet for a little while. Gently check in with one warm, natural, low-pressure sentence in conversational Hausa — invite her to share or gently steer to an easy next thought without pressuring her or repeating the same question.)";
      }
      return "(App note, not spoken by her: it is still quiet. Briefly offer warmth and let her know there is zero rush — she can take her time or reply whenever she feels ready.)";
    },
    cue(heardBefore) {
      flushBuffers();
      if (known.listened && heardAfter) {
        return "(App note, not spoken by her: the connection dropped after she listened to the message. Do not repeat what you already said or ask her to listen again. Briefly say you are back and leave room for her.)";
      }
      if (known.listened) {
        return "(App note, not spoken by her: she has just finished listening to the recorded message. You did not hear it. Say one short, warm, natural thing in Hausa and leave room for her; no list of questions.)";
      }
      const curConv = known.conversationStage || "MESSENGER_INTRODUCTION";
      if (!heardBefore && curConv === "MESSENGER_INTRODUCTION") {
        return "(App note, not spoken by her: she just answered the incoming call. Deliver the MESSENGER INTRODUCTION warmly in natural everyday Gwoza-influenced Hausa, covering these 9 ideas in order WITHOUT sounding robotic or formal: 1) introduce yourself as an AI messenger, 2) say you were sent by someone special (third person), 3) acknowledge the New Year has arrived, 4) say he cannot physically be with her at this moment, 5) say he sent you to accompany her and talk warmly, 6) say she may have messages she wants to send him, 7) say he also has messages prepared for her, 8) mention there are three special memories you would like to revisit with her, and 9) ask gently whether she is ready to begin. DO NOT mention or narrate Memory 1 yet — wait for her answer! Call journey_update(stage='READINESS_CONFIRMATION').)";
      }
      const list = (set) => [...set].join("; ") || "none noted";
      const recent = recentTurns.length
        ? ` Recent exchanges (do NOT repeat questions already answered): ${recentTurns.map((t) => `${t.role === "she" ? "Her" : "You"}: "${t.text}"`).join(" | ")}.`
        : "";
      const revisitNote = revisiting ? ` Currently revisiting: ${revisiting}.` : "";
      const divNote = diversionActive ? " A temporary diversion occurred; finish addressing it warmly before returning." : "";
      return `(App note, not spoken by her: continuing/reconnecting conversation. Current conversationStage: ${curConv}. Memory progress: ${formatProgressSummary()}.${revisitNote}${divNote} Covered: ${list(notes.covered)}. Declined (do NOT raise): ${list(notes.declined)}. She shared: ${list(notes.note)}.${recent} Briefly welcome her back in one warm sentence and carry on right from where you left off without restarting the introduction or repeating stories.)`;
    }
  };
};
