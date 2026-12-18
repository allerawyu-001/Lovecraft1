import { GoogleGenAI, Modality } from "@google/genai";
import "./style.css";
import { createOrb } from "./orb.js";
import { createWelcomePlayer } from "./welcome.js";
import { createJourney } from "./journey.js";
import { createPlayer } from "./message.js";
import { getInvitation, checkInvitation, getEphemeralToken, getWelcomeAudio, startHeartbeat, endLease , getMessage, known } from "./access.js";
import { createRecipientRecorder } from "./recipient-recorder.js";
import { createRingtone } from "./ringtone.js";

const MODEL = "gemini-3.8-live";
const $ = (id) => document.getElementById(id);
const startBtn = $("startBtn");
const endBtn = $("endBtn");
const muteBtn = $("muteBtn");
let isMuted = false;
let session = null;
let stream = null;
let audioContext = null;
let processor = null;
let source = null;
let nextPlayTime = 0;
let activeSources = new Set();
let outputTap = null;
let hasConnected = false;
let greeted = false; // true once the AI has been heard, so reconnecting does not greet again
let finalAnnounced = false;

const recipientRecorder = createRecipientRecorder({
  getStream: () => stream,
  onSubmitted: () => {
    if (session) {
      try {
        session.sendRealtimeInput({ text: "(App note: she has successfully recorded and sent her personal memory. Warmly acknowledge her contribution using: 'Na gode da kika raba waɗannan tunanin da ni. Na san akwai abubuwan da suke da muhimmanci a zuciyarki. Zan tabbatar an isar masa da saƙonki.')" });
      } catch {}
    }
  },
  onDeclined: () => {
    if (session) {
      try {
        session.sendRealtimeInput({ text: "(App note: she chose not to record her personal memory. Respect her choice gracefully and continue naturally without pressure.)" });
      } catch {}
    }
  }
});

const journey = createJourney({
  isPlaying: () => activeSources.size > 0,
  onStage: (stage) => { document.body.dataset.journey = stage === "surprise" ? "preparing" : "talking"; },
  onIntroducing: (on) => { document.body.dataset.journey = on ? "introducing" : "preparing"; },
  onReady: () => showReady(),
  onGoodbye: () => { cleanup(); clearCaptions(); setState("ready"); showScreen("end"); },
  onPromptMemoryRecording: () => recipientRecorder.prompt()
});
// The player loads links but never starts by itself; she has to tap Play.
let player = null;
function showReady() {
  cleanup();
  clearCaptions();
  setState("ready");
  document.body.dataset.journey = "ready";
  showScreen("ready");
  const heard = () => { known.listened = true; $("after").hidden = false; };
  player ||= createPlayer($("player"),
    async () => { const data = await getMessage(); if (data.listened) heard(); return data; },
    () => { heard(); getMessage("listened").catch(() => {}); },
    () => { if (startBtn.disabled) cleanup(); });
  if (!finalAnnounced) window.dispatchEvent(new CustomEvent("lovecraft:final-message-ready"));
  finalAnnounced = true;
}
let freshTurn = false;
let heardAt = 0;
let thinkingAt = 0;
// Token request + socket open. Covers a cold function start on slow mobile data,
// and stays well inside the token's 60-second window for starting a session.
const CONNECT_TIMEOUT_MS = 15000;
let generation = 0; // bumped by cleanup(), which invalidates every older attempt and callback
let tokenRequest = null;

// Technical detail goes to the console only; transcripts are never logged.
const log = (message) => console.debug(message);
const STATES = {
  ready: "Ready when you are",
  connecting: "Connecting…",
  listening: "Listening to you",
  thinking: "Thinking…",
  speaking: "Speaking to you",
  reconnecting: "Reconnecting…",
  error: "Not connected"
};
const orb = createOrb($("orb"), $("micMeter"));
const showScreen = (name) => {
  if (document.body.dataset.screen === name) return;
  document.body.dataset.screen = name;
  // Screen readers and keyboards move with the screen.
  document.querySelector(`[data-for="${name}"] h1, [data-for="${name}"] .wordmark`)?.focus?.({ preventScroll: true });
};
// After two failed tries she can still reach the message without the conversation.
let failures = 0;
const offerFallback = () => { failures++; $("fallbackBtn").hidden = failures < 2 || known.listened; };
function setState(state, note = "") {
  document.body.dataset.state = state;
  $("statusText").textContent = STATES[state];
  $("hint").textContent = note;
  $("startBtn").textContent = state === "error" ? (hasConnected ? "Reconnect" : "Try again") : "Start voice call";
}
const inState = (state) => document.body.dataset.state === state;
function clearCaptions() { $("youText").textContent = ""; $("aiText").textContent = ""; freshTurn = false; }
function caption(id, chunk) {
  if (freshTurn) clearCaptions();
  $(id).textContent += chunk;
  $("captions").scrollTop = $("captions").scrollHeight;
}
// "Thinking" means: we heard speech, it stopped, and no reply audio has started.
function watchTurn(mic, out, now) {
  if (inState("listening")) {
    if (mic > 0.12) heardAt = now;
    else if (heardAt && now - heardAt > 900 && out < 0.02) { heardAt = 0; thinkingAt = now; setState("thinking"); }
  } else if (inState("thinking") && (mic > 0.12 || now - thinkingAt > 8000)) setState("listening", now - thinkingAt > 8000 ? "I may have missed that. Say it again if you like." : "");
}
function friendly(error) {
  if (error.name === "NotAllowedError" || error.name === "SecurityError") return "Microphone access is off. Tap the icon beside the web address, allow the microphone, then try again.";
  if (error.name === "NotFoundError" || error.name === "OverconstrainedError") return "No microphone was found. Connect one, or try on your phone.";
  if (error.name === "NotReadableError") return "Another app may be using your microphone. Close it, then try again.";
  if (error.status === 409) return "This moment is already open somewhere else. Close it there, or wait two minutes.";
  if (error.status === 429) return "Let’s pause for a few minutes, then try again.";
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return "Please open your link in Chrome.";
  return "We couldn’t connect just now. Check your internet, then try again.";
}
function stopPlayback() {
  for (const node of activeSources) {
    try { node.stop(); } catch {}
  }
  activeSources.clear();
  if (audioContext) nextPlayTime = audioContext.currentTime;
}
function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function playPcm(base64, sampleRate = 24000) {
  if (!audioContext || !base64) return;
  const bytes = base64ToBytes(base64);
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  if (!pcm.length) return;
  const buffer = audioContext.createBuffer(1, pcm.length, sampleRate);
  const channel = buffer.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i] / 32768;
  const node = audioContext.createBufferSource();
  node.buffer = buffer;
  node.connect(audioContext.destination);
  if (outputTap) node.connect(outputTap);
  const when = Math.max(audioContext.currentTime + 0.02, nextPlayTime);
  node.start(when);
  nextPlayTime = when + buffer.duration;
  activeSources.add(node);
  node.onended = () => {
    activeSources.delete(node);
    if (!activeSources.size && inState("speaking")) setState("listening");
    if (!activeSources.size) journey.drained();
  };
}
function resampleTo16k(float32, inputRate) {
  if (inputRate === 16000) return float32;
  const ratio = inputRate / 16000;
  const newLength = Math.floor(float32.length / ratio);
  const result = new Float32Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(Math.floor((i + 1) * ratio), float32.length);
    let sum = 0;
    for (let j = start; j < end; j++) sum += float32[j];
    result[i] = sum / Math.max(1, end - start);
  }
  return result;
}
function pcm16ToBase64(float32) {
  const buffer = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32.length; i++) {
    const sample = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(i * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
function startMic() {
  source = audioContext.createMediaStreamSource(stream);
  processor = audioContext.createScriptProcessor(4096, 1, 1);
  processor.onaudioprocess = (event) => {
    if (!session || journey.introducing) return; // her mic is not sent during the introduction
    const input = event.inputBuffer.getChannelData(0);
    orb.micInput(input);
    const pcm16k = resampleTo16k(input, audioContext.sampleRate);
    const data = pcm16ToBase64(pcm16k);
    try {
      session.sendRealtimeInput({
        audio: { data, mimeType: "audio/pcm;rate=16000" }
      });
    } catch (err) {
      log(`Audio send issue: ${err.message}`);
    }
  };
  source.connect(processor);
  // Keep the processor alive without routing microphone audio to the speakers.
  const silent = audioContext.createGain();
  silent.gain.value = 0;
  processor.connect(silent);
  silent.connect(audioContext.destination);
  window.__lovecraftSilentGain = silent;
}
async function startCall() {
  if (startBtn.disabled) return; // one attempt or session at a time
  startBtn.disabled = true;
  const id = ++generation;
  const isCurrent = () => id === generation;
  let connected = false;
  let abortAttempt = () => {};
  let connectTimer = null;
  let setupDone = false;
  let answered = false;
  let openingTimer = null;
  let cueSent = false;
  const greet = () => {
    if (!isCurrent() || !session || cueSent) return;
    cueSent = true;
    try {
      session.sendRealtimeInput({ text: journey.cue(greeted) });
      openingTimer = setTimeout(() => { if (!answered) connectionLost("No reply to the opening", "I didn’t get a reply just then. Tap Reconnect to try again."); }, 20000);
    }
    catch (error) { cueSent = false; log(`Opening cue failed: ${error.message}`); }
  };
  endBtn.disabled = false;
  clearCaptions();
  setState(hasConnected ? "reconnecting" : "connecting", "Allow the microphone if your phone asks.");

  const connectionLost = (logMessage, note) => {
    if (!isCurrent()) return;
    if (!connected) return abortAttempt(new Error(logMessage));
    log(logMessage);
    journey.disconnect();
    if (document.body.dataset.screen === "ready") return;
    cleanup();
    setState("error", note || "The connection dropped. Our talk can’t simply be resumed, so tap Reconnect and we’ll carry on gently.");
    offerFallback();
  };

  try {
    if (!window.isSecureContext) throw new Error("This page is not a secure HTTPS context. Use your published Netlify HTTPS URL.");
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser does not provide microphone access. Open the HTTPS site in Chrome.");
    if (!getInvitation()) throw new Error("Please open your private invitation link to begin.");
    const micStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    if (!isCurrent()) return micStream.getTracks().forEach(track => track.stop());
    stream = micStream;
    const [track] = micStream.getAudioTracks?.() || [];
    if (track) {
      track.onended = () => connectionLost("Microphone stopped", "Your microphone stopped. Check it, then tap Reconnect.");
      track.onmute = () => { if (isCurrent()) $("hint").textContent = "Your microphone is muted for a moment."; };
      track.onunmute = () => { if (isCurrent()) $("hint").textContent = ""; };
    }
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
    await audioContext.resume();
    if (!isCurrent()) return;
    outputTap = orb.attach(audioContext);

    // The timeout starts after the permission prompt, so reading it does not count.
    const aborted = new Promise((_, reject) => {
      abortAttempt = reject;
      connectTimer = setTimeout(() => reject(new Error("The voice connection took too long. Check your internet and tap Start voice call to try again.")), CONNECT_TIMEOUT_MS);
    });
    tokenRequest = new AbortController();
    const { signal } = tokenRequest;

    const open = async () => {
      log("Microphone permission granted. Requesting a short-lived Gemini token…");
      const ephemeralToken = await getEphemeralToken(signal);
      if (!isCurrent()) return null;
      log("Temporary token received. Opening Gemini Live WebSocket…");

      const ai = new GoogleGenAI({
        apiKey: ephemeralToken,
        httpOptions: { apiVersion: "v1alpha" }
      });
      const opened = await ai.live.connect({
        model: known.model || MODEL,
        // The system instruction is set server-side in the token (live-token.mjs).
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: known.voiceName || "Kore" } } },
          inputAudioTranscription: {},
          outputAudioTranscription: {}
        },
        callbacks: {
          onopen: () => {
            if (!isCurrent()) return;
            log("Gemini Live WebSocket opened.");
          },
          onmessage: (message) => {
            if (!isCurrent()) return;
          if (message.setupComplete) { setupDone = true; greet(); }
          if (message.serverContent?.modelTurn || message.serverContent?.inputTranscription || message.toolCall) { answered = true; clearTimeout(openingTimer); }
          for (const call of message.toolCall?.functionCalls || []) {
            journey.toolCall(call, (response, scheduling) => {
              if (!isCurrent() || !session) return;
              try { session.sendToolResponse({ functionResponses: [{ id: call.id, name: call.name, response, ...(scheduling && { scheduling }) }] }); }
              catch (error) { log(`Tool reply failed: ${error.message}`); }
            });
          }
          if (message.toolCallCancellation) journey.cancelled();
          const content = message.serverContent;
          if (content?.interrupted) {
            stopPlayback();
            freshTurn = true;
            setState("listening");
          }
          for (const part of content?.modelTurn?.parts || []) {
            const audio = part.inlineData;
            if (audio?.data && audio.mimeType?.startsWith("audio/pcm")) {
              const rateMatch = audio.mimeType.match(/rate=(\d+)/);
              greeted = true;
              journey.audio();
              playPcm(audio.data, rateMatch ? Number(rateMatch[1]) : 24000);
              if (!inState("speaking")) setState("speaking");
            }
          }
          if (content?.inputTranscription?.text) caption("youText", content.inputTranscription.text);
          if (content?.outputTranscription?.text) {
            caption("aiText", content.outputTranscription.text);
            journey.heard(content.outputTranscription.text);
          }
          if (content?.turnComplete) {
            freshTurn = true;
            if (!activeSources.size) setState("listening");
            journey.turnEnded();
          }
          },
          onerror: (event) => connectionLost(`Gemini Live error: ${event?.message || "unknown"}`),
          onclose: (event) => connectionLost(`Gemini Live connection closed (${event?.code ?? "no code"}).`)
        }
      });
      // A socket that opens after we gave up is closed at once and never used.
      if (!isCurrent()) { opened.close(); return null; }
      return opened;
    };

    const newSession = await Promise.race([open(), aborted]);
    if (!isCurrent() || !newSession) return;
    session = newSession;
    connected = true;
    startHeartbeat((status) => {
      if (status !== 403) return connectionLost("Session lock lost");
      cleanup();
      clearCaptions();
      player?.destroy(); player = null;
      showScreen("invalid");
    });
    startMic();
    hasConnected = true;
    heardAt = 0;
    isMuted = false;
    if (muteBtn) {
      muteBtn.hidden = false;
      muteBtn.disabled = false;
      muteBtn.setAttribute("aria-pressed", "false");
      muteBtn.classList.remove("is-muted");
      const label = $("muteBtnLabel");
      if (label) label.textContent = "Mute";
      muteBtn.setAttribute("aria-label", "Mute microphone");
    }
    if (!inState("speaking")) setState("listening");
    orb.start(watchTurn);
    // Normally setupComplete triggers the greeting. Some SDK releases wait for it inside
    // connect() and may not pass it on, so send after a short wait if it was never seen.
    if (setupDone) greet();
    else setTimeout(greet, 3000);
  } catch (error) {
    if (!isCurrent()) return;
    cleanup();
    log(`Start failed: ${error.message}`);
    if (error.status === 403) return showScreen("invalid");
    setState("error", friendly(error));
    if (error.status !== 409 && !/^(NotAllowed|NotFound|NotReadable|Security)/.test(error.name)) offerFallback();
  } finally {
    clearTimeout(connectTimer);
  }
}
function cleanup() {
  generation++;
  journey.cancelled();
  endLease();
  if (tokenRequest) { tokenRequest.abort(); tokenRequest = null; }
  if (processor) { try { processor.disconnect(); } catch {} processor.onaudioprocess = null; processor = null; }
  if (source) { try { source.disconnect(); } catch {} source = null; }
  if (window.__lovecraftSilentGain) { try { window.__lovecraftSilentGain.disconnect(); } catch {} window.__lovecraftSilentGain = null; }
  if (stream) { stream.getTracks().forEach(track => track.stop()); stream = null; }
  if (session) { const old = session; session = null; try { old.close(); } catch {} }
  stopPlayback();
  orb.stop();
  outputTap = null;
  if (audioContext) { audioContext.close().catch(() => {}); audioContext = null; }
  isMuted = false;
  if (muteBtn) {
    muteBtn.hidden = true;
    muteBtn.disabled = true;
    muteBtn.setAttribute("aria-pressed", "false");
    muteBtn.classList.remove("is-muted");
    const label = $("muteBtnLabel");
    if (label) label.textContent = "Mute";
  }
  startBtn.disabled = false;
}
function stopWelcome() {
  if (welcomePlayer) {
    welcomePlayer.stop();
  }
}
function toggleMute() {
  if (!stream) return;
  const [track] = stream.getAudioTracks?.() || [];
  if (!track) return;
  isMuted = !isMuted;
  track.enabled = !isMuted;
  if (muteBtn) {
    muteBtn.setAttribute("aria-pressed", String(isMuted));
    muteBtn.classList.toggle("is-muted", isMuted);
    const label = $("muteBtnLabel");
    if (label) label.textContent = isMuted ? "Unmute" : "Mute";
    muteBtn.setAttribute("aria-label", isMuted ? "Unmute microphone" : "Mute microphone");
  }
  $("hint").textContent = isMuted ? "Your microphone is muted." : "";
}
if (muteBtn) muteBtn.addEventListener("click", toggleMute);

startBtn.addEventListener("click", startCall);
let ending = false;
endBtn.addEventListener("click", () => {
  if (ending) return;
  ending = true;
  endBtn.disabled = true;
  cleanup();
  clearCaptions();
  setState("ready");
  showScreen("end");
  setTimeout(() => { ending = false; endBtn.disabled = false; }, 800);
});

// If the page is left or the network goes, say so instead of looking connected.
function interrupt(note) {
  const active = startBtn.disabled;
  cleanup();
  if (active) setState("error", note);
}
window.addEventListener("beforeunload", () => { stopWelcome(); cleanup(); });
window.addEventListener("pagehide", () => { stopWelcome(); player?.pause(); });
window.addEventListener("pagehide", () => interrupt("The call paused. Tap Reconnect to continue."));
window.addEventListener("offline", () => interrupt("You’re offline. Reconnect when your internet is back."));

let callState = "WELCOME_PLAYING";
const ringtone = createRingtone();

function showIncomingCall() {
  callState = "INCOMING_CALL";
  $("incomingCallScreen").hidden = false;
  ringtone.start();
}

function stopIncomingCall() {
  ringtone.stop();
  $("incomingCallScreen").hidden = true;
}

$("answerCallBtn").addEventListener("click", () => {
  if (callState !== "INCOMING_CALL") return;
  callState = "ANSWERING";
  stopIncomingCall();
  callState = "CONNECTING";
  showScreen("call");
  startCall();
});

$("declineCallBtn").addEventListener("click", () => {
  if (callState !== "INCOMING_CALL") return;
  callState = "DECLINED";
  stopIncomingCall();
  showScreen("end");
  setState("ready", "Call declined.");
});

const welcomePlayer = createWelcomePlayer({
  wordsEl: $("welcomeWords"),
  statusEl: $("welcomeStatus"),
  listenBtn: $("listenBtn"),
  autoplayHintEl: $("welcomeAutoplayHint"),
  announcementEl: $("announcementCaption"),
  continueBtn: $("continueAfterErrorBtn"),
  fetchAudio: (signal, part) => getWelcomeAudio(signal, part),
  onState: (state) => {
    if (state === "playing") callState = "WELCOME_PLAYING";
    else if (state === "welcome_finished") callState = "WELCOME_FINISHED";
    else if (state === "announcing") callState = "ANNOUNCEMENT_PLAYING";
  },
  onComplete: () => {
    callState = "ANNOUNCEMENT_FINISHED";
    showIncomingCall();
  }
});

// Ensure welcome audio never overlaps an answered or declined call, or call end.
$("answerCallBtn").addEventListener("click", () => stopWelcome(), { capture: true });
$("declineCallBtn").addEventListener("click", () => stopWelcome(), { capture: true });
endBtn.addEventListener("click", () => stopWelcome(), { capture: true });

$("fallbackBtn").addEventListener("click", async () => {
  cleanup();
  try { await getMessage("skip"); known.stage = "ready"; showReady(); }
  catch (error) { $("hint").textContent = error.status === 409 ? error.message : "The message couldn’t be opened yet. Check your internet and try again."; }
});
$("returnBtn").addEventListener("click", () => { setState("ready"); showScreen(document.body.dataset.journey === "ready" ? "ready" : "call"); });
$("readyEndBtn").addEventListener("click", () => { player?.pause(); showScreen("end"); });
$("talkBtn").addEventListener("click", () => { player?.pause(); showScreen("call"); startCall(); });
$("reloadBtn").addEventListener("click", () => location.reload());
window.addEventListener("hashchange", () => location.reload()); // a different link was opened

// The dashboard's visual preview: static screens only. No invitation check, audio, microphone or AI.
const preview = /^#preview=(welcome|call|ready)$/.exec(location.hash)?.[1];
if (preview) {
  showScreen(preview);
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  if (preview === "welcome") { welcomePlayer.revealStatic(); showIncomingCall(); }
  if (preview === "call") setState("listening");
  document.body.insertAdjacentHTML("afterbegin", '<p class="preview-flag">Preview — not live</p>');
} else {
  // Start prefetching welcome audio immediately in parallel with checkInvitation
  // instead of waiting sequentially for the invitation check to finish first.
  if (getInvitation()) welcomePlayer.prefetch();

  checkInvitation().then((result) => {
    if (result === "ready") { stopWelcome(); return showReady(); }
    if (result === "valid" && known.stage !== "connection") {
      stopWelcome();
      welcomePlayer.revealStatic("Sannu Hauwa'u. Our earlier talk can\u2019t be picked up word for word, so we\u2019ll reconnect and carry on gently.");
      showScreen("welcome");
      showIncomingCall();
      return;
    }
    if (result !== "valid") stopWelcome();
    showScreen(result === "valid" ? "welcome" : result);
    if (result === "valid") welcomePlayer.start();
  });
}
