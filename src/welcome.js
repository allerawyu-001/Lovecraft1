// Plays the welcome once: prioritizes the experience's Gemini Welcome Voice via getWelcomeAudio(),
// falling back to /welcome.mp3 or the device voice only if server audio is unavailable.
// onState: "playing" | "blocked" | "done" (spoken) | "silent" (audio failed, words are on screen)
function base64ToBlobUrl(base64, mimeType = "audio/wav") {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}

export function createWelcome(text, onState, getWelcomeAudio = null) {
  let busy = false, finished = false, tapped = false, run = 0, audio = null, timer = 0, cachedUrl = null;
  const release = () => {
    if (audio) {
      try { audio.pause(); audio.removeAttribute("src"); audio.load?.(); } catch {}
      audio = null;
    }
    if (cachedUrl) {
      try { URL.revokeObjectURL(cachedUrl); } catch {}
      cachedUrl = null;
    }
  };
  const end = (state) => {
    if (finished) return;
    finished = true; busy = false; run++;
    clearTimeout(timer);
    release();
    onState(state);
  };
  const blocked = () => {
    busy = false; run++;
    clearTimeout(timer);
    if (audio) { try { audio.pause(); } catch {} }
    onState("blocked");
  };
  const fail = () => { clearTimeout(timer); timer = setTimeout(() => end("silent"), 3000); };

  function speak(id) {
    if (id !== run) return;
    if (audio) { try { audio.pause(); } catch {} audio = null; }
    clearTimeout(timer);
    const synth = window.speechSynthesis;
    if (!synth || !window.SpeechSynthesisUtterance) return fail();
    const words = new SpeechSynthesisUtterance(text);
    words.lang = "en-GB";
    words.rate = 0.92;
    words.onstart = () => {
      if (id !== run) return;
      clearTimeout(timer);
      onState("playing");
      timer = setTimeout(() => end("done"), 30000);
    };
    words.onend = () => { if (id === run) end("done"); };
    words.onerror = (event) => { if (id !== run) return; event.error === "not-allowed" ? blocked() : fail(); };
    timer = setTimeout(() => { synth.cancel(); tapped ? fail() : blocked(); }, 3000);
    synth.speak(words);
  }

  function playUrl(id, url, onMissing) {
    if (id !== run) return;
    if (audio) { try { audio.pause(); } catch {} }
    audio = new Audio(url);
    audio.onplaying = () => { if (id === run) { clearTimeout(timer); onState("playing"); timer = setTimeout(() => end("done"), 45000); } };
    audio.onended = () => { if (id === run) end("done"); };
    audio.onerror = onMissing;
    timer = setTimeout(onMissing, 10000);
    audio.play().catch((error) => {
      if (id !== run) return;
      if (error.name === "NotAllowedError") blocked();
      else onMissing();
    });
  }

  return {
    async play(fromTap = false) {
      if (busy || finished) return;
      busy = true; tapped = fromTap;
      const id = ++run;
      let fellBack = false;
      const fallbackToStatic = () => {
        if (fellBack || id !== run) return;
        fellBack = true;
        playUrl(id, "/welcome.mp3", () => speak(id));
      };

      if (cachedUrl) {
        return playUrl(id, cachedUrl, fallbackToStatic);
      }

      if (typeof getWelcomeAudio === "function") {
        try {
          const payload = await getWelcomeAudio();
          if (id !== run || finished) return;
          if (payload?.audio) {
            cachedUrl = base64ToBlobUrl(payload.audio, payload.mimeType || "audio/wav");
            return playUrl(id, cachedUrl, fallbackToStatic);
          }
        } catch {
          if (id !== run || finished) return;
        }
      }

      fallbackToStatic();
    },
    stop() {
      run++; busy = false;
      clearTimeout(timer);
      release();
      window.speechSynthesis?.cancel();
    }
  };
}
