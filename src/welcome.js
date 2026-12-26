// Stage 1: Welcome & announcement audio player.
// Prioritizes creator's uploaded Cloudinary welcome audio (source: "uploaded").
// Falls back to server TTS (source: "tts") only when no custom welcome audio was uploaded.
// Never silently skips welcome audio when autoplay is blocked or on error.

export function splitSpeechPhrases(text) {
  const cleaned = String(text || "").trim().replace(/\s+/g, " ");
  if (!cleaned) return [];
  const matches = cleaned.match(/[^.!?,;:]+[.!?,;:]*/g);
  return (matches || [cleaned]).map((part) => part.trim()).filter(Boolean);
}

function splitWords(text) {
  return String(text || "").trim().split(/\s+/).filter(Boolean);
}

function wordWeight(word) {
  const letters = word.replace(/[^A-Za-z0-9ƁƊƘƳɓɗƙƴ'’]/g, "").length;
  const pauseBonus = /[.!?]$/.test(word) ? 2.6 : /[,;:]$/.test(word) ? 1.4 : 0;
  return Math.max(1, letters + pauseBonus);
}

function distributeWordsInRange(words, start, end) {
  if (!words.length) return [];
  const safeStart = Math.max(0, Number.isFinite(start) ? start : 0);
  const safeEnd = Math.max(safeStart + 0.05 * words.length, Number.isFinite(end) ? end : safeStart + 0.25 * words.length);
  const span = Math.max(0.05, safeEnd - safeStart);
  const weights = words.map(wordWeight);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let cursor = safeStart;
  return words.map((word, idx) => {
    const step = (weights[idx] / total) * span;
    const wStart = cursor;
    const wEnd = idx === words.length - 1 ? safeEnd : cursor + step;
    cursor = wEnd;
    return { word, start: Number(wStart.toFixed(3)), end: Number(wEnd.toFixed(3)) };
  });
}

export function buildWordSchedule(text, timing = null, fallbackDuration = 0) {
  const allWords = splitWords(text);
  if (!allWords.length) return { duration: 0, method: "empty", words: [] };

  const segments = Array.isArray(timing?.segments) ? timing.segments : [];
  if (segments.length) {
    const segWords = segments.map((seg) => splitWords(seg.text));
    const flatCount = segWords.reduce((sum, list) => sum + list.length, 0);
    if (flatCount === allWords.length) {
      const scheduled = [];
      let prevEnd = 0;
      for (let i = 0; i < segments.length; i++) {
        const rawStart = Number(segments[i].start);
        const rawEnd = Number(segments[i].end);
        const segStart = Math.max(prevEnd, Number.isFinite(rawStart) ? rawStart : prevEnd);
        const segEnd = Math.max(segStart + 0.06 * segWords[i].length, Number.isFinite(rawEnd) ? rawEnd : segStart + 0.3);
        const items = distributeWordsInRange(segWords[i], segStart, segEnd);
        for (const item of items) {
          const clampedStart = Math.max(prevEnd, item.start);
          const clampedEnd = Math.max(clampedStart, item.end);
          scheduled.push({ word: item.word, start: Number(clampedStart.toFixed(3)), end: Number(clampedEnd.toFixed(3)) });
          prevEnd = clampedEnd;
        }
      }
      const totalDuration = Math.max(
        prevEnd,
        Number.isFinite(Number(timing?.duration)) ? Number(timing.duration) : 0,
        Number.isFinite(Number(fallbackDuration)) ? Number(fallbackDuration) : 0
      );
      return {
        duration: Number(totalDuration.toFixed(3)),
        method: timing?.method || "acoustic-phrase-alignment",
        words: scheduled
      };
    }
  }

  const knownDur = Math.max(
    Number.isFinite(Number(timing?.duration)) ? Number(timing.duration) : 0,
    Number.isFinite(Number(fallbackDuration)) ? Number(fallbackDuration) : 0
  );
  const dur = knownDur > 0 ? knownDur : allWords.length * 0.28;
  const start = Number.isFinite(Number(timing?.speechStart)) ? Math.max(0, Number(timing.speechStart)) : 0;
  const end = Number.isFinite(Number(timing?.speechEnd)) && Number(timing.speechEnd) > start
    ? Math.min(dur, Number(timing.speechEnd))
    : dur;

  return {
    duration: Number(dur.toFixed(3)),
    method: "weighted-duration",
    words: distributeWordsInRange(allWords, start, end)
  };
}

function base64ToBlobUrl(base64, mimeType = "audio/wav") {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}

function formatClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const t = Math.floor(sec);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

function renderWordSpans(el, text) {
  if (!el) return [];
  const raw = String(text || "").trim();
  const lines = raw.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  el.textContent = "";
  el.setAttribute("aria-label", raw.replace(/\s+/g, " "));
  const spans = [];
  lines.forEach((line, lineIdx) => {
    const words = splitWords(line);
    words.forEach((word, idx) => {
      const span = document.createElement("span");
      span.className = "sync-word";
      span.textContent = word;
      el.appendChild(span);
      if (idx < words.length - 1) el.appendChild(document.createTextNode(" "));
      spans.push(span);
    });
    if (lineIdx < lines.length - 1) {
      el.appendChild(document.createElement("br"));
    }
  });
  return spans;
}

function revealAll(el, spans) {
  if (el) el.dataset.sync = "done";
  for (const span of spans) {
    span.classList.add("shown");
    span.classList.remove("current");
  }
}

export function createWelcomePlayer({
  wordsEl,
  statusEl,
  replayBtn,
  progressEl,
  timeEl,
  autoplayHintEl,
  announcementEl,
  continueBtn,
  fetchAudio,
  readCache = async () => null,
  writeCache = async () => {},
  onState = () => {},
  onComplete = () => {},
  onFallback = () => {}
}) {
  const defaultWelcomeText = String(wordsEl?.textContent || "").trim();
  const audio = typeof Audio === "function" ? new Audio() : null;
  if (audio) {
    audio.preload = "auto";
    audio.playsInline = true;
    audio.setAttribute?.("playsinline", "");
  }

  let phase = "idle"; // idle | loading | blocked | playing | announcing | done | error | stopped
  let runId = 0;
  let started = false;
  let completed = false;
  let rafId = 0;
  let welcomeAbort = null;
  let announcementAbort = null;
  let welcomePromise = null;
  let announcementPromise = null;
  let welcomeData = null;
  let announcementData = null;
  let welcomeUrl = null;
  let welcomeIsBlob = false;
  let announcementUrl = null;
  let welcomeSpans = [];
  let announcementSpans = [];
  let activeSpans = [];
  let activeSchedule = null;
  let activePart = null;
  let activeEnded = null;
  let activeError = null;
  let activePlaying = null;
  let blockedPart = null;

  const setStatus = (text) => { if (statusEl) statusEl.textContent = text; };
  let gestureListenerAttached = false;
  const detachGestureUnlock = () => {
    if (!gestureListenerAttached) return;
    gestureListenerAttached = false;
    document.removeEventListener("pointerdown", onUnlockGesture, true);
    document.removeEventListener("keydown", onUnlockGesture, true);
  };
  const attachGestureUnlock = () => {
    if (gestureListenerAttached || phase === "stopped") return;
    gestureListenerAttached = true;
    document.addEventListener("pointerdown", onUnlockGesture, true);
    document.addEventListener("keydown", onUnlockGesture, true);
  };
  const setBlockedUi = (show, hint = "Tap anywhere to turn on sound.") => {
    if (autoplayHintEl) {
      autoplayHintEl.hidden = !show;
      if (hint) autoplayHintEl.textContent = hint;
    }
    if (show) attachGestureUnlock();
    else detachGestureUnlock();
  };
  const setReplayUi = (show) => {
    if (replayBtn) replayBtn.hidden = !show;
  };
  const setContinueUi = (show, label = "Try again") => {
    if (continueBtn) {
      continueBtn.hidden = !show;
      continueBtn.textContent = label;
    }
  };
  const updateMeter = () => {
    if (!audio) return;
    const cur = audio.currentTime || 0;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeSchedule?.duration || 0);
    if (progressEl) {
      progressEl.value = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;
    }
    if (timeEl) {
      timeEl.textContent = dur > 0 ? `${formatClock(cur)} / ${formatClock(dur)}` : formatClock(cur);
    }
  };

  const cancelRaf = () => {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  };

  const applySyncAtTime = (currentTime) => {
    if (!activeSchedule || !activeSpans.length) return;
    // Never reveal subtitles before the audio has genuinely started playing.
    if (!audio || audio.paused || currentTime <= 0.015) return;
    const words = activeSchedule.words;
    let currentIdx = -1;
    for (let i = 0; i < words.length; i++) {
      if (currentTime >= words[i].start + 0.015) {
        activeSpans[i].classList.add("shown");
        currentIdx = i;
      } else {
        activeSpans[i].classList.remove("shown");
        activeSpans[i].classList.remove("current");
      }
    }
    for (let i = 0; i < words.length; i++) {
      if (i === currentIdx && currentTime <= words[i].end + 0.16) {
        activeSpans[i].classList.add("current");
      } else {
        activeSpans[i].classList.remove("current");
      }
    }
  };

  const tickSync = () => {
    if (phase === "stopped" || !audio) return;
    applySyncAtTime(audio.currentTime || 0);
    updateMeter();
    if (!audio.paused && !audio.ended) {
      rafId = requestAnimationFrame(tickSync);
    } else {
      rafId = 0;
    }
  };

  function handleMetadata() {
    if (phase === "stopped" || !audio) return;
    if (activeSchedule && (!activeSchedule.duration || activeSchedule.method === "weighted-duration")) {
      const text = activePart === "welcome" ? (welcomeData?.text || defaultWelcomeText) : (announcementData?.text || "");
      const timing = activePart === "welcome" ? welcomeData?.timing : announcementData?.timing;
      if (text && Number.isFinite(audio.duration) && audio.duration > 0) {
        activeSchedule = buildWordSchedule(text, timing, audio.duration);
      }
    }
    updateMeter();
  }

  function handlePlaying() {
    if (phase === "stopped" || !activePlaying) return;
    activePlaying();
    cancelRaf();
    rafId = requestAnimationFrame(tickSync);
  }

  function handleTimeUpdate() {
    if (phase === "stopped" || !audio) return;
    applySyncAtTime(audio.currentTime || 0);
    updateMeter();
  }

  function handlePause() {
    cancelRaf();
  }

  function handleEnded() {
    cancelRaf();
    updateMeter();
    if (phase === "stopped") return;
    const cb = activeEnded;
    activeEnded = null; activeError = null; activePlaying = null;
    if (cb) cb();
  }

  function handleError() {
    cancelRaf();
    if (phase === "stopped") return;
    const cb = activeError;
    activeEnded = null; activeError = null; activePlaying = null;
    if (cb) cb();
  }

  if (audio) {
    audio.addEventListener("playing", handlePlaying);
    audio.addEventListener("timeupdate", handleTimeUpdate);
    audio.addEventListener("seeked", handleTimeUpdate);
    audio.addEventListener("loadedmetadata", handleMetadata);
    audio.addEventListener("ended", handleEnded);
    audio.addEventListener("error", handleError);
    audio.addEventListener("pause", handlePause);
  }

  const startAnnouncementPrefetch = () => {
    if (announcementPromise || phase === "stopped") return announcementPromise;
    announcementAbort = new AbortController();
    announcementPromise = Promise.resolve()
      .then(() => readCache("announcement"))
      .then((cached) => {
        if (cached?.audio) return cached;
        return fetchAudio(announcementAbort.signal, "announcement").then((payload) => {
          if (payload?.audio) writeCache("announcement", payload);
          return payload;
        });
      })
      .then((payload) => {
        if (phase === "stopped") return null;
        if (payload?.audio) {
          announcementData = payload;
          announcementUrl = base64ToBlobUrl(payload.audio, payload.mimeType || "audio/wav");
        }
        return payload;
      })
      .catch(() => null);
    return announcementPromise;
  };

  const prefetch = (forceNetwork = false) => {
    if (welcomePromise && !forceNetwork) return welcomePromise;
    if (phase === "stopped") return Promise.resolve(null);
    welcomeAbort = new AbortController();
    welcomePromise = Promise.resolve()
      .then(() => (forceNetwork ? null : readCache("welcome")))
      .then((cached) => {
        if (cached?.audio) return { ...cached, __fromCache: true };
        return fetchAudio(welcomeAbort.signal, "welcome").then((payload) => {
          if (payload?.audio) writeCache("welcome", payload);
          return payload;
        });
      })
      .then((payload) => {
        if (phase === "stopped") return null;
        if (payload?.url) {
          welcomeData = payload;
          welcomeUrl = payload.url;
          welcomeIsBlob = false;
        } else if (payload?.audio) {
          welcomeData = payload;
          welcomeUrl = base64ToBlobUrl(payload.audio, payload.mimeType || "audio/wav");
          welcomeIsBlob = true;
          startAnnouncementPrefetch();
        }
        return payload;
      })
      .catch((error) => {
        if (phase === "stopped" || error?.name === "AbortError") return null;
        return { __error: error };
      });
    return welcomePromise;
  };

  const finishSequence = () => {
    if (completed || phase === "stopped") return;
    completed = true;
    phase = "done";
    cancelRaf();
    setBlockedUi(false);
    setContinueUi(false);
    setReplayUi(true);
    setStatus("");
    onState("done");
    onComplete();
  };

  const showError = (reason = "We couldn’t load the welcome audio right now. Check your internet and tap Try again.") => {
    if (phase === "stopped" || completed) return;
    phase = "error";
    cancelRaf();
    setBlockedUi(false);
    setReplayUi(false);
    if (!welcomeSpans.length && wordsEl) welcomeSpans = renderWordSpans(wordsEl, defaultWelcomeText);
    revealAll(wordsEl, welcomeSpans);
    setStatus(reason);
    setContinueUi(true, "Try again");
    onState("error");
    onFallback(reason);
  };

  const attemptPlayPart = (part, url, text, timing, el, spans, nextState, onDone, onErr) => {
    if (!audio || !url || phase === "stopped") return onErr();
    activePart = part;
    activeSpans = spans;
    activeSchedule = buildWordSchedule(text, timing, part === "welcome" ? welcomeData?.duration || 0 : 0);
    activePlaying = () => {
      phase = nextState;
      blockedPart = null;
      setBlockedUi(false);
      setContinueUi(false);
      setReplayUi(true);
      if (el) el.dataset.sync = "active";
      setStatus("");
      onState(nextState);
    };
    activeEnded = () => {
      revealAll(el, spans);
      onDone();
    };
    activeError = onErr;

    if (audio.src !== url) {
      audio.src = url;
      try { audio.load(); } catch {}
    } else {
      try { audio.currentTime = 0; } catch {}
    }

    const playPromise = audio.play();
    if (playPromise && typeof playPromise.then === "function") {
      playPromise.catch((err) => {
        if (phase === "stopped") return;
        if (err?.name === "NotAllowedError") {
          phase = "blocked";
          blockedPart = part;
          setStatus("");
          setReplayUi(false);
          setBlockedUi(
            true,
            part === "welcome"
              ? "Tap anywhere to turn on sound."
              : "Tap anywhere to continue."
          );
          onState("blocked");
        } else {
          onErr(err);
        }
      });
    }
  };

  const playAnnouncement = async (id) => {
    if (id !== runId || phase === "stopped" || completed) return;
    // Do not block incoming call if announcement isn't already prepared quickly (2.5s cap).
    let payload = announcementData;
    if (!payload?.audio || !announcementUrl) {
      let timer;
      const race = await Promise.race([
        announcementPromise || startAnnouncementPrefetch(),
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), 2500); })
      ]);
      clearTimeout(timer);
      payload = race || announcementData;
    }
    if (id !== runId || phase === "stopped" || completed) return;
    if (!payload?.audio || !announcementUrl) {
      finishSequence();
      return;
    }

    const text = String(payload.text || "").trim();
    if (announcementEl && text) {
      announcementEl.hidden = false;
      announcementEl.dataset.sync = "pending";
      announcementSpans = renderWordSpans(announcementEl, text);
    }

    attemptPlayPart(
      "announcement",
      announcementUrl,
      text,
      payload.timing,
      announcementEl,
      announcementSpans,
      "announcing",
      () => finishSequence(),
      () => finishSequence()
    );
  };

  const playWelcomeFromPayload = (id, payload) => {
    const text = String(payload.text || defaultWelcomeText).trim();
    welcomeSpans = renderWordSpans(wordsEl, text);
    if (wordsEl) wordsEl.dataset.sync = "pending";
    if (announcementEl) announcementEl.hidden = true;
    setStatus("");

    const isUploaded = payload.source === "uploaded" && Boolean(payload.url);
    attemptPlayPart(
      "welcome",
      welcomeUrl,
      text,
      isUploaded ? null : payload.timing,
      wordsEl,
      welcomeSpans,
      "playing",
      () => {
        onState("welcome_finished");
        if (isUploaded) {
          finishSequence();
        } else {
          playAnnouncement(id);
        }
      },
      () => showError()
    );
  };

  const start = async (forceReload = false) => {
    if ((started && !forceReload) || phase === "stopped") return;
    started = true;
    completed = false;
    const id = ++runId;
    phase = "loading";
    setBlockedUi(false);
    setContinueUi(false);
    setReplayUi(false);
    if (progressEl) progressEl.value = 0;
    if (timeEl) timeEl.textContent = "0:00";
    if (wordsEl) wordsEl.dataset.sync = "pending";
    setStatus("");
    onState("loading");

    if (forceReload) {
      if (welcomeUrl && welcomeIsBlob) {
        try { URL.revokeObjectURL(welcomeUrl); } catch {}
      }
      welcomePromise = null;
      welcomeUrl = null;
      welcomeData = null;
    }

    const payload = await (welcomePromise || prefetch(forceReload));
    if (id !== runId || phase === "stopped" || completed) return;
    if (!payload || payload.__error || !welcomeUrl) {
      showError();
      return;
    }
    playWelcomeFromPayload(id, payload);
  };

  const replay = () => {
    if (phase === "stopped" || !welcomeData || !welcomeUrl) {
      return start(true);
    }
    cancelRaf();
    completed = false;
    if (progressEl) progressEl.value = 0;
    if (timeEl) timeEl.textContent = "0:00";
    if (audio) {
      try { audio.pause(); audio.currentTime = 0; } catch {}
    }
    const id = ++runId;
    playWelcomeFromPayload(id, welcomeData);
  };

  function onUnlockGesture() {
    if (!audio || phase !== "blocked" || completed) return;
    setBlockedUi(false);
    const part = blockedPart || activePart || "welcome";
    const p = audio.play();
    if (p && typeof p.then === "function") {
      p.catch((err) => {
        if (phase === "stopped") return;
        if (err?.name === "NotAllowedError") {
          setBlockedUi(true, "Tap anywhere to turn on sound.");
        } else if (part === "announcement") {
          finishSequence();
        } else {
          showError();
        }
      });
    }
  }

  const onContinueClick = () => {
    if (phase === "stopped") return;
    start(true);
  };

  replayBtn?.addEventListener("click", replay);
  continueBtn?.addEventListener("click", onContinueClick);

  const revealStatic = (text) => {
    if (!wordsEl) return;
    const content = text || defaultWelcomeText;
    welcomeSpans = renderWordSpans(wordsEl, content);
    revealAll(wordsEl, welcomeSpans);
  };

  const stop = () => {
    if (phase === "stopped") return;
    phase = "stopped";
    runId++;
    cancelRaf();
    try { welcomeAbort?.abort(); } catch {}
    try { announcementAbort?.abort(); } catch {}
    welcomeAbort = null;
    announcementAbort = null;
    activeEnded = null;
    activeError = null;
    activePlaying = null;
    if (audio) {
      audio.removeEventListener("playing", handlePlaying);
      audio.removeEventListener("timeupdate", handleTimeUpdate);
      audio.removeEventListener("seeked", handleTimeUpdate);
      audio.removeEventListener("loadedmetadata", handleMetadata);
      audio.removeEventListener("ended", handleEnded);
      audio.removeEventListener("error", handleError);
      audio.removeEventListener("pause", handlePause);
      try { audio.pause(); } catch {}
      try { audio.removeAttribute("src"); audio.load?.(); } catch {}
    }
    if (welcomeUrl && welcomeIsBlob) {
      try { URL.revokeObjectURL(welcomeUrl); } catch {}
    }
    welcomeUrl = null;
    if (announcementUrl) {
      try { URL.revokeObjectURL(announcementUrl); } catch {}
      announcementUrl = null;
    }
    detachGestureUnlock();
    replayBtn?.removeEventListener("click", replay);
    continueBtn?.removeEventListener("click", onContinueClick);
  };

  const pause = () => {
    cancelRaf();
    activeEnded = null;
    activeError = null;
    activePlaying = null;
    if (audio) {
      try { audio.pause(); } catch {}
    }
  };

  return {
    prefetch,
    start,
    replay,
    pause,
    stop,
    revealStatic,
    getState: () => phase
  };
}
