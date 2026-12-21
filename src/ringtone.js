// Stage 2: Incoming call ringtone player.
// Plays creator's uploaded ringtone URL on loop when available.
// Falls back to a gentle Web Audio ring only if no custom ringtone was uploaded.
// Stops immediately on Answer or Decline.
export function createRingtone({ onBlocked = () => {} } = {}) {
  let ctx = null;
  let timer = null;
  let audioEl = null;
  let playing = false;
  let currentUrl = "";
  let mode = "stopped"; // "custom" | "default" | "stopped"

  function stopSynth() {
    if (timer) { clearInterval(timer); timer = null; }
    if (ctx) {
      try { ctx.close?.(); } catch {}
      ctx = null;
    }
  }

  function stopAudioEl() {
    if (audioEl) {
      try {
        audioEl.onerror = null;
        audioEl.pause();
        audioEl.currentTime = 0;
        audioEl.removeAttribute("src");
        audioEl.load?.();
      } catch {}
    }
  }

  function ensureContext() {
    const AudioCtx = (typeof window !== "undefined" && (window.AudioContext || window.webkitAudioContext)) || null;
    if (!AudioCtx) return null;
    if (!ctx || ctx.state === "closed") {
      ctx = new AudioCtx();
    }
    return ctx;
  }

  function startSynthFallback() {
    if (!playing) return;
    stopAudioEl();
    stopSynth();
    mode = "default";
    ringPulse();
    timer = setInterval(ringPulse, 4000);
  }

  function ringPulse() {
    if (!playing || mode !== "default") return;
    try {
      const audioCtx = ensureContext();
      if (!audioCtx) return;
      if (audioCtx.state === "suspended") {
        const res = audioCtx.resume?.();
        if (res && typeof res.catch === "function") {
          res.catch(() => { if (playing && mode === "default") onBlocked(); });
        }
        if (audioCtx.state === "suspended") {
          onBlocked();
          return;
        }
      }
      const now = audioCtx.currentTime;
      const osc1 = audioCtx.createOscillator();
      const osc2 = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc1.frequency.setValueAtTime(440, now);
      osc2.frequency.setValueAtTime(480, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.18, now + 0.05);
      gain.gain.setValueAtTime(0.18, now + 1.8);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 2.0);
      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(audioCtx.destination);
      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 2.0);
      osc2.stop(now + 2.0);
    } catch {}
  }

  function attemptCustomPlay() {
    if (!playing || !audioEl || !currentUrl) return;
    try {
      const p = audioEl.play();
      if (p && typeof p.catch === "function") {
        p.catch((err) => {
          if (!playing || mode !== "custom") return;
          if (err?.name === "NotAllowedError") {
            onBlocked();
          } else {
            // Unsupported format or load failure: fall back gracefully so the call screen never breaks.
            startSynthFallback();
          }
        });
      }
    } catch (err) {
      if (!playing || mode !== "custom") return;
      if (err?.name === "NotAllowedError") onBlocked();
      else startSynthFallback();
    }
  }

  return {
    start(url = "") {
      const nextUrl = String(url || "").trim();
      if (playing && currentUrl === nextUrl && mode === (nextUrl ? "custom" : "default")) return;
      this.stop();
      playing = true;
      currentUrl = nextUrl;

      if (currentUrl && typeof Audio === "function") {
        mode = "custom";
        audioEl ||= new Audio();
        audioEl.onerror = null;
        audioEl.loop = true;
        audioEl.preload = "auto";
        audioEl.playsInline = true;
        audioEl.volume = 0.85;
        audioEl.src = currentUrl;
        audioEl.onerror = () => {
          if (!playing || mode !== "custom") return;
          startSynthFallback();
        };
        attemptCustomPlay();
        return;
      }

      startSynthFallback();
    },
    unblock() {
      if (!playing) return;
      if (audioEl && currentUrl && mode === "custom") {
        attemptCustomPlay();
      } else {
        try {
          const audioCtx = ensureContext();
          if (audioCtx && audioCtx.state === "suspended") {
            audioCtx.resume?.().then(() => {
              if (playing && mode === "default") startSynthFallback();
            }).catch(() => {
              if (playing) onBlocked();
            });
            return;
          }
        } catch {}
        startSynthFallback();
      }
    },
    stop() {
      playing = false;
      currentUrl = "";
      mode = "stopped";
      stopAudioEl();
      stopSynth();
    },
    isPlaying: () => playing,
    getMode: () => mode
  };
}
