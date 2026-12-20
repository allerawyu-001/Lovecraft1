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

  function stopSynth() {
    if (timer) { clearInterval(timer); timer = null; }
    if (ctx) {
      try { ctx.close(); } catch {}
      ctx = null;
    }
  }

  function stopAudioEl() {
    if (audioEl) {
      try {
        audioEl.pause();
        audioEl.currentTime = 0;
        audioEl.removeAttribute("src");
        audioEl.load?.();
      } catch {}
    }
  }

  function ringPulse() {
    if (!playing) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      ctx = new AudioCtx();
      if (ctx.state === "suspended") ctx.resume?.().catch?.(() => {});
      const now = ctx.currentTime;
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const gain = ctx.createGain();
      osc1.frequency.setValueAtTime(440, now);
      osc2.frequency.setValueAtTime(480, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.18, now + 0.05);
      gain.gain.setValueAtTime(0.18, now + 1.8);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 2.0);
      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(ctx.destination);
      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 2.0);
      osc2.stop(now + 2.0);
    } catch {}
  }

  return {
    start(url = "") {
      if (playing && currentUrl === url) return;
      this.stop();
      playing = true;
      currentUrl = String(url || "");

      if (currentUrl && typeof Audio === "function") {
        audioEl ||= new Audio();
        audioEl.loop = true;
        audioEl.preload = "auto";
        audioEl.playsInline = true;
        audioEl.volume = 0.85;
        audioEl.src = currentUrl;
        audioEl.onerror = () => {
          if (!playing) return;
          stopAudioEl();
          ringPulse();
          timer = setInterval(ringPulse, 4000);
        };
        const p = audioEl.play();
        if (p && typeof p.catch === "function") {
          p.catch((err) => {
            if (!playing) return;
            if (err?.name === "NotAllowedError") onBlocked();
          });
        }
        return;
      }

      ringPulse();
      timer = setInterval(ringPulse, 4000);
    },
    unblock() {
      if (!playing) return;
      if (audioEl && currentUrl) {
        audioEl.play().catch(() => {});
      } else {
        stopSynth();
        ringPulse();
        timer = setInterval(ringPulse, 4000);
      }
    },
    stop() {
      playing = false;
      currentUrl = "";
      stopAudioEl();
      stopSynth();
    }
  };
}
