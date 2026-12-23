// "My Message": 6 clearly separated Cloudinary media sections for the complete recipient experience.
// 1. Welcome Audio, 2. Incoming Call Ringtone, 3. Personal Voice Message,
// 4. Music Tracks (multi + reorder), 5. Photographs (multi + order + caption), 6. Videos (optional).
import { createPlayer } from "./message.js";
import { askConfirm } from "./confirm.js";

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const btn = (text, onclick, className = "", disabled = false) =>
  el("button", { type: "button", textContent: text, onclick, className, disabled });

const AUDIO_ALIASES = {
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/x-mp4": "audio/mp4",
  "audio/mp4a-latm": "audio/mp4",
  "audio/mp3": "audio/mpeg",
  "audio/x-mpeg": "audio/mpeg",
  "audio/mpeg3": "audio/mpeg",
  "audio/x-mpeg-3": "audio/mpeg",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/vnd.wave": "audio/wav",
  "audio/x-aac": "audio/aac",
  "audio/x-flac": "audio/flac",
  "audio/opus": "audio/ogg",
  "audio/x-ogg": "audio/ogg",
  "video/webm": "audio/webm",
  "video/mp4": "audio/mp4"
};
const AUDIO_EXT = {
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  aac: "audio/aac",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  webm: "audio/webm",
  flac: "audio/flac"
};
const VIDEO_ALIASES = {
  "video/x-m4v": "video/mp4",
  "video/mov": "video/quicktime",
  "video/x-quicktime": "video/quicktime"
};
const VIDEO_EXT = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  qt: "video/quicktime",
  ogv: "video/ogg",
  ogg: "video/ogg"
};
const PHOTO_TYPES = new Set(["image/jpeg", "image/jpg", "image/pjpeg", "image/png", "image/webp"]);
const DEFAULT_PEAKS = Array.from({ length: 48 }, (_, i) => Number((0.28 + Math.abs(Math.sin(i * 0.45)) * 0.48).toFixed(2)));
let seqId = 1;

const formatBytes = (bytes) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const formatDuration = (sec) => {
  if (!Number.isFinite(sec) || sec <= 0) return "Length pending";
  const total = Math.round(sec);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

const shortMime = (mime) => {
  const map = {
    "audio/mpeg": "MP3", "audio/mp4": "M4A", "audio/wav": "WAV", "audio/ogg": "OGG",
    "audio/webm": "WebM", "audio/aac": "AAC", "audio/flac": "FLAC",
    "video/mp4": "MP4", "video/webm": "WebM", "video/quicktime": "MOV", "video/ogg": "OGV",
    "image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WebP"
  };
  return map[mime] || String(mime || "").split("/").pop()?.toUpperCase() || "";
};

function resolveAudioMime(file) {
  const raw = (file?.type || "").split(";")[0].trim().toLowerCase();
  if (AUDIO_ALIASES[raw]) return AUDIO_ALIASES[raw];
  if (raw.startsWith("audio/") && Object.values(AUDIO_EXT).includes(raw)) return raw;
  const ext = String(file?.name || "").split(".").pop()?.toLowerCase() || "";
  return AUDIO_EXT[ext] || "";
}

function resolveVideoMime(file) {
  const raw = (file?.type || "").split(";")[0].trim().toLowerCase();
  if (VIDEO_ALIASES[raw]) return VIDEO_ALIASES[raw];
  if (raw.startsWith("video/") && Object.values(VIDEO_EXT).includes(raw)) return raw;
  const ext = String(file?.name || "").split(".").pop()?.toLowerCase() || "";
  return VIDEO_EXT[ext] || "";
}

function resolvePhotoMime(file) {
  const raw = (file?.type || "").split(";")[0].trim().toLowerCase();
  if (PHOTO_TYPES.has(raw)) return raw === "image/jpg" || raw === "image/pjpeg" ? "image/jpeg" : raw;
  const ext = String(file?.name || "").split(".").pop()?.toLowerCase() || "";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  return "";
}

function probeDurationWithElement(tagName, url) {
  return new Promise((resolve) => {
    const media = document.createElement(tagName);
    const timer = setTimeout(() => { cleanup(); resolve(null); }, 5000);
    const cleanup = () => {
      clearTimeout(timer);
      media.onloadedmetadata = null;
      media.onerror = null;
      media.removeAttribute("src");
    };
    media.preload = "metadata";
    media.onloadedmetadata = () => {
      const dur = Number.isFinite(media.duration) && media.duration > 0 ? Math.round(media.duration * 10) / 10 : null;
      cleanup();
      resolve(dur);
    };
    media.onerror = () => { cleanup(); resolve(null); };
    media.src = url;
  });
}

async function measureAudio(blob, url) {
  const fallbackDur = await probeDurationWithElement("audio", url);
  if (blob.size <= 12 * 1024 * 1024 && typeof AudioContext !== "undefined") {
    let context;
    try {
      context = new AudioContext();
      const buffer = await context.decodeAudioData(await blob.arrayBuffer());
      const data = buffer.getChannelData(0);
      const size = Math.max(1, Math.floor(data.length / 48));
      const raw = Array.from({ length: 48 }, (_, i) =>
        data.subarray(i * size, (i + 1) * size).reduce((m, v) => Math.max(m, Math.abs(v)), 0)
      );
      const top = Math.max(...raw, 0.01);
      return {
        duration: Math.round(buffer.duration * 10) / 10,
        peaks: raw.map((v) => Math.round((v / top) * 100) / 100)
      };
    } catch {
      // Fallback below
    } finally {
      context?.close?.().catch?.(() => {});
    }
  }
  return { duration: fallbackDur, peaks: DEFAULT_PEAKS };
}

async function decodeImage(picked) {
  if (typeof createImageBitmap === "function") {
    try { return await createImageBitmap(picked, { imageOrientation: "from-image" }); } catch {}
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(picked);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That photo could not be read.")); };
    img.src = url;
  });
}

const renderToBlob = (image, maxDim, type, quality) => new Promise((done) => {
  const w = image.width || image.naturalWidth || 1;
  const h = image.height || image.naturalHeight || 1;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const canvas = el("canvas", {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale))
  });
  const g = canvas.getContext("2d");
  if (type === "image/jpeg") { g.fillStyle = "#F3E9E6"; g.fillRect(0, 0, canvas.width, canvas.height); }
  g.drawImage(image, 0, 0, canvas.width, canvas.height);
  canvas.toBlob(done, type, quality);
});

async function cleanPhoto(picked, maxBytes) {
  const rawType = resolvePhotoMime(picked);
  if (!rawType) throw new Error("Use a JPEG, JPG, PNG or WebP image.");
  if (picked.size > 25 * 1024 * 1024) throw new Error("That photo is over 25 MB.");
  const image = await decodeImage(picked);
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

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || "");
      const idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error("Could not read file for upload."));
    reader.readAsDataURL(blob);
  });
}

const uploadToCloudinary = (signed, blob, fileName, progress) => new Promise((done, failed) => {
  const form = new FormData();
  form.append("file", blob, fileName || "media");
  form.append("api_key", signed.apiKey);
  form.append("timestamp", String(signed.timestamp));
  form.append("signature", signed.signature);
  form.append("upload_preset", signed.uploadPreset);
  form.append("public_id", signed.publicId);
  form.append("type", signed.deliveryType || "authenticated");

  const xhr = new XMLHttpRequest();
  xhr.open("POST", signed.uploadUrl);
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable) progress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
  };
  xhr.onload = () => {
    let payload = {};
    try { payload = JSON.parse(xhr.responseText || "{}"); } catch {}
    if (xhr.status >= 200 && xhr.status < 300) return done(payload);
    const cloudMsg = String(payload?.error?.message || "");
    const err = new Error(cloudMsg || `Cloudinary upload failed (HTTP ${xhr.status}).`);
    err.status = xhr.status;
    err.isAlreadyExists = /already exists|overwrite/i.test(cloudMsg);
    err.isCorsOrNetwork = xhr.status === 0;
    failed(err);
  };
  xhr.onerror = () => {
    const err = new Error("Network interruption while uploading to Cloudinary. Check your internet connection.");
    err.isCorsOrNetwork = true;
    failed(err);
  };
  xhr.onabort = () => failed(new Error("Upload interrupted."));
  xhr.send(form);
});

const statusLabel = (item) => {
  if (item.state === "uploading") return item.statusText || `Uploading… ${item.progress}%`;
  if (item.state === "verifying") return item.statusText || "Saving to Cloudinary…";
  if (item.state === "done") return "Uploaded successfully";
  if (item.state === "error") return "Upload failed — Retry available";
  return "Ready to upload";
};

const newUploadId = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
      });

const formatUploadError = (error) => {
  const base = error?.message || "Upload failed.";
  const tags = [error?.stage, error?.code].filter(Boolean);
  return tags.length && !base.includes(tags[0]) ? `${base} [${tags.join(" / ")}]` : base;
};

export function createStudio(root, api, onChange) {
  let id = null, info = null, player = null, recorder = null, stream = null, timer = 0;
  let editedPhotos = false, editedMusic = false, uploadingQueue = false, generation = 0;
  let photoQueue = [];
  let musicQueue = [];
  let videoQueue = [];
  let singleUpload = null; // { kind, fileName, state, progress, text, error }

  const statusEl = el("p", { id: "studioStatus", role: "status" });
  const say = (text = "") => { statusEl.textContent = text; };
  const call = (action, more = {}) => api("media", { action, experienceId: id, ...more });

  function revokeItem(item) {
    if (item?.url) {
      try { URL.revokeObjectURL(item.url); } catch {}
    }
  }

  function stopRecording(note) {
    if (recorder?.state !== "recording") return;
    recorder.note = note;
    recorder.stop();
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopRecording("Recording stopped because you left the page.");
  });

  function updateSummaryCallback() {
    if (!id || !info) return;
    onChange(id, {
      hasWelcomeAudio: Boolean(info.hasWelcomeAudio || info.welcomeAudio?.url),
      hasRingtone: Boolean(info.hasRingtone || info.ringtone?.url),
      hasVoiceMessage: Boolean(info.hasVoiceMessage || info.voiceMessage?.url),
      hasAudio: Boolean(info.hasVoiceMessage || info.voiceMessage?.url || info.audio),
      musicCount: (info.musicList || []).length,
      audioCount: (info.voiceMessage ? 1 : 0) + (info.musicList || []).length,
      videoCount: (info.videoList || []).length,
      photoCount: (info.photoList || []).length
    });
  }

  async function uploadWithCloudinary(kind, blob, meta, onProgress) {
    const contentType = meta.contentType || (blob.type || "").split(";")[0].toLowerCase();
    onProgress("uploading", 10, "Preparing secure upload…");
    const signed = await call("uploadSignature", {
      kind,
      contentType,
      size: blob.size,
      fileName: meta.fileName,
      clientUploadId: meta.clientUploadId || undefined,
      replaceId: meta.replaceId || undefined
    });
    const publicId = signed.publicId;
    onProgress("uploading", 15, "Uploading to Cloudinary…");

    let directError = null;
    let shouldFinalize = false;
    try {
      await uploadToCloudinary(signed, blob, meta.fileName, (pct) => {
        const mapped = Math.min(90, Math.max(15, Math.round(15 + pct * 0.75)));
        onProgress("uploading", mapped, `Uploading… ${pct}%`);
      });
      shouldFinalize = true;
    } catch (err) {
      directError = err;
      if (err?.isAlreadyExists) shouldFinalize = true;
    }

    if (shouldFinalize) {
      onProgress("verifying", 92, "Verifying & saving…");
      const saved = await call("finalize", {
        kind,
        publicId,
        fileName: meta.fileName,
        title: meta.title || undefined,
        contentType,
        clientUploadId: meta.clientUploadId || undefined,
        replaceId: meta.replaceId || undefined,
        duration: meta.duration ?? undefined,
        peaks: meta.peaks ?? undefined
      });
      onProgress("done", 100, "Uploaded successfully");
      return saved;
    }

    const maxDirect = info?.limits?.directUploadBytes || 4 * 1024 * 1024;
    if (directError?.isCorsOrNetwork && blob.size <= maxDirect) {
      onProgress("verifying", 55, "Uploading via server…");
      const dataBase64 = await blobToBase64(blob);
      const saved = await call("uploadDirect", {
        kind,
        contentType,
        fileName: meta.fileName,
        title: meta.title || undefined,
        clientUploadId: meta.clientUploadId || undefined,
        dataBase64,
        replaceId: meta.replaceId || undefined,
        duration: meta.duration ?? undefined,
        peaks: meta.peaks ?? undefined
      });
      onProgress("done", 100, "Uploaded successfully");
      return saved;
    }

    call("abortUpload", { kind, publicId }).catch(() => {});
    throw directError || new Error("Upload failed.");
  }

  async function uploadSingleAudio(kind, label, file) {
    if (uploadingQueue || !info || !file) return;
    const contentType = resolveAudioMime(file);
    if (!contentType) {
      return say("Unsupported audio format. Use MP3, WAV, M4A, OGG, WebM, AAC, or FLAC.");
    }
    const maxBytes = kind === "ringtone" ? (info.limits.ringtoneBytes || 10 * 1024 * 1024) : (info.limits.audioBytes || 20 * 1024 * 1024);
    const maxSec = kind === "ringtone" ? (info.limits.ringtoneSeconds || 90) : (info.limits.seconds || 600);
    if (!file.size || file.size <= 0) {
      return say(`${label} file is empty. Choose a valid audio file.`);
    }
    if (file.size > maxBytes) {
      return say(`${label} exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
    }

    const mine = generation;
    const tempUrl = URL.createObjectURL(file);
    uploadingQueue = true;
    singleUpload = { kind, fileName: file.name, state: "uploading", progress: 5, text: "Preparing audio…", error: "" };
    render();
    try {
      const measured = await measureAudio(file, tempUrl);
      if (measured.duration && measured.duration > maxSec + 1) {
        throw new Error(kind === "ringtone" ? `Ringtone must be ${maxSec} seconds or shorter.` : `${label} exceeds ${Math.round(maxSec / 60)} minutes.`);
      }
      await uploadWithCloudinary(
        kind,
        file,
        {
          fileName: file.name || `${kind}.mp3`,
          contentType,
          clientUploadId: newUploadId(),
          duration: measured.duration,
          peaks: measured.peaks
        },
        (st, pct, text) => {
          if (mine !== generation) return;
          singleUpload = { kind, fileName: file.name, state: st, progress: pct, text: text || "", error: "" };
          renderSingleProgress(kind, st, pct, text);
        }
      );
      if (mine !== generation) return;
      singleUpload = null;
      await refreshQuiet();
      say(`${label} saved securely.`);
    } catch (error) {
      if (mine !== generation) return;
      singleUpload = { kind, fileName: file.name, state: "error", progress: 0, text: "", error: formatUploadError(error) };
      say(`Not saved. ${formatUploadError(error)}`);
    } finally {
      try { URL.revokeObjectURL(tempUrl); } catch {}
      uploadingQueue = false;
      render();
    }
  }

  function renderSingleProgress(kind, st, pct, text = "") {
    const box = root.querySelector(`[data-single-progress="${kind}"]`);
    if (!box) return;
    const bar = box.querySelector("progress");
    const badge = box.querySelector(".media-badge");
    if (bar) { bar.hidden = false; bar.value = pct; }
    if (badge) {
      badge.className = `media-badge is-${st}`;
      badge.textContent = text || `${pct}%`;
    }
  }

  async function recordVoiceMessage() {
    if (uploadingQueue || recorder) return;
    if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
      return say("This browser cannot record. Upload an audio file instead.");
    }
    const mine = generation;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (mine !== generation) return stream.getTracks().forEach((t) => t.stop());
      const type = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((t) =>
        MediaRecorder.isTypeSupported(t)
      );
      const chunks = [], started = Date.now();
      recorder = new MediaRecorder(stream, { ...(type && { mimeType: type }), audioBitsPerSecond: 96000 });
      const currentRec = recorder, tracks = stream;
      currentRec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      currentRec.onerror = () => stopRecording("Recording was interrupted.");
      tracks.getTracks()[0].onended = () => stopRecording("The microphone was disconnected.");
      currentRec.onstop = async () => {
        clearInterval(timer);
        tracks.getTracks().forEach((t) => t.stop());
        recorder = null;
        if (mine !== generation) return;
        const rawMime = (currentRec.mimeType || "audio/webm").split(";")[0];
        const ext = rawMime.includes("mp4") ? "m4a" : rawMime.includes("ogg") ? "ogg" : "webm";
        const recordedFile = new File(chunks, `personal-voice-message-${new Date().toISOString().slice(11, 19).replace(/:/g, "-")}.${ext}`, { type: rawMime });
        await uploadSingleAudio("audio", "Personal voice message", recordedFile);
      };
      currentRec.start(1000);
      render();
      timer = setInterval(() => {
        const seconds = Math.floor((Date.now() - started) / 1000);
        say(`● Recording personal voice message ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);
        if (seconds >= (info.limits.seconds || 600)) stopRecording("Maximum length reached.");
      }, 250);
    } catch (error) {
      say(
        error.name === "NotAllowedError"
          ? "Microphone access is off. Allow it in the browser, or upload an audio file instead."
          : "Recording could not start. You can upload an audio file instead."
      );
    }
  }

  async function queueMusicFiles(files, replaceId = null) {
    if (!info) return;
    if (replaceId) {
      if (uploadingQueue) return;
      const picked = files[0];
      if (!picked) return;
      const contentType = resolveAudioMime(picked);
      if (!contentType) return say("Unsupported audio format. Use MP3, WAV, M4A, OGG, WebM, AAC, or FLAC.");
      if (picked.size > info.limits.audioBytes) return say(`File exceeds ${Math.round(info.limits.audioBytes / (1024 * 1024))} MB.`);
      const url = URL.createObjectURL(picked);
      const cleanTitle = (picked.name || "Track").replace(/\.[^.]+$/, "").slice(0, 80);
      const item = { localId: `mus-${seqId++}`, clientUploadId: newUploadId(), blob: picked, fileName: picked.name || `track-${Date.now()}`, title: cleanTitle, contentType, size: picked.size, url, duration: null, peaks: DEFAULT_PEAKS, state: "ready", progress: 0, statusText: "", error: "", replaceId };
      musicQueue.push(item);
      uploadingQueue = true;
      render();
      uploadOneMusic(item).then(async (ok) => {
        if (ok) { revokeItem(item); musicQueue = musicQueue.filter((m) => m !== item); await refreshQuiet(); say(`Replaced track with "${item.title}".`); }
      }).finally(() => { uploadingQueue = false; render(); });
      return;
    }

    const maxTracks = info.limits.musicTracks || 6;
    const activeQueued = musicQueue.filter((item) => item.state !== "done").length;
    const remaining = maxTracks - (info.musicList || []).length - activeQueued;
    if (remaining <= 0) return say(`You can add up to ${maxTracks} music tracks for this invitation.`);
    const accepted = files.slice(0, remaining);
    const skipped = files.length - accepted.length;

    for (const file of accepted) {
      const contentType = resolveAudioMime(file);
      const localId = `mus-${seqId++}`;
      if (!contentType) {
        musicQueue.push({ localId, blob: file, fileName: file.name || "track", title: file.name || "Track", contentType: "", size: file.size || 0, url: null, duration: null, peaks: DEFAULT_PEAKS, state: "error", progress: 0, error: "Unsupported audio format. Use MP3, WAV, M4A, OGG, WebM, AAC, or FLAC.", replaceId: null });
        continue;
      }
      if (file.size > info.limits.audioBytes) {
        musicQueue.push({ localId, blob: file, fileName: file.name || "track", title: file.name || "Track", contentType, size: file.size, url: null, duration: null, peaks: DEFAULT_PEAKS, state: "error", progress: 0, error: `File exceeds ${Math.round(info.limits.audioBytes / (1024 * 1024))} MB.`, replaceId: null });
        continue;
      }
      const url = URL.createObjectURL(file);
      const cleanTitle = (file.name || "Track").replace(/\.[^.]+$/, "").slice(0, 80);
      const item = { localId, clientUploadId: newUploadId(), blob: file, fileName: file.name || `track-${Date.now()}`, title: cleanTitle, contentType, size: file.size, url, duration: null, peaks: DEFAULT_PEAKS, state: "ready", progress: 0, statusText: "", error: "", replaceId: null };
      musicQueue.push(item);
      render();
      measureAudio(file, url).then((details) => {
        if (!musicQueue.includes(item)) return;
        item.duration = details.duration;
        item.peaks = details.peaks;
        if (details.duration && details.duration > info.limits.seconds + 1) {
          item.state = "error";
          item.error = `Track exceeds ${Math.round(info.limits.seconds / 60)} minutes.`;
        }
        render();
      }).catch(() => {});
    }
    say(skipped > 0 ? `Added ${accepted.length} track(s). ${skipped} skipped (max ${maxTracks}). Click Upload below.` : `Added ${accepted.length} music track(s). Click Upload below.`);
    render();
  }

  async function queueVideoFiles(files, replaceId = null) {
    if (!info) return;
    const maxVideos = info.limits.videos || 4;
    const maxBytes = info.limits.videoBytes || 50 * 1024 * 1024;
    const maxSec = info.limits.videoSeconds || 300;
    if (replaceId) {
      if (uploadingQueue) return;
      const picked = files[0];
      if (!picked) return;
      const contentType = resolveVideoMime(picked);
      if (!contentType) return say("Unsupported video format. Use MP4, WebM, MOV, or OGG.");
      if (picked.size > maxBytes) return say(`Video exceeds ${Math.round(maxBytes / (1024 * 1024))} MB.`);
      const url = URL.createObjectURL(picked);
      const item = { localId: `vid-${seqId++}`, clientUploadId: newUploadId(), file: picked, fileName: picked.name || `video-${Date.now()}.mp4`, contentType, size: picked.size, url, duration: null, state: "ready", progress: 0, statusText: "", error: "", replaceId };
      videoQueue.push(item);
      uploadingQueue = true;
      render();
      uploadOneVideo(item).then(async (ok) => {
        if (ok) { revokeItem(item); videoQueue = videoQueue.filter((v) => v !== item); await refreshQuiet(); say(`Replaced video with "${item.fileName}".`); }
      }).finally(() => { uploadingQueue = false; render(); });
      return;
    }

    const activeQueued = videoQueue.filter((item) => item.state !== "done").length;
    const remaining = maxVideos - (info.videoList || []).length - activeQueued;
    if (remaining <= 0) return say(`You can add up to ${maxVideos} videos for this invitation.`);
    const accepted = files.slice(0, remaining);
    const skipped = files.length - accepted.length;

    for (const file of accepted) {
      const contentType = resolveVideoMime(file);
      const localId = `vid-${seqId++}`;
      if (!contentType) {
        videoQueue.push({ localId, file, fileName: file.name || "video", contentType: "", size: file.size || 0, url: null, duration: null, state: "error", progress: 0, error: "Unsupported video format. Use MP4, WebM, MOV, or OGG.", replaceId: null });
        continue;
      }
      if (file.size > maxBytes) {
        videoQueue.push({ localId, file, fileName: file.name || "video", contentType, size: file.size, url: null, duration: null, state: "error", progress: 0, error: `Video exceeds ${Math.round(maxBytes / (1024 * 1024))} MB.`, replaceId: null });
        continue;
      }
      const url = URL.createObjectURL(file);
      const item = { localId, clientUploadId: newUploadId(), file, fileName: file.name || `video-${Date.now()}.mp4`, contentType, size: file.size, url, duration: null, state: "ready", progress: 0, statusText: "", error: "", replaceId: null };
      videoQueue.push(item);
      render();
      probeDurationWithElement("video", url).then((dur) => {
        if (!videoQueue.includes(item)) return;
        item.duration = dur;
        if (dur && dur > maxSec + 1) {
          item.state = "error";
          item.error = `Video exceeds ${Math.round(maxSec / 60)} minutes.`;
        }
        render();
      }).catch(() => {});
    }
    say(skipped > 0 ? `Added ${accepted.length} video(s). ${skipped} skipped.` : `Added ${accepted.length} video(s). Click Upload below.`);
    render();
  }

  function queuePhotoFiles(files, replaceId = null) {
    if (!info) return;
    if (replaceId) {
      if (uploadingQueue) return;
      const picked = files[0];
      if (!picked) return;
      if (!resolvePhotoMime(picked)) return say("Use a JPEG, JPG, PNG, or WebP picture.");
      const item = { localId: `img-${seqId++}`, clientUploadId: newUploadId(), file: picked, fileName: picked.name || "photo", size: picked.size, url: URL.createObjectURL(picked), state: "ready", progress: 0, statusText: "", error: "", replaceId };
      photoQueue.push(item);
      uploadingQueue = true;
      render();
      uploadOnePhoto(item).then(async (ok) => {
        if (ok) { revokeItem(item); photoQueue = photoQueue.filter((p) => p !== item); await refreshQuiet(); say(`Replaced with "${item.fileName}".`); }
      }).finally(() => { uploadingQueue = false; render(); });
      return;
    }

    const maxPhotos = info.limits.photos || 12;
    const activeQueued = photoQueue.filter((item) => item.state !== "done").length;
    const remaining = maxPhotos - (info.photoList || []).length - activeQueued;
    if (remaining <= 0) return say(`You can add up to ${maxPhotos} pictures.`);
    const accepted = files.slice(0, remaining);
    const skipped = files.length - accepted.length;

    for (const file of accepted) {
      const mime = resolvePhotoMime(file);
      const localId = `img-${seqId++}`;
      if (!mime) {
        photoQueue.push({ localId, file, fileName: file.name || "image", size: file.size || 0, url: null, state: "error", progress: 0, error: "Unsupported image format. Use JPEG, JPG, PNG, or WebP.", replaceId: null });
        continue;
      }
      if (file.size > 25 * 1024 * 1024) {
        photoQueue.push({ localId, file, fileName: file.name || "image", size: file.size, url: null, state: "error", progress: 0, error: "Image is over 25 MB.", replaceId: null });
        continue;
      }
      photoQueue.push({ localId, clientUploadId: newUploadId(), file, fileName: file.name || `photo-${Date.now()}.jpg`, size: file.size, url: URL.createObjectURL(file), state: "ready", progress: 0, statusText: "", error: "", replaceId: null });
    }
    say(skipped > 0 ? `Added ${accepted.length} picture(s). ${skipped} skipped.` : `Added ${accepted.length} picture(s). Click Upload below.`);
    render();
  }

  function renderQueueItemProgress(localId, st, pct, text = "") {
    const row = root.querySelector(`[data-local-id="${localId}"]`);
    if (!row) return;
    const bar = row.querySelector("progress");
    const badge = row.querySelector(".media-badge");
    if (bar) { bar.hidden = false; bar.value = pct; }
    if (badge) {
      badge.className = `media-badge is-${st}`;
      badge.textContent = text || (st === "verifying" ? "Saving to Cloudinary…" : st === "done" ? "Uploaded successfully" : `Uploading… ${pct}%`);
    }
  }

  async function uploadOnePhoto(item) {
    if (!item || item.state === "uploading" || item.state === "verifying" || item.state === "done") return false;
    const mine = generation;
    item.state = "uploading"; item.progress = 5; item.statusText = "Preparing picture…"; item.error = "";
    render();
    try {
      const cleaned = await cleanPhoto(item.file, info.limits.photoBytes);
      if (mine !== generation) return false;
      const contentType = cleaned.type || resolvePhotoMime(item.file) || "image/jpeg";
      await uploadWithCloudinary(
        "photo",
        cleaned,
        { fileName: item.fileName, contentType, replaceId: item.replaceId, clientUploadId: item.clientUploadId },
        (st, pct, text) => {
          if (mine !== generation) return;
          item.state = st; item.progress = pct; item.statusText = text || "";
          renderQueueItemProgress(item.localId, st, pct, text);
        }
      );
      if (mine !== generation) return false;
      item.state = "done"; item.progress = 100; item.statusText = "Uploaded successfully";
      return true;
    } catch (error) {
      if (mine !== generation) return false;
      item.state = "error"; item.progress = 0; item.statusText = ""; item.error = formatUploadError(error);
      render();
      return false;
    }
  }

  async function uploadOneMusic(item) {
    if (!item || item.state === "uploading" || item.state === "verifying" || item.state === "done") return false;
    const mine = generation;
    item.state = "uploading"; item.progress = 5; item.statusText = "Preparing track…"; item.error = "";
    render();
    try {
      if (!item.contentType) throw new Error("Unsupported audio format.");
      if (item.size > info.limits.audioBytes) throw new Error("Music track exceeds 20 MB.");
      if (!item.duration && item.url) {
        const measured = await measureAudio(item.blob, item.url);
        item.duration = measured.duration;
        item.peaks = measured.peaks;
      }
      if (item.duration && item.duration > info.limits.seconds + 1) {
        throw new Error(`Track exceeds ${Math.round(info.limits.seconds / 60)} minutes.`);
      }
      await uploadWithCloudinary(
        "music",
        item.blob,
        { fileName: item.fileName, title: item.title, contentType: item.contentType, replaceId: item.replaceId || null, clientUploadId: item.clientUploadId, duration: item.duration, peaks: item.peaks },
        (st, pct, text) => {
          if (mine !== generation) return;
          item.state = st; item.progress = pct; item.statusText = text || "";
          renderQueueItemProgress(item.localId, st, pct, text);
        }
      );
      if (mine !== generation) return false;
      item.state = "done"; item.progress = 100; item.statusText = "Uploaded successfully";
      return true;
    } catch (error) {
      if (mine !== generation) return false;
      item.state = "error"; item.progress = 0; item.statusText = ""; item.error = formatUploadError(error);
      render();
      return false;
    }
  }

  async function uploadOneVideo(item) {
    if (!item || item.state === "uploading" || item.state === "verifying" || item.state === "done") return false;
    const mine = generation;
    const maxBytes = info.limits.videoBytes || 50 * 1024 * 1024;
    const maxSec = info.limits.videoSeconds || 300;
    item.state = "uploading"; item.progress = 5; item.statusText = "Preparing video…"; item.error = "";
    render();
    try {
      if (!item.contentType) throw new Error("Unsupported video format.");
      if (item.size > maxBytes) throw new Error(`Video exceeds ${Math.round(maxBytes / (1024 * 1024))} MB.`);
      if (!item.duration && item.url) item.duration = await probeDurationWithElement("video", item.url);
      if (item.duration && item.duration > maxSec + 1) throw new Error(`Video exceeds ${Math.round(maxSec / 60)} minutes.`);
      await uploadWithCloudinary(
        "video",
        item.file,
        { fileName: item.fileName, contentType: item.contentType, replaceId: item.replaceId || null, clientUploadId: item.clientUploadId, duration: item.duration },
        (st, pct, text) => {
          if (mine !== generation) return;
          item.state = st; item.progress = pct; item.statusText = text || "";
          renderQueueItemProgress(item.localId, st, pct, text);
        }
      );
      if (mine !== generation) return false;
      item.state = "done"; item.progress = 100; item.statusText = "Uploaded successfully";
      return true;
    } catch (error) {
      if (mine !== generation) return false;
      item.state = "error"; item.progress = 0; item.statusText = ""; item.error = formatUploadError(error);
      render();
      return false;
    }
  }

  async function runQueue(list, uploadFn, label, before) {
    if (uploadingQueue) return;
    const targets = list.filter((x) => x.state === "ready" || (x.state === "error" && x.contentType !== ""));
    if (!targets.length) return;
    uploadingQueue = true;
    render();
    let okCount = 0, failCount = 0;
    try {
      if (before) await before();
      for (const item of targets) {
        if (await uploadFn(item)) okCount++; else failCount++;
      }
      for (const item of list.filter((x) => x.state === "done")) revokeItem(item);
      if (list === photoQueue) photoQueue = photoQueue.filter((x) => x.state !== "done");
      if (list === musicQueue) musicQueue = musicQueue.filter((x) => x.state !== "done");
      if (list === videoQueue) videoQueue = videoQueue.filter((x) => x.state !== "done");
      await refreshQuiet();
      say(failCount > 0 ? `${okCount} ${label} uploaded. ${failCount} failed — click Retry.` : `${okCount} ${label} saved securely.`);
    } finally {
      uploadingQueue = false;
      render();
    }
  }

  const sortPhotosLocal = (list = []) => [...list].sort((a, b) => {
    const aHas = typeof a.order === "number" && Number.isFinite(a.order);
    const bHas = typeof b.order === "number" && Number.isFinite(b.order);
    if (aHas && bHas && a.order !== b.order) return a.order - b.order;
    return (a.at ?? 0) - (b.at ?? 0);
  });

  async function saveTimeline() {
    await call("timeline", {
      photos: (info.photoList || []).map(({ id, at, caption, meaningful, displaySeconds }, idx) => ({
        id,
        at,
        caption,
        order: idx,
        meaningful: Boolean(meaningful),
        ...(typeof displaySeconds === "number" && Number.isFinite(displaySeconds) ? { displaySeconds } : {})
      }))
    });
    editedPhotos = false;
  }

  async function saveMusicOrder() {
    await call("reorderMusic", { tracks: (info.musicList || []).map(({ id, title }) => ({ id, title })) });
    editedMusic = false;
  }

  function moveItem(arr, index, step, onMove) {
    const a = arr[index], b = arr[index + step];
    if (!b) return;
    arr[index] = b; arr[index + step] = a;
    if (onMove) onMove(a, b);
    render();
  }

  async function refreshQuiet() {
    const mine = generation;
    const next = await call("get");
    if (mine !== generation) return;
    info = next;
    editedPhotos = false;
    editedMusic = false;
    info.photoList = sortPhotosLocal(info.photoList || []);
    info.musicList = info.musicList || [];
    info.videoList = info.videoList || [];
    render();
    updateSummaryCallback();
  }

  function previewMessage() {
    player?.destroy();
    const box = el("div");
    box.dataset.player = "";
    root.querySelector("#previewSlot")?.replaceChildren(
      el("p", { className: "media-meta", textContent: "Preview: only you can see this." }),
      box
    );
    player = createPlayer(box, async () => {
      const fresh = await call("get");
      const local = new Map((info.photoList || []).map((p) => [p.id, p]));
      return {
        ...fresh.player,
        photos: (fresh.player?.photos || [])
          .map((p) => ({ ...p, at: local.get(p.id)?.at ?? p.at, caption: local.get(p.id)?.caption ?? p.caption }))
          .sort((x, y) => x.at - y.at)
      };
    });
  }

  const picker = (label, accept, multiple, onFiles, disabled = false) => el(
    "label",
    { className: "media-picker" },
    el("span", { textContent: label }),
    el("input", {
      type: "file", accept, multiple, disabled,
      onchange: (e) => { const files = [...e.target.files]; e.target.value = ""; if (files.length) onFiles(files); }
    })
  );

  function renderSingleAudioSection({ num, title, sub, kind, item, removeAction, maxLabel, recordBtn = false }) {
    const section = el("section", { className: "media-section" });
    section.append(
      el("div", { className: "media-section-head" },
        el("h2", { textContent: `${num}. ${title}` }),
        el("p", { className: "media-sub", textContent: sub })
      )
    );

    if (recordBtn) {
      const rRow = el("div", { className: "row" });
      if (recorder) {
        rRow.append(btn("Stop recording", () => stopRecording(""), "gold"));
      } else {
        rRow.append(btn(item ? "Re-record voice message" : "Record voice message", () => recordVoiceMessage(), "", uploadingQueue));
      }
      section.append(rRow);
    }

    if (!recorder) {
      section.append(
        picker(
          item ? `Replace ${title.toLowerCase()} (${maxLabel})` : `Choose ${title.toLowerCase()} (${maxLabel})`,
          "audio/*,.mp3,.wav,.m4a,.mp4,.ogg,.opus,.webm,.aac,.flac",
          false,
          (files) => uploadSingleAudio(kind, title, files[0]),
          uploadingQueue
        )
      );
    }

    if (singleUpload && singleUpload.kind === kind) {
      const pBox = el("div", { className: `media-item is-${singleUpload.state}` });
      pBox.dataset.singleProgress = kind;
      pBox.append(
        el("div", { className: "media-item-body" },
          el("strong", { className: "media-name", textContent: singleUpload.fileName }),
          el("span", { className: `media-badge is-${singleUpload.state}`, textContent: singleUpload.text || (singleUpload.state === "error" ? "Upload failed" : "Uploading…") }),
          el("progress", { max: 100, value: singleUpload.progress, hidden: singleUpload.state === "error" }),
          ...(singleUpload.error ? [el("p", { className: "media-error", textContent: singleUpload.error })] : [])
        )
      );
      section.append(pBox);
    }

    if (item) {
      const audioPreviewEl = item.url ? el("audio", { controls: true, preload: "metadata", src: item.url }) : null;
      const previewBtn = audioPreviewEl
        ? btn("Play preview", () => {
            if (audioPreviewEl.paused) {
              for (const other of root.querySelectorAll("audio")) {
                if (other !== audioPreviewEl) other.pause();
              }
              audioPreviewEl.play().catch(() => say("Tap the audio player play icon to preview."));
            } else {
              audioPreviewEl.pause();
            }
          }, "quiet")
        : null;
      if (audioPreviewEl && previewBtn) {
        audioPreviewEl.onplay = () => { previewBtn.textContent = "Pause preview"; };
        audioPreviewEl.onpause = () => { previewBtn.textContent = "Play preview"; };
        audioPreviewEl.onended = () => { previewBtn.textContent = "Play preview"; };
      }

      section.append(
        el("div", { className: "media-saved-card" },
          el("div", { className: "media-saved-meta" },
            el("strong", { className: "media-name", textContent: `${kind === "ringtone" ? "Currently selected: " : ""}${item.fileName || title}` }),
            el("span", {
              className: "media-meta",
              textContent: [shortMime(item.contentType || item.mimeType), item.durationKnown === false ? "" : formatDuration(item.duration), formatBytes(item.size)].filter(Boolean).join(" • ")
            }),
            el("span", {
              className: `media-badge ${item.legacyMissing ? "is-error" : "is-done"}`,
              textContent: item.legacyMissing ? "Needs re-upload" : (kind === "ringtone" ? "Saved to this invitation" : "Uploaded successfully")
            })
          ),
          ...(audioPreviewEl
            ? [audioPreviewEl]
            : [el("p", { className: "media-error", textContent: "Older storage item — replace to migrate to Cloudinary." })]),
          el("div", { className: "row" },
            ...(previewBtn ? [previewBtn] : []),
            btn("Remove", async () => {
              if (uploadingQueue) return;
              const promptText = kind === "ringtone"
                ? `Remove "${item.fileName || title}" and revert to the default soft ringtone?`
                : `Remove "${item.fileName || title}"?`;
              if (await askConfirm(promptText, "Remove")) {
                uploadingQueue = true;
                try {
                  if (audioPreviewEl) audioPreviewEl.pause();
                  await call(removeAction);
                  await refreshQuiet();
                  say(kind === "ringtone" ? "Custom ringtone removed. The default soft ringtone will be used." : `${title} removed.`);
                } catch (err) {
                  say(`Not removed. ${err.message}`);
                } finally {
                  uploadingQueue = false;
                  render();
                }
              }
            }, "", uploadingQueue)
          )
        )
      );
    } else if (kind === "ringtone") {
      section.append(
        el("div", { className: "media-saved-card" },
          el("div", { className: "media-saved-meta" },
            el("strong", { className: "media-name", textContent: "Currently selected: Default soft ringtone" }),
            el("span", { className: "media-meta", textContent: "Built-in gentle phone ring • Plays automatically if no custom ringtone is uploaded." })
          )
        )
      );
    }
    return section;
  }

  function render() {
    player?.destroy();
    player = null;
    if (!info) return;

    const maxPhotos = info.limits.photos || 12;
    const maxMusic = info.limits.musicTracks || 6;
    const maxVideos = info.limits.videos || 4;
    const maxVideoMb = Math.round((info.limits.videoBytes || 50 * 1024 * 1024) / (1024 * 1024));
    const savedMusic = info.musicList || [];
    const savedPhotos = info.photoList || [];
    const savedVideos = info.videoList || [];
    const pendingMusic = musicQueue.filter((m) => m.state !== "done");
    const pendingPhotos = photoQueue.filter((p) => p.state !== "done");
    const pendingVideos = videoQueue.filter((v) => v.state !== "done");

    const welcomeSection = renderSingleAudioSection({
      num: 1, title: "Welcome Introduction Voice (English)", kind: "welcomeAudio", item: info.welcomeAudio, removeAction: "removeWelcomeAudio",
      maxLabel: "max 20 MB, up to 10 min",
      sub: "By default, Stage 1 plays the approved English welcome message using the Gemini voice you picked in Voices. You can optionally upload a custom welcome audio file here."
    });

    const ringtoneSection = renderSingleAudioSection({
      num: 2, title: "Incoming Call Ringtone", kind: "ringtone", item: info.ringtone, removeAction: "removeRingtone",
      maxLabel: "MP3, WAV, M4A — max 10 MB, up to 90 sec",
      sub: "Separate uploaded ringtone saved for this invitation. It loops during the simulated incoming call until she answers or declines — never mixed with welcome audio, personal voice message, or music."
    });

    const voiceSection = renderSingleAudioSection({
      num: 3, title: "Personal Voice Message", kind: "audio", item: info.voiceMessage, removeAction: "removeAudio",
      maxLabel: "max 20 MB, up to 10 min", recordBtn: true,
      sub: "Your actual recorded voice played in Stage 4 right after the AI conversation — never replaced by AI voice."
    });

    if (info.voiceMessage?.url) {
      const tr = info.voiceMessage.transcript || null;
      const draftSegs = Array.isArray(tr?.segments)
        ? tr.segments.map((s) => ({ start: Number(s.start) || 0, end: Number(s.end) || 1, text: String(s.text || "") }))
        : [];
      const trPanel = el("div", { className: "transcript-panel" });
      const trBadge = el("span", {
        className: `media-badge ${tr?.reviewed ? "is-done" : (draftSegs.length ? "is-uploading" : "")}`,
        textContent: tr?.reviewed ? "Reviewed subtitles" : (draftSegs.length ? "Draft — review & save" : "No subtitles yet")
      });
      const trRowsBox = el("div", { className: "transcript-rows" });
      const rebuildRows = () => {
        trRowsBox.textContent = "";
        draftSegs.forEach((seg, idx) => {
          const row = el("div", { className: "transcript-row" },
            el("div", { className: "transcript-times" },
              el("label", { textContent: "Start (s)" }, el("input", {
                type: "number", step: "0.1", min: "0", value: String(seg.start),
                oninput: (e) => { seg.start = Number(e.target.value) || 0; }
              })),
              el("label", { textContent: "End (s)" }, el("input", {
                type: "number", step: "0.1", min: "0.1", value: String(seg.end),
                oninput: (e) => { seg.end = Number(e.target.value) || 0; }
              })),
              btn("Remove", () => { draftSegs.splice(idx, 1); rebuildRows(); }, "transcript-del")
            ),
            el("textarea", {
              rows: 2, maxLength: 400, value: seg.text, placeholder: "Spoken phrase shown at this timestamp…",
              oninput: (e) => { seg.text = e.target.value; }
            })
          );
          trRowsBox.append(row);
        });
      };
      rebuildRows();

      const autoBtn = btn("Auto-transcribe with timestamps", async () => {
        if (uploadingQueue) return;
        uploadingQueue = true;
        autoBtn.disabled = true;
        say("Transcribing your voice message with timestamps…");
        try {
          const res = await api("transcript", { action: "transcribe", experienceId: id });
          await refreshQuiet();
          say(`Generated ${res.transcript?.segments?.length || 0} timestamped subtitle lines. Review them below and tap Save subtitles.`);
        } catch (err) {
          say(`Transcription failed. ${err.message}`);
        } finally {
          uploadingQueue = false;
          autoBtn.disabled = false;
          render();
        }
      }, "quiet", uploadingQueue);

      const addLineBtn = btn("+ Add line", () => {
        const lastEnd = draftSegs.length ? draftSegs[draftSegs.length - 1].end : 0;
        draftSegs.push({ start: Math.round(lastEnd * 10) / 10, end: Math.round((lastEnd + 3) * 10) / 10, text: "" });
        rebuildRows();
      }, "quiet", uploadingQueue);

      const saveSubBtn = btn("Save subtitles", async () => {
        if (uploadingQueue) return;
        uploadingQueue = true;
        saveSubBtn.disabled = true;
        try {
          const clean = draftSegs.filter((s) => s.text.trim());
          await api("transcript", { action: "save", experienceId: id, segments: clean });
          await refreshQuiet();
          say(clean.length ? `Saved ${clean.length} reviewed subtitle lines.` : "Subtitles cleared.");
        } catch (err) {
          say(`Subtitles not saved. ${err.message}`);
        } finally {
          uploadingQueue = false;
          saveSubBtn.disabled = false;
          render();
        }
      }, "gold", uploadingQueue);

      trPanel.append(
        el("div", { className: "transcript-head" },
          el("strong", { textContent: "Synchronized Subtitles" }),
          trBadge
        ),
        el("p", { className: "media-meta", textContent: "Generate timestamped subtitle lines from your uploaded recording, edit any wording or timing, then save so she sees them in sync as you speak." }),
        el("div", { className: "row" }, autoBtn, addLineBtn, saveSubBtn),
        trRowsBox
      );
      voiceSection.append(trPanel);
    }

    // ─── 4. MUSIC TRACKS ───
    const musicSection = el("section", { className: "media-section" });
    musicSection.append(
      el("div", { className: "media-section-head" },
        el("h2", { textContent: `4. Music Tracks (${savedMusic.length} of ${maxMusic})` }),
        el("p", { className: "media-sub", textContent: "Plays continuously alongside your photographs in the integrated Music & Memories experience right after your personal voice message." })
      )
    );
    if (savedMusic.length + pendingMusic.length < maxMusic) {
      musicSection.append(
        picker("Choose music tracks (you can select multiple)", "audio/*,.mp3,.wav,.m4a,.mp4,.ogg,.opus,.webm,.aac,.flac", true, (files) => queueMusicFiles(files), uploadingQueue)
      );
    }
    if (pendingMusic.length > 0) {
      const mQueue = el("div", { className: "media-queue" }, el("h3", { textContent: `Ready to save (${pendingMusic.length})` }));
      for (const item of pendingMusic) {
        const card = el("div", { className: `media-item is-${item.state}` });
        card.dataset.localId = item.localId;
        card.append(el("div", { className: "media-item-body" },
          el("strong", { className: "media-name", textContent: item.fileName }),
          el("input", { value: item.title, maxLength: 80, placeholder: "Track title", oninput: (e) => { item.title = e.target.value; } }),
          el("span", { className: "media-meta", textContent: [shortMime(item.contentType), formatDuration(item.duration), formatBytes(item.size)].filter(Boolean).join(" • ") }),
          ...(item.url ? [el("audio", { controls: true, preload: "metadata", src: item.url })] : []),
          el("span", { className: `media-badge is-${item.state}`, textContent: statusLabel(item) }),
          el("progress", { max: 100, value: item.progress, hidden: item.state === "ready" || item.state === "error" }),
          ...(item.error ? [el("p", { className: "media-error", textContent: item.error })] : []),
          el("div", { className: "row" },
            ...(item.state === "error" && item.contentType ? [btn("Retry", async () => {
              if (uploadingQueue) return;
              uploadingQueue = true;
              const ok = await uploadOneMusic(item);
              if (ok) { revokeItem(item); musicQueue = musicQueue.filter((m) => m !== item); await refreshQuiet(); say(`Uploaded "${item.title}".`); }
              uploadingQueue = false; render();
            }, "gold", uploadingQueue)] : []),
            btn("Remove", () => { if (item.state === "uploading" || item.state === "verifying") return; revokeItem(item); musicQueue = musicQueue.filter((m) => m !== item); render(); }, "", item.state === "uploading" || item.state === "verifying")
          )
        ));
        mQueue.append(card);
      }
      const uploadable = pendingMusic.filter((m) => m.state === "ready" || (m.state === "error" && m.contentType)).length;
      if (uploadable > 0) mQueue.append(btn(uploadingQueue ? "Uploading tracks…" : `Upload ${uploadable} track${uploadable > 1 ? "s" : ""}`, () => runQueue(musicQueue, uploadOneMusic, "track(s)"), "gold media-primary-btn", uploadingQueue));
      musicSection.append(mQueue);
    }
    if (savedMusic.length > 0) {
      const mList = el("div", { className: "media-saved-list" }, el("h3", { textContent: `Saved music tracks (${savedMusic.length})` }));
      savedMusic.forEach((track, idx) => {
        mList.append(el("div", { className: "media-saved-card" },
          el("div", { className: "media-saved-meta" },
            el("strong", { className: "media-name", textContent: `${idx + 1}. ${track.title || track.fileName}` }),
            el("span", { className: "media-meta", textContent: [shortMime(track.contentType || track.mimeType), track.durationKnown === false ? "" : formatDuration(track.duration), formatBytes(track.size)].filter(Boolean).join(" • ") }),
            el("span", { className: `media-badge ${track.legacyMissing ? "is-error" : "is-done"}`, textContent: track.legacyMissing ? "Needs re-upload" : "Uploaded successfully" })
          ),
          el("label", { textContent: "Track title" }, el("input", { value: track.title || track.fileName || "", maxLength: 80, oninput: (e) => { track.title = e.target.value; editedMusic = true; } })),
          ...(track.url ? [el("audio", { controls: true, preload: "metadata", src: track.url })] : [el("p", { className: "media-error", textContent: "Older storage item — remove and re-upload." })]),
          el("div", { className: "row" },
            btn("↑ Earlier", () => { moveItem(info.musicList, idx, -1); editedMusic = true; say("Music order changed. Save music order to apply."); }, "", uploadingQueue || idx === 0),
            btn("↓ Later", () => { moveItem(info.musicList, idx, 1); editedMusic = true; say("Music order changed. Save music order to apply."); }, "", uploadingQueue || idx === savedMusic.length - 1),
            btn("Remove", async () => {
              if (uploadingQueue) return;
              if (await askConfirm(`Remove "${track.title || track.fileName}"?`, "Remove")) {
                uploadingQueue = true;
                try { if (editedMusic) await saveMusicOrder(); await call("removeMusic", { trackId: track.id }); await refreshQuiet(); say("Track removed."); }
                catch (err) { say(`Not removed. ${err.message}`); }
                finally { uploadingQueue = false; render(); }
              }
            }, "", uploadingQueue)
          ),
          picker("Replace track", "audio/*,.mp3,.wav,.m4a,.mp4,.ogg,.opus,.webm,.aac,.flac", false, (f) => queueMusicFiles(f.slice(0, 1), track.id), uploadingQueue)
        ));
      });
      mList.append(btn("Save music order & titles", async () => {
        if (uploadingQueue) return;
        uploadingQueue = true;
        try { await saveMusicOrder(); await refreshQuiet(); say("Music order and titles saved."); }
        catch (err) { say(`Not saved. ${err.message}`); }
        finally { uploadingQueue = false; render(); }
      }, "gold", uploadingQueue));
      musicSection.append(mList);
    }

    // ─── 5. PHOTOGRAPHS ───
    const picturesSection = el("section", { className: "media-section" });
    picturesSection.append(
      el("div", { className: "media-section-head" },
        el("h2", { textContent: `5. Photographs (${savedPhotos.length} of ${maxPhotos})` }),
        el("p", { className: "media-sub", textContent: "Appear individually in the integrated Music & Memories experience while music plays. The last photograph in your order is automatically the final photograph before your closing message." })
      )
    );
    if (savedPhotos.length + pendingPhotos.length < maxPhotos) {
      picturesSection.append(picker("Choose pictures (you can select multiple)", "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp", true, (files) => queuePhotoFiles(files), uploadingQueue));
    }
    if (pendingPhotos.length > 0) {
      const qBox = el("div", { className: "media-queue" }, el("h3", { textContent: `Ready to save (${pendingPhotos.length})` }));
      for (const item of pendingPhotos) {
        const card = el("div", { className: `media-item is-${item.state}` });
        card.dataset.localId = item.localId;
        if (item.url) card.append(el("img", { src: item.url, alt: item.fileName, className: "media-thumb" }));
        card.append(el("div", { className: "media-item-body" },
          el("strong", { className: "media-name", textContent: item.fileName }),
          el("span", { className: "media-meta", textContent: `${formatBytes(item.size)} ${item.replaceId ? "• Replaces existing" : ""}`.trim() }),
          el("span", { className: `media-badge is-${item.state}`, textContent: statusLabel(item) }),
          el("progress", { max: 100, value: item.progress, hidden: item.state === "ready" || item.state === "error" }),
          ...(item.error ? [el("p", { className: "media-error", textContent: item.error })] : []),
          el("div", { className: "row" },
            ...(item.state === "error" ? [btn("Retry", async () => {
              if (uploadingQueue) return;
              uploadingQueue = true;
              const ok = await uploadOnePhoto(item);
              if (ok) { revokeItem(item); photoQueue = photoQueue.filter((p) => p !== item); await refreshQuiet(); say(`Uploaded "${item.fileName}".`); }
              uploadingQueue = false; render();
            }, "gold", uploadingQueue)] : []),
            btn("Remove", () => { if (item.state === "uploading" || item.state === "verifying") return; revokeItem(item); photoQueue = photoQueue.filter((p) => p !== item); render(); }, "", item.state === "uploading" || item.state === "verifying")
          )
        ));
        qBox.append(card);
      }
      const uploadableCount = pendingPhotos.filter((p) => p.state === "ready" || p.state === "error").length;
      if (uploadableCount > 0) qBox.append(btn(uploadingQueue ? "Uploading pictures…" : `Upload ${uploadableCount} picture${uploadableCount > 1 ? "s" : ""}`, () => runQueue(photoQueue, uploadOnePhoto, "picture(s)", () => editedPhotos ? saveTimeline() : null), "gold media-primary-btn", uploadingQueue));
      picturesSection.append(qBox);
    }
    if (savedPhotos.length > 0) {
      const savedGrid = el("div", { className: "media-saved-list" }, el("h3", { textContent: `Saved pictures (${savedPhotos.length})` }));
      savedPhotos.forEach((photo, i) => {
        savedGrid.append(el("div", { className: "photo-row media-saved-card" },
          ...(photo.url ? [el("img", { src: photo.url, alt: photo.fileName || `Photo ${i + 1}` })] : [el("p", { className: "media-error", textContent: "Older storage item — replace to migrate to Cloudinary." })]),
          el("div", { className: "media-saved-meta" },
            el("strong", { className: "media-name", textContent: `${i + 1}. ${photo.fileName || `Photo ${i + 1}`}${i === savedPhotos.length - 1 ? " · Final photograph" : ""}` }),
            el("span", { className: "media-meta", textContent: [shortMime(photo.contentType || photo.mimeType), formatBytes(photo.size)].filter(Boolean).join(" • ") }),
            el("span", { className: `media-badge ${photo.legacyMissing ? "is-error" : "is-done"}`, textContent: photo.legacyMissing ? "Needs re-upload" : (i === savedPhotos.length - 1 ? "Final moment" : "Uploaded successfully") })
          ),
          el("label", { textContent: "Caption" }, el("input", { value: photo.caption || "", maxLength: info.limits.caption, oninput: (e) => { photo.caption = e.target.value; editedPhotos = true; } })),
          ...(i < savedPhotos.length - 1
            ? [el("label", { textContent: "Display pacing" },
                el("select", {
                  onchange: (e) => { photo.meaningful = e.target.value === "meaningful"; editedPhotos = true; }
                },
                  el("option", { value: "normal", textContent: "Normal moment (8 sec)", selected: !photo.meaningful }),
                  el("option", { value: "meaningful", textContent: "Meaningful moment (11 sec)", selected: Boolean(photo.meaningful) })
                )
              )]
            : [el("p", { className: "media-meta", textContent: "Stays visible longer (14 sec) before revealing your final romantic message." })]
          ),
          el("div", { className: "row" },
            btn("↑ Earlier", () => { moveItem(info.photoList, i, -1, (a, b) => { [a.at, b.at] = [b.at, a.at]; }); editedPhotos = true; say("Order changed. Save picture details to apply."); }, "", uploadingQueue || i === 0),
            btn("↓ Later", () => { moveItem(info.photoList, i, 1, (a, b) => { [a.at, b.at] = [b.at, a.at]; }); editedPhotos = true; say("Order changed. Save picture details to apply."); }, "", uploadingQueue || i === savedPhotos.length - 1),
            ...(i < savedPhotos.length - 1 ? [btn("Make final", () => {
              const [picked] = info.photoList.splice(i, 1);
              info.photoList.push(picked);
              editedPhotos = true;
              say(`"${picked.fileName || `Photo ${i + 1}`}" moved to the final moment. Save picture captions & order to apply.`);
              render();
            }, "", uploadingQueue)] : []),
            btn("Remove", async () => {
              if (uploadingQueue) return;
              if (await askConfirm(`Remove "${photo.fileName || `Photo ${i + 1}`}"?`, "Remove")) {
                uploadingQueue = true;
                try { if (editedPhotos) await saveTimeline(); await call("removePhoto", { photoId: photo.id }); await refreshQuiet(); say("Picture removed."); }
                catch (err) { say(`Not removed. ${err.message}`); }
                finally { uploadingQueue = false; render(); }
              }
            }, "", uploadingQueue)
          ),
          picker("Replace picture", "image/jpeg,image/png,image/webp", false, (f) => queuePhotoFiles(f.slice(0, 1), photo.id), uploadingQueue)
        ));
      });
      savedGrid.append(btn("Save picture captions & order", async () => {
        if (uploadingQueue) return;
        uploadingQueue = true;
        try { await saveTimeline(); await refreshQuiet(); say("Picture changes saved."); }
        catch (err) { say(`Not saved. ${err.message}`); }
        finally { uploadingQueue = false; render(); }
      }, "gold", uploadingQueue));
      picturesSection.append(savedGrid);
    }

    // ─── 6. FINAL PERSONAL VIDEO (DEDICATED FINAL STAGE) ───
    const videoSection = el("section", { className: "media-section" });
    videoSection.append(
      el("div", { className: "media-section-head" },
        el("h2", { textContent: `6. Final Personal Video (${savedVideos.length} of ${maxVideos})` }),
        el("p", { className: "media-sub", textContent: `Plays immediately AFTER both Music and Photographs finish — never underneath or alongside photos. MP4, WebM, MOV, or OGG (max ${maxVideoMb} MB each, up to 5 min).` })
      )
    );
    if (savedVideos.length + pendingVideos.length < maxVideos) {
      videoSection.append(picker("Choose video files (you can select multiple)", "video/mp4,video/webm,video/quicktime,video/ogg,.mp4,.m4v,.webm,.mov,.ogv", true, (files) => queueVideoFiles(files), uploadingQueue));
    }
    if (pendingVideos.length > 0) {
      const vQueueBox = el("div", { className: "media-queue" }, el("h3", { textContent: `Ready to save (${pendingVideos.length})` }));
      for (const item of pendingVideos) {
        const card = el("div", { className: `media-item is-${item.state}` });
        card.dataset.localId = item.localId;
        card.append(el("div", { className: "media-item-body" },
          el("strong", { className: "media-name", textContent: item.fileName }),
          el("span", { className: "media-meta", textContent: [shortMime(item.contentType), formatDuration(item.duration), formatBytes(item.size)].filter(Boolean).join(" • ") }),
          ...(item.url ? [el("video", { controls: true, preload: "metadata", playsInline: true, src: item.url, className: "media-video-preview" })] : []),
          el("span", { className: `media-badge is-${item.state}`, textContent: statusLabel(item) }),
          el("progress", { max: 100, value: item.progress, hidden: item.state === "ready" || item.state === "error" }),
          ...(item.error ? [el("p", { className: "media-error", textContent: item.error })] : []),
          el("div", { className: "row" },
            ...(item.state === "error" && item.contentType ? [btn("Retry", async () => {
              if (uploadingQueue) return;
              uploadingQueue = true;
              const ok = await uploadOneVideo(item);
              if (ok) { revokeItem(item); videoQueue = videoQueue.filter((v) => v !== item); await refreshQuiet(); say(`Uploaded "${item.fileName}".`); }
              uploadingQueue = false; render();
            }, "gold", uploadingQueue)] : []),
            btn("Remove", () => { if (item.state === "uploading" || item.state === "verifying") return; revokeItem(item); videoQueue = videoQueue.filter((v) => v !== item); render(); }, "", item.state === "uploading" || item.state === "verifying")
          )
        ));
        vQueueBox.append(card);
      }
      const uploadableVideos = pendingVideos.filter((v) => v.state === "ready" || (v.state === "error" && v.contentType)).length;
      if (uploadableVideos > 0) vQueueBox.append(btn(uploadingQueue ? "Uploading videos…" : `Upload ${uploadableVideos} video${uploadableVideos > 1 ? "s" : ""}`, () => runQueue(videoQueue, uploadOneVideo, "video(s)"), "gold media-primary-btn", uploadingQueue));
      videoSection.append(vQueueBox);
    }
    if (savedVideos.length > 0) {
      const savedVList = el("div", { className: "media-saved-list" }, el("h3", { textContent: `Saved videos (${savedVideos.length})` }));
      savedVideos.forEach((video, idx) => {
        savedVList.append(el("div", { className: "media-saved-card" },
          el("div", { className: "media-saved-meta" },
            el("strong", { className: "media-name", textContent: `${idx + 1}. ${video.fileName || `Video ${idx + 1}`}` }),
            el("span", { className: "media-meta", textContent: [shortMime(video.contentType || video.mimeType), video.durationKnown === false ? "" : formatDuration(video.duration), formatBytes(video.size)].filter(Boolean).join(" • ") }),
            el("span", { className: `media-badge ${video.legacyMissing ? "is-error" : "is-done"}`, textContent: video.legacyMissing ? "Needs re-upload" : "Uploaded successfully" })
          ),
          ...(video.url ? [el("video", { controls: true, preload: "metadata", playsInline: true, src: video.url, className: "media-video-preview" })] : [el("p", { className: "media-error", textContent: "Video unavailable — remove and re-upload." })]),
          el("div", { className: "row" },
            btn("Remove", async () => {
              if (uploadingQueue) return;
              if (await askConfirm(`Remove "${video.fileName || `Video ${idx + 1}`}"?`, "Remove")) {
                uploadingQueue = true;
                try { await call("removeVideo", { videoId: video.id }); await refreshQuiet(); say("Video removed."); }
                catch (err) { say(`Not removed. ${err.message}`); }
                finally { uploadingQueue = false; render(); }
              }
            }, "", uploadingQueue)
          ),
          picker("Replace video", "video/mp4,video/webm,video/quicktime,video/ogg,.mp4,.m4v,.webm,.mov,.ogv", false, (f) => queueVideoFiles(f.slice(0, 1), video.id), uploadingQueue)
        ));
      });
      videoSection.append(savedVList);
    }

    root.replaceChildren(
      el("h1", { textContent: "My Message" }),
      statusEl,
      welcomeSection,
      ringtoneSection,
      voiceSection,
      musicSection,
      picturesSection,
      videoSection,
      ...((info.voiceMessage || savedMusic.length > 0 || savedVideos.length > 0) ? [btn("Preview message & media", previewMessage)] : []),
      el("div", { id: "previewSlot" })
    );
  }

  async function refresh() {
    const mine = generation;
    const next = await call("get");
    if (mine !== generation) return;
    info = next;
    editedPhotos = false;
    editedMusic = false;
    info.photoList = sortPhotosLocal(info.photoList || []);
    info.musicList = info.musicList || [];
    info.videoList = info.videoList || [];
    render();
    updateSummaryCallback();
  }

  function clear() {
    generation++;
    stopRecording("");
    for (const item of photoQueue) revokeItem(item);
    for (const item of musicQueue) revokeItem(item);
    for (const item of videoQueue) revokeItem(item);
    photoQueue = []; musicQueue = []; videoQueue = []; singleUpload = null;
    player?.destroy();
    id = null; info = null; player = null; editedPhotos = false; editedMusic = false; uploadingQueue = false;
    say("");
    root.textContent = "";
  }

  return {
    clear,
    dirty: () => Boolean(photoQueue.length || musicQueue.length || videoQueue.length || recorder || editedPhotos || editedMusic || uploadingQueue),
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
