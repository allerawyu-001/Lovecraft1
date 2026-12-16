// LOVECRAFT Dual-Voice Studio
// Provides two completely independent voice selectors and authentic previews:
//   1. Welcome Message Voice  -> previews via Welcome TTS service (voice-sample)
//   2. Live AI Conversation Voice -> previews via genuine Gemini Live session (live-preview-token + ai.live.connect)
import { GoogleGenAI, Modality } from "@google/genai";
import { askConfirm } from "./confirm.js";

function base64ToObjectUrl(base64, mimeType = "audio/wav") {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export const VOICE_CATALOG = [
  {
    id: "Charon",
    name: "Charon",
    desc: "Informative, composed and clear.",
    character: "Intelligent assistant who explains things carefully.",
    tone: "Calm & Composed"
  },
  {
    id: "Sadaltager",
    name: "Sadaltager",
    desc: "Knowledgeable and confident.",
    character: "Thoughtful assistant with an authoritative delivery.",
    tone: "Authoritative & Confident"
  },
  {
    id: "Rasalgethi",
    name: "Rasalgethi",
    desc: "Informative and structured.",
    character: "Clear teacher who explains complicated ideas step by step.",
    tone: "Structured & Educational"
  },
  {
    id: "Kore",
    name: "Kore",
    desc: "Firm and confident.",
    character: "Expressive assistant with strong, clear delivery.",
    tone: "Firm & Expressive"
  },
  {
    id: "Zephyr",
    name: "Zephyr",
    desc: "Bright, friendly and engaging.",
    character: "Warm conversational companion.",
    tone: "Warm & Engaging"
  }
];

export const LEGACY_VOICE_CATALOG = [
  { id: "Puck", name: "Puck", desc: "Natural, friendly and light-hearted.", character: "Bright and conversational partner.", tone: "Playful & Casual" },
  { id: "Fenrir", name: "Fenrir", desc: "Elegant, mature and deep.", character: "Poised, sophisticated companion.", tone: "Mature & Poised" },
  { id: "Aoede", name: "Aoede", desc: "Melodic, sweet and gentle.", character: "Lighter, cheerful presence.", tone: "Melodic & Tender" }
];

export function createVoiceStudio(root, api, initialConfig, onSaveVoice, options = {}) {
  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const btn = (text, onclick, className = "", extraProps = {}) =>
    el("button", { type: "button", textContent: text, onclick, className, ...extraProps });

  const state = {
    welcomeVoice: {
      provider: "google",
      voiceId: initialConfig?.welcomeVoice?.voiceId || "Kore",
      voiceName: initialConfig?.welcomeVoice?.voiceName || initialConfig?.welcomeVoice?.voiceId || "Kore"
    },
    liveConversationVoice: {
      provider: "google",
      voiceId: initialConfig?.liveConversationVoice?.voiceId || "Kore",
      voiceName: initialConfig?.liveConversationVoice?.voiceName || initialConfig?.liveConversationVoice?.voiceId || "Kore"
    }
  };

  // Playback / preview state shared cleanly so only ONE preview plays at a time
  let previewTarget = null; // { section: "welcome" | "live", voiceId: string } | null
  let previewPhase = "idle"; // "idle" | "loading" | "playing"
  let savingTarget = null; // { section: "welcome" | "live", voiceId: string } | null
  let playAttemptToken = 0;
  let destroyed = false;

  // Welcome TTS playback resources
  let welcomeAudioEl = null;
  const welcomeAudioCache = new Map(); // voiceId -> ObjectURL
  const welcomeInFlight = new Map(); // voiceId -> Promise<string>

  // Gemini Live preview session resources
  let liveSession = null;
  let liveAudioCtx = null;
  let liveNextPlayTime = 0;
  const liveActiveSources = new Set();
  let liveTimeout = 0;

  // Per-section feedback
  const sectionStatus = {
    welcome: "Select any voice below to preview or confirm for the spoken welcome message.",
    live: "Select any voice below to audition via Gemini Live or confirm for the real-time conversation."
  };
  const cardErrors = {
    welcome: new Map(),
    live: new Map()
  };

  const expandedExtras = {
    welcome: LEGACY_VOICE_CATALOG.some((v) => v.id === state.welcomeVoice.voiceId),
    live: LEGACY_VOICE_CATALOG.some((v) => v.id === state.liveConversationVoice.voiceId)
  };

  function releaseAudioEl(audio) {
    if (!audio) return;
    try {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load?.();
    } catch {}
  }

  function stopLiveSession() {
    clearTimeout(liveTimeout);
    liveTimeout = 0;
    for (const src of liveActiveSources) {
      try { src.stop(); } catch {}
    }
    liveActiveSources.clear();
    if (liveSession) {
      const old = liveSession;
      liveSession = null;
      try { old.close(); } catch {}
    }
    if (liveAudioCtx) {
      const oldCtx = liveAudioCtx;
      liveAudioCtx = null;
      oldCtx.close().catch(() => {});
    }
    liveNextPlayTime = 0;
  }

  function stopAllPreviews() {
    playAttemptToken++;
    if (welcomeAudioEl) {
      releaseAudioEl(welcomeAudioEl);
      welcomeAudioEl = null;
    }
    stopLiveSession();
    previewTarget = null;
    previewPhase = "idle";
  }

  const onPageLeave = () => stopAllPreviews();
  window.addEventListener("pagehide", onPageLeave);
  window.addEventListener("beforeunload", onPageLeave);

  function fetchWelcomePreviewUrl(voiceId) {
    if (welcomeAudioCache.has(voiceId)) {
      return Promise.resolve(welcomeAudioCache.get(voiceId));
    }
    if (welcomeInFlight.has(voiceId)) {
      return welcomeInFlight.get(voiceId);
    }
    const req = api("voice-sample", { voiceName: voiceId })
      .then((res) => {
        if (!res?.audio) throw new Error("Welcome TTS returned no audio.");
        const url = base64ToObjectUrl(res.audio, res.mimeType || "audio/wav");
        if (destroyed) {
          URL.revokeObjectURL(url);
          throw new Error("Voice Studio closed.");
        }
        welcomeAudioCache.set(voiceId, url);
        return url;
      })
      .finally(() => {
        welcomeInFlight.delete(voiceId);
      });
    welcomeInFlight.set(voiceId, req);
    return req;
  }

  async function playWelcomePreview(voice) {
    if (previewTarget?.section === "welcome" && previewTarget.voiceId === voice.id && previewPhase === "playing") {
      stopAllPreviews();
      sectionStatus.welcome = `Stopped ${voice.name} welcome preview.`;
      render();
      return;
    }
    if (previewTarget?.section === "welcome" && previewTarget.voiceId === voice.id && previewPhase === "loading") {
      return;
    }

    stopAllPreviews();
    const attemptId = ++playAttemptToken;
    cardErrors.welcome.delete(voice.id);
    previewTarget = { section: "welcome", voiceId: voice.id };
    previewPhase = "loading";
    sectionStatus.welcome = `Generating welcome message audio in ${voice.name}…`;
    render();

    try {
      const url = await fetchWelcomePreviewUrl(voice.id);
      if (destroyed || attemptId !== playAttemptToken) return;

      const audio = new Audio(url);
      audio.preload = "auto";
      welcomeAudioEl = audio;
      previewPhase = "playing";
      sectionStatus.welcome = `Playing Welcome Message Voice preview (${voice.name})…`;
      render();

      audio.onended = () => {
        if (destroyed || attemptId !== playAttemptToken) return;
        releaseAudioEl(audio);
        welcomeAudioEl = null;
        previewTarget = null;
        previewPhase = "idle";
        sectionStatus.welcome = `Finished ${voice.name} welcome preview.`;
        render();
      };

      audio.onerror = () => {
        if (destroyed || attemptId !== playAttemptToken) return;
        cardErrors.welcome.set(voice.id, "Audio playback failed in this browser.");
        stopAllPreviews();
        sectionStatus.welcome = `Could not play ${voice.name} welcome preview.`;
        render();
      };

      await audio.play();
    } catch (err) {
      if (destroyed || attemptId !== playAttemptToken) return;
      cardErrors.welcome.set(voice.id, err.message || "Welcome TTS preview failed.");
      stopAllPreviews();
      sectionStatus.welcome = `Welcome preview error for ${voice.name}.`;
      render();
    }
  }

  function schedulePcmChunk(ctx, base64, sampleRate, onAllEnded) {
    const bytes = base64ToBytes(base64);
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
    if (!pcm.length) return;
    const buffer = ctx.createBuffer(1, pcm.length, sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i] / 32768;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    const when = Math.max(ctx.currentTime + 0.02, liveNextPlayTime);
    src.start(when);
    liveNextPlayTime = when + buffer.duration;
    liveActiveSources.add(src);
    src.onended = () => {
      liveActiveSources.delete(src);
      onAllEnded();
    };
  }

  async function playLivePreview(voice) {
    if (previewTarget?.section === "live" && previewTarget.voiceId === voice.id && previewPhase === "playing") {
      stopAllPreviews();
      sectionStatus.live = `Stopped ${voice.name} Gemini Live preview.`;
      render();
      return;
    }
    if (previewTarget?.section === "live" && previewTarget.voiceId === voice.id && previewPhase === "loading") {
      return;
    }

    stopAllPreviews();
    const attemptId = ++playAttemptToken;
    cardErrors.live.delete(voice.id);
    previewTarget = { section: "live", voiceId: voice.id };
    previewPhase = "loading";
    sectionStatus.live = `Opening Gemini Live preview session for ${voice.name}…`;
    render();

    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      await ctx.resume();
      if (destroyed || attemptId !== playAttemptToken) {
        ctx.close().catch(() => {});
        return;
      }
      liveAudioCtx = ctx;
      liveNextPlayTime = ctx.currentTime;

      const tokenPayload = await api("live-preview-token", { voiceName: voice.id });
      if (destroyed || attemptId !== playAttemptToken) return;

      const ai = new GoogleGenAI({
        apiKey: tokenPayload.token,
        httpOptions: { apiVersion: "v1alpha" }
      });

      let turnCompleted = false;
      let receivedAudio = false;
      let cueSent = false;

      const finishIfDone = () => {
        if (destroyed || attemptId !== playAttemptToken) return;
        if (turnCompleted && liveActiveSources.size === 0) {
          stopAllPreviews();
          sectionStatus.live = `Finished ${voice.name} Gemini Live preview.`;
          render();
        }
      };

      liveTimeout = setTimeout(() => {
        if (destroyed || attemptId !== playAttemptToken) return;
        if (!receivedAudio) {
          cardErrors.live.set(voice.id, "Gemini Live preview timed out before receiving audio.");
        }
        stopAllPreviews();
        sectionStatus.live = receivedAudio
          ? `Finished ${voice.name} Gemini Live preview.`
          : `Gemini Live preview timed out for ${voice.name}.`;
        render();
      }, 25000);

      const opened = await ai.live.connect({
        model: tokenPayload.model || "gemini-3.8-live",
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voice.id }
            }
          }
        },
        callbacks: {
          onopen: () => {},
          onmessage: (message) => {
            if (destroyed || attemptId !== playAttemptToken) return;
            if (message.setupComplete && !cueSent && liveSession) {
              cueSent = true;
              try {
                liveSession.sendRealtimeInput({
                  text: `Please speak this aloud word-for-word, warmly and naturally: "${tokenPayload.text}"`
                });
              } catch {}
            }
            const content = message.serverContent;
            for (const part of content?.modelTurn?.parts || []) {
              const audio = part.inlineData;
              if (audio?.data && audio.mimeType?.startsWith("audio/pcm")) {
                const rateMatch = audio.mimeType.match(/rate=(\d+)/);
                const rate = rateMatch ? Number(rateMatch[1]) : 24000;
                if (!receivedAudio) {
                  receivedAudio = true;
                  previewPhase = "playing";
                  sectionStatus.live = `Playing Gemini Live preview (${voice.name})…`;
                  render();
                }
                schedulePcmChunk(liveAudioCtx, audio.data, rate, finishIfDone);
              }
            }
            if (content?.turnComplete) {
              turnCompleted = true;
              finishIfDone();
            }
          },
          onerror: (event) => {
            if (destroyed || attemptId !== playAttemptToken) return;
            cardErrors.live.set(voice.id, event?.message || "Gemini Live preview error.");
            stopAllPreviews();
            sectionStatus.live = `Gemini Live preview failed for ${voice.name}.`;
            render();
          },
          onclose: () => {
            if (destroyed || attemptId !== playAttemptToken) return;
            if (!receivedAudio) {
              cardErrors.live.set(voice.id, "Gemini Live session closed before audio arrived.");
              stopAllPreviews();
              render();
            } else {
              turnCompleted = true;
              finishIfDone();
            }
          }
        }
      });

      if (destroyed || attemptId !== playAttemptToken) {
        try { opened.close(); } catch {}
        return;
      }
      liveSession = opened;

      // Fallback cue trigger if setupComplete already completed internally
      setTimeout(() => {
        if (destroyed || attemptId !== playAttemptToken || cueSent || !liveSession) return;
        cueSent = true;
        try {
          liveSession.sendRealtimeInput({
            text: `Please speak this aloud word-for-word, warmly and naturally: "${tokenPayload.text}"`
          });
        } catch {}
      }, 1200);
    } catch (err) {
      if (destroyed || attemptId !== playAttemptToken) return;
      cardErrors.live.set(voice.id, err.message || "Could not start Gemini Live preview.");
      stopAllPreviews();
      sectionStatus.live = `Gemini Live preview error for ${voice.name}.`;
      render();
    }
  }

  async function handleConfirm(section, voice) {
    const currentSel = section === "welcome" ? state.welcomeVoice : state.liveConversationVoice;
    if (currentSel.voiceId === voice.id || savingTarget) return;

    const sectionTitle = section === "welcome" ? "Welcome Message Voice" : "Live AI Conversation Voice";
    const confirmed = await askConfirm(
      `Set "${voice.name}" as your ${sectionTitle}? Changing this will not alter your other voice setting.`,
      "Confirm Selection"
    );
    if (!confirmed || destroyed) return;

    savingTarget = { section, voiceId: voice.id };
    sectionStatus[section] = `Saving ${voice.name} for ${sectionTitle}…`;
    render();

    const nextVoiceObj = {
      provider: "google",
      voiceId: voice.id,
      voiceName: voice.name
    };

    try {
      const result = await onSaveVoice(section, nextVoiceObj);
      if (destroyed) return;
      if (section === "welcome") state.welcomeVoice = nextVoiceObj;
      else state.liveConversationVoice = nextVoiceObj;
      savingTarget = null;
      sectionStatus[section] = result?.message || `Confirmed "${voice.name}" for ${sectionTitle}.`;
      render();
    } catch (err) {
      if (destroyed) return;
      savingTarget = null;
      sectionStatus[section] = `Could not save ${voice.name}: ${err.message || "Please try again."}`;
      render();
    }
  }

  function renderVoiceCard(section, v) {
    const activeSelection = section === "welcome" ? state.welcomeVoice : state.liveConversationVoice;
    const isSelected = activeSelection.voiceId === v.id;
    const isThisTarget = previewTarget?.section === section && previewTarget.voiceId === v.id;
    const isPlaying = isThisTarget && previewPhase === "playing";
    const isLoading = isThisTarget && previewPhase === "loading";
    const isSaving = savingTarget?.section === section && savingTarget.voiceId === v.id;
    const err = cardErrors[section].get(v.id);

    const header = el("div", { style: "display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;" },
      el("div", { style: "display: flex; align-items: center; gap: 8px; flex-wrap: wrap;" },
        el("strong", { textContent: v.name, style: "font-size: 1.1rem; color: var(--plum);" }),
        el("span", {
          textContent: v.tone,
          style: "font-size: 0.72rem; background: rgba(112, 38, 77, 0.12); color: var(--onion); padding: 2px 8px; border-radius: 12px; font-weight: 600;"
        })
      ),
      isSelected ? el("span", {
        className: "selected-badge",
        textContent: "Selected",
        style: "font-size: 0.75rem; background: linear-gradient(135deg, #e5c67e, var(--gold)); color: var(--plum); padding: 3px 10px; border-radius: 14px; font-weight: 700;"
      }) : null
    );

    const desc = el("p", { style: "margin: 4px 0 2px; font-size: 0.9rem; color: #333; line-height: 1.45;" },
      el("span", { style: "font-weight: 600;", textContent: v.desc + " " }),
      el("span", { style: "color: #555; font-style: italic;", textContent: v.character })
    );

    let feedback = null;
    if (isLoading) {
      feedback = el("div", { className: "voice-feedback loading", style: "display: flex; align-items: center; gap: 8px; font-size: 0.84rem; color: var(--onion); font-weight: 600; padding: 4px 0;" },
        el("span", { style: "display: inline-block; width: 13px; height: 13px; border: 2px solid var(--gold); border-top-color: transparent; border-radius: 50%; animation: spin 0.8s linear infinite;" }),
        section === "live" ? "Connecting to Gemini Live…" : "Generating welcome TTS sample…"
      );
    } else if (isPlaying) {
      feedback = el("div", { className: "voice-feedback playing", style: "display: flex; align-items: center; gap: 8px; font-size: 0.84rem; color: var(--plum); font-weight: 600; padding: 4px 0;" },
        el("span", { style: "display: inline-flex; align-items: center; gap: 2px; height: 14px;" },
          el("i", { style: "width: 3px; height: 12px; background: var(--gold); border-radius: 1px; animation: wave 0.8s ease-in-out infinite alternate;" }),
          el("i", { style: "width: 3px; height: 14px; background: var(--gold); border-radius: 1px; animation: wave 0.8s 0.2s ease-in-out infinite alternate;" }),
          el("i", { style: "width: 3px; height: 8px; background: var(--gold); border-radius: 1px; animation: wave 0.8s 0.4s ease-in-out infinite alternate;" })
        ),
        section === "live" ? "Speaking via Gemini Live…" : "Playing welcome sample…"
      );
    } else if (err) {
      feedback = el("div", { className: "voice-feedback error", role: "alert", style: "font-size: 0.82rem; color: #9c1f19; background: #fff1f0; border: 1px solid rgba(156,31,25,0.2); padding: 6px 10px; border-radius: 8px; margin: 4px 0;" },
        `Error: ${err}`
      );
    }

    const playHandler = () => (section === "welcome" ? playWelcomePreview(v) : playLivePreview(v));

    const actions = el("div", { className: "row", style: "gap: 8px; margin-top: 6px;" },
      btn(
        isPlaying ? "Stop" : isLoading ? "Loading…" : "Play Preview",
        playHandler,
        isPlaying ? "gold" : "",
        { disabled: isLoading }
      ),
      btn(
        isSaving ? "Saving…" : isSelected ? "Confirmed" : "Confirm Selection",
        () => handleConfirm(section, v),
        isSelected ? "" : "gold",
        { disabled: isSelected || Boolean(savingTarget), style: isSelected ? "opacity: 0.78;" : "" }
      )
    );

    return el("div", {
      className: `voice-card ${isSelected ? "selected" : ""}`,
      "data-section": section,
      "data-voice-id": v.id
    }, header, desc, feedback || "", actions);
  }

  function renderOverviewBox(section, titleText, voiceObj, targetSectionId) {
    const isPlaying = previewTarget?.section === section && previewTarget.voiceId === voiceObj.voiceId && previewPhase === "playing";
    const isLoading = previewTarget?.section === section && previewTarget.voiceId === voiceObj.voiceId && previewPhase === "loading";
    const voiceEntry = [...VOICE_CATALOG, ...LEGACY_VOICE_CATALOG].find((v) => v.id === voiceObj.voiceId)
      || { id: voiceObj.voiceId, name: voiceObj.voiceName || voiceObj.voiceId };

    return el("div", {
      className: "voice-summary-box",
      style: "background: linear-gradient(135deg, var(--plum) 0%, var(--onion) 100%); color: var(--cream); border-radius: 14px; padding: 14px 16px; border: 1px solid rgba(214, 180, 106, 0.45); display: flex; flex-direction: column; gap: 8px;"
    },
      el("span", {
        textContent: titleText,
        style: "font-size: 0.72rem; letter-spacing: 0.14em; font-weight: 700; color: var(--gold); text-transform: uppercase;"
      }),
      el("strong", {
        textContent: voiceObj.voiceName || voiceObj.voiceId,
        style: "font-family: var(--serif, 'Playfair Display', Georgia, serif); font-size: 1.25rem; color: var(--white);"
      }),
      el("div", { className: "row", style: "margin: 2px 0 0; gap: 8px;" },
        btn(
          isPlaying ? "Stop" : isLoading ? "Loading…" : "Preview",
          () => (section === "welcome" ? playWelcomePreview(voiceEntry) : playLivePreview(voiceEntry)),
          "gold",
          { disabled: isLoading, style: "min-height: 40px; padding: 6px 14px; font-size: 0.9rem;" }
        ),
        btn(
          "Change Voice",
          () => document.getElementById(targetSectionId)?.scrollIntoView({ behavior: "smooth", block: "start" }),
          "",
          { style: "min-height: 40px; padding: 6px 14px; font-size: 0.9rem; color: var(--cream); border-color: rgba(243,233,230,0.6);" }
        )
      )
    );
  }

  function renderSection(section, id, titleText, descText) {
    const activeObj = section === "welcome" ? state.welcomeVoice : state.liveConversationVoice;
    const grid = el("div", { className: "voice-grid" });
    for (const v of VOICE_CATALOG) {
      grid.append(renderVoiceCard(section, v));
    }

    const extraToggle = btn(
      expandedExtras[section] ? "▲ Hide Other Voice Options" : "▼ More Voice Options (Puck, Fenrir, Aoede)",
      () => {
        expandedExtras[section] = !expandedExtras[section];
        render();
      },
      "",
      { style: "width: 100%; margin-top: 8px; font-size: 0.86rem; border-style: dashed;" }
    );

    const extraGrid = el("div", {
      className: "voice-grid",
      style: `display: ${expandedExtras[section] ? "grid" : "none"}; margin-top: 8px;`
    });
    for (const v of LEGACY_VOICE_CATALOG) {
      extraGrid.append(renderVoiceCard(section, v));
    }

    return el("section", {
      id,
      className: "voice-section",
      style: "background: rgba(255,255,255,0.55); border: 1px solid rgba(112,38,77,0.18); border-radius: 16px; padding: 16px; margin: 16px 0;"
    },
      el("div", { style: "display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 6px;" },
        el("h2", { textContent: titleText, style: "margin: 0; color: var(--plum); font-size: 1.3rem;" }),
        el("span", {
          textContent: `Current: ${activeObj.voiceName}`,
          style: "font-size: 0.84rem; font-weight: 700; color: var(--onion); background: rgba(214,180,106,0.28); padding: 3px 10px; border-radius: 12px;"
        })
      ),
      el("p", { textContent: descText, style: "margin: 6px 0 10px; font-size: 0.92rem; color: #444;" }),
      el("p", {
        role: "status",
        textContent: sectionStatus[section],
        style: "margin: 8px 0 12px; padding: 9px 12px; border-radius: 10px; background: rgba(112, 38, 77, 0.07); border-left: 3px solid var(--gold); font-size: 0.88rem; font-weight: 600; color: var(--plum);"
      }),
      grid,
      extraToggle,
      extraGrid
    );
  }

  function render() {
    const contextNote = options.hasSavedExperience === false
      ? el("div", {
        style: "background: rgba(112, 38, 77, 0.08); border: 1px solid rgba(112, 38, 77, 0.25); padding: 10px 14px; border-radius: 10px; margin: 10px 0; font-size: 0.88rem; color: var(--plum);"
      }, "Save an experience under Create first so both voice selections persist in Firestore. You can still audition all voices anytime.")
      : null;

    const overviewGrid = el("div", {
      style: "display: grid; gap: 12px; margin: 12px 0;"
    },
      renderOverviewBox("welcome", "WELCOME MESSAGE VOICE", state.welcomeVoice, "section-welcome-voice"),
      renderOverviewBox("live", "LIVE CONVERSATION VOICE", state.liveConversationVoice, "section-live-voice")
    );

    const welcomeSection = renderSection(
      "welcome",
      "section-welcome-voice",
      "Welcome Message Voice",
      "Choose the voice that welcomes your recipient when they open their private LOVECRAFT experience."
    );

    const liveSection = renderSection(
      "live",
      "section-live-voice",
      "Live AI Conversation Voice",
      "Choose the voice your recipient will hear throughout their real-time conversation with LOVECRAFT."
    );

    const finalNote = el("p", {
      style: "font-size: 0.85rem; color: #555; margin: 12px 0 0; text-align: center;"
    }, "Your own final recorded voice message in My Message always remains completely separate and is never replaced by AI voices.");

    root.replaceChildren(
      el("h1", { textContent: "AI Voice Studio", style: "margin-bottom: 4px;" }),
      el("p", {
        style: "margin: 0 0 10px; color: #444; font-size: 0.94rem;",
        textContent: "Configure the spoken Welcome Message Voice and the Live AI Conversation Voice independently."
      }),
      contextNote || "",
      overviewGrid,
      welcomeSection,
      liveSection,
      finalNote
    );
  }

  render();

  return {
    destroy() {
      destroyed = true;
      stopAllPreviews();
      window.removeEventListener("pagehide", onPageLeave);
      window.removeEventListener("beforeunload", onPageLeave);
      for (const url of welcomeAudioCache.values()) {
        try { URL.revokeObjectURL(url); } catch {}
      }
      welcomeAudioCache.clear();
      welcomeInFlight.clear();
      root.textContent = "";
    }
  };
}
