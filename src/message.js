// Media players for LOVECRAFT:
// - createPlayer: Creator Preview compatibility player
// - createVoiceMessagePlayer: Stage 4 Creator's Personal Voice Message (never AI voice, unlocks Stage 5 only on real ended)
// - createMusicExperience: Stage 5 multi-track player + persistent Stage 6 mini music bar (single audio element, no restarts)
// - createPhotoGallery: Stage 6 one-at-a-time photo gallery with smooth transitions, mobile swipe, object-fit: contain, and Final Romantic Message
import "./message.css";

const formatClock = (sec) => {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const t = Math.floor(sec);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

// Creator Preview player (kept compatible with src/studio.js).
export function createPlayer(root, source, onEnded = () => {}, beforePlay = () => {}) {
  root.innerHTML = `<figure class="photo"><img alt=""><img alt=""><figcaption></figcaption></figure>
    <div class="wave" aria-hidden="true">${"<i></i>".repeat(48)}</div>
    <p class="play-status" role="status"></p>
    <div class="play-row"><button type="button" class="gold" data-play>Play</button><button type="button" class="quiet" data-replay hidden>Replay</button></div>
    <label class="volume">Volume <input type="range" min="0" max="1" step="0.05" value="1"></label>
    <div class="video-list" data-videos hidden></div>`;
  const q = (s) => root.querySelector(s);
  const audio = new Audio();
  const images = [...root.querySelectorAll("img")], bars = [...root.querySelectorAll(".wave i")];
  const play = q("[data-play]"), replay = q("[data-replay]"), status = q(".play-status");
  const wave = q(".wave"), volumeRow = q(".volume"), videosBox = q("[data-videos]");
  let starting = false, data = null, loadedAt = 0, shown = null, front = 0, resumeAt = 0, alive = true;

  const say = (text) => { status.textContent = text; };

  function renderVideos(videos = []) {
    videosBox.textContent = "";
    if (!Array.isArray(videos) || videos.length === 0) { videosBox.hidden = true; return; }
    videosBox.hidden = false;
    for (const v of videos) {
      if (!v?.url) continue;
      const item = document.createElement("figure");
      item.className = "video-item";
      const videoEl = document.createElement("video");
      videoEl.controls = true; videoEl.preload = "metadata"; videoEl.playsInline = true; videoEl.src = v.url;
      videoEl.onplay = () => { beforePlay(); audio.pause(); };
      item.append(videoEl);
      videosBox.append(item);
    }
  }

  function draw() {
    if (!data || !data.duration) return;
    const t = audio.currentTime;
    bars.forEach((bar, i) => bar.classList.toggle("done", i / 48 < t / data.duration));
    const photo = audio.paused && t === 0 ? null : [...(data.photos || [])].reverse().find((p) => p.at <= t + 0.05) || null;
    if (photo?.id === shown?.id) return;
    shown = photo;
    q("figure").classList.toggle("on", Boolean(photo));
    q("figcaption").textContent = photo?.caption || "";
    if (!photo) return;
    front = 1 - front;
    const img = images[front];
    img.onload = () => { img.classList.add("show"); images[1 - front].classList.remove("show"); };
    img.onerror = () => { q("figure").classList.remove("on"); say("A photo could not be shown."); };
    img.src = photo.url;
  }

  async function load() {
    play.disabled = true;
    say("Preparing preview…");
    try {
      data = await source();
      if (!alive) return;
      loadedAt = Date.now();
      renderVideos(data?.videos || []);
      const voiceUrl = data?.voiceMessage?.url || data?.url;
      const peaks = data?.voiceMessage?.peaks || data?.peaks || [];
      if (!data || !voiceUrl) {
        say(data?.musicTracks?.length ? "Music tracks and photos are saved. Use the recipient experience to test each stage." : "No personal voice message uploaded yet.");
        wave.hidden = true; volumeRow.hidden = true; play.hidden = true; replay.hidden = true; play.disabled = false;
        return;
      }
      data.duration = data?.voiceMessage?.duration || data?.duration || 60;
      wave.hidden = false; volumeRow.hidden = false; play.hidden = false;
      bars.forEach((bar, i) => bar.style.setProperty("--h", peaks[i] ?? 0.2));
      for (const photo of (data.photos || [])) new Image().src = photo.url;
      audio.src = voiceUrl;
      say("");
      play.textContent = resumeAt ? "Resume" : "Play";
    } catch {
      data = null;
      say("Preview couldn’t be loaded.");
      play.textContent = "Try again";
    }
    play.disabled = false;
  }
  function fail() { resumeAt = audio.currentTime || resumeAt; data = null; audio.pause(); say("Playback stopped. Tap to try again."); play.textContent = "Try again"; }
  async function start() { if (starting) return; starting = true; beforePlay(); try { await resume(); } finally { starting = false; } }
  async function resume() {
    if (!data || Date.now() - loadedAt > 9 * 60 * 1000) { if (data) resumeAt = audio.currentTime; await load(); if (!data) return; }
    try { if (resumeAt) { audio.currentTime = resumeAt; resumeAt = 0; } await audio.play(); say(""); }
    catch (error) { if (error.name === "NotAllowedError") { say("Tap Play to begin."); play.textContent = "Play"; } else fail(); }
  }
  play.onclick = () => (audio.paused ? start() : audio.pause());
  replay.onclick = () => { resumeAt = 0; audio.currentTime = 0; replay.hidden = true; start(); };
  q("input").oninput = (e) => { audio.volume = Number(e.target.value); };
  audio.onplaying = () => { play.textContent = "Pause"; replay.hidden = true; };
  audio.onpause = () => { if (!audio.ended && data) play.textContent = "Resume"; };
  audio.ontimeupdate = draw;
  audio.onerror = () => { if (alive && audio.getAttribute("src")) fail(); };
  audio.onended = () => { draw(); play.textContent = "Play"; replay.hidden = false; onEnded(); };
  load();
  return {
    pause: () => { audio.pause(); for (const v of videosBox.querySelectorAll("video")) v.pause(); },
    destroy() { alive = false; audio.pause(); audio.removeAttribute("src"); for (const v of videosBox.querySelectorAll("video")) { v.pause(); v.removeAttribute("src"); } root.textContent = ""; }
  };
}

// ─── STAGE 4: CREATOR'S PERSONAL VOICE MESSAGE WITH SYNCHRONIZED SUBTITLES ───
export function createVoiceMessagePlayer(root, { onComplete = () => {}, beforePlay = () => {} } = {}) {
  root.innerHTML = `
    <div class="stage-card voice-msg-card">
      <div class="wave" aria-hidden="true">${"<i></i>".repeat(48)}</div>
      <div class="voice-subtitles" data-subtitles hidden aria-live="polite">
        <p class="voice-subtitle-line is-idle" data-subtitle-line>Subtitles will appear as he speaks.</p>
      </div>
      <div class="seek-row">
        <span data-elapsed>0:00</span>
        <input type="range" class="seek-bar" data-seek min="0" max="100" step="0.1" value="0" aria-label="Voice message progress">
        <span data-total>0:00</span>
      </div>
      <p class="play-status" role="status" data-status></p>
      <div class="play-row">
        <button type="button" class="gold" data-play>Play message</button>
        <button type="button" class="quiet" data-replay hidden>Replay</button>
      </div>
      <label class="volume">Volume <input type="range" data-vol min="0" max="1" step="0.05" value="1"></label>
    </div>`;

  const q = (s) => root.querySelector(s);
  const audio = new Audio();
  audio.preload = "auto";
  audio.playsInline = true;
  const bars = [...root.querySelectorAll(".wave i")];
  const playBtn = q("[data-play]"), replayBtn = q("[data-replay]");
  const seek = q("[data-seek]"), elapsedEl = q("[data-elapsed]"), totalEl = q("[data-total]");
  const statusEl = q("[data-status]"), volInput = q("[data-vol]");
  const waveEl = q(".wave"), seekRow = q(".seek-row"), volRow = q(".volume");
  const subtitlesBox = q("[data-subtitles]"), subtitleLine = q("[data-subtitle-line]");

  let voice = null, completed = false, seeking = false, alive = true, buffering = false;
  let segments = [];
  let activeSegIdx = -1;
  let rafId = 0;

  const say = (t) => { statusEl.textContent = t; };

  const normalizeTranscriptSegments = (transcript) => {
    const list = transcript?.segments;
    if (!Array.isArray(list) || !list.length) return [];
    return list
      .filter((s) => s && typeof s.text === "string" && s.text.trim() && Number.isFinite(Number(s.start)) && Number.isFinite(Number(s.end)))
      .map((s) => ({ start: Math.max(0, Number(s.start)), end: Math.max(Number(s.start) + 0.05, Number(s.end)), text: s.text.trim() }))
      .sort((a, b) => a.start - b.start);
  };

  const renderSubtitleAt = (t) => {
    if (!segments.length) {
      subtitlesBox.hidden = true;
      return;
    }
    subtitlesBox.hidden = false;
    // Never reveal subtitles before the first segment actually starts or while paused at 0
    if (audio.paused && t < 0.02) {
      if (activeSegIdx !== -1) {
        activeSegIdx = -1;
        subtitleLine.textContent = "Subtitles will appear as he speaks.";
        subtitleLine.className = "voice-subtitle-line is-idle";
      }
      return;
    }
    let found = -1;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (t >= seg.start && t <= seg.end + 0.12) {
        found = i;
        break;
      }
      if (t > seg.end && (i === segments.length - 1 ? t <= seg.end + 1.2 : t < segments[i + 1].start)) {
        // Hold brief gap smoothly without jumping ahead to the next line
        found = i;
        break;
      }
    }
    if (found === activeSegIdx) return;
    activeSegIdx = found;
    if (found < 0) {
      subtitleLine.textContent = t < segments[0].start ? "…" : "";
      subtitleLine.className = "voice-subtitle-line is-idle";
      return;
    }
    subtitleLine.textContent = segments[found].text;
    subtitleLine.className = "voice-subtitle-line is-active";
  };

  const stopRaf = () => {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  };

  const syncUi = () => {
    const cur = audio.currentTime || 0;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (voice?.duration || 0);
    if (!seeking) seek.value = dur > 0 ? String(Math.min(100, (cur / dur) * 100)) : "0";
    elapsedEl.textContent = formatClock(cur);
    totalEl.textContent = formatClock(dur);
    const ratio = dur > 0 ? cur / dur : 0;
    bars.forEach((bar, i) => bar.classList.toggle("done", i / 48 < ratio));
    if (!buffering) renderSubtitleAt(cur);
  };

  const tick = () => {
    if (!alive || audio.paused || audio.ended) { rafId = 0; return; }
    syncUi();
    rafId = requestAnimationFrame(tick);
  };

  audio.ontimeupdate = syncUi;
  audio.onseeked = () => { activeSegIdx = -2; syncUi(); };
  audio.onloadedmetadata = syncUi;
  audio.onwaiting = () => { buffering = true; say("Buffering…"); };
  audio.onplaying = () => {
    buffering = false;
    playBtn.textContent = "Pause";
    say("");
    stopRaf();
    rafId = requestAnimationFrame(tick);
  };
  audio.onpause = () => {
    stopRaf();
    if (!audio.ended && voice) playBtn.textContent = "Resume";
    syncUi();
  };
  audio.onerror = () => {
    stopRaf();
    if (!alive || !audio.getAttribute("src")) return;
    say("The voice message stopped playing. Check your internet and tap Try again.");
    playBtn.textContent = "Try again";
  };
  audio.onended = () => {
    stopRaf();
    buffering = false;
    syncUi();
    playBtn.textContent = "Play again";
    replayBtn.hidden = false;
    say("Thank you for listening. Continuing to your Music & Memories…");
    if (!completed) {
      completed = true;
      onComplete();
    }
  };

  playBtn.onclick = async () => {
    if (!voice?.url) return;
    if (!audio.paused) { audio.pause(); return; }
    beforePlay();
    try {
      await audio.play();
    } catch (err) {
      if (err?.name === "NotAllowedError") say("Tap Play message to listen.");
      else say("Could not play right now. Check your internet and tap Try again.");
    }
  };

  replayBtn.onclick = async () => {
    if (!voice?.url) return;
    beforePlay();
    try {
      activeSegIdx = -2;
      audio.currentTime = 0;
      renderSubtitleAt(0);
      await audio.play();
      say("");
    } catch {
      say("Could not replay right now. Try again.");
    }
  };

  seek.oninput = () => { seeking = true; };
  seek.onchange = () => {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (voice?.duration || 0);
    if (dur > 0) {
      activeSegIdx = -2;
      audio.currentTime = (Number(seek.value) / 100) * dur;
    }
    seeking = false;
    syncUi();
  };
  volInput.oninput = () => { audio.volume = Number(volInput.value); };

  return {
    load(voiceObj, alreadyCompleted = false) {
      voice = voiceObj || null;
      completed = Boolean(alreadyCompleted);
      segments = normalizeTranscriptSegments(voice?.transcript);
      activeSegIdx = -2;
      buffering = false;
      stopRaf();
      if (!voice?.url) {
        waveEl.hidden = true; seekRow.hidden = true; volRow.hidden = true; subtitlesBox.hidden = true;
        playBtn.hidden = true; replayBtn.hidden = true;
        say("No personal voice message has been uploaded yet. You can continue to the next part.");
        if (!completed) { completed = true; onComplete(); }
        return;
      }
      waveEl.hidden = false; seekRow.hidden = false; volRow.hidden = false;
      subtitlesBox.hidden = segments.length === 0;
      if (segments.length > 0) {
        subtitleLine.textContent = "Subtitles will appear as he speaks.";
        subtitleLine.className = "voice-subtitle-line is-idle";
      }
      playBtn.hidden = false; playBtn.textContent = "Play message"; replayBtn.hidden = !completed;
      const peaks = Array.isArray(voice.peaks) ? voice.peaks : [];
      bars.forEach((bar, i) => bar.style.setProperty("--h", peaks[i] ?? 0.35));
      totalEl.textContent = formatClock(voice.duration || 0);
      if (audio.src !== voice.url) audio.src = voice.url;
      say(completed ? "You have heard his voice message. Replay it or continue below." : "Press Play to hear his actual voice message.");
      syncUi();
    },
    pause() { stopRaf(); audio.pause(); },
    destroy() { alive = false; stopRaf(); audio.pause(); audio.removeAttribute("src"); root.textContent = ""; }
  };
}

// Configurable timing defaults for the integrated Memory Theatre (milliseconds).
export const MEMORY_TIMING = {
  introMs: 3600,
  normalPhotoMs: 8000,      // ~7–10s for standard photographs
  meaningfulPhotoMs: 11000, // ~10–12s for meaningful photographs
  finalPhotoMs: 14000,      // final photograph stays visible longer before revealing closing note
  tickMs: 100
};

// ─── INTEGRATED PERSISTENT MUSIC PLAYER (SINGLE AUDIO INSTANCE) ───
export function createMusicExperience({ root, miniRoot, loop = false, beforePlay = () => {}, onAllTracksEnded = () => {} } = {}) {
  if (root) {
    root.innerHTML = "";
  }

  miniRoot.innerHTML = `
    <div class="mini-music-bar integrated-music-bar" data-mini hidden>
      <div class="mini-top-row">
        <div class="mini-info">
          <span class="mini-label" data-mini-label>Soundtrack</span>
          <strong class="mini-title" data-mini-title>Music</strong>
        </div>
        <div class="mini-actions">
          <button type="button" class="quiet mini-btn mini-icon-btn" data-mini-prev aria-label="Previous track">‹</button>
          <button type="button" class="gold mini-btn mini-play-btn" data-mini-toggle aria-label="Play or pause music">Play</button>
          <button type="button" class="quiet mini-btn mini-icon-btn" data-mini-next aria-label="Next track">›</button>
        </div>
      </div>
      <div class="mini-seek-row">
        <span data-mini-elapsed>0:00</span>
        <input type="range" class="mini-seek-bar" data-mini-seek min="0" max="100" step="0.1" value="0" aria-label="Music playback progress">
        <span data-mini-total>0:00</span>
      </div>
      <div class="mini-bottom-row">
        <label class="mini-volume">
          <span>Volume</span>
          <input type="range" data-mini-vol min="0" max="1" step="0.05" value="0.65" aria-label="Music volume">
        </label>
        <div class="mini-secondary-actions">
          <button type="button" class="quiet mini-text-btn" data-mini-replay hidden>Replay</button>
          <button type="button" class="quiet mini-text-btn" data-mini-retry hidden>Retry</button>
        </div>
      </div>
      <p class="mini-status" data-mini-status role="status" hidden></p>
    </div>`;

  const mq = (s) => miniRoot.querySelector(s);
  const audio = new Audio();
  audio.preload = "auto";
  audio.playsInline = true;
  audio.volume = 0.65;

  const miniBar = mq("[data-mini]");
  const miniTitle = mq("[data-mini-title]");
  const miniLabel = mq("[data-mini-label]");
  const miniPrev = mq("[data-mini-prev]");
  const miniToggle = mq("[data-mini-toggle]");
  const miniNext = mq("[data-mini-next]");
  const miniSeek = mq("[data-mini-seek]");
  const miniElapsed = mq("[data-mini-elapsed]");
  const miniTotal = mq("[data-mini-total]");
  const miniVol = mq("[data-mini-vol]");
  const miniReplay = mq("[data-mini-replay]");
  const miniRetry = mq("[data-mini-retry]");
  const miniStatus = mq("[data-mini-status]");

  let tracks = [];
  let index = 0;
  let seeking = false;
  let alive = true;
  let visible = false;
  let failedTrack = false;
  let completedAll = false;
  let autoplayBlocked = false;
  let fadeTimer = null;

  const say = (t) => {
    if (miniStatus) {
      miniStatus.textContent = t;
      miniStatus.hidden = !t;
    }
  };
  const current = () => tracks[index] || null;

  function updateHeader() {
    const tr = current();
    if (!tr) {
      miniTitle.textContent = "";
      miniBar.hidden = true;
      return;
    }
    const label = tr.title || tr.fileName || `Track ${index + 1}`;
    miniTitle.textContent = label;
    miniBar.hidden = !visible || !tracks.length;
    miniPrev.disabled = tracks.length <= 1 || index === 0;
    miniNext.disabled = tracks.length <= 1 || index >= tracks.length - 1;
    miniPrev.hidden = tracks.length <= 1;
    miniNext.hidden = tracks.length <= 1;
  }

  function syncVolumeInputs(val) {
    const clamped = Math.max(0, Math.min(1, Number(val)));
    if (miniVol) miniVol.value = String(clamped.toFixed(2));
  }

  function syncUi() {
    const cur = audio.currentTime || 0;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (current()?.duration || 0);
    if (!seeking) miniSeek.value = dur > 0 ? String(Math.min(100, (cur / dur) * 100)) : "0";
    miniElapsed.textContent = formatClock(cur);
    miniTotal.textContent = formatClock(dur);

    const trackMeta = tracks.length > 1 ? ` · ${index + 1}/${tracks.length}` : "";
    if (completedAll && audio.paused) {
      miniLabel.textContent = `Soundtrack complete${trackMeta}`;
      miniToggle.textContent = "Play";
      miniReplay.hidden = false;
    } else if (autoplayBlocked && audio.paused) {
      miniLabel.textContent = `Ready to play${trackMeta}`;
      miniToggle.textContent = "Play music";
      miniReplay.hidden = true;
    } else if (audio.paused) {
      miniLabel.textContent = `${cur > 0 ? "Paused" : "Soundtrack"}${trackMeta}`;
      miniToggle.textContent = cur > 0 ? "Resume" : "Play";
      miniReplay.hidden = true;
    } else {
      miniLabel.textContent = `Now playing${trackMeta}`;
      miniToggle.textContent = "Pause";
      miniReplay.hidden = true;
    }
  }

  function loadCurrentSource(autoPlay = false) {
    const tr = current();
    failedTrack = false;
    completedAll = false;
    autoplayBlocked = false;
    miniRetry.hidden = true;
    if (!tr?.url) {
      failedTrack = true;
      miniRetry.hidden = false;
      say("This music track couldn’t be loaded. Check your connection and tap Retry.");
      updateHeader();
      syncUi();
      return;
    }
    if (audio.src !== tr.url) {
      audio.src = tr.url;
      audio.load?.();
    }
    updateHeader();
    syncUi();
    if (autoPlay) playCurrent();
  }

  async function playCurrent() {
    const tr = current();
    if (!tr?.url) return false;
    beforePlay();
    if (audio.src !== tr.url) {
      audio.src = tr.url;
      audio.load?.();
    }
    failedTrack = false;
    completedAll = false;
    miniRetry.hidden = true;
    try {
      await audio.play();
      autoplayBlocked = false;
      say("");
      syncUi();
      return true;
    } catch (err) {
      if (err?.name === "NotAllowedError") {
        autoplayBlocked = true;
        say("Tap Play music to start the soundtrack while watching your photographs.");
      } else {
        failedTrack = true;
        miniRetry.hidden = false;
        say("This track could not play right now. Check your internet and tap Retry.");
      }
      syncUi();
      return false;
    }
  }

  function selectTrack(nextIdx, autoPlay = !audio.paused) {
    if (nextIdx < 0 || nextIdx >= tracks.length) return;
    index = nextIdx;
    audio.currentTime = 0;
    say("");
    loadCurrentSource(autoPlay);
  }

  function fadeVolumeTo(target) {
    if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null; }
    const start = audio.volume;
    const steps = 12;
    let step = 0;
    fadeTimer = setInterval(() => {
      if (!alive) { clearInterval(fadeTimer); fadeTimer = null; return; }
      step++;
      const val = start + ((target - start) * step) / steps;
      audio.volume = Math.max(0, Math.min(1, val));
      syncVolumeInputs(audio.volume);
      if (step >= steps) { clearInterval(fadeTimer); fadeTimer = null; }
    }, 60);
  }

  audio.ontimeupdate = syncUi;
  audio.onloadedmetadata = syncUi;
  audio.onplaying = () => {
    failedTrack = false;
    completedAll = false;
    autoplayBlocked = false;
    miniRetry.hidden = true;
    say("");
    syncUi();
  };
  audio.onpause = syncUi;
  audio.onerror = () => {
    if (!alive || !audio.getAttribute("src")) return;
    failedTrack = true;
    miniRetry.hidden = false;
    say("This track failed to load. Tap Retry — it will not be skipped automatically.");
    syncUi();
  };
  audio.onended = () => {
    if (failedTrack) return;
    if (index < tracks.length - 1) {
      selectTrack(index + 1, true);
    } else if (loop) {
      selectTrack(0, true);
    } else {
      completedAll = true;
      say("All music tracks finished.");
      syncUi();
      onAllTracksEnded();
    }
  };

  miniToggle.onclick = () => {
    if (completedAll) {
      selectTrack(0, true);
      return;
    }
    if (audio.paused) playCurrent();
    else audio.pause();
  };
  miniPrev.onclick = () => selectTrack(Math.max(0, index - 1), !audio.paused);
  miniNext.onclick = () => selectTrack(Math.min(tracks.length - 1, index + 1), !audio.paused);
  miniReplay.onclick = () => selectTrack(0, true);
  miniRetry.onclick = () => {
    const tr = current();
    if (!tr?.url) return;
    audio.src = tr.url;
    audio.load?.();
    playCurrent();
  };
  miniSeek.oninput = () => { seeking = true; };
  miniSeek.onchange = () => {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (current()?.duration || 0);
    if (dur > 0) audio.currentTime = (Number(miniSeek.value) / 100) * dur;
    seeking = false;
    syncUi();
  };
  miniVol.oninput = () => {
    if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null; }
    audio.volume = Math.max(0, Math.min(1, Number(miniVol.value)));
    syncVolumeInputs(audio.volume);
  };

  return {
    load(list = []) {
      const nextTracks = Array.isArray(list) ? list.filter((t) => t?.url) : [];
      const curUrl = current()?.url;
      tracks = nextTracks;
      if (!tracks.length) {
        updateHeader();
        return;
      }
      index = Math.min(index, tracks.length - 1);
      syncVolumeInputs(audio.volume);
      updateHeader();
      // Preserve current playing audio instance and position when list matches.
      if (!audio.getAttribute("src") || (curUrl && curUrl !== tracks[index]?.url)) {
        loadCurrentSource(false);
      } else {
        syncUi();
      }
    },
    hasTracks: () => tracks.length > 0,
    getTrackCount: () => tracks.length,
    isComplete: () => completedAll,
    play: () => playCurrent(),
    enterBackgroundMode({ autoPlay = false } = {}) {
      visible = true;
      miniBar.hidden = tracks.length === 0;
      syncVolumeInputs(audio.volume);
      updateHeader();
      if (autoPlay && tracks.length > 0 && audio.paused && !completedAll) {
        playCurrent();
      } else if (tracks.length > 0 && !audio.paused && audio.volume > 0.7) {
        fadeVolumeTo(0.65);
      }
      syncUi();
    },
    leaveBackgroundMode() {
      visible = false;
      miniBar.hidden = true;
    },
    pause() { audio.pause(); },
    stop() { audio.pause(); audio.currentTime = 0; completedAll = false; syncUi(); },
    isPlaying: () => !audio.paused,
    destroy() {
      alive = false;
      if (fadeTimer) clearInterval(fadeTimer);
      audio.pause();
      audio.removeAttribute("src");
      if (root) root.textContent = "";
      miniRoot.textContent = "";
    }
  };
}

// ─── INTEGRATED CINEMATIC MEMORY THEATRE (INDEPENDENT AUTO PRESENTATION) ───
const THEATRE_INTRO_TEXT =
  "Some moments are too special to be forgotten. And some memories deserve to be experienced again.";

const REVEAL_VARIANTS = ["is-variant-fade", "is-variant-dissolve", "is-variant-focus"];

export function createPhotoGallery(
  root,
  {
    photos = [],
    finalMessage = "",
    showIntro = true,
    timing = {},
    onSequenceComplete = () => {}
  } = {}
) {
  const cfg = { ...MEMORY_TIMING, ...timing };
  const validPhotos = Array.isArray(photos) ? photos.filter((p) => p?.url) : [];
  const trimmedFinal = String(finalMessage || "").trim();
  const prefersReduced =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;

  let idx = 0;
  let loadToken = 0;
  let activeUrl = "";
  let prevUrl = "";
  let introTimer = null;
  let introDone = false;
  let finalTimer = null;
  let captionTimer = null;
  let sweepTimer = null;
  let autoTimer = null;
  let currentDurationMs = cfg.normalPhotoMs;
  let remainingMs = cfg.normalPhotoMs;
  let photoPaused = false;      // independent from music playback!
  let currentPhotoFailed = false;
  let currentPhotoLoaded = false;
  let closingShown = false;
  let sequenceCompleted = false;
  let touchStartX = null;
  let touchStartY = null;
  let lightboxOpen = false;
  let alive = true;

  const markSequenceComplete = () => {
    if (sequenceCompleted) return;
    sequenceCompleted = true;
    onSequenceComplete();
  };

  const durationForPhoto = (p, index) => {
    const isFinal = index === validPhotos.length - 1;
    if (typeof p?.displaySeconds === "number" && Number.isFinite(p.displaySeconds)) {
      const customMs = Math.max(4, Math.min(30, p.displaySeconds)) * 1000;
      return isFinal ? Math.max(customMs, cfg.finalPhotoMs) : customMs;
    }
    if (isFinal) return cfg.finalPhotoMs;
    if (p?.meaningful) return cfg.meaningfulPhotoMs;
    return cfg.normalPhotoMs;
  };

  const starMarkup = [
    [8, 12, 2.2, 0],
    [19, 34, 1.8, 1.2],
    [32, 16, 2.4, 2.1],
    [76, 14, 2.1, 0.7],
    [88, 30, 2.6, 1.9],
    [14, 72, 1.9, 2.6],
    [84, 68, 2.2, 0.4],
    [65, 86, 1.8, 1.7],
    [27, 88, 2.0, 2.9],
    [52, 9, 1.7, 1.5]
  ]
    .map(
      ([x, y, s, delay]) =>
        `<i style="--px:${x}%;--py:${y}%;--ps:${s}px;--pd:${delay}s"></i>`
    )
    .join("");

  root.innerHTML = `
    <div class="memory-theatre" data-theatre>
      <div class="theatre-atmosphere" aria-hidden="true">
        <div class="theatre-glow"></div>
        <div class="theatre-particles">${starMarkup}</div>
        <img class="theatre-echo" data-echo alt="" aria-hidden="true" referrerpolicy="no-referrer" hidden>
      </div>

      <div class="theatre-intro" data-intro hidden role="dialog" aria-modal="false" aria-label="Memory Theatre Introduction">
        <div class="theatre-intro-inner">
          <p class="theatre-intro-kicker">Memory Theatre</p>
          <p class="theatre-intro-quote">${THEATRE_INTRO_TEXT}</p>
          <button type="button" class="quiet theatre-intro-skip" data-skip-intro>Begin</button>
        </div>
      </div>

      <div class="theatre-content" data-content>
        <div class="theatre-empty" data-empty hidden>
          <p class="theatre-empty-title">Your Memory Theatre is ready</p>
          <p class="theatre-empty-sub">No photographs have been added to this moment yet.</p>
        </div>

        <div class="theatre-stage" data-stage hidden>
          <div class="theatre-topbar">
            <p class="theatre-counter" data-counter aria-live="polite"></p>
            <p class="theatre-final-label" data-final-label hidden>Final Memory</p>
          </div>

          <div class="theatre-frame-shell" data-frame-shell>
            <button type="button" class="theatre-frame" data-frame aria-label="Enlarge photograph">
              <span class="theatre-loader" data-loader aria-hidden="true">
                <span class="theatre-loader-shimmer"></span>
              </span>
              <img class="theatre-img" data-img alt="Memory photograph" referrerpolicy="no-referrer" decoding="async" loading="eager">
              <span class="theatre-sweep" aria-hidden="true"></span>
            </button>
            <div class="theatre-error" data-error hidden>
              <p>This photograph couldn’t be displayed right now.</p>
              <button type="button" class="quiet theatre-retry-btn" data-retry-photo>Retry</button>
            </div>
          </div>

          <div class="theatre-progress-track" data-progress-track aria-hidden="true">
            <span class="theatre-progress-fill" data-progress-fill></span>
          </div>

          <p class="theatre-caption" data-caption hidden></p>
          <p class="theatre-zoom-hint" data-zoom-hint aria-hidden="true">Tap photograph to view larger</p>

          <div class="theatre-nav" data-nav>
            <button type="button" class="quiet theatre-nav-btn" data-prev aria-label="Previous photograph">← Prev</button>
            <button type="button" class="quiet theatre-pause-btn" data-photo-toggle aria-pressed="false" aria-label="Pause automatic photograph transitions">Pause photos</button>
            <button type="button" class="quiet theatre-nav-btn" data-next aria-label="Next photograph">Next →</button>
          </div>

          <div class="theatre-dots-row">
            <div class="theatre-dots" data-dots aria-label="Choose a photograph"></div>
            <button type="button" class="quiet theatre-closing-trigger" data-reveal-closing hidden>View closing note</button>
          </div>
        </div>

        <article class="final-message-card theatre-final-card" data-final-card hidden>
          <p class="final-eyebrow">A Closing Note For You</p>
          <p class="final-text" data-final-text lang="en"></p>
        </article>

        <p class="theatre-waiting-music" data-waiting-music hidden>Staying with this memory until your music finishes…</p>
      </div>

      <div class="theatre-lightbox" data-lightbox hidden role="dialog" aria-modal="true" aria-label="Enlarged photograph view">
        <button type="button" class="theatre-lightbox-close" data-lb-close aria-label="Close enlarged view">✕</button>
        <div class="theatre-lightbox-stage" data-lb-stage>
          <img class="theatre-lightbox-img" data-lb-img alt="Enlarged memory photograph" referrerpolicy="no-referrer">
          <p class="theatre-lightbox-caption" data-lb-caption hidden></p>
        </div>
        <div class="theatre-lightbox-nav" data-lb-nav>
          <button type="button" class="quiet theatre-lb-btn" data-lb-prev aria-label="Previous photograph">←</button>
          <span class="theatre-lb-counter" data-lb-counter></span>
          <button type="button" class="quiet theatre-lb-btn" data-lb-next aria-label="Next photograph">→</button>
        </div>
      </div>
    </div>`;

  const q = (s) => root.querySelector(s);
  const theatre = q("[data-theatre]");
  const echoImg = q("[data-echo]");
  const introEl = q("[data-intro]");
  const skipIntroBtn = q("[data-skip-intro]");
  const contentEl = q("[data-content]");
  const emptyEl = q("[data-empty]");
  const stageEl = q("[data-stage]");
  const counterEl = q("[data-counter]");
  const finalLabelEl = q("[data-final-label]");
  const frameEl = q("[data-frame]");
  const loaderEl = q("[data-loader]");
  const imgEl = q("[data-img]");
  const errorEl = q("[data-error]");
  const retryPhotoBtn = q("[data-retry-photo]");
  const progressTrack = q("[data-progress-track]");
  const progressFill = q("[data-progress-fill]");
  const captionEl = q("[data-caption]");
  const zoomHintEl = q("[data-zoom-hint]");
  const photoToggleBtn = q("[data-photo-toggle]");
  const dotsEl = q("[data-dots]");
  const revealClosingBtn = q("[data-reveal-closing]");
  const prevBtn = q("[data-prev]");
  const nextBtn = q("[data-next]");
  const finalCard = q("[data-final-card]");
  const finalText = q("[data-final-text]");
  const waitingMusicEl = q("[data-waiting-music]");
  const lightboxEl = q("[data-lightbox]");
  const lbClose = q("[data-lb-close]");
  const lbStage = q("[data-lb-stage]");
  const lbImg = q("[data-lb-img]");
  const lbCaption = q("[data-lb-caption]");
  const lbNav = q("[data-lb-nav]");
  const lbPrev = q("[data-lb-prev]");
  const lbNext = q("[data-lb-next]");
  const lbCounter = q("[data-lb-counter]");

  const clearTimer = (t) => { if (t) clearTimeout(t); return null; };
  const stopAutoLoop = () => {
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
  };

  function updateProgressBar() {
    if (!progressFill) return;
    if (!validPhotos.length || currentDurationMs <= 0) {
      progressFill.style.transform = "scaleX(0)";
      return;
    }
    const elapsed = Math.max(0, currentDurationMs - remainingMs);
    const ratio = Math.max(0, Math.min(1, elapsed / currentDurationMs));
    progressFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
  }

  function syncPauseButton() {
    const isFinalAndDone = idx === validPhotos.length - 1 && (closingShown || !trimmedFinal);
    if (validPhotos.length <= 1 && (!trimmedFinal || closingShown)) {
      photoToggleBtn.hidden = true;
      progressTrack.hidden = true;
      return;
    }
    photoToggleBtn.hidden = false;
    progressTrack.hidden = isFinalAndDone || currentPhotoFailed;
    photoToggleBtn.setAttribute("aria-pressed", String(photoPaused));
    photoToggleBtn.textContent = photoPaused ? "Resume photos" : "Pause photos";
    photoToggleBtn.setAttribute(
      "aria-label",
      photoPaused ? "Resume automatic photograph transitions" : "Pause automatic photograph transitions"
    );
    photoToggleBtn.disabled = isFinalAndDone;
  }

  function revealClosingMessage() {
    finalTimer = clearTimer(finalTimer);
    if (trimmedFinal) {
      closingShown = true;
      finalCard.hidden = false;
      finalText.textContent = trimmedFinal;
      revealClosingBtn.hidden = true;
      requestAnimationFrame(() => finalCard.classList.add("is-revealed"));
    }
    stopAutoLoop();
    remainingMs = 0;
    updateProgressBar();
    syncPauseButton();
    markSequenceComplete();
  }

  function startAutoLoop() {
    stopAutoLoop();
    if (!alive || !introDone || photoPaused || lightboxOpen || currentPhotoFailed || !currentPhotoLoaded) return;
    if (!validPhotos.length) return;
    const isFinal = idx === validPhotos.length - 1;
    if (isFinal && sequenceCompleted) return;

    autoTimer = setInterval(() => {
      if (!alive || !introDone || photoPaused || lightboxOpen || currentPhotoFailed || !currentPhotoLoaded) {
        stopAutoLoop();
        return;
      }
      remainingMs = Math.max(0, remainingMs - cfg.tickMs);
      updateProgressBar();
      if (remainingMs <= 0) {
        stopAutoLoop();
        if (idx < validPhotos.length - 1) {
          show(idx + 1, { resetTimer: true });
        } else {
          // Final photograph completed its extended moment — reveal closing note and notify coordinator!
          revealClosingMessage();
        }
      }
    }, cfg.tickMs);
  }

  function resetPhotoTimer(targetIdx) {
    currentDurationMs = durationForPhoto(validPhotos[targetIdx], targetIdx);
    remainingMs = currentDurationMs;
    updateProgressBar();
  }

  function preloadNeighbor(targetIdx) {
    if (targetIdx < 0 || targetIdx >= validPhotos.length) return;
    const url = validPhotos[targetIdx]?.url;
    if (!url) return;
    const pre = new Image();
    pre.referrerPolicy = "no-referrer";
    pre.src = url;
  }

  function updateLightboxContent() {
    if (!lightboxOpen || !validPhotos.length) return;
    const p = validPhotos[idx];
    lbImg.src = p.url;
    lbImg.alt = p.caption ? p.caption : `Memory ${idx + 1}`;
    const cap = String(p.caption || "").trim();
    lbCaption.textContent = cap;
    lbCaption.hidden = !cap;
    lbCounter.textContent = `${idx + 1} / ${validPhotos.length}`;
    lbNav.hidden = validPhotos.length <= 1;
    lbPrev.disabled = idx === 0;
    lbNext.disabled = idx === validPhotos.length - 1;
  }

  function openLightbox() {
    if (!validPhotos.length || currentPhotoFailed || !imgEl.getAttribute("src")) return;
    lightboxOpen = true;
    stopAutoLoop(); // pauses automatic photo transition while zoomed, keeps music playing!
    lightboxEl.hidden = false;
    updateLightboxContent();
    requestAnimationFrame(() => lightboxEl.classList.add("is-open"));
    lbClose.focus?.({ preventScroll: true });
  }

  function closeLightbox() {
    if (!lightboxOpen) return;
    lightboxOpen = false;
    lightboxEl.classList.remove("is-open");
    if (prefersReduced) {
      lightboxEl.hidden = true;
    } else {
      setTimeout(() => {
        if (!lightboxOpen && alive) lightboxEl.hidden = true;
      }, 240);
    }
    frameEl.focus?.({ preventScroll: true });
    if (!photoPaused) startAutoLoop();
  }

  function updateFinalState(isFinal) {
    finalTimer = clearTimer(finalTimer);
    theatre.classList.toggle("is-final-moment", isFinal);
    frameEl.classList.toggle("is-final-photo", isFinal);
    finalLabelEl.hidden = !isFinal || validPhotos.length <= 1;

    if (!trimmedFinal) {
      closingShown = false;
      finalCard.hidden = true;
      finalCard.classList.remove("is-revealed");
      revealClosingBtn.hidden = true;
      return;
    }

    if (isFinal) {
      revealClosingBtn.hidden = closingShown;
      if (!closingShown) {
        finalCard.classList.remove("is-revealed");
        finalCard.hidden = true;
      }
    } else {
      closingShown = false;
      finalCard.classList.remove("is-revealed");
      finalCard.hidden = true;
      revealClosingBtn.hidden = true;
    }
  }

  function show(nextIdx, { forceReload = false, resetTimer = true } = {}) {
    if (!validPhotos.length) return;
    const clamped = Math.max(0, Math.min(validPhotos.length - 1, nextIdx));
    if (!forceReload && clamped === idx && activeUrl === validPhotos[clamped].url && !resetTimer) {
      updateFinalState(clamped === validPhotos.length - 1);
      syncPauseButton();
      return;
    }

    stopAutoLoop();
    const token = ++loadToken;
    const p = validPhotos[clamped];
    const isFinal = clamped === validPhotos.length - 1;
    const previousValidUrl = activeUrl && activeUrl !== p.url ? activeUrl : prevUrl;

    idx = clamped;
    currentPhotoFailed = false;
    currentPhotoLoaded = false;
    errorEl.hidden = true;
    frameEl.hidden = false;
    loaderEl.hidden = false;
    zoomHintEl.classList.remove("is-visible");

    if (previousValidUrl) {
      prevUrl = previousValidUrl;
      echoImg.hidden = false;
      echoImg.src = previousValidUrl;
      requestAnimationFrame(() => echoImg.classList.add("is-visible"));
    }

    for (const v of REVEAL_VARIANTS) frameEl.classList.remove(v);
    frameEl.classList.add(REVEAL_VARIANTS[clamped % REVEAL_VARIANTS.length]);
    frameEl.classList.remove("is-loaded", "is-sweeping");
    imgEl.classList.remove("is-visible");

    captionTimer = clearTimer(captionTimer);
    captionEl.classList.remove("is-visible");
    const cap = String(p.caption || "").trim();
    captionEl.textContent = cap;
    captionEl.hidden = !cap;

    counterEl.textContent = `${clamped + 1} / ${validPhotos.length}`;
    prevBtn.disabled = clamped === 0;
    nextBtn.disabled = clamped === validPhotos.length - 1;
    dotsEl.hidden = validPhotos.length <= 1;
    [...dotsEl.children].forEach((dot, i) => {
      dot.classList.toggle("is-active", i === clamped);
      dot.setAttribute("aria-current", i === clamped ? "true" : "false");
    });

    if (clamped !== validPhotos.length - 1) closingShown = false;
    resetPhotoTimer(clamped);
    updateFinalState(isFinal);
    syncPauseButton();
    if (lightboxOpen) updateLightboxContent();

    const loader = new Image();
    loader.referrerPolicy = "no-referrer";
    loader.onload = () => {
      if (!alive || token !== loadToken) return;
      activeUrl = p.url;
      currentPhotoLoaded = true;
      currentPhotoFailed = false;
      imgEl.src = p.url;
      imgEl.alt = cap || `Memory photograph ${clamped + 1}`;
      loaderEl.hidden = true;
      errorEl.hidden = true;
      requestAnimationFrame(() => {
        if (!alive || token !== loadToken) return;
        imgEl.classList.add("is-visible");
        frameEl.classList.add("is-loaded");
        zoomHintEl.classList.add("is-visible");
        if (!prefersReduced) {
          sweepTimer = clearTimer(sweepTimer);
          frameEl.classList.add("is-sweeping");
          sweepTimer = setTimeout(() => frameEl.classList.remove("is-sweeping"), isFinal ? 1400 : 950);
        }
        if (cap) {
          captionTimer = setTimeout(() => {
            if (alive && token === loadToken) captionEl.classList.add("is-visible");
          }, prefersReduced ? 0 : 280);
        }
      });
      preloadNeighbor(clamped + 1);
      preloadNeighbor(clamped - 1);
      syncPauseButton();
      if (introDone && !photoPaused && !lightboxOpen) startAutoLoop();
    };
    loader.onerror = () => {
      if (!alive || token !== loadToken) return;
      loaderEl.hidden = true;
      currentPhotoLoaded = false;
      currentPhotoFailed = true;
      stopAutoLoop();
      imgEl.removeAttribute("src");
      frameEl.hidden = true;
      errorEl.hidden = false;
      zoomHintEl.classList.remove("is-visible");
      syncPauseButton();
    };
    loader.src = p.url;
  }

  function finishIntro() {
    if (introDone) return;
    introDone = true;
    introTimer = clearTimer(introTimer);
    introEl.classList.remove("is-active");
    introEl.classList.add("is-exiting");
    const hideDelay = prefersReduced ? 0 : 520;
    setTimeout(() => {
      if (!alive) return;
      introEl.hidden = true;
      introEl.classList.remove("is-exiting");
      contentEl.classList.add("is-visible");
      if (currentPhotoLoaded && !photoPaused && !lightboxOpen) startAutoLoop();
    }, hideDelay);
    if (validPhotos.length > 0 && !activeUrl) show(0, { resetTimer: true });
  }

  function startIntroIfNeeded() {
    if (!showIntro || validPhotos.length === 0 || prefersReduced) {
      introDone = true;
      introEl.hidden = true;
      contentEl.classList.add("is-visible");
      if (validPhotos.length > 0) show(0, { resetTimer: true });
      return;
    }
    contentEl.classList.remove("is-visible");
    introEl.hidden = false;
    requestAnimationFrame(() => introEl.classList.add("is-active"));
    // Preload Photo 1 right during the intro so it appears instantly when the veil lifts.
    show(0, { resetTimer: true });
    introTimer = setTimeout(finishIntro, cfg.introMs);
  }

  const togglePhotoPause = () => {
    photoPaused = !photoPaused;
    if (photoPaused) stopAutoLoop();
    else startAutoLoop();
    syncPauseButton();
  };

  const onKeyDown = (e) => {
    if (!alive) return;
    const onGalleryScreen = document.body?.dataset?.screen === "gallery";
    if (!onGalleryScreen && !lightboxOpen) return;
    if (e.key === "Escape" && lightboxOpen) {
      e.preventDefault();
      closeLightbox();
      return;
    }
    if (!validPhotos.length) return;
    if (e.key === "ArrowLeft" && idx > 0) {
      e.preventDefault();
      show(idx - 1, { resetTimer: true });
    } else if (e.key === "ArrowRight" && idx < validPhotos.length - 1) {
      e.preventDefault();
      show(idx + 1, { resetTimer: true });
    }
  };

  if (validPhotos.length > 0) {
    emptyEl.hidden = true;
    stageEl.hidden = false;

    validPhotos.forEach((_, i) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "theatre-dot";
      dot.setAttribute("aria-label", `Photograph ${i + 1}`);
      dot.onclick = () => show(i, { resetTimer: true });
      dotsEl.append(dot);
    });

    prevBtn.onclick = () => show(idx - 1, { resetTimer: true });
    nextBtn.onclick = () => show(idx + 1, { resetTimer: true });
    photoToggleBtn.onclick = togglePhotoPause;
    revealClosingBtn.onclick = revealClosingMessage;
    retryPhotoBtn.onclick = () => show(idx, { forceReload: true, resetTimer: true });
    frameEl.onclick = openLightbox;
    skipIntroBtn.onclick = finishIntro;
    introEl.addEventListener("click", (e) => {
      if (e.target === introEl || introEl.contains(e.target)) finishIntro();
    });

    stageEl.addEventListener(
      "touchstart",
      (e) => {
        const t = e.changedTouches?.[0];
        touchStartX = t?.clientX ?? null;
        touchStartY = t?.clientY ?? null;
      },
      { passive: true }
    );
    stageEl.addEventListener(
      "touchend",
      (e) => {
        if (touchStartX === null || touchStartY === null) return;
        const t = e.changedTouches?.[0];
        const dx = (t?.clientX ?? touchStartX) - touchStartX;
        const dy = (t?.clientY ?? touchStartY) - touchStartY;
        touchStartX = null;
        touchStartY = null;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.3) {
          if (dx < 0 && idx < validPhotos.length - 1) show(idx + 1, { resetTimer: true });
          else if (dx > 0 && idx > 0) show(idx - 1, { resetTimer: true });
        }
      },
      { passive: true }
    );

    lbClose.onclick = closeLightbox;
    lbPrev.onclick = (e) => { e.stopPropagation(); if (idx > 0) show(idx - 1, { resetTimer: true }); };
    lbNext.onclick = (e) => { e.stopPropagation(); if (idx < validPhotos.length - 1) show(idx + 1, { resetTimer: true }); };
    lightboxEl.onclick = (e) => {
      if (e.target === lightboxEl || e.target === lbStage) closeLightbox();
    };
    window.addEventListener("keydown", onKeyDown);

    startIntroIfNeeded();
  } else {
    stageEl.hidden = true;
    introEl.hidden = true;
    emptyEl.hidden = false;
    contentEl.classList.add("is-visible");
    if (trimmedFinal) {
      closingShown = true;
      finalCard.hidden = false;
      finalText.textContent = trimmedFinal;
      finalCard.classList.add("is-revealed");
    }
    // No photographs to wait for — immediately signal photo sequence complete.
    setTimeout(() => { if (alive) markSequenceComplete(); }, 0);
  }

  return {
    pause() {
      photoPaused = true;
      stopAutoLoop();
      syncPauseButton();
    },
    resume() {
      photoPaused = false;
      startAutoLoop();
      syncPauseButton();
    },
    setWaitingForMusic(waiting) {
      if (waitingMusicEl) waitingMusicEl.hidden = !waiting;
    },
    isPaused: () => photoPaused,
    isSequenceComplete: () => sequenceCompleted,
    getCurrentIndex: () => idx,
    destroy() {
      alive = false;
      stopAutoLoop();
      introTimer = clearTimer(introTimer);
      finalTimer = clearTimer(finalTimer);
      captionTimer = clearTimer(captionTimer);
      sweepTimer = clearTimer(sweepTimer);
      window.removeEventListener("keydown", onKeyDown);
      root.textContent = "";
    }
  };
}

// ─── STEP 6: DEDICATED FINAL PERSONAL VIDEO STAGE ───
// Plays strictly after BOTH photos and music have finished. Never sits beneath or alongside photos.
export function createVideoStage(root, { videos = [], autoPlay = true, onAllComplete = () => {}, beforePlay = () => {} } = {}) {
  const validVideos = Array.isArray(videos) ? videos.filter((v) => v?.url) : [];
  if (!validVideos.length) {
    root.innerHTML = `<div class="video-empty"><p>No personal video was added for this invitation.</p></div>`;
    return {
      pause() {},
      replay() {},
      destroy() { root.textContent = ""; }
    };
  }

  root.innerHTML = `
    <div class="video-stage">
      <div class="video-card">
        <video class="video-stage-el" data-vid playsinline webkit-playsinline preload="auto" controls></video>
        <div class="video-autoplay-overlay" data-overlay hidden>
          <p class="video-autoplay-title">Your final video is ready</p>
          <p class="video-autoplay-sub">Tap below to play with sound.</p>
          <button type="button" class="gold" data-tap-play>Tap to play your video</button>
        </div>
        <div class="video-error-box" data-err hidden>
          <p data-err-text>This video couldn’t play right now. Check your internet and try again.</p>
          <button type="button" class="gold" data-retry>Retry video</button>
        </div>
      </div>
      <div class="video-controls-bar">
        <div class="video-meta-row">
          <span data-counter></span>
          <span data-clock>0:00 / 0:00</span>
        </div>
        <p class="video-status" data-status role="status"></p>
        <div class="video-actions">
          <button type="button" class="quiet" data-prev hidden>← Previous</button>
          <button type="button" class="gold" data-toggle>Play</button>
          <button type="button" class="quiet" data-replay hidden>Replay</button>
          <button type="button" class="quiet" data-fullscreen>Fullscreen</button>
          <button type="button" class="quiet" data-next hidden>Next →</button>
        </div>
      </div>
    </div>`;

  const q = (s) => root.querySelector(s);
  const videoEl = q("[data-vid]");
  const overlayEl = q("[data-overlay]");
  const tapPlayBtn = q("[data-tap-play]");
  const errBox = q("[data-err]");
  const errText = q("[data-err-text]");
  const retryBtn = q("[data-retry]");
  const counterEl = q("[data-counter]");
  const clockEl = q("[data-clock]");
  const statusEl = q("[data-status]");
  const prevBtn = q("[data-prev]");
  const toggleBtn = q("[data-toggle]");
  const replayBtn = q("[data-replay]");
  const fullscreenBtn = q("[data-fullscreen]");
  const nextBtn = q("[data-next]");

  videoEl.setAttribute("playsinline", "");
  videoEl.setAttribute("webkit-playsinline", "");
  videoEl.controls = true;
  videoEl.muted = false;

  let idx = 0;
  let alive = true;
  let failed = false;
  let allDone = false;
  let frameCheckTimer = null;

  const say = (t) => { statusEl.textContent = t; };
  const clearFrameCheck = () => {
    if (frameCheckTimer) {
      clearTimeout(frameCheckTimer);
      frameCheckTimer = null;
    }
  };

  const failVideo = (message) => {
    if (!alive) return;
    clearFrameCheck();
    failed = true;
    try { videoEl.pause(); } catch {}
    overlayEl.hidden = true;
    errBox.hidden = false;
    errText.textContent = message;
    say("");
    syncMeta();
  };

  const verifyVisualFrames = () => {
    if (!alive || failed) return;
    if (videoEl.readyState >= 2 && (videoEl.videoWidth === 0 || videoEl.videoHeight === 0)) {
      failVideo("This video’s picture could not be displayed on this browser (audio-only stream or unsupported codec such as HEVC). Re-upload as standard H.264 MP4 or tap Retry.");
    }
  };

  const syncMeta = () => {
    counterEl.textContent = validVideos.length > 1 ? `Video ${idx + 1} of ${validVideos.length}` : "Personal Video";
    prevBtn.hidden = validVideos.length <= 1;
    nextBtn.hidden = validVideos.length <= 1;
    prevBtn.disabled = idx === 0;
    nextBtn.disabled = idx >= validVideos.length - 1;
    const dur = Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : (validVideos[idx]?.duration || 0);
    clockEl.textContent = `${formatClock(videoEl.currentTime || 0)} / ${formatClock(dur)}`;
    if (videoEl.ended) {
      toggleBtn.textContent = "Play again";
      replayBtn.hidden = false;
    } else if (videoEl.paused) {
      toggleBtn.textContent = videoEl.currentTime > 0 ? "Resume" : "Play";
    } else {
      toggleBtn.textContent = "Pause";
    }
  };

  async function tryPlay() {
    if (!alive || failed) return;
    beforePlay();
    videoEl.muted = false;
    try {
      await videoEl.play();
      if (!failed) {
        overlayEl.hidden = true;
        say("");
      }
      syncMeta();
    } catch (err) {
      if (err?.name === "NotAllowedError") {
        overlayEl.hidden = false;
        say("Tap to start your video with sound.");
      } else {
        failVideo("This video couldn’t play right now. Check your internet and tap Retry.");
      }
      syncMeta();
    }
  }

  function loadIndex(nextIdx, shouldPlay = true) {
    clearFrameCheck();
    idx = Math.max(0, Math.min(validVideos.length - 1, nextIdx));
    failed = false;
    errBox.hidden = true;
    overlayEl.hidden = true;
    replayBtn.hidden = true;
    const item = validVideos[idx];
    say("Loading video…");
    videoEl.muted = false;
    videoEl.src = item.url;
    videoEl.load?.();
    syncMeta();
    if (shouldPlay) tryPlay();
    else say("");
  }

  videoEl.onloadedmetadata = syncMeta;
  videoEl.onloadeddata = () => {
    syncMeta();
    verifyVisualFrames();
  };
  videoEl.ontimeupdate = syncMeta;
  videoEl.onwaiting = () => { if (!failed) say("Buffering…"); };
  videoEl.onplaying = () => {
    if (failed) { try { videoEl.pause(); } catch {} return; }
    errBox.hidden = true;
    overlayEl.hidden = true;
    say("");
    syncMeta();
    clearFrameCheck();
    frameCheckTimer = setTimeout(verifyVisualFrames, 650);
  };
  videoEl.onpause = () => {
    clearFrameCheck();
    syncMeta();
  };
  videoEl.onerror = () => {
    if (!alive || !videoEl.getAttribute("src")) return;
    failVideo("This video couldn’t load right now. Check your internet connection and tap Retry.");
  };
  videoEl.onended = () => {
    clearFrameCheck();
    if (failed) return;
    syncMeta();
    if (idx < validVideos.length - 1) {
      loadIndex(idx + 1, true);
    } else {
      say("Thank you for watching. You can replay anytime.");
      replayBtn.hidden = false;
      if (!allDone) {
        allDone = true;
        onAllComplete();
      }
    }
  };

  tapPlayBtn.onclick = () => tryPlay();
  retryBtn.onclick = () => loadIndex(idx, true);
  toggleBtn.onclick = () => {
    if (failed) {
      loadIndex(idx, true);
    } else if (videoEl.ended) {
      videoEl.currentTime = 0;
      tryPlay();
    } else if (videoEl.paused) {
      tryPlay();
    } else {
      videoEl.pause();
    }
  };
  replayBtn.onclick = () => {
    allDone = false;
    loadIndex(0, true);
  };
  fullscreenBtn.onclick = () => {
    if (videoEl.requestFullscreen) videoEl.requestFullscreen().catch(() => {});
    else if (videoEl.webkitEnterFullscreen) { try { videoEl.webkitEnterFullscreen(); } catch {} }
    else if (videoEl.webkitRequestFullscreen) { try { videoEl.webkitRequestFullscreen(); } catch {} }
  };
  prevBtn.onclick = () => loadIndex(idx - 1, true);
  nextBtn.onclick = () => loadIndex(idx + 1, true);

  loadIndex(0, autoPlay);

  return {
    pause() { clearFrameCheck(); videoEl.pause(); },
    replay() { loadIndex(0, true); },
    destroy() {
      alive = false;
      clearFrameCheck();
      videoEl.pause();
      videoEl.removeAttribute("src");
      root.textContent = "";
    }
  };
}
