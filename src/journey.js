// Temporary journey context. Notes live only in this page's memory and are never sent to our server.
import { postJourney, known } from "./access.js";

export const createJourney = ({ isPlaying, onStage, onIntroducing, onReady, onGoodbye, onPromptMemoryRecording = () => {} }) => {
  const notes = { covered: new Set(), declined: new Set(), note: new Set() };
  let intro = null, said = "", farewell = null, heardAfter = false;
  const handled = new Set(); // a repeated tool call is answered once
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
    heard(text) {
      said = (said + text).slice(-600);
      // If the introduction was spoken without the tool call, still ask the server.
      if (!intro && (known.stage === "surprise" || known.stage === "personal_memory") && spoken()) {
        begin(false);
        postJourney("final").then((r) => { if (intro) r.approved ? (approve(), intro.audio = true, maybeFinish()) : cancel(); }).catch(cancel);
      }
    },
    audio() { if (intro?.approved) intro.audio = true; if (known.listened) heardAfter = true; },
    turnEnded() { if (intro) intro.turnDone = true; if (farewell) farewell.turnDone = true; maybeFinish(); if (farewell?.turnDone && !isPlaying()) leave(); },
    drained() { maybeFinish(); if (farewell?.turnDone && !isPlaying()) leave(); },
    cancelled() { cancel(); if (farewell) { clearTimeout(farewell.timer); farewell = null; } handled.clear(); },
    // A dropped link after the introduction was heard still counts; otherwise it starts again later.
    disconnect() { if (intro?.approved && spoken()) return finish(); cancel(); said = ""; },
    cue(heardBefore) {
      if (known.listened && heardAfter) return "(App note, not spoken by her: the connection dropped after she listened to the message. Do not repeat what you already said or ask her to listen again. Briefly say you are back and leave room for her.)";
      if (known.listened) return "(App note, not spoken by her: she has just finished listening to the recorded message. You did not hear it. Say one short, warm, natural thing in Hausa and leave room for her; no list of questions.)";
      if (!heardBefore && known.stage === "connection") return "(App note, not spoken by her: the call has just started. Please open the conversation now.)";
      const list = (set) => [...set].join("; ") || "none noted";
      return `(App note, not spoken by her: this is a new connection. You do not remember the earlier talk and must not pretend to. Current part: ${known.stage}. Covered: ${list(notes.covered)}. Declined, do not raise: ${list(notes.declined)}. She shared: ${list(notes.note)}. Do not greet as if meeting anew. Briefly welcome her back and carry on.)`;
    }
  };
};
