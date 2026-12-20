// The message player, used by her screen and by the creator's preview.
// source() returns { url, duration, peaks, photos, videos } with signed authenticated Cloudinary links.
import "./message.css";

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
    if (!Array.isArray(videos) || videos.length === 0) {
      videosBox.hidden = true;
      return;
    }
    videosBox.hidden = false;
    for (const v of videos) {
      if (!v?.url) continue;
      const item = document.createElement("figure");
      item.className = "video-item";
      const videoEl = document.createElement("video");
      videoEl.controls = true;
      videoEl.preload = "metadata";
      videoEl.playsInline = true;
      videoEl.src = v.url;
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
    say("Preparing your message…");
    try {
      data = await source();
      if (!alive) return;
      loadedAt = Date.now();
      renderVideos(data.videos || []);
      if (data.hasAudio === false || !data.url) {
        const hasVideos = Array.isArray(data.videos) && data.videos.length > 0;
        say(
          hasVideos
            ? "Watch the special video prepared for you below."
            : "This experience was shared without a voice message or photos. Tap Replay or return anytime."
        );
        wave.hidden = true;
        volumeRow.hidden = true;
        play.hidden = true;
        replay.hidden = hasVideos;
        play.disabled = false;
        return;
      }
      wave.hidden = false;
      volumeRow.hidden = false;
      play.hidden = false;
      bars.forEach((bar, i) => bar.style.setProperty("--h", data.peaks[i] ?? 0.2));
      for (const photo of (data.photos || [])) new Image().src = photo.url;
      audio.src = data.url;
      say("");
      play.textContent = resumeAt ? "Resume" : "Play";
    } catch {
      data = null;
      say("The message couldn’t be loaded. Check your internet and try again.");
      play.textContent = "Try again";
    }
    play.disabled = false;
  }
  function fail() {
    resumeAt = audio.currentTime || resumeAt;
    data = null;
    audio.pause();
    say("Playback stopped. Tap to try again.");
    play.textContent = "Try again";
  }
  async function start() {
    if (starting) return; // a double tap never starts two playbacks
    starting = true;
    beforePlay(); // the AI is silenced before the recording is heard
    try { await resume(); } finally { starting = false; }
  }
  async function resume() {
    // Refresh URLs periodically if the session stays open.
    if (!data || Date.now() - loadedAt > 9 * 60 * 1000) { if (data) resumeAt = audio.currentTime; await load(); if (!data) return; }
    try {
      if (resumeAt) { audio.currentTime = resumeAt; resumeAt = 0; }
      await audio.play();
      say("");
    } catch (error) {
      if (error.name === "NotAllowedError") { say("Tap Play to begin."); play.textContent = "Play"; } else fail();
    }
  }
  play.onclick = () => (audio.paused ? start() : audio.pause());
  replay.onclick = () => { resumeAt = 0; audio.currentTime = 0; replay.hidden = true; start(); };
  q("input").oninput = (e) => { audio.volume = Number(e.target.value); };
  audio.onplaying = () => { play.textContent = "Pause"; replay.hidden = true; };
  audio.onpause = () => { if (!audio.ended && data) play.textContent = "Resume"; };
  audio.ontimeupdate = draw;
  audio.onerror = () => { if (alive && audio.getAttribute("src")) fail(); };
  audio.onended = () => { draw(); play.textContent = "Play"; replay.hidden = false; onEnded(); }; // only a real end counts
  load();
  return {
    pause: () => {
      audio.pause();
      for (const v of videosBox.querySelectorAll("video")) v.pause();
    },
    destroy() {
      alive = false;
      audio.pause();
      audio.removeAttribute("src");
      for (const v of videosBox.querySelectorAll("video")) { v.pause(); v.removeAttribute("src"); }
      root.textContent = "";
    }
  };
}
