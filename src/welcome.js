// Plays the welcome once: /welcome.mp3 if provided, otherwise the phone's own English voice.
// onState: "playing" | "blocked" | "done" (spoken) | "silent" (audio failed, words are on screen)
export function createWelcome(text, onState) {
  let busy = false, finished = false, tapped = false, run = 0, audio = null, timer = 0;
  const end = (state) => { if (finished) return; finished = true; busy = false; run++; clearTimeout(timer); onState(state); };
  const blocked = () => { busy = false; run++; clearTimeout(timer); audio?.pause(); onState("blocked"); };
  const fail = () => { clearTimeout(timer); timer = setTimeout(() => end("silent"), 3000); };

  function speak(id) {
    if (id !== run) return;
    audio?.pause(); audio = null; clearTimeout(timer);
    const synth = window.speechSynthesis;
    if (!synth || !window.SpeechSynthesisUtterance) return fail();
    const words = new SpeechSynthesisUtterance(text);
    words.lang = "en-GB";
    words.rate = 0.92;
    words.onstart = () => {
      if (id !== run) return;
      clearTimeout(timer);
      onState("playing");
      timer = setTimeout(() => end("done"), 30000); // some Android voices never report the end
    };
    words.onend = () => { if (id === run) end("done"); };
    words.onerror = (event) => { if (id !== run) return; event.error === "not-allowed" ? blocked() : fail(); };
    timer = setTimeout(() => { synth.cancel(); tapped ? fail() : blocked(); }, 3000);
    synth.speak(words);
  }

  return {
    play(fromTap = false) {
      if (busy || finished) return;
      busy = true; tapped = fromTap;
      const id = ++run;
      let fellBack = false;
      const fallback = () => { if (!fellBack && id === run) { fellBack = true; speak(id); } };
      audio = new Audio("/welcome.mp3");
      audio.onplaying = () => { if (id === run) { clearTimeout(timer); onState("playing"); timer = setTimeout(fallback, 45000); } };
      audio.onended = () => { if (id === run && !fellBack) end("done"); };
      audio.onerror = fallback;
      timer = setTimeout(fallback, 8000);
      audio.play().catch((error) => { if (id !== run || fellBack) return; error.name === "NotAllowedError" ? blocked() : fallback(); });
    },
    stop() { run++; busy = false; clearTimeout(timer); audio?.pause(); window.speechSynthesis?.cancel(); }
  };
}
