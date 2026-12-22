// Temporary journey context & rolling session memory.
// Notes and recent exchanges live ONLY in this page's RAM and are never persisted to Firestore.
import { postJourney, known } from "./access.js";

const MAX_RECENT_TURNS = 10;

export const createJourney = ({ isPlaying, onStage, onIntroducing, onReady, onGoodbye, onPromptMemoryRecording = () => {} }) => {
  const notes = { covered: new Set(), declined: new Set(), note: new Set() };
  const recentTurns = [];
  let userBuf = "";
  let aiBuf = "";
  let intro = null, said = "", farewell = null, heardAfter = false;
  const handled = new Set(); // a repeated tool call is answered once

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

  // Retried, so a brief network drop does not bring the introduction back next time.
  const markReady = (tries = 3) => postJourney("ready").catch(() => { if (tries > 1) setTimeout(() => markReady(tries - 1), 2000); });
  const leave = () => { if (!farewell) return; clearTimeout(farewell.timer); farewell = null; onGoodbye(); };
  const spoken = () => /sako na musamman|muryarsa/.test(said.toLowerCase().replace(/ƙ/g, "k").replace(/\s+/g, " "));
  const finish = () => {
    if (!intro) return;
    clearTimeout(intro.timer);
    intro = null;
    markReady();
    known.stage = "ready";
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
    intro.timer ??= setTimeout(finish, 25000); // the words are also shown on screen
  };
  const cancel = () => { if (intro) { clearTimeout(intro.timer); intro = null; onIntroducing(false); } };

  return {
    get introducing() { return Boolean(intro); },
    async toolCall(call, reply) {
      const args = call.args || {};
      if (call.id) { if (handled.has(call.id)) return; handled.add(call.id); }
      if (call.name === "say_goodbye") {
        if (!known.listened) return reply({ status: "not_yet", retryable: false, message: "Carry on." }, "SILENT");
        farewell ??= { turnDone: false, timer: setTimeout(leave, 15000) };
        return reply({ status: "ok", retryable: false, message: "Goodbye noted." }, "SILENT");
      }
      if (call.name === "invite_personal_memory_recording") {
        onPromptMemoryRecording();
        return reply({ status: "ok", retryable: false, message: "Memory recording invitation presented." }, "SILENT");
      }
      if (call.name === "start_final_introduction") {
        if (intro) return reply({ status: "already", retryable: false, message: "Already in progress." });
        begin(false); // stop sending her microphone while we check
        const result = await postJourney("final").catch(() => null);
        if (!intro) return;
        if (result?.approved) { approve(); reply({ status: "ok", retryable: false, message: "Approved. Say the introduction now, then stop." }); }
        else { cancel(); reply({ status: "not_yet", retryable: false, message: "Not yet. Carry on naturally." }); }
        return;
      }
      for (const key of Object.keys(notes)) {
        if (typeof args[key] === "string" && notes[key].size < 20) notes[key].add(args[key].slice(0, 120));
      }
      const result = args.stage ? await postJourney("advance", { stage: args.stage }).catch(() => null) : { approved: true, stage: known.stage };
      if (result?.stage) { known.stage = result.stage; onStage(result.stage); }
      reply({ status: result?.approved ? "ok" : "not_recorded", retryable: false, message: `Current part: ${known.stage}.` }, "SILENT");
    },
    rememberUser(chunk) {
      if (!chunk) return;
      userBuf = (userBuf + chunk).slice(-320);
    },
    heard(text) {
      said = (said + text).slice(-600);
      aiBuf = (aiBuf + text).slice(-320);
      // If the introduction was spoken without the tool call, still ask the server.
      if (!intro && (known.stage === "surprise" || known.stage === "personal_memory") && spoken()) {
        begin(false);
        postJourney("final").then((r) => { if (intro) r.approved ? (approve(), intro.audio = true, maybeFinish()) : cancel(); }).catch(cancel);
      }
    },
    audio() { if (intro?.approved) intro.audio = true; if (known.listened) heardAfter = true; },
    turnEnded() {
      flushBuffers();
      if (intro) intro.turnDone = true;
      if (farewell) farewell.turnDone = true;
      maybeFinish();
      if (farewell?.turnDone && !isPlaying()) leave();
    },
    drained() { maybeFinish(); if (farewell?.turnDone && !isPlaying()) leave(); },
    cancelled() { cancel(); if (farewell) { clearTimeout(farewell.timer); farewell = null; } handled.clear(); },
    // A dropped link after the introduction was heard still counts; otherwise it starts again later.
    disconnect() { flushBuffers(); if (intro?.approved && spoken()) return finish(); cancel(); said = ""; },
    silenceCue(nudgeNumber = 1) {
      if (nudgeNumber === 1) {
        return "(App note, not spoken by her: it has been quiet for a little while. Gently check in with one warm, natural, low-pressure sentence in conversational Hausa — invite her to share or gently steer to an easy next thought without pressuring her or repeating the same question.)";
      }
      return "(App note, not spoken by her: it is still quiet. Briefly offer warmth and let her know there is zero rush — she can take her time or reply whenever she feels ready.)";
    },
    cue(heardBefore) {
      flushBuffers();
      if (known.listened && heardAfter) return "(App note, not spoken by her: the connection dropped after she listened to the message. Do not repeat what you already said or ask her to listen again. Briefly say you are back and leave room for her.)";
      if (known.listened) return "(App note, not spoken by her: she has just finished listening to the recorded message. You did not hear it. Say one short, warm, natural thing in Hausa and leave room for her; no list of questions.)";
      if (!heardBefore && known.stage === "connection") {
        return "(App note, not spoken by her: she just answered the incoming call. Open the conversation warmly in everyday Gwoza-influenced Hausa as the Gentle Companion messenger. Briefly explain in the third person that someone special sent you to share a little journey and messages with her, make her feel relaxed and welcome, and ask ONE easy, warm opening question to invite her in.)";
      }
      const list = (set) => [...set].join("; ") || "none noted";
      const recent = recentTurns.length
        ? ` Recent exchanges (do NOT repeat questions already answered): ${recentTurns.map((t) => `${t.role === "she" ? "Her" : "You"}: "${t.text}"`).join(" | ")}.`
        : "";
      return `(App note, not spoken by her: the connection briefly reconnected. Current part: ${known.stage}. Covered: ${list(notes.covered)}. Declined, do not raise: ${list(notes.declined)}. She shared: ${list(notes.note)}.${recent} Briefly welcome her back in one warm sentence and carry on naturally without greeting as if meeting for the first time.)`;
    }
  };
};
