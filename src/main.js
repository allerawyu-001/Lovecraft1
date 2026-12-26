import { GoogleGenAI, Modality } from "@google/genai";
import "./style.css";
import { createOrb } from "./orb.js";
import { createWelcomePlayer } from "./welcome.js";
import { createJourney } from "./journey.js";
import { createVoiceMessagePlayer, createMusicExperience, createPhotoGallery, createVideoStage } from "./message.js";
import {
  getInvitation,
  checkInvitation,
  getEphemeralToken,
  prefetchEphemeralToken,
  clearPrefetchedToken,
  getWelcomeAudio,
  getRingtone,
  completeStage,
  startHeartbeat,
  endLease,
  getMessage,
  known
} from "./access.js";
import { readCachedWelcome, writeCachedWelcome, deleteCachedWelcome } from "./welcome-cache.js";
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
let greeted = false;
let cachedMedia = null;
let cachedRingtoneUrl = "";
let ringtoneLoaded = false;
let ringtonePromise = null;
let ringtoneGraceTimer = null;
let lastActiveScreen = "welcome";

const stopAllAudio = ({ keepMusic = false, keepVideo = false, destroyWelcome = false } = {}) => {
  try {
    if (destroyWelcome) welcomePlayer.stop();
    else welcomePlayer.pause();
  } catch {}
  try { stopIncomingCall(); } catch {}
  try { voicePlayer.pause(); } catch {}
  if (!keepMusic) {
    try { musicExp.pause(); } catch {}
  }
  if (!keepVideo) {
    try { videoStageView?.pause(); } catch {}
  }
};

const recipientRecorder = createRecipientRecorder({
  getStream: () => stream,
  onSubmitted: (memoryId) => {
    resetSilenceWatch();
    if (session) {
      const labelMap = {
        memory_1: "Memory 1 (Entering 2026 Together)",
        memory_2: "Memory 2 (The Visit and the Conversation)",
        memory_3: "Memory 3 (The Night of the Stolen Phone)",
        open_memories: "Open Memories"
      };
      const label = labelMap[memoryId] || "her memory";
      const nextHint = memoryId === "open_memories"
        ? "Thank her warmly and let her know there is one more heartfelt thing waiting in his own real voice, then call start_final_introduction."
        : "Warmly acknowledge and thank her for sharing this memory in Gwoza-influenced Hausa, then gently move on to the next memory stage when she is ready.";
      try {
        session.sendRealtimeInput({
          text: `(App note: she has explicitly reviewed and submitted her response for ${label}. ${nextHint})`
        });
      } catch {}
    }
  },
  onDeclined: (memoryId) => {
    resetSilenceWatch();
    if (session) {
      const nextHint = memoryId === "open_memories"
        ? "Respect her choice gracefully with zero pressure, let her know there is still something special prepared directly in his own voice, and call start_final_introduction."
        : "Respect her choice warmly with zero pressure and gently guide the conversation to the next memory stage.";
      try {
        session.sendRealtimeInput({
          text: `(App note: she chose not to add a saved response for ${memoryId || "this memory"}. ${nextHint})`
        });
      } catch {}
    }
  }
});

const journey = createJourney({
  isPlaying: () => activeSources.size > 0,
  onStage: (stage) => { document.body.dataset.journey = stage === "surprise" ? "preparing" : "talking"; },
  onIntroducing: (on) => { document.body.dataset.journey = on ? "introducing" : "preparing"; },
  onReady: () => openVoiceMessageStage(),
  onGoodbye: () => { cleanup(); stopAllAudio(); clearCaptions(); setState("ready"); showScreen("end"); },
  onPromptMemoryResponse: (payload) => recipientRecorder.prompt(payload)
});

// ─── STAGE 4: PERSONAL VOICE MESSAGE ───
let voiceAutoTransition = null;
const cancelVoiceTransition = () => {
  if (voiceAutoTransition) {
    clearTimeout(voiceAutoTransition);
    voiceAutoTransition = null;
  }
};

const voicePlayer = createVoiceMessagePlayer($("voiceMessagePlayer"), {
  beforePlay: () => {
    cancelVoiceTransition();
    if (startBtn.disabled) cleanup();
    stopIncomingCall();
    musicExp.pause();
  },
  onComplete: () => {
    const wasAlreadyHeard = known.listened;
    known.listened = true;
    $("toMusicBtn").hidden = false;
    completeStage("voice_message").catch(() => getMessage("listened").catch(() => {}));
    // Smoothly transition into the unified Music & Memories experience after the real recording ends.
    if (!wasAlreadyHeard && document.body.dataset.screen === "voice_message") {
      cancelVoiceTransition();
      voiceAutoTransition = setTimeout(() => {
        voiceAutoTransition = null;
        if (document.body.dataset.screen === "voice_message") {
          openGalleryStage({ autoPlayMusic: true });
        }
      }, 1100);
    }
  }
});

// ─── INTEGRATED MUSIC & MEMORY THEATRE → IMMEDIATE FINAL VIDEO COORDINATOR ───
let galleryView = null;
let videoStageView = null;
let hasShownTheatreIntro = false;
let mediaState = { photosDone: false, musicDone: false, videoStarted: false, hasVideos: false };

const maybeLaunchVideo = () => {
  if (document.body.dataset.screen !== "gallery") return;
  if (!mediaState.hasVideos || mediaState.videoStarted) return;
  if (mediaState.photosDone && !mediaState.musicDone) {
    // Keep the final photograph softly visible while remaining music tracks finish.
    galleryView?.setWaitingForMusic?.(true);
    return;
  }
  if (mediaState.photosDone && mediaState.musicDone) {
    mediaState.videoStarted = true;
    galleryView?.setWaitingForMusic?.(false);
    completeStage("gallery").catch(() => {});
    openVideoStage({ autoPlay: true });
  }
};

const musicExp = createMusicExperience({
  root: $("musicPlayer"),
  miniRoot: $("miniMusicSlot"),
  loop: false,
  beforePlay: () => {
    cancelVoiceTransition();
    if (startBtn.disabled) cleanup();
    voicePlayer.pause();
    videoStageView?.pause();
    stopIncomingCall();
  },
  onAllTracksEnded: () => {
    mediaState.musicDone = true;
    maybeLaunchVideo();
  }
});

async function ensureMediaLoaded() {
  if (cachedMedia) return cachedMedia;
  const data = await getMessage();
  cachedMedia = data;
  if (data.listened) known.listened = true;
  return data;
}

async function openVoiceMessageStage() {
  cancelVoiceTransition();
  cleanup();
  stopAllAudio();
  clearCaptions();
  setState("ready");
  document.body.dataset.journey = "ready";
  lastActiveScreen = "voice_message";
  musicExp.leaveBackgroundMode();
  showScreen("voice_message");
  try {
    const data = await ensureMediaLoaded();
    const voiceObj = data.voiceMessage || (data.url ? { url: data.url, duration: data.duration, peaks: data.peaks, transcript: data.transcript } : null);
    const alreadyHeard = known.listened || (known.completedStages || []).includes("voice_message");
    $("toMusicBtn").hidden = !alreadyHeard && Boolean(voiceObj?.url);
    voicePlayer.load(voiceObj, alreadyHeard);
  } catch (err) {
    $("toMusicBtn").hidden = true;
    $("voiceMessagePlayer").textContent = err?.message || "Could not load his voice message. Check your internet and refresh.";
  }
}

async function openGalleryStage({ autoPlayMusic = true } = {}) {
  cancelVoiceTransition();
  cleanup();
  videoStageView?.destroy();
  videoStageView = null;
  stopAllAudio({ keepMusic: true });
  lastActiveScreen = "gallery";
  showScreen("gallery");
  try {
    const data = await ensureMediaLoaded();
    const tracks = Array.isArray(data.musicTracks) ? data.musicTracks.filter((t) => t?.url) : [];
    const videos = Array.isArray(data.videos) ? data.videos.filter((v) => v?.url) : [];
    mediaState = {
      photosDone: false,
      musicDone: tracks.length === 0,
      videoStarted: false,
      hasVideos: videos.length > 0
    };
    completeStage("music").catch(() => {});
    musicExp.load(tracks);
    musicExp.enterBackgroundMode({ autoPlay: autoPlayMusic });
    galleryView?.destroy();
    const showIntro = !hasShownTheatreIntro;
    hasShownTheatreIntro = true;
    galleryView = createPhotoGallery($("photoGallery"), {
      photos: data.photos || [],
      finalMessage: data.finalMessage || "",
      showIntro,
      onSequenceComplete: () => {
        mediaState.photosDone = true;
        maybeLaunchVideo();
      }
    });
  } catch (err) {
    $("photoGallery").textContent = err?.message || "Could not load your memories right now. Check your internet and refresh.";
  }
}

async function openVideoStage({ autoPlay = true } = {}) {
  cancelVoiceTransition();
  cleanup();
  galleryView?.destroy();
  galleryView = null;
  musicExp.leaveBackgroundMode();
  stopAllAudio({ keepVideo: true });
  lastActiveScreen = "video";
  showScreen("video");
  try {
    const data = await ensureMediaLoaded();
    const videos = Array.isArray(data.videos) ? data.videos.filter((v) => v?.url) : [];
    videoStageView?.destroy();
    videoStageView = createVideoStage($("videoStage"), {
      videos,
      autoPlay,
      beforePlay: () => {
        if (startBtn.disabled) cleanup();
        musicExp.pause();
        voicePlayer.pause();
        stopIncomingCall();
      },
      onAllComplete: () => {
        completeStage("video").catch(() => {});
      }
    });
  } catch (err) {
    $("videoStage").textContent = err?.message || "Could not load the final video right now. Check your internet and refresh.";
  }
}

let freshTurn = false;
let heardAt = 0;
let thinkingAt = 0;
const CONNECT_TIMEOUT_MS = 15000;
let generation = 0;
let tokenRequest = null;

const log = (message) => console.debug(message);
const STATES = {
  ready: "Ready",
  connecting: "Connecting…",
  listening: "Listening",
  responding: "", // subtle visual glow only — no status label
  speaking: "Speaking",
  muted: "Microphone muted",
  mic_required: "Microphone permission required",
  unavailable: "Temporarily unavailable",
  reconnecting: "Reconnecting…",
  error: "Connection lost"
};
const SILENCE_NUDGE_MS = 14000;
const MAX_SILENCE_NUDGES = 2;
let lastActivityAt = 0;
let silenceNudges = 0;
let silenceTimer = null;

const hasLiveMicTrack = () => {
  if (!stream) return false;
  const [track] = stream.getAudioTracks?.() || [];
  return Boolean(track && track.readyState === "live" && track.enabled && !track.muted);
};

const clearSilenceWatch = () => {
  if (silenceTimer) { clearInterval(silenceTimer); silenceTimer = null; }
};

const resetSilenceWatch = () => {
  lastActivityAt = Date.now();
  silenceNudges = 0;
};

const syncListeningState = () => {
  if (activeSources.size > 0) {
    if (!inState("speaking")) setState("speaking");
    return;
  }
  if (!session) return;
  if (isMuted) {
    setState("muted");
    return;
  }
  if (hasLiveMicTrack() && audioContext?.state === "running") {
    setState("listening");
  } else {
    setState("mic_required", "Allow your microphone so we can talk.");
  }
};

const startSilenceWatch = () => {
  clearSilenceWatch();
  lastActivityAt = Date.now();
  silenceNudges = 0;
  silenceTimer = setInterval(() => {
    if (!session || journey.introducing || isMuted || activeSources.size > 0 || recipientRecorder.isOpen()) return;
    if (!inState("listening") || !hasLiveMicTrack()) return;
    if (silenceNudges >= MAX_SILENCE_NUDGES) return;
    const elapsed = Date.now() - lastActivityAt;
    if (elapsed >= SILENCE_NUDGE_MS) {
      silenceNudges += 1;
      lastActivityAt = Date.now();
      try {
        session.sendRealtimeInput({ text: journey.silenceCue(silenceNudges) });
      } catch (err) {
        log(`Silence check-in failed: ${err.message}`);
      }
    }
  }, 1500);
};

const orb = createOrb($("orb"), $("micMeter"));

const showScreen = (name) => {
  if (document.body.dataset.screen === name) return;
  document.body.dataset.screen = name;
  document.querySelector(`[data-for="${name}"] h1, [data-for="${name}"] .wordmark`)?.focus?.({ preventScroll: true });
};

let failures = 0;
const offerFallback = () => { failures++; $("fallbackBtn").hidden = failures < 2 || known.listened; };

function setState(state, note = "") {
  document.body.dataset.state = state;
  const label = Object.prototype.hasOwnProperty.call(STATES, state) ? STATES[state] : "";
  $("statusText").textContent = label;
  $("statusText").hidden = !label;
  $("hint").textContent = note;
  $("startBtn").textContent = (state === "error" || state === "unavailable" || state === "mic_required")
    ? (hasConnected ? "Reconnect" : "Try again")
    : "Start voice call";
}
const inState = (state) => document.body.dataset.state === state;
function clearCaptions() { $("youText").textContent = ""; $("aiText").textContent = ""; freshTurn = false; }
function caption(id, chunk) {
  if (freshTurn) clearCaptions();
  $(id).textContent += chunk;
  $("captions").scrollTop = $("captions").scrollHeight;
}
function watchTurn(mic, out, now) {
  if (isMuted || !hasLiveMicTrack() || activeSources.size > 0) return;
  if (mic > 0.06) {
    lastActivityAt = Date.now();
    silenceNudges = 0;
  }
  if (inState("listening")) {
    if (mic > 0.12) heardAt = now;
    else if (heardAt && now - heardAt > 950 && out < 0.02) {
      heardAt = 0;
      thinkingAt = now;
      setState("responding");
    }
  } else if (inState("responding")) {
    if (mic > 0.12 || now - thinkingAt > 6500) {
      syncListeningState();
    }
  }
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
  for (const node of activeSources) { try { node.stop(); } catch {} }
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
  if (audioContext.state === "suspended") {
    audioContext.resume?.().catch(() => {});
  }
  try {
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
    lastActivityAt = Date.now();
    node.onended = () => {
      activeSources.delete(node);
      if (!activeSources.size) {
        lastActivityAt = Date.now();
        if (inState("speaking")) syncListeningState();
        journey.drained();
      }
    };
  } catch (err) {
    log(`Audio playback issue: ${err.message}`);
    if (!activeSources.size) syncListeningState();
  }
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
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}
function startMic() {
  source = audioContext.createMediaStreamSource(stream);
  processor = audioContext.createScriptProcessor(4096, 1, 1);
  processor.onaudioprocess = (event) => {
    if (!session || journey.introducing || isMuted) return;
    if (audioContext?.state === "suspended") {
      audioContext.resume?.().catch(() => {});
      return;
    }
    const input = event.inputBuffer.getChannelData(0);
    orb.micInput(input);
    const pcm16k = resampleTo16k(input, audioContext.sampleRate);
    const data = pcm16ToBase64(pcm16k);
    try { session.sendRealtimeInput({ audio: { data, mimeType: "audio/pcm;rate=16000" } }); }
    catch (err) { log(`Audio send issue: ${err.message}`); }
  };
  source.connect(processor);
  const silent = audioContext.createGain();
  silent.gain.value = 0;
  processor.connect(silent);
  silent.connect(audioContext.destination);
  window.__lovecraftSilentGain = silent;
}

async function startCall() {
  if (startBtn.disabled) return;
  stopAllAudio();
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
    } catch (error) { cueSent = false; log(`Opening cue failed: ${error.message}`); }
  };
  endBtn.disabled = false;
  clearCaptions();
  setState(hasConnected ? "reconnecting" : "connecting", "Allow the microphone if your phone asks.");

  const connectionLost = (logMessage, note) => {
    if (!isCurrent()) return;
    if (!connected) return abortAttempt(new Error(logMessage));
    log(logMessage);
    journey.disconnect();
    if (document.body.dataset.screen === "voice_message") return;
    cleanup();
    setState("error", note || "The connection dropped. Tap Reconnect and we’ll carry on gently.");
    offerFallback();
  };

  try {
    if (!window.isSecureContext) throw new Error("This page is not a secure HTTPS context.");
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser does not provide microphone access.");
    if (!getInvitation()) throw new Error("Please open your private invitation link to begin.");

    const answerStartedAt = performance.now();
    // Create and resume AudioContext synchronously inside the Answer tap gesture (Android Chrome requirement).
    audioContext = new (window.AudioContext || window.webkitAudioContext)();
    const audioResumePromise = audioContext.resume().catch(() => {});
    outputTap = orb.attach(audioContext);

    const aborted = new Promise((_, reject) => {
      abortAttempt = reject;
      connectTimer = setTimeout(() => reject(new Error("The voice connection took too long.")), CONNECT_TIMEOUT_MS);
    });
    tokenRequest = new AbortController();

    // Start microphone permission/acquisition AND token/Live connection in parallel (never activates before Answer).
    const micPromise = navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    }).then((s) => {
      if (!isCurrent()) { s.getTracks().forEach((t) => t.stop()); return null; }
      return s;
    });

    const open = async () => {
      const ephemeralToken = await getEphemeralToken(tokenRequest.signal);
      if (!isCurrent()) return null;
      const ai = new GoogleGenAI({ apiKey: ephemeralToken, httpOptions: { apiVersion: "v1alpha" } });
      const opened = await ai.live.connect({
        model: known.model || MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: known.voiceName || "Kore" } } },
          inputAudioTranscription: {},
          outputAudioTranscription: {}
        },
        callbacks: {
          onopen: () => { if (isCurrent()) log(`Gemini Live WebSocket opened (${Math.round(performance.now() - answerStartedAt)}ms).`); },
          onmessage: (message) => {
            if (!isCurrent()) return;
            if (message.setupComplete) { setupDone = true; if (session) greet(); }
            if (message.serverContent?.modelTurn || message.serverContent?.inputTranscription || message.toolCall) {
              answered = true;
              clearTimeout(openingTimer);
              resetSilenceWatch();
            }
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
              resetSilenceWatch();
              syncListeningState();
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
            if (content?.inputTranscription?.text) {
              caption("youText", content.inputTranscription.text);
              journey.rememberUser(content.inputTranscription.text);
              resetSilenceWatch();
            }
            if (content?.outputTranscription?.text) {
              caption("aiText", content.outputTranscription.text);
              journey.heard(content.outputTranscription.text);
            }
            if (content?.turnComplete) {
              freshTurn = true;
              resetSilenceWatch();
              if (!activeSources.size) syncListeningState();
              journey.turnEnded();
            }
          },
          onerror: (event) => connectionLost(`Gemini Live error: ${event?.message || "unknown"}`),
          onclose: (event) => connectionLost(`Gemini Live connection closed (${event?.code ?? "no code"}).`)
        }
      });
      if (!isCurrent()) { try { opened.close(); } catch {} return null; }
      return opened;
    };

    const liveWithTimeout = Promise.race([open(), aborted])
      .finally(() => clearTimeout(connectTimer))
      .then((opened) => {
        if (!isCurrent() && opened) { try { opened.close(); } catch {} return null; }
        return opened;
      });

    const [micStream, newSession] = await Promise.all([micPromise, liveWithTimeout, audioResumePromise]);
    if (!isCurrent() || !micStream || !newSession) {
      if (micStream) micStream.getTracks().forEach((t) => t.stop());
      if (newSession) { try { newSession.close(); } catch {} }
      return;
    }

    stream = micStream;
    const [track] = micStream.getAudioTracks?.() || [];
    if (track) {
      track.onended = () => connectionLost("Microphone stopped", "Your microphone disconnected. Tap Reconnect to continue.");
      track.onmute = () => { if (isCurrent() && !activeSources.size) setState("muted", "Your microphone is muted for a moment."); };
      track.onunmute = () => { if (isCurrent()) syncListeningState(); };
    }
    session = newSession;
    connected = true;
    log(`Voice call ready in ${Math.round(performance.now() - answerStartedAt)}ms.`);
    startHeartbeat((status) => {
      if (status !== 403) return connectionLost("Session lock lost");
      cleanup(); stopAllAudio(); clearCaptions(); galleryView?.destroy(); showScreen("invalid");
    });
    startMic();
    hasConnected = true;
    heardAt = 0;
    isMuted = false;
    if (muteBtn) {
      muteBtn.hidden = false; muteBtn.disabled = false;
      muteBtn.setAttribute("aria-pressed", "false");
      muteBtn.classList.remove("is-muted");
      const label = $("muteBtnLabel"); if (label) label.textContent = "Mute";
    }
    syncListeningState();
    startSilenceWatch();
    orb.start(watchTurn);
    if (setupDone) greet();
    else setTimeout(greet, 600);
  } catch (error) {
    if (!isCurrent()) return;
    cleanup();
    log(`Start failed: ${error.message}`);
    if (error.status === 403) return showScreen("invalid");
    const uiState = (error.name === "NotAllowedError" || error.name === "SecurityError")
      ? "mic_required"
      : (error.status === 429 || error.status === 502 || error.status === 503)
        ? "unavailable"
        : "error";
    setState(uiState, friendly(error));
    if (error.status !== 409 && !/^(NotAllowed|NotFound|NotReadable|Security)/.test(error.name)) offerFallback();
  } finally {
    clearTimeout(connectTimer);
  }
}

function cleanup() {
  generation++;
  clearSilenceWatch();
  journey.cancelled();
  endLease();
  if (tokenRequest) { tokenRequest.abort(); tokenRequest = null; }
  if (processor) { try { processor.disconnect(); } catch {} processor.onaudioprocess = null; processor = null; }
  if (source) { try { source.disconnect(); } catch {} source = null; }
  if (window.__lovecraftSilentGain) { try { window.__lovecraftSilentGain.disconnect(); } catch {} window.__lovecraftSilentGain = null; }
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  if (session) { const old = session; session = null; try { old.close(); } catch {} }
  stopPlayback();
  orb.stop();
  outputTap = null;
  if (audioContext) { audioContext.close().catch(() => {}); audioContext = null; }
  isMuted = false;
  if (muteBtn) {
    muteBtn.hidden = true; muteBtn.disabled = true;
    muteBtn.setAttribute("aria-pressed", "false");
    muteBtn.classList.remove("is-muted");
    const label = $("muteBtnLabel"); if (label) label.textContent = "Mute";
  }
  startBtn.disabled = false;
}

function toggleMute() {
  if (!stream) return;
  const [track] = stream.getAudioTracks?.() || [];
  if (!track) return;
  isMuted = !isMuted;
  track.enabled = !isMuted;
  muteBtn.setAttribute("aria-pressed", String(isMuted));
  muteBtn.classList.toggle("is-muted", isMuted);
  const label = $("muteBtnLabel"); if (label) label.textContent = isMuted ? "Unmute" : "Mute";
  if (isMuted) {
    setState("muted", "Your microphone is muted.");
  } else {
    resetSilenceWatch();
    syncListeningState();
  }
}
muteBtn?.addEventListener("click", toggleMute);
startBtn.addEventListener("click", startCall);

let ending = false;
endBtn.addEventListener("click", () => {
  if (ending) return;
  ending = true; endBtn.disabled = true;
  cleanup(); stopAllAudio(); clearCaptions(); setState("ready"); showScreen("end");
  setTimeout(() => { ending = false; endBtn.disabled = false; }, 800);
});

function interrupt(note) {
  const active = startBtn.disabled;
  cleanup();
  if (active) setState("error", note);
}
window.addEventListener("beforeunload", () => { stopAllAudio({ destroyWelcome: true }); clearPrefetchedToken({ release: true }); cleanup(); });
window.addEventListener("pagehide", () => { stopAllAudio(); interrupt("The call paused. Tap Reconnect to continue."); });
window.addEventListener("offline", () => interrupt("You’re offline. Reconnect when your internet is back."));

// ─── STAGE 2: INCOMING CALL & RINGTONE ───
let callState = "WELCOME_PLAYING";
const ringtone = createRingtone({
  onBlocked: () => { $("unblockRingtoneBtn").hidden = false; }
});

function clearRingtoneGrace() {
  if (ringtoneGraceTimer) {
    clearTimeout(ringtoneGraceTimer);
    ringtoneGraceTimer = null;
  }
}

function showIncomingCall() {
  callState = "INCOMING_CALL";
  lastActiveScreen = "incoming_call";
  clearRingtoneGrace();
  // Ensure welcome, voice message, and music are stopped/paused so only the ringtone plays.
  try { welcomePlayer.pause(); } catch {}
  try { voicePlayer.pause(); } catch {}
  try { musicExp.pause(); } catch {}
  $("unblockRingtoneBtn").hidden = true;
  $("incomingCallScreen").hidden = false;
  // Pre-warm the single-use Gemini Live token while the phone rings (never touches the microphone).
  prefetchEphemeralToken();
  log(`Incoming call displayed at ${Math.round(performance.now())}ms.`);

  if (cachedRingtoneUrl) {
    ringtone.start(cachedRingtoneUrl);
    return;
  }
  if (ringtoneLoaded || !ringtonePromise) {
    ringtone.start("");
    return;
  }
  // Custom ringtone lookup is still in flight: wait briefly so custom ringtone wins over fallback.
  ringtoneGraceTimer = setTimeout(() => {
    ringtoneGraceTimer = null;
    if (callState === "INCOMING_CALL" && !ringtone.isPlaying()) {
      ringtone.start(cachedRingtoneUrl || "");
    }
  }, 400);
  ringtonePromise.then(() => {
    clearRingtoneGrace();
    if (callState === "INCOMING_CALL") {
      ringtone.start(cachedRingtoneUrl || "");
    }
  });
}

function stopIncomingCall() {
  clearRingtoneGrace();
  ringtone.stop();
  $("unblockRingtoneBtn").hidden = true;
  $("incomingCallScreen").hidden = true;
}

$("unblockRingtoneBtn").addEventListener("click", () => {
  $("unblockRingtoneBtn").hidden = true;
  ringtone.unblock();
});

$("answerCallBtn").addEventListener("click", async () => {
  if (callState !== "INCOMING_CALL") return;
  callState = "ANSWERING";
  stopAllAudio();
  lastActiveScreen = "call";
  callState = "CONNECTING";
  completeStage("incoming_call").catch(() => {});
  showScreen("call");
  startCall();
});

$("declineCallBtn").addEventListener("click", () => {
  if (callState !== "INCOMING_CALL") return;
  callState = "DECLINED";
  clearPrefetchedToken({ release: true });
  stopIncomingCall();
  showScreen("declined");
});

$("answerLaterBtn").addEventListener("click", () => showIncomingCall());
$("replayFromDeclinedBtn").addEventListener("click", () => {
  stopIncomingCall();
  showScreen("welcome");
  welcomePlayer.replay();
});

// ─── STAGE 1: WELCOME AUDIO ───
const welcomePlayer = createWelcomePlayer({
  wordsEl: $("welcomeWords"),
  statusEl: $("welcomeStatus"),
  replayBtn: $("replayWelcomeBtn"),
  progressEl: $("welcomeProgress"),
  timeEl: $("welcomeTime"),
  autoplayHintEl: $("welcomeAutoplayHint"),
  announcementEl: $("announcementCaption"),
  continueBtn: $("continueAfterErrorBtn"),
  fetchAudio: (signal, part) => getWelcomeAudio(signal, part),
  readCache: (part) => readCachedWelcome(getInvitation(), part, known.welcomeVoice || ""),
  writeCache: (part, payload) => writeCachedWelcome(getInvitation(), part, payload),
  onState: (state) => {
    if (state === "playing") {
      callState = "WELCOME_PLAYING";
      log(`Welcome audio playing at ${Math.round(performance.now())}ms.`);
    } else if (state === "welcome_finished") {
      callState = "WELCOME_FINISHED";
      prefetchEphemeralToken();
    } else if (state === "announcing") {
      callState = "ANNOUNCEMENT_PLAYING";
      prefetchEphemeralToken();
    }
  },
  onComplete: () => {
    callState = "ANNOUNCEMENT_FINISHED";
    completeStage("welcome").catch(() => {});
    showIncomingCall();
  }
});

// Stage navigation buttons
$("toMusicBtn")?.addEventListener("click", () => openGalleryStage({ autoPlayMusic: true }));
$("backToVoiceBtn")?.addEventListener("click", () => openVoiceMessageStage());
$("replayVoiceFromGalleryBtn")?.addEventListener("click", () => openVoiceMessageStage());
$("replayMemoriesFromVideoBtn")?.addEventListener("click", () => openGalleryStage({ autoPlayMusic: true }));
$("voiceEndBtn")?.addEventListener("click", () => { cancelVoiceTransition(); stopAllAudio(); showScreen("end"); });
$("musicEndBtn")?.addEventListener("click", () => { stopAllAudio(); showScreen("end"); });
$("readyEndBtn")?.addEventListener("click", () => { stopAllAudio(); showScreen("end"); });
$("videoEndBtn")?.addEventListener("click", () => { stopAllAudio(); showScreen("end"); });
$("talkBtn")?.addEventListener("click", () => { stopAllAudio(); lastActiveScreen = "call"; showScreen("call"); startCall(); });
$("talkFromVideoBtn")?.addEventListener("click", () => { stopAllAudio(); lastActiveScreen = "call"; showScreen("call"); startCall(); });

$("fallbackBtn").addEventListener("click", async () => {
  cleanup();
  try { await getMessage("skip"); known.stage = "ready"; openVoiceMessageStage(); }
  catch (error) { $("hint").textContent = error.status === 409 ? error.message : "The message couldn’t be opened yet. Check your internet and try again."; }
});

$("returnBtn").addEventListener("click", () => {
  setState("ready");
  if (lastActiveScreen === "video") openVideoStage({ autoPlay: false });
  else if (lastActiveScreen === "gallery" || lastActiveScreen === "music") openGalleryStage({ autoPlayMusic: true });
  else if (lastActiveScreen === "voice_message") openVoiceMessageStage();
  else if (lastActiveScreen === "incoming_call") showIncomingCall();
  else showScreen(lastActiveScreen === "call" ? "call" : "welcome");
});
$("reloadBtn").addEventListener("click", () => location.reload());
window.addEventListener("hashchange", () => location.reload());

// ─── STARTUP & REFRESH RESTORATION ───
const preview = /^#preview=(welcome|call|ready)$/.exec(location.hash)?.[1];
if (preview) {
  const mapped = preview === "ready" ? "voice_message" : preview;
  showScreen(mapped);
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  if (preview === "welcome") { welcomePlayer.revealStatic(); showIncomingCall(); }
  if (preview === "call") setState("listening");
  document.body.insertAdjacentHTML("afterbegin", '<p class="preview-flag">Preview — not live</p>');
} else {
  const invite = getInvitation();
  if (invite) {
    // Launch welcome immediately in parallel with invitation check and ringtone lookup (no blocking loading screen).
    showScreen("welcome");
    welcomePlayer.start();
    ringtonePromise = getRingtone()
      .then((r) => {
        cachedRingtoneUrl = r?.hasRingtone && r.url ? r.url : "";
      })
      .catch(() => {
        cachedRingtoneUrl = "";
      })
      .finally(() => {
        ringtoneLoaded = true;
      });
  }

  checkInvitation().then((result) => {
    if (result === "invalid" || result === "unreachable") {
      stopAllAudio({ destroyWelcome: true });
      showScreen(result);
      return;
    }

    const expStage = known.experienceStage || (result === "ready" ? "voice_message" : "welcome");

    if (result === "ready") {
      stopAllAudio({ destroyWelcome: true });
      if (expStage === "video") {
        return openVideoStage({ autoPlay: false });
      }
      if (expStage === "gallery" || expStage === "music" || known.listened) {
        return openGalleryStage({ autoPlayMusic: true });
      }
      return openVoiceMessageStage();
    }

    if (expStage === "incoming_call" || expStage === "conversation" || known.stage !== "connection") {
      welcomePlayer.pause();
      welcomePlayer.revealStatic("Hauwa'u, lokaci ya yi. Tap Answer when you are ready to continue.");
      showScreen("welcome");
      showIncomingCall();
      return;
    }

    // If the creator switched welcomeVoice since this device cached the audio, invalidate & refresh cleanly.
    if (invite && known.welcomeVoice) {
      readCachedWelcome(invite, "welcome").then((cached) => {
        if (cached?.voiceId && cached.voiceId !== known.welcomeVoice && document.body.dataset.screen === "welcome") {
          deleteCachedWelcome(invite, "welcome");
          deleteCachedWelcome(invite, "announcement");
          welcomePlayer.start(true);
        }
      });
    }
  });
}
