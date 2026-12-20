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

// ─── STAGE 4: CREATOR'S PERSONAL VOICE MESSAGE ───
export function createVoiceMessagePlayer(root, { onComplete = () => {}, beforePlay = () => {} } = {}) {
  root.innerHTML = `
    <div class="stage-card voice-msg-card">
      <div class="wave" aria-hidden="true">${"<i></i>".repeat(48)}</div>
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

  let voice = null, completed = false, seeking = false, alive = true;
  const say = (t) => { statusEl.textContent = t; };

  const syncUi = () => {
    const cur = audio.currentTime || 0;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (voice?.duration || 0);
    if (!seeking) seek.value = dur > 0 ? String(Math.min(100, (cur / dur) * 100)) : "0";
    elapsedEl.textContent = formatClock(cur);
    totalEl.textContent = formatClock(dur);
    const ratio = dur > 0 ? cur / dur : 0;
    bars.forEach((bar, i) => bar.classList.toggle("done", i / 48 < ratio));
  };

  audio.ontimeupdate = syncUi;
  audio.onloadedmetadata = syncUi;
  audio.onplaying = () => { playBtn.textContent = "Pause"; say(""); };
  audio.onpause = () => { if (!audio.ended && voice) playBtn.textContent = "Resume"; };
  audio.onerror = () => {
    if (!alive || !audio.getAttribute("src")) return;
    say("The voice message stopped playing. Check your internet and tap Try again.");
    playBtn.textContent = "Try again";
  };
  audio.onended = () => {
    syncUi();
    playBtn.textContent = "Play again";
    replayBtn.hidden = false;
    say("Thank you for listening. You can replay this anytime or continue below.");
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
      audio.currentTime = 0;
      await audio.play();
      say("");
    } catch {
      say("Could not replay right now. Try again.");
    }
  };

  seek.oninput = () => { seeking = true; };
  seek.onchange = () => {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (voice?.duration || 0);
    if (dur > 0) audio.currentTime = (Number(seek.value) / 100) * dur;
    seeking = false;
    syncUi();
  };
  volInput.oninput = () => { audio.volume = Number(volInput.value); };

  return {
    load(voiceObj, alreadyCompleted = false) {
      voice = voiceObj || null;
      completed = Boolean(alreadyCompleted);
      if (!voice?.url) {
        waveEl.hidden = true; seekRow.hidden = true; volRow.hidden = true;
        playBtn.hidden = true; replayBtn.hidden = true;
        say("No personal voice message has been uploaded yet. You can continue to the next part.");
        if (!completed) { completed = true; onComplete(); }
        return;
      }
      waveEl.hidden = false; seekRow.hidden = false; volRow.hidden = false;
      playBtn.hidden = false; playBtn.textContent = "Play message"; replayBtn.hidden = !completed;
      const peaks = Array.isArray(voice.peaks) ? voice.peaks : [];
      bars.forEach((bar, i) => bar.style.setProperty("--h", peaks[i] ?? 0.35));
      totalEl.textContent = formatClock(voice.duration || 0);
      if (audio.src !== voice.url) audio.src = voice.url;
      say(completed ? "You have heard his voice message. Replay it or continue below." : "Press Play to hear his actual voice message.");
      syncUi();
    },
    pause() { audio.pause(); },
    destroy() { alive = false; audio.pause(); audio.removeAttribute("src"); root.textContent = ""; }
  };
}

// ─── STAGE 5 + STAGE 6 PERSISTENT MUSIC EXPERIENCE ───
export function createMusicExperience({ root, miniRoot, onContinue = () => {}, beforePlay = () => {} } = {}) {
  root.innerHTML = `
    <div class="stage-card music-card">
      <p class="track-counter" data-counter>Track 1 of 1</p>
      <h2 class="track-title" data-title>Music</h2>
      <div class="seek-row">
        <span data-elapsed>0:00</span>
        <input type="range" class="seek-bar" data-seek min="0" max="100" step="0.1" value="0" aria-label="Music progress">
        <span data-total>0:00</span>
      </div>
      <p class="play-status" role="status" data-status></p>
      <div class="music-controls">
        <button type="button" class="quiet icon-btn" data-prev aria-label="Previous track">‹</button>
        <button type="button" class="gold" data-play>Play</button>
        <button type="button" class="quiet icon-btn" data-next aria-label="Next track">›</button>
        <button type="button" class="quiet" data-replay>Replay</button>
      </div>
      <button type="button" class="gold" data-retry hidden>Retry track</button>
      <label class="volume">Volume <input type="range" data-vol min="0" max="1" step="0.05" value="0.9"></label>
      <ul class="track-list" data-list></ul>
      <button type="button" class="gold continue-stage-btn" data-continue>Continue to Photos →</button>
    </div>`;

  miniRoot.innerHTML = `
    <div class="mini-music-bar" data-mini hidden>
      <div class="mini-top-row">
        <div class="mini-info">
          <span class="mini-label" data-mini-label>♪ Playing softly</span>
          <strong class="mini-title" data-mini-title>Music</strong>
        </div>
        <div class="mini-actions">
          <button type="button" class="quiet mini-btn" data-mini-toggle aria-label="Pause or resume music">Pause</button>
          <button type="button" class="quiet mini-btn" data-mini-next aria-label="Next track">›</button>
          <button type="button" class="quiet mini-btn" data-mini-stop aria-label="Stop music">Stop</button>
        </div>
      </div>
      <div class="mini-bottom-row">
        <label class="mini-volume">
          <span>Vol</span>
          <input type="range" data-mini-vol min="0" max="1" step="0.05" value="0.9" aria-label="Background music volume">
        </label>
        <p class="mini-status" data-mini-status role="status" hidden></p>
      </div>
    </div>`;

  const q = (s) => root.querySelector(s);
  const mq = (s) => miniRoot.querySelector(s);
  const audio = new Audio();
  audio.preload = "auto";
  audio.playsInline = true;
  audio.volume = 0.9;

  const counterEl = q("[data-counter]"), titleEl = q("[data-title]"), statusEl = q("[data-status]");
  const seek = q("[data-seek]"), elapsedEl = q("[data-elapsed]"), totalEl = q("[data-total]");
  const prevBtn = q("[data-prev]"), playBtn = q("[data-play]"), nextBtn = q("[data-next]");
  const replayBtn = q("[data-replay]"), retryBtn = q("[data-retry]"), volInput = q("[data-vol]");
  const listEl = q("[data-list]"), continueBtn = q("[data-continue]");

  const miniBar = mq("[data-mini]"), miniTitle = mq("[data-mini-title]"), miniLabel = mq("[data-mini-label]");
  const miniToggle = mq("[data-mini-toggle]"), miniNext = mq("[data-mini-next]"), miniStop = mq("[data-mini-stop]");
  const miniVol = mq("[data-mini-vol]"), miniStatus = mq("[data-mini-status]");

  let tracks = [], index = 0, seeking = false, alive = true, backgroundMode = false, failedTrack = false;
  let fadeTimer = null;

  const say = (t) => {
    statusEl.textContent = t;
    if (miniStatus) {
      miniStatus.textContent = t;
      miniStatus.hidden = !t;
    }
  };
  const current = () => tracks[index] || null;

  function renderList() {
    listEl.textContent = "";
    tracks.forEach((tr, i) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `track-item${i === index ? " is-active" : ""}`;
      btn.textContent = `${i + 1}. ${tr.title || tr.fileName || `Track ${i + 1}`}`;
      btn.onclick = () => selectTrack(i, true);
      li.append(btn);
      listEl.append(li);
    });
  }

  function updateHeader() {
    const tr = current();
    if (!tr) {
      counterEl.textContent = "No music tracks uploaded";
      titleEl.textContent = "Music Experience";
      miniTitle.textContent = "";
      miniBar.hidden = true;
      prevBtn.disabled = true; nextBtn.disabled = true; playBtn.disabled = true; replayBtn.disabled = true;
      return;
    }
    const label = tr.title || tr.fileName || `Track ${index + 1}`;
    counterEl.textContent = `Track ${index + 1} of ${tracks.length}`;
    titleEl.textContent = label;
    miniTitle.textContent = label;
    miniBar.hidden = !backgroundMode || !tracks.length;
    prevBtn.disabled = tracks.length <= 1 || index === 0;
    nextBtn.disabled = tracks.length <= 1 || index >= tracks.length - 1;
    miniNext.hidden = tracks.length <= 1;
    playBtn.disabled = false; replayBtn.disabled = false;
    renderList();
  }

  function syncVolumeInputs(val) {
    const formatted = String(Math.max(0, Math.min(1, val)).toFixed(2));
    volInput.value = formatted;
    if (miniVol) miniVol.value = formatted;
  }

  function syncUi() {
    const cur = audio.currentTime || 0;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (current()?.duration || 0);
    if (!seeking) seek.value = dur > 0 ? String(Math.min(100, (cur / dur) * 100)) : "0";
    elapsedEl.textContent = formatClock(cur);
    totalEl.textContent = formatClock(dur);
    const label = audio.paused ? "Play" : "Pause";
    playBtn.textContent = label;
    miniToggle.textContent = audio.paused ? "Play" : "Pause";
    if (miniLabel) {
      miniLabel.textContent = audio.paused
        ? (cur > 0 ? "Paused" : "♪ Soundtrack ready")
        : "♪ Playing softly";
    }
  }

  function loadCurrentSource(autoPlay = false) {
    const tr = current();
    failedTrack = false;
    retryBtn.hidden = true;
    if (!tr?.url) {
      failedTrack = true;
      say("This music track couldn’t be loaded. Please try again.");
      retryBtn.hidden = false;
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
    if (!tr?.url) return;
    beforePlay();
    if (audio.src !== tr.url) audio.src = tr.url;
    failedTrack = false;
    retryBtn.hidden = true;
    try {
      await audio.play();
      say("");
    } catch (err) {
      if (err?.name === "NotAllowedError") {
        say("Tap Play to listen to this track.");
      } else {
        failedTrack = true;
        retryBtn.hidden = false;
        say("This track could not play right now. Check your internet and tap Retry track.");
      }
    }
    syncUi();
  }

  function selectTrack(nextIdx, autoPlay = true) {
    if (nextIdx < 0 || nextIdx >= tracks.length) return;
    index = nextIdx;
    audio.currentTime = 0;
    loadCurrentSource(autoPlay);
  }

  function fadeVolumeTo(target) {
    if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null; }
    const start = audio.volume;
    const steps = 12;
    let step = 0;
    fadeTimer = setInterval(() => {
      step++;
      const val = start + ((target - start) * step) / steps;
      audio.volume = Math.max(0, Math.min(1, val));
      syncVolumeInputs(audio.volume);
      if (step >= steps) { clearInterval(fadeTimer); fadeTimer = null; }
    }, 60);
  }

  const handleVolumeInput = (val) => {
    if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null; }
    const clamped = Math.max(0, Math.min(1, Number(val)));
    audio.volume = clamped;
    syncVolumeInputs(clamped);
  };

  audio.ontimeupdate = syncUi;
  audio.onloadedmetadata = syncUi;
  audio.onplaying = () => { failedTrack = false; retryBtn.hidden = true; say(""); syncUi(); };
  audio.onpause = syncUi;
  audio.onerror = () => {
    if (!alive || !audio.getAttribute("src")) return;
    failedTrack = true;
    retryBtn.hidden = false;
    say("This track failed to load. Check your connection and tap Retry track — it will not be skipped.");
    syncUi();
  };
  audio.onended = () => {
    // Never skip past a failed track; advance sequentially only when a real playback ends.
    if (failedTrack) return;
    if (index < tracks.length - 1) {
      selectTrack(index + 1, true);
    } else if (backgroundMode) {
      // Loop softly from Track 1 during photo gallery if she wants music while browsing.
      selectTrack(0, true);
    } else {
      say("All tracks finished. Replay anytime or continue to your photos.");
      syncUi();
    }
  };

  playBtn.onclick = () => (audio.paused ? playCurrent() : audio.pause());
  prevBtn.onclick = () => selectTrack(Math.max(0, index - 1), !audio.paused);
  nextBtn.onclick = () => selectTrack(Math.min(tracks.length - 1, index + 1), !audio.paused);
  replayBtn.onclick = () => { audio.currentTime = 0; playCurrent(); };
  retryBtn.onclick = () => { audio.src = current()?.url || ""; audio.load?.(); playCurrent(); };
  seek.oninput = () => { seeking = true; };
  seek.onchange = () => {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (current()?.duration || 0);
    if (dur > 0) audio.currentTime = (Number(seek.value) / 100) * dur;
    seeking = false;
    syncUi();
  };
  volInput.oninput = () => handleVolumeInput(volInput.value);
  if (miniVol) miniVol.oninput = () => handleVolumeInput(miniVol.value);
  continueBtn.onclick = () => onContinue();

  miniToggle.onclick = () => (audio.paused ? playCurrent() : audio.pause());
  miniNext.onclick = () => selectTrack((index + 1) % tracks.length, true);
  miniStop.onclick = () => { audio.pause(); audio.currentTime = 0; syncUi(); };

  return {
    load(list = []) {
      tracks = Array.isArray(list) ? list.filter((t) => t?.url) : [];
      index = Math.min(index, Math.max(0, tracks.length - 1));
      if (!tracks.length) {
        updateHeader();
        say("No music tracks were added. Continue below to view your photos.");
        seek.disabled = true;
        return;
      }
      seek.disabled = false;
      updateHeader();
      // Only initialize source if not already playing this track URL (prevents restart on revisit).
      if (!audio.getAttribute("src")) loadCurrentSource(false);
    },
    hasTracks: () => tracks.length > 0,
    enterBackgroundMode() {
      backgroundMode = true;
      miniBar.hidden = tracks.length === 0;
      syncVolumeInputs(audio.volume);
      updateHeader();
      if (tracks.length > 0 && !audio.paused && audio.volume > 0.45) {
        fadeVolumeTo(0.42);
      }
      syncUi();
    },
    leaveBackgroundMode() {
      backgroundMode = false;
      miniBar.hidden = true;
    },
    pause() { audio.pause(); },
    stop() { audio.pause(); audio.currentTime = 0; },
    destroy() {
      alive = false;
      if (fadeTimer) clearInterval(fadeTimer);
      audio.pause(); audio.removeAttribute("src");
      root.textContent = ""; miniRoot.textContent = "";
    }
  };
}

// ─── STAGE 6: CINEMATIC MEMORY THEATRE (ONE PHOTOGRAPH AT A TIME) ───
const THEATRE_INTRO_TEXT =
  "Some moments are too special to be forgotten. And some memories deserve to be experienced again.";

const REVEAL_VARIANTS = ["is-variant-fade", "is-variant-dissolve", "is-variant-focus"];

export function createPhotoGallery(
  root,
  { photos = [], videos = [], finalMessage = "", showIntro = true, onVideoPlay = () => {} } = {}
) {
  const validPhotos = Array.isArray(photos) ? photos.filter((p) => p?.url) : [];
  const validVideos = Array.isArray(videos) ? videos.filter((v) => v?.url) : [];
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
  let touchStartX = null;
  let touchStartY = null;
  let lightboxOpen = false;
  let alive = true;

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
              <img class="theatre-img" data-img alt="Memory photograph" referrerpolicy="no-referrer" decoding="async">
              <span class="theatre-sweep" aria-hidden="true"></span>
            </button>
            <div class="theatre-error" data-error hidden>
              <p>This photograph couldn’t be displayed right now.</p>
              <button type="button" class="quiet theatre-retry-btn" data-retry-photo>Retry</button>
            </div>
          </div>

          <p class="theatre-caption" data-caption hidden></p>
          <p class="theatre-zoom-hint" data-zoom-hint aria-hidden="true">Tap photograph to view larger</p>

          <div class="theatre-nav" data-nav>
            <button type="button" class="quiet theatre-nav-btn" data-prev aria-label="Previous photograph">← Previous</button>
            <div class="theatre-dots" data-dots aria-label="Choose a photograph"></div>
            <button type="button" class="quiet theatre-nav-btn" data-next aria-label="Next photograph">Next →</button>
          </div>
        </div>

        <article class="final-message-card theatre-final-card" data-final-card hidden>
          <p class="final-eyebrow">A Closing Note For You</p>
          <p class="final-text" data-final-text lang="en"></p>
        </article>

        <div class="gallery-videos" data-videos hidden></div>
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
  const captionEl = q("[data-caption]");
  const zoomHintEl = q("[data-zoom-hint]");
  const dotsEl = q("[data-dots]");
  const prevBtn = q("[data-prev]");
  const nextBtn = q("[data-next]");
  const finalCard = q("[data-final-card]");
  const finalText = q("[data-final-text]");
  const videosBox = q("[data-videos]");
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
    if (!validPhotos.length || errorEl.hidden === false || !imgEl.getAttribute("src")) return;
    lightboxOpen = true;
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
  }

  function updateFinalState(isFinal) {
    finalTimer = clearTimer(finalTimer);
    theatre.classList.toggle("is-final-moment", isFinal);
    frameEl.classList.toggle("is-final-photo", isFinal);
    finalLabelEl.hidden = !isFinal || validPhotos.length <= 1;

    if (!trimmedFinal) {
      finalCard.hidden = true;
      finalCard.classList.remove("is-revealed");
      return;
    }

    if (isFinal) {
      finalCard.hidden = false;
      finalText.textContent = trimmedFinal;
      finalCard.classList.remove("is-revealed");
      const delay = prefersReduced ? 0 : 900;
      finalTimer = setTimeout(() => {
        if (!alive) return;
        finalCard.classList.add("is-revealed");
      }, delay);
    } else {
      finalCard.classList.remove("is-revealed");
      finalCard.hidden = true;
    }
  }

  function show(nextIdx, { forceReload = false } = {}) {
    if (!validPhotos.length) return;
    const clamped = Math.max(0, Math.min(validPhotos.length - 1, nextIdx));
    if (!forceReload && clamped === idx && activeUrl === validPhotos[clamped].url) {
      updateFinalState(clamped === validPhotos.length - 1);
      return;
    }

    const token = ++loadToken;
    const p = validPhotos[clamped];
    const isFinal = clamped === validPhotos.length - 1;
    const previousValidUrl = activeUrl && activeUrl !== p.url ? activeUrl : prevUrl;

    idx = clamped;
    errorEl.hidden = true;
    frameEl.hidden = false;
    loaderEl.hidden = false;
    zoomHintEl.classList.remove("is-visible");

    // Subtle blurred echo of the previous photograph behind the floating frame.
    if (previousValidUrl) {
      prevUrl = previousValidUrl;
      echoImg.hidden = false;
      echoImg.src = previousValidUrl;
      requestAnimationFrame(() => echoImg.classList.add("is-visible"));
    }

    // Rotate subtle compositor-only reveal transitions (slower/emotional on final photo).
    for (const v of REVEAL_VARIANTS) frameEl.classList.remove(v);
    frameEl.classList.add(REVEAL_VARIANTS[clamped % REVEAL_VARIANTS.length]);
    frameEl.classList.remove("is-loaded", "is-sweeping");
    imgEl.classList.remove("is-visible");

    // Caption resets smoothly and fades in gently below the frame.
    captionTimer = clearTimer(captionTimer);
    captionEl.classList.remove("is-visible");
    const cap = String(p.caption || "").trim();
    captionEl.textContent = cap;
    captionEl.hidden = !cap;

    // Navigation & counter updates (strictly recipient-controlled, never wraps past final photo).
    counterEl.textContent = `${clamped + 1} / ${validPhotos.length}`;
    prevBtn.disabled = clamped === 0;
    nextBtn.disabled = clamped === validPhotos.length - 1;
    dotsEl.hidden = validPhotos.length <= 1;
    [...dotsEl.children].forEach((dot, i) => {
      dot.classList.toggle("is-active", i === clamped);
      dot.setAttribute("aria-current", i === clamped ? "true" : "false");
    });

    updateFinalState(isFinal);
    if (lightboxOpen) updateLightboxContent();

    // Load target photo safely without stale race conditions.
    const loader = new Image();
    loader.referrerPolicy = "no-referrer";
    loader.onload = () => {
      if (!alive || token !== loadToken) return;
      activeUrl = p.url;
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
          sweepTimer = setTimeout(() => frameEl.classList.remove("is-sweeping"), isFinal ? 1300 : 950);
        }
        if (cap) {
          captionTimer = setTimeout(() => {
            if (alive && token === loadToken) captionEl.classList.add("is-visible");
          }, prefersReduced ? 0 : 280);
        }
      });
      // Quietly preload adjacent photographs.
      preloadNeighbor(clamped + 1);
      preloadNeighbor(clamped - 1);
    };
    loader.onerror = () => {
      if (!alive || token !== loadToken) return;
      loaderEl.hidden = true;
      imgEl.removeAttribute("src");
      frameEl.hidden = true;
      errorEl.hidden = false;
      zoomHintEl.classList.remove("is-visible");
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
    }, hideDelay);
    if (validPhotos.length > 0 && !activeUrl) show(0);
  }

  function startIntroIfNeeded() {
    if (!showIntro || validPhotos.length === 0 || prefersReduced) {
      introDone = true;
      introEl.hidden = true;
      contentEl.classList.add("is-visible");
      if (validPhotos.length > 0) show(0);
      return;
    }
    contentEl.classList.remove("is-visible");
    introEl.hidden = false;
    requestAnimationFrame(() => introEl.classList.add("is-active"));
    // One-shot calm intro fade (~3.8s total); never auto-advances photographs.
    introTimer = setTimeout(finishIntro, 3800);
  }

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
      show(idx - 1);
    } else if (e.key === "ArrowRight" && idx < validPhotos.length - 1) {
      e.preventDefault();
      show(idx + 1);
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
      dot.onclick = () => show(i);
      dotsEl.append(dot);
    });

    prevBtn.onclick = () => show(idx - 1);
    nextBtn.onclick = () => show(idx + 1);
    retryPhotoBtn.onclick = () => show(idx, { forceReload: true });
    frameEl.onclick = openLightbox;
    skipIntroBtn.onclick = finishIntro;
    introEl.addEventListener("click", (e) => {
      if (e.target === introEl || introEl.contains(e.target)) finishIntro();
    });

    // Touch swipe navigation on the photo stage (ignores vertical scrolls).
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
          if (dx < 0 && idx < validPhotos.length - 1) show(idx + 1);
          else if (dx > 0 && idx > 0) show(idx - 1);
        }
      },
      { passive: true }
    );

    lbClose.onclick = closeLightbox;
    lbPrev.onclick = (e) => { e.stopPropagation(); if (idx > 0) show(idx - 1); };
    lbNext.onclick = (e) => { e.stopPropagation(); if (idx < validPhotos.length - 1) show(idx + 1); };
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
      finalCard.hidden = false;
      finalText.textContent = trimmedFinal;
      finalCard.classList.add("is-revealed");
    }
  }

  if (validVideos.length > 0) {
    videosBox.hidden = false;
    for (const v of validVideos) {
      const fig = document.createElement("figure");
      fig.className = "video-item";
      const videoEl = document.createElement("video");
      videoEl.controls = true;
      videoEl.preload = "metadata";
      videoEl.playsInline = true;
      videoEl.src = v.url;
      videoEl.onplay = () => onVideoPlay();
      fig.append(videoEl);
      videosBox.append(fig);
    }
  }

  return {
    destroy() {
      alive = false;
      introTimer = clearTimer(introTimer);
      finalTimer = clearTimer(finalTimer);
      captionTimer = clearTimer(captionTimer);
      sweepTimer = clearTimer(sweepTimer);
      window.removeEventListener("keydown", onKeyDown);
      for (const v of videosBox.querySelectorAll("video")) {
        v.pause();
        v.removeAttribute("src");
      }
      root.textContent = "";
    }
  };
}
