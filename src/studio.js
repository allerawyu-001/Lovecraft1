// "My Message": record or upload the creator's own voice, and manage photos on its timeline.
import { createPlayer } from "./message.js";
import { askConfirm } from "./confirm.js";

const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
const btn = (text, onclick, className = "") => el("button", { type: "button", textContent: text, onclick, className });
const AUDIO_ALIASES = { "audio/x-m4a": "audio/mp4", "audio/m4a": "audio/mp4", "audio/aac": "audio/mp4", "audio/mp3": "audio/mpeg", "audio/x-wav": "audio/wav", "video/webm": "audio/webm", "video/mp4": "audio/mp4" };
const AUDIO_EXT = { m4a: "audio/mp4", mp4: "audio/mp4", aac: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", opus: "audio/ogg", webm: "audio/webm" };
const PHOTO_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);

// Duration and a 48-bar waveform are measured from the real audio.
async function measure(blob) {
  const context = new AudioContext();
  try {
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());
    const data = buffer.getChannelData(0), size = Math.max(1, Math.floor(data.length / 48));
    const raw = Array.from({ length: 48 }, (_, i) => data.subarray(i * size, (i + 1) * size).reduce((m, v) => Math.max(m, Math.abs(v)), 0));
    const top = Math.max(...raw, 0.01);
    return { duration: Math.round(buffer.duration * 10) / 10, peaks: raw.map((v) => Math.round((v / top) * 100) / 100) };
  } finally { context.close(); }
}

const renderToBlob = (image, maxDim, type, quality) => new Promise((done) => {
  const scale = Math.min(1, maxDim / Math.max(image.width, image.height));
  const canvas = el("canvas", {
    width: Math.max(1, Math.round(image.width * scale)),
    height: Math.max(1, Math.round(image.height * scale))
  });
  const g = canvas.getContext("2d");
  if (type === "image/jpeg") { g.fillStyle = "#F3E9E6"; g.fillRect(0, 0, canvas.width, canvas.height); }
  g.drawImage(image, 0, 0, canvas.width, canvas.height);
  canvas.toBlob(done, type, quality);
});

// Redrawing through a canvas drops EXIF metadata, preserves orientation, and fits within B2 limits.
async function cleanPhoto(picked, maxBytes) {
  const extOk = /\.(jpe?g|png|webp)$/i.test(picked.name || "");
  const rawType = (picked.type || "").toLowerCase();
  if (!PHOTO_TYPES.has(rawType) && !(rawType === "" && extOk)) throw new Error("Use a JPEG, PNG or WebP photo.");
  if (picked.size > 25 * 1024 * 1024) throw new Error("That photo is over 25 MB.");
  const image = await createImageBitmap(picked, { imageOrientation: "from-image" }).catch(() => { throw new Error("That photo could not be read."); });
  try {
    const outType = rawType === "image/webp" ? "image/webp" : rawType === "image/png" ? "image/png" : "image/jpeg";
    const attempts = outType === "image/png"
      ? [[1800, "image/png", undefined], [1400, "image/png", undefined], [1800, "image/webp", 0.88], [1600, "image/jpeg", 0.85], [1200, "image/jpeg", 0.76]]
      : [[1800, outType, 0.88], [1800, outType, 0.78], [1400, outType, 0.72], [1200, "image/jpeg", 0.68]];
    for (const [dim, mime, q] of attempts) {
      const blob = await renderToBlob(image, dim, mime, q);
      if (blob && blob.size <= maxBytes) return blob;
    }
    throw new Error("That photo is still over 2 MB after resizing.");
  } finally {
    image.close?.();
  }
}

// XMLHttpRequest reports real upload progress straight to Backblaze B2 presigned PUT URLs.
const put = (url, headers, blob, progress) => new Promise((done, failed) => {
  const xhr = new XMLHttpRequest();
  xhr.open("PUT", url);
  for (const [name, value] of Object.entries(headers || {})) xhr.setRequestHeader(name, value);
  xhr.upload.onprogress = (e) => e.lengthComputable && progress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
  xhr.onload = () => (xhr.status < 300 ? done() : failed(new Error(`Storage upload failed (${xhr.status}). Check B2 CORS settings.`)));
  xhr.onerror = () => failed(new Error("Upload connection failed. Check your internet and Backblaze B2 CORS settings."));
  xhr.onabort = () => failed(new Error("Upload interrupted."));
  xhr.send(blob);
});

export function createStudio(root, api, onChange) {
  let id = null, info = null, player = null, recorder = null, stream = null, timer = 0;
  let pending = null, edited = false, working = false, generation = 0;
  const status = el("p", { id: "studioStatus", role: "status" });
  const bar = el("progress", { id: "studioProgress", max: 100, value: 0, hidden: true });
  const say = (text, percent = null) => {
    status.textContent = text;
    if (typeof percent === "number") { bar.hidden = false; bar.value = percent; }
    else { bar.hidden = true; bar.value = 0; }
  };
  const call = (action, more = {}) => api("media", { action, experienceId: id, ...more });

  function stopRecording(note) {
    if (recorder?.state !== "recording") return;
    recorder.note = note;
    recorder.stop();
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) stopRecording("Recording stopped because you left the page."); });

  async function record() {
    if (working || recorder) return;
    if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) return say("This browser cannot record. Upload an audio file instead.");
    const mine = generation;
    working = true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (mine !== generation) return stream.getTracks().forEach((t) => t.stop());
      const type = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((t) => MediaRecorder.isTypeSupported(t));
      const chunks = [], started = Date.now();
      recorder = new MediaRecorder(stream, { ...(type && { mimeType: type }), audioBitsPerSecond: 96000 });
      const current = recorder, tracks = stream;
      current.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      current.onerror = () => stopRecording("Recording was interrupted.");
      tracks.getTracks()[0].onended = () => stopRecording("The microphone was disconnected.");
      current.onstop = async () => {
        clearInterval(timer);
        tracks.getTracks().forEach((t) => t.stop());
        recorder = null;
        if (mine !== generation) return;
        await keepLocal(new Blob(chunks, { type: current.mimeType }), current.note);
      };
      current.start(1000);
      render();
      timer = setInterval(() => {
        const seconds = Math.floor((Date.now() - started) / 1000);
        say(`● Recording ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);
        if (seconds >= info.limits.seconds) stopRecording("Maximum length reached.");
      }, 250);
    } catch (error) {
      say(error.name === "NotAllowedError" ? "Microphone access is off. Allow it in the browser, or upload a file." : "Recording could not start. You can upload a file instead.");
    } finally { working = false; }
  }

  async function keepLocal(blob, note = "") {
    try {
      const details = await measure(blob);
      if (details.duration > info.limits.seconds + 1) throw new Error(`Use a recording of at most ${info.limits.seconds} seconds.`);
      if (blob.size > info.limits.audioBytes) throw new Error("That audio file is larger than 10 MB.");
      if (pending) URL.revokeObjectURL(pending.url);
      pending = { blob, url: URL.createObjectURL(blob), ...details };
      render();
      say(`${note} Listen, then save. Length ${details.duration} seconds.`.trim());
    } catch (error) {
      render();
      say(error.name === "EncodingError" ? "That audio could not be read." : error.message);
    }
  }

  async function upload(kind, blob, more = {}, label = "Uploading") {
    const rawType = (blob.type || "").split(";")[0].toLowerCase();
    let contentType = AUDIO_ALIASES[rawType] || rawType;
    if (!contentType && kind === "audio" && typeof blob.name === "string") {
      const ext = blob.name.split(".").pop()?.toLowerCase();
      contentType = AUDIO_EXT[ext] || "";
    }
    const { url, key, path, headers } = await call("uploadUrl", { kind, contentType, size: blob.size, replaceId: more.replaceId });
    const objectKey = key || path;
    say(`${label} 0%`, 0);
    try {
      await put(url, headers, blob, (percent) => say(`${label} ${percent}%`, percent));
      say("Verifying file…", 100);
      await call("finalize", { kind, key: objectKey, path: objectKey, ...more });
    } catch (error) {
      call("abortUpload", { key: objectKey }).catch(() => {});
      throw error;
    }
  }

  // Nothing is reported as saved until the server has accepted it.
  async function change(work, done) {
    if (working) return;
    working = true;
    const mine = generation;
    try { await work(); if (mine === generation) { await refresh(); say(done); } }
    catch (error) { if (mine === generation) say(`Not saved. ${error.message} Please try again.`); }
    finally { working = false; }
  }

  const saveRecording = async () => {
    if (info.audio && !(await askConfirm("Replace the saved voice message?", "Replace"))) return;
    change(async () => {
      await upload("audio", pending.blob, { duration: pending.duration, peaks: pending.peaks }, "Uploading voice");
      URL.revokeObjectURL(pending.url); pending = null;
    }, "Voice message saved to Backblaze B2.");
  };

  async function addPhotos(files, replaceId) {
    await change(async () => {
      if (!replaceId && files.length + info.photoList.length > info.limits.photos) {
        throw new Error(`You can add up to ${info.limits.photos} photos.`);
      }
      if (edited) await saveTimeline();
      for (let i = 0; i < files.length; i++) {
        const label = files.length > 1 ? `Photo ${i + 1} of ${files.length}: Uploading` : "Uploading photo";
        await upload("photo", await cleanPhoto(files[i], info.limits.photoBytes), replaceId ? { replaceId } : {}, label);
      }
    }, files.length > 1 ? "Photos saved." : "Photo saved.");
  }

  async function saveTimeline() {
    await call("timeline", { photos: info.photoList.map(({ id, at, caption }) => ({ id, at, caption })) });
    edited = false;
  }

  function move(index, step) {
    const a = info.photoList[index], b = info.photoList[index + step];
    if (!b) return;
    [a.at, b.at] = [b.at, a.at]; // order and playback time stay consistent
    info.photoList[index] = b; info.photoList[index + step] = a;
    edited = true; render(); say("Order changed. Save photo changes to apply.");
  }

  function preview() {
    player?.destroy();
    const box = el("div");
    box.dataset.player = "";
    root.querySelector("#previewSlot").replaceChildren(el("p", { textContent: "Preview: only you can see this." }), box);
    player = createPlayer(box, async () => {
      const fresh = await call("get");
      const local = new Map(info.photoList.map((p) => [p.id, p]));
      return {
        ...fresh.player,
        photos: fresh.player.photos
          .map((p) => ({ ...p, at: local.get(p.id)?.at ?? p.at, caption: local.get(p.id)?.caption ?? p.caption }))
          .sort((x, y) => x.at - y.at)
      };
    });
  }

  const picker = (label, accept, multiple, onFiles) => el(
    "label",
    { textContent: label },
    el("input", {
      type: "file",
      accept,
      multiple,
      onchange: (e) => { const files = [...e.target.files]; e.target.value = ""; if (files.length) onFiles(files); }
    })
  );

  function render() {
    player?.destroy(); player = null;
    if (!info) return;
    const voice = el("div", {}, el("h2", { textContent: "Your voice" }));
    if (recorder) voice.append(btn("Stop", () => stopRecording(""), "gold"));
    else if (pending) voice.append(
      el("audio", { controls: true, src: pending.url }),
      el("div", { className: "row" },
        btn("Save voice message", saveRecording, "gold"),
        btn("Discard", async () => {
          if (await askConfirm("Discard this recording?", "Discard")) {
            URL.revokeObjectURL(pending.url); pending = null; render(); say("Discarded.");
          }
        })
      )
    );
    else {
      if (info.player) {
        voice.append(
          el("p", { textContent: `Saved: ${info.audio.duration} seconds.` }),
          el("audio", { controls: true, src: info.player.url })
        );
      }
      voice.append(
        el("div", { className: "row" },
          btn(info.audio ? "Re-record" : "Start recording", async () => {
            if (!info.audio || await askConfirm("Record a new message? The saved one stays until you save the new one.", "Record new")) record();
          }, "gold"),
          ...(info.audio ? [btn("Delete recording", async () => {
            if (await askConfirm("Delete the saved voice message from Backblaze B2?", "Delete")) change(() => call("removeAudio"), "Recording deleted.");
          })] : [])
        ),
        picker("Or upload an audio file (MP3, WebM, M4A, OGG, WAV; max 3 min / 10 MB)", "audio/*", false, ([f]) => keepLocal(f))
      );
    }

    const photos = el("div", {}, el("h2", { textContent: `Photos (${info.photoList.length} of ${info.limits.photos}, max 2 MB each, optional)` }));
    info.photoList.forEach((photo, i) => photos.append(el("div", { className: "photo-row" },
      el("img", { src: photo.url, alt: `Photo ${i + 1}` }),
      el("label", { textContent: "Caption" }, el("input", { value: photo.caption, maxLength: info.limits.caption, oninput: (e) => { photo.caption = e.target.value; edited = true; } })),
      el("label", { textContent: "Show at (seconds)" }, el("input", { type: "number", min: 0, max: info.audio?.duration ?? info.limits.seconds, step: 0.5, value: photo.at, oninput: (e) => { photo.at = Number(e.target.value); edited = true; } })),
      el("div", { className: "row" },
        btn("↑ Earlier", () => move(i, -1)),
        btn("↓ Later", () => move(i, 1)),
        btn("Remove", async () => {
          if (await askConfirm("Remove this photo from Backblaze B2?", "Remove")) {
            change(async () => { if (edited) await saveTimeline(); await call("removePhoto", { photoId: photo.id }); }, "Photo removed.");
          }
        })
      ),
      picker("Replace photo", "image/jpeg,image/png,image/webp", false, (f) => addPhotos(f.slice(0, 1), photo.id))
    )));
    if (info.photoList.length < info.limits.photos) {
      photos.append(picker("Add photos (JPEG, PNG, WebP)", "image/jpeg,image/png,image/webp", true, (f) => addPhotos(f)));
    }
    if (info.photoList.length) {
      photos.append(btn("Save photo changes", () => change(saveTimeline, "Photo changes saved."), "gold"));
    }
    root.replaceChildren(
      el("h1", { textContent: "My Message" }),
      status,
      bar,
      voice,
      photos,
      ...(info.audio ? [btn("Preview message", preview)] : []),
      el("div", { id: "previewSlot" })
    );
  }

  async function refresh() {
    const mine = generation;
    const next = await call("get");
    if (mine !== generation) return;
    info = next; edited = false;
    info.photoList.sort((a, b) => a.at - b.at);
    render();
    onChange(id, { hasAudio: Boolean(info.audio), photoCount: info.photos });
  }

  function clear() {
    generation++;
    stopRecording("");
    if (pending) URL.revokeObjectURL(pending.url);
    player?.destroy();
    id = null; info = null; pending = null; player = null; edited = false;
    say("");
    root.textContent = "";
  }

  return {
    clear,
    dirty: () => Boolean(pending || recorder || edited),
    pause() { player?.pause(); stopRecording(""); },
    async show(experience, onGoCreate) {
      if (!experience) {
        clear();
        root.replaceChildren(
          el("h1", { textContent: "My Message" }),
          el("p", { textContent: "Save her details under Create first." }),
          ...(onGoCreate ? [btn("Go to Create", onGoCreate, "gold")] : [])
        );
        return;
      }
      if (experience.id === id && info) return;
      clear();
      id = experience.id;
      root.textContent = "Loading…";
      try { await refresh(); } catch (error) { root.textContent = `Could not load your message. ${error.message}`; id = null; }
    }
  };
}
