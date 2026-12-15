// Drives the orb and mic meter from real audio levels only. Runs only while a session is live.
export function createOrb(orb, meter) {
  let analyser = null, samples = null, mic = 0, frame = 0, last = 0;
  const rms = (data) => {
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    return Math.min(1, Math.sqrt(sum / data.length) * 5);
  };
  return {
    // Side tap for AI audio; the existing playback route to the speakers is unchanged.
    attach(context) {
      if (!context.createAnalyser) return null;
      analyser = context.createAnalyser();
      analyser.fftSize = 512;
      samples = new Float32Array(analyser.fftSize);
      return analyser;
    },
    micInput(data) { mic = Math.max(mic, rms(data)); },
    start(onFrame) {
      meter.classList.add("on");
      meter.setAttribute("aria-label", "Microphone on");
      const tick = (now) => {
        frame = requestAnimationFrame(tick);
        if (now - last < 33) return; // about 30 updates a second is enough
        last = now;
        let out = 0;
        if (analyser) { analyser.getFloatTimeDomainData(samples); out = rms(samples); }
        mic *= 0.85;
        orb.style.setProperty("--level", Math.max(out, mic).toFixed(3));
        meter.style.setProperty("--mic", mic.toFixed(3));
        onFrame(mic, out, now);
      };
      frame = requestAnimationFrame(tick);
    },
    stop() {
      cancelAnimationFrame(frame);
      analyser = null; mic = 0;
      orb.style.setProperty("--level", "0");
      meter.style.setProperty("--mic", "0");
      meter.classList.remove("on");
      meter.setAttribute("aria-label", "Microphone off");
    }
  };
}
