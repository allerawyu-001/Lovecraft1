// Realistic Web Audio incoming telephone ring generator
export function createRingtone() {
  let ctx = null;
  let timer = null;
  let playing = false;

  function ringPulse() {
    if (!playing) return;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      const now = ctx.currentTime;
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const gain = ctx.createGain();

      osc1.frequency.setValueAtTime(440, now);
      osc2.frequency.setValueAtTime(480, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.2, now + 0.05);
      gain.gain.setValueAtTime(0.2, now + 1.8);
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
    start() {
      if (playing) return;
      playing = true;
      ringPulse();
      timer = setInterval(ringPulse, 4000);
    },
    stop() {
      playing = false;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (ctx) {
        try { ctx.close(); } catch {}
        ctx = null;
      }
    }
  };
}
