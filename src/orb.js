// LOVECRAFT AI Voice Orb Engine
// Delivers real-time audio-reactive rendering across voice states:
// Listening (mic-reactive ripples), Responding (subtle celestial orbital glow — no "Thinking" label),
// Speaking (AI-audio-reactive gold acoustic waves), Ready/Idle (gentle organic breathing),
// and Error/Unavailable (warm, graceful recovery pulse).

export function createOrb(orb, meter) {
  let analyser = null;
  let samples = null;
  let mic = 0;
  let smoothMic = 0;
  let smoothOut = 0;
  let frame = 0;
  let last = 0;
  let running = false;
  let idleFrame = 0;

  // Real-time audio RMS analyzer with calibrated sensitivity
  const rms = (data) => {
    let sum = 0;
    const len = data.length;
    for (let i = 0; i < len; i++) sum += data[i] * data[i];
    return Math.min(1, Math.sqrt(sum / len) * 5.5);
  };

  // Canvas element for high-performance fluid ripples and orbital particles
  let canvas = orb.querySelector(".orb-canvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.className = "orb-canvas";
    canvas.setAttribute("aria-hidden", "true");
    orb.prepend(canvas);
  }
  const ctx = canvas.getContext("2d");

  // Dynamic particle pool for the Thinking & Speaking states
  const RIPPLE_POOL_SIZE = 12;
  const ripples = [];
  for (let i = 0; i < RIPPLE_POOL_SIZE; i++) {
    ripples.push({ active: false, radius: 0, maxRadius: 0, alpha: 0, speed: 0, mode: "mic" });
  }

  // Subtle orbital nodes for the quiet responding state
  const THINK_NODES = 8;
  const thinkParticles = [];
  for (let i = 0; i < THINK_NODES; i++) {
    thinkParticles.push({
      angle: (i / THINK_NODES) * Math.PI * 2,
      orbit: i % 2 === 0 ? 1 : 2,
      speed: (i % 2 === 0 ? 0.022 : -0.018),
      size: 2.2 + (i % 3) * 0.8,
      pulseOffset: i * 0.8
    });
  }

  let lastRippleTime = 0;

  function spawnRipple(mode, intensity) {
    const r = ripples.find((item) => !item.active);
    if (!r) return;
    r.active = true;
    r.radius = 0.88; // Relative to core radius
    r.maxRadius = 1.45 + intensity * 0.35;
    r.alpha = 0.55 + intensity * 0.35;
    r.speed = 0.008 + intensity * 0.012;
    r.mode = mode; // "mic" | "ai"
  }

  // Canvas sizing with high-DPI scaling
  let cachedW = 0;
  let cachedH = 0;
  let dpr = 1;
  function updateCanvasSize() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (cachedW !== targetW || cachedH !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      cachedW = targetW;
      cachedH = targetH;
    }
  }

  // Visual render pass executed per frame
  function render(now) {
    if (!ctx) return;
    updateCanvasSize();
    const w = canvas.width;
    const h = canvas.height;
    if (!w || !h) return;

    ctx.clearRect(0, 0, w, h);

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const state = document.body.dataset.state || "ready";
    const cx = w / 2;
    const cy = h / 2;
    const baseR = (Math.min(w, h) * 0.32);

    if (reducedMotion) {
      // Accessible minimal glow for reduced motion
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * (1 + smoothMic * 0.1), 0, Math.PI * 2);
      ctx.strokeStyle = state === "speaking" ? "rgba(214, 180, 106, 0.4)" : "rgba(163, 77, 112, 0.3)";
      ctx.lineWidth = 2 * dpr;
      ctx.stroke();
      return;
    }

    // 1. IDLE / READY Breathing Aura
    if (state === "ready" || state === "connecting" || state === "reconnecting") {
      const breath = Math.sin(now * 0.0018) * 0.04;
      const r = baseR * (1.02 + breath);
      const grad = ctx.createRadialGradient(cx, cy, baseR * 0.85, cx, cy, r * 1.25);
      grad.addColorStop(0, "rgba(214, 180, 106, 0.12)");
      grad.addColorStop(0.6, "rgba(163, 77, 112, 0.08)");
      grad.addColorStop(1, "rgba(75, 25, 56, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 1.25, 0, Math.PI * 2);
      ctx.fill();

      // Subtle resting ring
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(214, 180, 106, 0.22)";
      ctx.lineWidth = 1.2 * dpr;
      ctx.stroke();
    }

    // 2. LISTENING State: Real-time Audio-Reactive Wave Ripples
    if (state === "listening") {
      // Spawn new wave ring on microphone peak
      if (smoothMic > 0.04 && now - lastRippleTime > 140) {
        spawnRipple("mic", smoothMic);
        lastRippleTime = now;
      }

      // Outer audio-reactive perimeter ring
      const micPulse = smoothMic * 0.18;
      const r = baseR * (1.04 + micPulse);
      ctx.beginPath();
      for (let i = 0; i <= 64; i++) {
        const theta = (i / 64) * Math.PI * 2;
        const wave = Math.sin(theta * 8 + now * 0.006) * (smoothMic * baseR * 0.08);
        const rad = r + wave;
        const px = cx + Math.cos(theta) * rad;
        const py = cy + Math.sin(theta) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = `rgba(214, 180, 106, ${0.35 + smoothMic * 0.5})`;
      ctx.lineWidth = (1.5 + smoothMic * 2.5) * dpr;
      ctx.stroke();

      // Ambient listening halo
      const haloGrad = ctx.createRadialGradient(cx, cy, baseR * 0.9, cx, cy, baseR * (1.2 + smoothMic * 0.4));
      haloGrad.addColorStop(0, `rgba(163, 77, 112, ${0.2 + smoothMic * 0.3})`);
      haloGrad.addColorStop(0.7, `rgba(214, 180, 106, ${0.1 + smoothMic * 0.25})`);
      haloGrad.addColorStop(1, "rgba(75, 25, 56, 0)");
      ctx.fillStyle = haloGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * (1.2 + smoothMic * 0.4), 0, Math.PI * 2);
      ctx.fill();
    }

    // 3. RESPONDING State: Quiet Celestial Light Rings (no "Thinking..." label shown)
    if (state === "responding") {
      const thinkTime = now * 0.001;
      const ring1R = baseR * 1.08;
      const ring2R = baseR * 1.22;

      // Rotating celestial rings
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, ring1R, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(214, 180, 106, 0.32)";
      ctx.lineWidth = 1.2 * dpr;
      ctx.setLineDash([8 * dpr, 12 * dpr]);
      ctx.lineDashOffset = -thinkTime * 30 * dpr;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, ring2R, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(163, 77, 112, 0.4)";
      ctx.lineWidth = 1.5 * dpr;
      ctx.setLineDash([14 * dpr, 10 * dpr]);
      ctx.lineDashOffset = thinkTime * 24 * dpr;
      ctx.stroke();
      ctx.restore();

      // Orbiting shimmering nodes
      thinkParticles.forEach((p) => {
        p.angle += p.speed;
        const currentR = p.orbit === 1 ? ring1R : ring2R;
        const px = cx + Math.cos(p.angle) * currentR;
        const py = cy + Math.sin(p.angle) * currentR;
        const nodePulse = Math.sin(now * 0.006 + p.pulseOffset) * 0.5 + 0.5;

        // Particle halo
        const pGrad = ctx.createRadialGradient(px, py, 0, px, py, p.size * 4 * dpr);
        pGrad.addColorStop(0, `rgba(243, 233, 230, ${0.85 + nodePulse * 0.15})`);
        pGrad.addColorStop(0.4, `rgba(214, 180, 106, ${0.6 + nodePulse * 0.3})`);
        pGrad.addColorStop(1, "rgba(214, 180, 106, 0)");
        ctx.fillStyle = pGrad;
        ctx.beginPath();
        ctx.arc(px, py, p.size * 4 * dpr, 0, Math.PI * 2);
        ctx.fill();

        // Node center
        ctx.beginPath();
        ctx.arc(px, py, p.size * dpr, 0, Math.PI * 2);
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();
      });

      // Internal thoughtful core pulse
      const corePulse = Math.sin(now * 0.005) * 0.05;
      const coreGrad = ctx.createRadialGradient(cx, cy, baseR * 0.5, cx, cy, baseR * (1.1 + corePulse));
      coreGrad.addColorStop(0, "rgba(214, 180, 106, 0.22)");
      coreGrad.addColorStop(0.6, "rgba(112, 38, 77, 0.25)");
      coreGrad.addColorStop(1, "rgba(75, 25, 56, 0)");
      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * (1.1 + corePulse), 0, Math.PI * 2);
      ctx.fill();
    }

    // 4. SPEAKING State: Champagne-Gold Acoustic Wave Pulses
    if (state === "speaking") {
      if (smoothOut > 0.03 && now - lastRippleTime > 110) {
        spawnRipple("ai", smoothOut);
        lastRippleTime = now;
      }

      // Dynamic harmonic perimeter
      const outPulse = smoothOut * 0.25;
      const r = baseR * (1.06 + outPulse);
      ctx.beginPath();
      for (let i = 0; i <= 72; i++) {
        const theta = (i / 72) * Math.PI * 2;
        const wave = Math.sin(theta * 10 + now * 0.012) * (smoothOut * baseR * 0.12)
          + Math.cos(theta * 4 - now * 0.008) * (smoothOut * baseR * 0.06);
        const rad = r + wave;
        const px = cx + Math.cos(theta) * rad;
        const py = cy + Math.sin(theta) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = `rgba(214, 180, 106, ${0.5 + smoothOut * 0.5})`;
      ctx.lineWidth = (2 + smoothOut * 3.5) * dpr;
      ctx.stroke();

      // Radiant champagne gold vocal aura
      const auraR = baseR * (1.25 + smoothOut * 0.5);
      const goldGrad = ctx.createRadialGradient(cx, cy, baseR * 0.8, cx, cy, auraR);
      goldGrad.addColorStop(0, `rgba(214, 180, 106, ${0.35 + smoothOut * 0.45})`);
      goldGrad.addColorStop(0.5, `rgba(163, 77, 112, ${0.25 + smoothOut * 0.3})`);
      goldGrad.addColorStop(1, "rgba(75, 25, 56, 0)");
      ctx.fillStyle = goldGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
      ctx.fill();
    }

    // 5. ERROR State: Muted, Reassuring Warm Amber Glow
    if (state === "error") {
      const errPulse = Math.sin(now * 0.003) * 0.04;
      const errR = baseR * (1.02 + errPulse);
      const errGrad = ctx.createRadialGradient(cx, cy, baseR * 0.8, cx, cy, errR * 1.2);
      errGrad.addColorStop(0, "rgba(214, 140, 106, 0.2)");
      errGrad.addColorStop(0.7, "rgba(112, 38, 77, 0.15)");
      errGrad.addColorStop(1, "rgba(75, 25, 56, 0)");
      ctx.fillStyle = errGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, errR * 1.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(cx, cy, errR, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(214, 140, 106, 0.3)";
      ctx.lineWidth = 1.2 * dpr;
      ctx.stroke();
    }

    // Render active expanding sound wave ripples
    for (let i = 0; i < RIPPLE_POOL_SIZE; i++) {
      const rp = ripples[i];
      if (!rp.active) continue;
      rp.radius += rp.speed;
      rp.alpha -= 0.016;
      if (rp.radius >= rp.maxRadius || rp.alpha <= 0.02) {
        rp.active = false;
        continue;
      }
      const rippleR = baseR * rp.radius;
      ctx.beginPath();
      ctx.arc(cx, cy, rippleR, 0, Math.PI * 2);
      if (rp.mode === "ai") {
        ctx.strokeStyle = `rgba(214, 180, 106, ${rp.alpha.toFixed(3)})`;
        ctx.lineWidth = (2.2 * (1 - rp.radius / rp.maxRadius) + 0.8) * dpr;
      } else {
        ctx.strokeStyle = `rgba(163, 77, 112, ${rp.alpha.toFixed(3)})`;
        ctx.lineWidth = (1.8 * (1 - rp.radius / rp.maxRadius) + 0.6) * dpr;
      }
      ctx.stroke();
    }
  }

  // Self-sustaining idle loop when conversation is not active yet
  function startIdleLoop() {
    if (idleFrame || running) return;
    const idleTick = (now) => {
      render(now);
      idleFrame = requestAnimationFrame(idleTick);
    };
    idleFrame = requestAnimationFrame(idleTick);
  }

  function stopIdleLoop() {
    if (idleFrame) {
      cancelAnimationFrame(idleFrame);
      idleFrame = 0;
    }
  }

  // Start initial idle breathing so the orb is already stunning before tap
  startIdleLoop();

  return {
    // Side tap for AI audio analyzer
    attach(context) {
      if (!context.createAnalyser) return null;
      analyser = context.createAnalyser();
      analyser.fftSize = 512;
      samples = new Float32Array(analyser.fftSize);
      return analyser;
    },

    micInput(data) {
      const val = rms(data);
      mic = Math.max(mic, val);
    },

    start(onFrame) {
      running = true;
      stopIdleLoop();
      meter.classList.add("on");
      meter.setAttribute("aria-label", "Microphone on");

      const tick = (now) => {
        frame = requestAnimationFrame(tick);
        if (now - last < 28) return; // ~35 updates/sec for smooth animation
        last = now;

        let out = 0;
        if (analyser) {
          analyser.getFloatTimeDomainData(samples);
          out = rms(samples);
        }

        // Smooth decaying moving averages
        mic *= 0.86;
        smoothMic += (mic - smoothMic) * 0.28;
        smoothOut += (out - smoothOut) * 0.32;

        const maxLevel = Math.max(smoothOut, smoothMic);
        orb.style.setProperty("--level", maxLevel.toFixed(3));
        orb.style.setProperty("--mic", smoothMic.toFixed(3));
        orb.style.setProperty("--out", smoothOut.toFixed(3));
        orb.style.setProperty("--gold-glow", Math.min(1, smoothOut * 1.6).toFixed(3));
        meter.style.setProperty("--mic", smoothMic.toFixed(3));

        render(now);
        if (onFrame) onFrame(smoothMic, smoothOut, now);
      };

      frame = requestAnimationFrame(tick);
    },

    stop() {
      running = false;
      cancelAnimationFrame(frame);
      frame = 0;
      analyser = null;
      mic = 0;
      smoothMic = 0;
      smoothOut = 0;
      orb.style.setProperty("--level", "0");
      orb.style.setProperty("--mic", "0");
      orb.style.setProperty("--out", "0");
      orb.style.setProperty("--gold-glow", "0");
      meter.style.setProperty("--mic", "0");
      meter.classList.remove("on");
      meter.setAttribute("aria-label", "Microphone off");

      // Clear ripples
      ripples.forEach((r) => { r.active = false; });

      // Resume idle render loop
      startIdleLoop();
    },

    destroy() {
      running = false;
      stopIdleLoop();
      if (frame) cancelAnimationFrame(frame);
    }
  };
}
