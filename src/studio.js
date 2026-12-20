// "My Message": multi-image, multi-audio, and video studio backed by Cloudinary authenticated storage.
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
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
};

const shortMime = (mime) => {
  const map = {
    "audio/mpeg": "MP3",
    "audio/mp4": "M4A",
    "audio/wav": "WAV",
    "audio/ogg": "OGG",
    "audio/webm": "WebM",
    "audio/aac": "AAC",
    "audio/flac": "FLAC",
    "video/mp4": "MP4",
    "video/webm": "WebM",
    "video/quicktime": "MOV",
    "video/ogg": "OGV",
    "image/jpeg": "JPEG",
    "image/png": "PNG",
    "image/webp": "WebP"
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

// Measures real duration and a 48-bar waveform when decodable, falling back gracefully on mobile formats.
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
      // Fall through to metadata duration + neutral peaks
    } finally {
      context?.close?.().catch?.(() => {});
    }
  }
  return { duration: fallbackDur, peaks: DEFAULT_PEAKS };
}

async function decodeImage(picked) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(picked, { imageOrientation: "from-image" });
    } catch {
      // Try HTMLImageElement fallback below
    }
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

// Redraws through a canvas to strip EXIF metadata, preserve orientation, and fit within photo limits.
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

// Direct signed browser upload to Cloudinary via multipart/form-data POST with live progress.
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
  let edited = false, uploadingQueue = false, generation = 0;
  let photoQueue = []; // { localId, clientUploadId, file, fileName, size, url, state, progress, error, replaceId }
  let audioQueue = []; // { localId, clientUploadId, blob, fileName, contentType, size, url, duration, peaks, state, progress, error }
  let videoQueue = []; // { localId, clientUploadId, file, fileName, contentType, size, url, duration, state, progress, error }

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
      hasAudio: Boolean(info.audio || (info.audioList && info.audioList.length > 0)),
      audioCount: info.audioList ? info.audioList.length : (info.audio ? 1 : 0),
      videoCount: info.videoList ? info.videoList.length : 0,
      photoCount: info.photoList ? info.photoList.length : (info.photos || 0)
    });
  }

  async function queueAudioFiles(files) {
    if (!info) return;
    const maxFiles = info.limits.audioFiles || 6;
    const activeQueued = audioQueue.filter((item) => item.state !== "done").length;
    const remaining = maxFiles - info.audioList.length - activeQueued;
    if (remaining <= 0) {
      return say(`You can add up to ${maxFiles} audio files for this invitation.`);
    }
    const accepted = files.slice(0, remaining);
    const skipped = files.length - accepted.length;

    for (const file of accepted) {
      const contentType = resolveAudioMime(file);
      const localId = `aud-${seqId++}`;
      if (!contentType) {
        audioQueue.push({
          localId,
          blob: file,
          fileName: file.name || "audio",
          contentType: "",
          size: file.size || 0,
          url: null,
          duration: null,
          peaks: DEFAULT_PEAKS,
          state: "error",
          progress: 0,
          error: "Unsupported audio format. Use MP3, WAV, M4A, OGG, WebM, AAC, or FLAC."
        });
        continue;
      }
      if (file.size > info.limits.audioBytes) {
        audioQueue.push({
          localId,
          blob: file,
          fileName: file.name || "audio",
          contentType,
          size: file.size,
          url: null,
          duration: null,
          peaks: DEFAULT_PEAKS,
          state: "error",
          progress: 0,
          error: `File exceeds the ${Math.round(info.limits.audioBytes / (1024 * 1024))} MB limit.`
        });
        continue;
      }
      const url = URL.createObjectURL(file);
      const item = {
        localId,
        clientUploadId: newUploadId(),
        blob: file,
        fileName: file.name || `audio-${Date.now()}`,
        contentType,
        size: file.size,
        url,
        duration: null,
        peaks: DEFAULT_PEAKS,
        state: "ready",
        progress: 0,
        statusText: "",
        error: ""
      };
      audioQueue.push(item);
      render();
      measureAudio(file, url).then((details) => {
        if (!audioQueue.includes(item)) return;
        item.duration = details.duration;
        item.peaks = details.peaks;
        if (details.duration && details.duration > info.limits.seconds + 1) {
          item.state = "error";
          item.error = `Audio exceeds ${Math.round(info.limits.seconds / 60)} minutes.`;
        }
        render();
      }).catch(() => {});
    }
    say(
      skipped > 0
        ? `Added ${accepted.length} audio file(s). ${skipped} skipped (max ${maxFiles} per invitation). Review and click Upload.`
        : `Added ${accepted.length} audio file(s). Preview below, then click Upload.`
    );
    render();
  }

  async function queueVideoFiles(files) {
    if (!info) return;
    const maxVideos = info.limits.videos || 4;
    const maxBytes = info.limits.videoBytes || 50 * 1024 * 1024;
    const maxSec = info.limits.videoSeconds || 300;
    const activeQueued = videoQueue.filter((item) => item.state !== "done").length;
    const remaining = maxVideos - info.videoList.length - activeQueued;
    if (remaining <= 0) {
      return say(`You can add up to ${maxVideos} videos for this invitation.`);
    }
    const accepted = files.slice(0, remaining);
    const skipped = files.length - accepted.length;

    for (const file of accepted) {
      const contentType = resolveVideoMime(file);
      const localId = `vid-${seqId++}`;
      if (!contentType) {
        videoQueue.push({
          localId,
          file,
          fileName: file.name || "video",
          contentType: "",
          size: file.size || 0,
          url: null,
          duration: null,
          state: "error",
          progress: 0,
          error: "Unsupported video format. Use MP4, WebM, MOV, or OGG."
        });
        continue;
      }
      if (file.size > maxBytes) {
        videoQueue.push({
          localId,
          file,
          fileName: file.name || "video",
          contentType,
          size: file.size,
          url: null,
          duration: null,
          state: "error",
          progress: 0,
          error: `Video exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`
        });
        continue;
      }
      const url = URL.createObjectURL(file);
      const item = {
        localId,
        clientUploadId: newUploadId(),
        file,
        fileName: file.name || `video-${Date.now()}.mp4`,
        contentType,
        size: file.size,
        url,
        duration: null,
        state: "ready",
        progress: 0,
        statusText: "",
        error: ""
      };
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
    say(
      skipped > 0
        ? `Added ${accepted.length} video(s). ${skipped} skipped (max ${maxVideos} per invitation). Review and click Upload.`
        : `Added ${accepted.length} video(s). Preview below, then click Upload.`
    );
    render();
  }

  function queuePhotoFiles(files, replaceId = null) {
    if (!info) return;
    if (replaceId) {
      if (uploadingQueue) return;
      const picked = files[0];
      if (!picked) return;
      const mime = resolvePhotoMime(picked);
      if (!mime) return say("Use a JPEG, JPG, PNG, or WebP picture.");
      const localId = `img-${seqId++}`;
      const url = URL.createObjectURL(picked);
      const item = {
        localId,
        clientUploadId: newUploadId(),
        file: picked,
        fileName: picked.name || "photo",
        size: picked.size,
        url,
        state: "ready",
        progress: 0,
        statusText: "",
        error: "",
        replaceId
      };
      photoQueue.push(item);
      uploadingQueue = true;
      render();
      uploadOnePhoto(item)
        .then(async (ok) => {
          if (ok) {
            revokeItem(item);
            photoQueue = photoQueue.filter((p) => p !== item);
            await refreshQuiet();
            say(`Replaced with "${item.fileName}".`);
          }
        })
        .finally(() => {
          uploadingQueue = false;
          render();
        });
      return;
    }

    const maxPhotos = info.limits.photos || 12;
    const activeQueued = photoQueue.filter((item) => item.state !== "done").length;
    const remaining = maxPhotos - info.photoList.length - activeQueued;
    if (remaining <= 0) {
      return say(`You can add up to ${maxPhotos} pictures for this invitation.`);
    }
    const accepted = files.slice(0, remaining);
    const skipped = files.length - accepted.length;

    for (const file of accepted) {
      const mime = resolvePhotoMime(file);
      const localId = `img-${seqId++}`;
      if (!mime) {
        photoQueue.push({
          localId,
          file,
          fileName: file.name || "image",
          size: file.size || 0,
          url: null,
          state: "error",
          progress: 0,
          error: "Unsupported image format. Use JPEG, JPG, PNG, or WebP.",
          replaceId: null
        });
        continue;
      }
      if (file.size > 25 * 1024 * 1024) {
        photoQueue.push({
          localId,
          file,
          fileName: file.name || "image",
          size: file.size,
          url: null,
          state: "error",
          progress: 0,
          error: "Image is over 25 MB.",
          replaceId: null
        });
        continue;
      }
      photoQueue.push({
        localId,
        clientUploadId: newUploadId(),
        file,
        fileName: file.name || `photo-${Date.now()}.jpg`,
        size: file.size,
        url: URL.createObjectURL(file),
        state: "ready",
        progress: 0,
        statusText: "",
        error: "",
        replaceId: null
      });
    }
    say(
      skipped > 0
        ? `Added ${accepted.length} picture(s). ${skipped} skipped (max ${maxPhotos} per invitation). Review and click Upload.`
        : `Added ${accepted.length} picture(s). Preview below, then click Upload.`
    );
    render();
  }

  async function record() {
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
      const current = recorder, tracks = stream;
      current.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      current.onerror = () => stopRecording("Recording was interrupted.");
      tracks.getTracks()[0].onended = () => stopRecording("The microphone was disconnected.");
      current.onstop = async () => {
        clearInterval(timer);
        tracks.getTracks().forEach((t) => t.stop());
        recorder = null;
        if (mine !== generation) return;
        const rawMime = (current.mimeType || "audio/webm").split(";")[0];
        const ext = rawMime.includes("mp4") ? "m4a" : rawMime.includes("ogg") ? "ogg" : "webm";
        const recordedFile = new File(chunks, `voice-recording-${new Date().toISOString().slice(11, 19).replace(/:/g, "-")}.${ext}`, { type: rawMime });
        await queueAudioFiles([recordedFile]);
      };
      current.start(1000);
      render();
      timer = setInterval(() => {
        const seconds = Math.floor((Date.now() - started) / 1000);
        say(`● Recording ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);
        if (seconds >= (info.limits.seconds || 600)) stopRecording("Maximum length reached.");
      }, 250);
    } catch (error) {
      say(
        error.name === "NotAllowedError"
          ? "Microphone access is off. Allow it in the browser, or upload audio files instead."
          : "Recording could not start. You can upload audio files instead."
      );
    }
  }

  // Signed direct upload to Cloudinary -> server verification (finalize).
  // Falls back to authenticated server proxy (uploadDirect) only on network interruption for files <= 4 MB.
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
      // With Overwrite disabled, a retry may hit "already exists" if the first upload reached Cloudinary.
      if (err?.isAlreadyExists) shouldFinalize = true;
    }

    if (shouldFinalize) {
      onProgress("verifying", 92, "Verifying & saving…");
      const saved = await call("finalize", {
        kind,
        publicId,
        fileName: meta.fileName,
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

  async function uploadOnePhoto(item) {
    if (!item || item.state === "uploading" || item.state === "verifying" || item.state === "done") return false;
    const mine = generation;
    item.state = "uploading";
    item.progress = 5;
    item.statusText = "Preparing picture…";
    item.error = "";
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
          item.state = st;
          item.progress = pct;
          item.statusText = text || "";
          renderQueueItemProgress(item.localId, st, pct, text);
        }
      );
      if (mine !== generation) return false;
      item.state = "done";
      item.progress = 100;
      item.statusText = "Uploaded successfully";
      item.error = "";
      return true;
    } catch (error) {
      if (mine !== generation) return false;
      item.state = "error";
      item.progress = 0;
      item.statusText = "";
      item.error = formatUploadError(error);
      render();
      return false;
    }
  }

  async function uploadOneAudio(item) {
    if (!item || item.state === "uploading" || item.state === "verifying" || item.state === "done") return false;
    const mine = generation;
    item.state = "uploading";
    item.progress = 5;
    item.statusText = "Preparing audio…";
    item.error = "";
    render();
    try {
      if (!item.contentType) throw new Error("Unsupported audio format.");
      if (item.size > info.limits.audioBytes) throw new Error("Audio file exceeds the 20 MB limit.");
      if (!item.duration && item.url) {
        const measured = await measureAudio(item.blob, item.url);
        item.duration = measured.duration;
        item.peaks = measured.peaks;
      }
      if (item.duration && item.duration > info.limits.seconds + 1) {
        throw new Error(`Audio exceeds ${Math.round(info.limits.seconds / 60)} minutes.`);
      }
      await uploadWithCloudinary(
        "audio",
        item.blob,
        {
          fileName: item.fileName,
          contentType: item.contentType,
          clientUploadId: item.clientUploadId,
          duration: item.duration,
          peaks: item.peaks
        },
        (st, pct, text) => {
          if (mine !== generation) return;
          item.state = st;
          item.progress = pct;
          item.statusText = text || "";
          renderQueueItemProgress(item.localId, st, pct, text);
        }
      );
      if (mine !== generation) return false;
      item.state = "done";
      item.progress = 100;
      item.statusText = "Uploaded successfully";
      item.error = "";
      return true;
    } catch (error) {
      if (mine !== generation) return false;
      item.state = "error";
      item.progress = 0;
      item.statusText = "";
      item.error = formatUploadError(error);
      render();
      return false;
    }
  }

  async function uploadOneVideo(item) {
    if (!item || item.state === "uploading" || item.state === "verifying" || item.state === "done") return false;
    const mine = generation;
    const maxBytes = info.limits.videoBytes || 50 * 1024 * 1024;
    const maxSec = info.limits.videoSeconds || 300;
    item.state = "uploading";
    item.progress = 5;
    item.statusText = "Preparing video…";
    item.error = "";
    render();
    try {
      if (!item.contentType) throw new Error("Unsupported video format.");
      if (item.size > maxBytes) throw new Error(`Video exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
      if (!item.duration && item.url) {
        item.duration = await probeDurationWithElement("video", item.url);
      }
      if (item.duration && item.duration > maxSec + 1) {
        throw new Error(`Video exceeds ${Math.round(maxSec / 60)} minutes.`);
      }
      await uploadWithCloudinary(
        "video",
        item.file,
        {
          fileName: item.fileName,
          contentType: item.contentType,
          clientUploadId: item.clientUploadId,
          duration: item.duration
        },
        (st, pct, text) => {
          if (mine !== generation) return;
          item.state = st;
          item.progress = pct;
          item.statusText = text || "";
          renderQueueItemProgress(item.localId, st, pct, text);
        }
      );
      if (mine !== generation) return false;
      item.state = "done";
      item.progress = 100;
      item.statusText = "Uploaded successfully";
      item.error = "";
      return true;
    } catch (error) {
      if (mine !== generation) return false;
      item.state = "error";
      item.progress = 0;
      item.statusText = "";
      item.error = formatUploadError(error);
      render();
      return false;
    }
  }

  function renderQueueItemProgress(localId, st, pct, text = "") {
    const row = root.querySelector(`[data-local-id="${localId}"]`);
    if (!row) return;
    const bar = row.querySelector("progress");
    const badge = row.querySelector(".media-badge");
    if (bar) {
      bar.hidden = false;
      bar.value = pct;
    }
    if (badge) {
      badge.className = `media-badge is-${st}`;
      badge.textContent = text || (st === "verifying" ? "Saving to Cloudinary…" : st === "done" ? "Uploaded successfully" : `Uploading… ${pct}%`);
    }
  }

  async function refreshQuiet() {
    const mine = generation;
    const next = await call("get");
    if (mine !== generation) return;
    info = next;
    edited = false;
    info.photoList = (info.photoList || []).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    info.audioList = info.audioList || [];
    info.videoList = info.videoList || [];
    render();
    updateSummaryCallback();
  }

  async function uploadAllPhotos() {
    if (uploadingQueue) return;
    const targets = photoQueue.filter((p) => p.state === "ready" || p.state === "error");
    if (!targets.length) return;
    uploadingQueue = true;
    render();
    let okCount = 0, failCount = 0;
    try {
      if (edited) await saveTimeline();
      for (const item of targets) {
        const ok = await uploadOnePhoto(item);
        if (ok) okCount++; else failCount++;
      }
      for (const item of photoQueue.filter((p) => p.state === "done")) revokeItem(item);
      photoQueue = photoQueue.filter((p) => p.state !== "done");
      await refreshQuiet();
      say(
        failCount > 0
          ? `${okCount} picture(s) uploaded. ${failCount} failed — click Retry on the failed item(s).`
          : `${okCount} picture(s) saved securely.`
      );
    } finally {
      uploadingQueue = false;
      render();
    }
  }

  async function uploadAllAudio() {
    if (uploadingQueue) return;
    const targets = audioQueue.filter((a) => a.state === "ready" || a.state === "error");
    if (!targets.length) return;
    uploadingQueue = true;
    render();
    let okCount = 0, failCount = 0;
    try {
      for (const item of targets) {
        const ok = await uploadOneAudio(item);
        if (ok) okCount++; else failCount++;
      }
      for (const item of audioQueue.filter((a) => a.state === "done")) revokeItem(item);
      audioQueue = audioQueue.filter((a) => a.state !== "done");
      await refreshQuiet();
      say(
        failCount > 0
          ? `${okCount} audio file(s) uploaded. ${failCount} failed — click Retry on the failed item(s).`
          : `${okCount} audio file(s) saved securely.`
      );
    } finally {
      uploadingQueue = false;
      render();
    }
  }

  async function uploadAllVideos() {
    if (uploadingQueue) return;
    const targets = videoQueue.filter((v) => v.state === "ready" || (v.state === "error" && v.contentType));
    if (!targets.length) return;
    uploadingQueue = true;
    render();
    let okCount = 0, failCount = 0;
    try {
      for (const item of targets) {
        const ok = await uploadOneVideo(item);
        if (ok) okCount++; else failCount++;
      }
      for (const item of videoQueue.filter((v) => v.state === "done")) revokeItem(item);
      videoQueue = videoQueue.filter((v) => v.state !== "done");
      await refreshQuiet();
      say(
        failCount > 0
          ? `${okCount} video(s) uploaded. ${failCount} failed — click Retry on the failed item(s).`
          : `${okCount} video(s) saved securely.`
      );
    } finally {
      uploadingQueue = false;
      render();
    }
  }

  async function saveTimeline() {
    await call("timeline", {
      photos: info.photoList.map(({ id, at, caption }) => ({ id, at, caption }))
    });
    edited = false;
  }

  function movePhoto(index, step) {
    const a = info.photoList[index], b = info.photoList[index + step];
    if (!b) return;
    [a.at, b.at] = [b.at, a.at];
    info.photoList[index] = b;
    info.photoList[index + step] = a;
    edited = true;
    render();
    say("Order changed. Save picture details to apply.");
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
      const local = new Map(info.photoList.map((p) => [p.id, p]));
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
      type: "file",
      accept,
      multiple,
      disabled,
      onchange: (e) => {
        const files = [...e.target.files];
        e.target.value = "";
        if (files.length) onFiles(files);
      }
    })
  );

  function render() {
    player?.destroy();
    player = null;
    if (!info) return;

    const maxPhotos = info.limits.photos || 12;
    const maxAudio = info.limits.audioFiles || 6;
    const maxVideos = info.limits.videos || 4;
    const maxVideoMb = Math.round((info.limits.videoBytes || 50 * 1024 * 1024) / (1024 * 1024));
    const savedPhotos = info.photoList || [];
    const savedAudio = info.audioList || [];
    const savedVideos = info.videoList || [];
    const pendingPhotos = photoQueue.filter((p) => p.state !== "done");
    const pendingAudio = audioQueue.filter((a) => a.state !== "done");
    const pendingVideos = videoQueue.filter((v) => v.state !== "done");

    // ─── SECTION A: PICTURES ───
    const picturesSection = el("section", { className: "media-section" });
    picturesSection.append(
      el("div", { className: "media-section-head" },
        el("h2", { textContent: `A. Pictures (${savedPhotos.length} of ${maxPhotos})` }),
        el("p", { className: "media-sub", textContent: "Select multiple JPEG, JPG, PNG, or WebP images (resized automatically to max 2 MB each)." })
      )
    );

    if (savedPhotos.length + pendingPhotos.length < maxPhotos) {
      picturesSection.append(
        picker(
          "Choose pictures (you can select multiple)",
          "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp",
          true,
          (files) => queuePhotoFiles(files),
          uploadingQueue
        )
      );
    }

    if (pendingPhotos.length > 0) {
      const qBox = el("div", { className: "media-queue" },
        el("h3", { textContent: `Ready to save (${pendingPhotos.length})` })
      );
      for (const item of pendingPhotos) {
        const card = el("div", { className: `media-item is-${item.state}` });
        card.dataset.localId = item.localId;
        if (item.url) card.append(el("img", { src: item.url, alt: item.fileName, className: "media-thumb" }));
        const body = el("div", { className: "media-item-body" },
          el("strong", { className: "media-name", textContent: item.fileName }),
          el("span", { className: "media-meta", textContent: `${formatBytes(item.size)} ${item.replaceId ? "• Replaces existing" : ""}`.trim() }),
          el("span", { className: `media-badge is-${item.state}`, textContent: statusLabel(item) }),
          el("progress", { max: 100, value: item.progress, hidden: item.state === "ready" || item.state === "error" }),
          ...(item.error ? [el("p", { className: "media-error", textContent: item.error })] : []),
          el("div", { className: "row" },
            ...(item.state === "error"
              ? [btn("Retry", async () => {
                  if (uploadingQueue) return;
                  uploadingQueue = true;
                  const ok = await uploadOnePhoto(item);
                  if (ok) {
                    revokeItem(item);
                    photoQueue = photoQueue.filter((p) => p !== item);
                    await refreshQuiet();
                    say(`Uploaded "${item.fileName}".`);
                  }
                  uploadingQueue = false;
                  render();
                }, "gold", uploadingQueue)]
              : []),
            btn("Remove", () => {
              if (item.state === "uploading" || item.state === "verifying") return;
              revokeItem(item);
              photoQueue = photoQueue.filter((p) => p !== item);
              render();
            }, "", item.state === "uploading" || item.state === "verifying")
          )
        );
        card.append(body);
        qBox.append(card);
      }
      const uploadableCount = pendingPhotos.filter((p) => p.state === "ready" || p.state === "error").length;
      if (uploadableCount > 0) {
        qBox.append(
          btn(
            uploadingQueue ? "Uploading pictures…" : `Upload ${uploadableCount} picture${uploadableCount > 1 ? "s" : ""}`,
            uploadAllPhotos,
            "gold media-primary-btn",
            uploadingQueue
          )
        );
      }
      picturesSection.append(qBox);
    }

    if (savedPhotos.length > 0) {
      const savedGrid = el("div", { className: "media-saved-list" },
        el("h3", { textContent: `Saved pictures (${savedPhotos.length})` })
      );
      savedPhotos.forEach((photo, i) => {
        const card = el("div", { className: "photo-row media-saved-card" },
          ...(photo.url
            ? [el("img", { src: photo.url, alt: photo.fileName || `Photo ${i + 1}` })]
            : [el("p", { className: "media-error", textContent: "Older storage item — replace to migrate to Cloudinary." })]),
          el("div", { className: "media-saved-meta" },
            el("strong", { className: "media-name", textContent: photo.fileName || `Photo ${i + 1}` }),
            el("span", { className: "media-meta", textContent: [shortMime(photo.contentType || photo.mimeType), formatBytes(photo.size)].filter(Boolean).join(" • ") }),
            el("span", { className: `media-badge ${photo.legacyMissing ? "is-error" : "is-done"}`, textContent: photo.legacyMissing ? "Needs re-upload" : "Uploaded successfully" })
          ),
          el("label", { textContent: "Caption" },
            el("input", {
              value: photo.caption || "",
              maxLength: info.limits.caption,
              oninput: (e) => { photo.caption = e.target.value; edited = true; }
            })
          ),
          el("label", { textContent: "Show at (seconds)" },
            el("input", {
              type: "number",
              min: 0,
              max: info.audio?.duration ?? info.limits.seconds,
              step: 0.5,
              value: photo.at ?? 0,
              oninput: (e) => { photo.at = Number(e.target.value); edited = true; }
            })
          ),
          el("div", { className: "row" },
            btn("↑ Earlier", () => movePhoto(i, -1), "", uploadingQueue || i === 0),
            btn("↓ Later", () => movePhoto(i, 1), "", uploadingQueue || i === savedPhotos.length - 1),
            btn("Remove", async () => {
              if (uploadingQueue) return;
              if (await askConfirm(`Remove "${photo.fileName || `Photo ${i + 1}`}"?`, "Remove")) {
                uploadingQueue = true;
                try {
                  if (edited) await saveTimeline();
                  await call("removePhoto", { photoId: photo.id });
                  await refreshQuiet();
                  say("Picture removed.");
                } catch (err) {
                  say(`Not removed. ${err.message}`);
                } finally {
                  uploadingQueue = false;
                  render();
                }
              }
            }, "", uploadingQueue)
          ),
          picker("Replace picture", "image/jpeg,image/png,image/webp", false, (f) => queuePhotoFiles(f.slice(0, 1), photo.id), uploadingQueue)
        );
        savedGrid.append(card);
      });
      savedGrid.append(
        btn("Save picture captions & order", async () => {
          if (uploadingQueue) return;
          uploadingQueue = true;
          try {
            await saveTimeline();
            await refreshQuiet();
            say("Picture changes saved.");
          } catch (err) {
            say(`Not saved. ${err.message}`);
          } finally {
            uploadingQueue = false;
            render();
          }
        }, "gold", uploadingQueue)
      );
      picturesSection.append(savedGrid);
    }

    // ─── SECTION B: MUSIC AND AUDIO ───
    const audioSection = el("section", { className: "media-section" });
    audioSection.append(
      el("div", { className: "media-section-head" },
        el("h2", { textContent: `B. Music and Audio (${savedAudio.length} of ${maxAudio})` }),
        el("p", { className: "media-sub", textContent: "Upload multiple MP3, WAV, M4A, OGG, WebM, AAC, or FLAC files (max 20 MB each). Each file is saved separately and never overwrites previous tracks." })
      )
    );

    const actionRow = el("div", { className: "row" });
    if (recorder) {
      actionRow.append(btn("Stop recording", () => stopRecording(""), "gold"));
    } else if (savedAudio.length + pendingAudio.length < maxAudio) {
      actionRow.append(btn("Record voice message", () => record(), "", uploadingQueue));
    }
    audioSection.append(actionRow);

    if (savedAudio.length + pendingAudio.length < maxAudio && !recorder) {
      audioSection.append(
        picker(
          "Choose music / audio files (you can select multiple)",
          "audio/*,.mp3,.wav,.m4a,.mp4,.ogg,.opus,.webm,.aac,.flac",
          true,
          (files) => queueAudioFiles(files),
          uploadingQueue
        )
      );
    }

    if (pendingAudio.length > 0) {
      const aQueueBox = el("div", { className: "media-queue" },
        el("h3", { textContent: `Ready to save (${pendingAudio.length})` })
      );
      for (const item of pendingAudio) {
        const card = el("div", { className: `media-item is-${item.state}` });
        card.dataset.localId = item.localId;
        const body = el("div", { className: "media-item-body" },
          el("strong", { className: "media-name", textContent: item.fileName }),
          el("span", {
            className: "media-meta",
            textContent: [shortMime(item.contentType), formatDuration(item.duration), formatBytes(item.size)].filter(Boolean).join(" • ")
          }),
          ...(item.url ? [el("audio", { controls: true, preload: "metadata", src: item.url })] : []),
          el("span", { className: `media-badge is-${item.state}`, textContent: statusLabel(item) }),
          el("progress", { max: 100, value: item.progress, hidden: item.state === "ready" || item.state === "error" }),
          ...(item.error ? [el("p", { className: "media-error", textContent: item.error })] : []),
          el("div", { className: "row" },
            ...(item.state === "error" && item.contentType
              ? [btn("Retry", async () => {
                  if (uploadingQueue) return;
                  uploadingQueue = true;
                  const ok = await uploadOneAudio(item);
                  if (ok) {
                    revokeItem(item);
                    audioQueue = audioQueue.filter((a) => a !== item);
                    await refreshQuiet();
                    say(`Uploaded "${item.fileName}".`);
                  }
                  uploadingQueue = false;
                  render();
                }, "gold", uploadingQueue)]
              : []),
            btn("Remove", () => {
              if (item.state === "uploading" || item.state === "verifying") return;
              revokeItem(item);
              audioQueue = audioQueue.filter((a) => a !== item);
              render();
            }, "", item.state === "uploading" || item.state === "verifying")
          )
        );
        card.append(body);
        aQueueBox.append(card);
      }
      const uploadableAudio = pendingAudio.filter((a) => a.state === "ready" || (a.state === "error" && a.contentType)).length;
      if (uploadableAudio > 0) {
        aQueueBox.append(
          btn(
            uploadingQueue ? "Uploading audio…" : `Upload ${uploadableAudio} audio file${uploadableAudio > 1 ? "s" : ""}`,
            uploadAllAudio,
            "gold media-primary-btn",
            uploadingQueue
          )
        );
      }
      audioSection.append(aQueueBox);
    }

    if (savedAudio.length > 0) {
      const savedList = el("div", { className: "media-saved-list" },
        el("h3", { textContent: `Saved music & audio (${savedAudio.length})` })
      );
      savedAudio.forEach((track, idx) => {
        const card = el("div", { className: "media-saved-card" },
          el("div", { className: "media-saved-meta" },
            el("strong", {
              className: "media-name",
              textContent: `${idx + 1}. ${track.fileName || `Audio ${idx + 1}`}`
            }),
            el("span", {
              className: "media-meta",
              textContent: [
                idx === 0 ? "Primary track" : `Track ${idx + 1}`,
                shortMime(track.contentType || track.mimeType),
                track.durationKnown === false ? "" : formatDuration(track.duration),
                formatBytes(track.size)
              ].filter(Boolean).join(" • ")
            }),
            el("span", { className: `media-badge ${track.legacyMissing ? "is-error" : "is-done"}`, textContent: track.legacyMissing ? "Needs re-upload" : "Uploaded successfully" })
          ),
          ...(track.url
            ? [el("audio", { controls: true, preload: "metadata", src: track.url })]
            : [el("p", { className: "media-error", textContent: "Older storage item — remove and re-upload to migrate to Cloudinary." })]),
          el("div", { className: "row" },
            btn("Remove", async () => {
              if (uploadingQueue) return;
              if (await askConfirm(`Remove "${track.fileName || `Audio ${idx + 1}`}"?`, "Remove")) {
                uploadingQueue = true;
                try {
                  await call("removeAudio", { audioId: track.id });
                  await refreshQuiet();
                  say("Audio file removed.");
                } catch (err) {
                  say(`Not removed. ${err.message}`);
                } finally {
                  uploadingQueue = false;
                  render();
                }
              }
            }, "", uploadingQueue)
          )
        );
        savedList.append(card);
      });
      audioSection.append(savedList);
    }

    // ─── SECTION C: VIDEOS ───
    const videoSection = el("section", { className: "media-section" });
    videoSection.append(
      el("div", { className: "media-section-head" },
        el("h2", { textContent: `C. Videos (${savedVideos.length} of ${maxVideos})` }),
        el("p", { className: "media-sub", textContent: `Upload MP4, WebM, MOV, or OGG videos (max ${maxVideoMb} MB each, up to 5 minutes). Videos are stored privately and streamed securely to your recipient.` })
      )
    );

    if (savedVideos.length + pendingVideos.length < maxVideos) {
      videoSection.append(
        picker(
          "Choose video files (you can select multiple)",
          "video/mp4,video/webm,video/quicktime,video/ogg,.mp4,.m4v,.webm,.mov,.ogv",
          true,
          (files) => queueVideoFiles(files),
          uploadingQueue
        )
      );
    }

    if (pendingVideos.length > 0) {
      const vQueueBox = el("div", { className: "media-queue" },
        el("h3", { textContent: `Ready to save (${pendingVideos.length})` })
      );
      for (const item of pendingVideos) {
        const card = el("div", { className: `media-item is-${item.state}` });
        card.dataset.localId = item.localId;
        const body = el("div", { className: "media-item-body" },
          el("strong", { className: "media-name", textContent: item.fileName }),
          el("span", {
            className: "media-meta",
            textContent: [shortMime(item.contentType), formatDuration(item.duration), formatBytes(item.size)].filter(Boolean).join(" • ")
          }),
          ...(item.url ? [el("video", { controls: true, preload: "metadata", playsInline: true, src: item.url, className: "media-video-preview" })] : []),
          el("span", { className: `media-badge is-${item.state}`, textContent: statusLabel(item) }),
          el("progress", { max: 100, value: item.progress, hidden: item.state === "ready" || item.state === "error" }),
          ...(item.error ? [el("p", { className: "media-error", textContent: item.error })] : []),
          el("div", { className: "row" },
            ...(item.state === "error" && item.contentType
              ? [btn("Retry", async () => {
                  if (uploadingQueue) return;
                  uploadingQueue = true;
                  const ok = await uploadOneVideo(item);
                  if (ok) {
                    revokeItem(item);
                    videoQueue = videoQueue.filter((v) => v !== item);
                    await refreshQuiet();
                    say(`Uploaded "${item.fileName}".`);
                  }
                  uploadingQueue = false;
                  render();
                }, "gold", uploadingQueue)]
              : []),
            btn("Remove", () => {
              if (item.state === "uploading" || item.state === "verifying") return;
              revokeItem(item);
              videoQueue = videoQueue.filter((v) => v !== item);
              render();
            }, "", item.state === "uploading" || item.state === "verifying")
          )
        );
        card.append(body);
        vQueueBox.append(card);
      }
      const uploadableVideos = pendingVideos.filter((v) => v.state === "ready" || (v.state === "error" && v.contentType)).length;
      if (uploadableVideos > 0) {
        vQueueBox.append(
          btn(
            uploadingQueue ? "Uploading videos…" : `Upload ${uploadableVideos} video${uploadableVideos > 1 ? "s" : ""}`,
            uploadAllVideos,
            "gold media-primary-btn",
            uploadingQueue
          )
        );
      }
      videoSection.append(vQueueBox);
    }

    if (savedVideos.length > 0) {
      const savedVList = el("div", { className: "media-saved-list" },
        el("h3", { textContent: `Saved videos (${savedVideos.length})` })
      );
      savedVideos.forEach((video, idx) => {
        const card = el("div", { className: "media-saved-card" },
          el("div", { className: "media-saved-meta" },
            el("strong", { className: "media-name", textContent: `${idx + 1}. ${video.fileName || `Video ${idx + 1}`}` }),
            el("span", {
              className: "media-meta",
              textContent: [
                shortMime(video.contentType || video.mimeType),
                video.durationKnown === false ? "" : formatDuration(video.duration),
                formatBytes(video.size)
              ].filter(Boolean).join(" • ")
            }),
            el("span", { className: `media-badge ${video.legacyMissing ? "is-error" : "is-done"}`, textContent: video.legacyMissing ? "Needs re-upload" : "Uploaded successfully" })
          ),
          ...(video.url
            ? [el("video", { controls: true, preload: "metadata", playsInline: true, src: video.url, className: "media-video-preview" })]
            : [el("p", { className: "media-error", textContent: "Video unavailable — remove and re-upload." })]),
          el("div", { className: "row" },
            btn("Remove", async () => {
              if (uploadingQueue) return;
              if (await askConfirm(`Remove "${video.fileName || `Video ${idx + 1}`}"?`, "Remove")) {
                uploadingQueue = true;
                try {
                  await call("removeVideo", { videoId: video.id });
                  await refreshQuiet();
                  say("Video removed.");
                } catch (err) {
                  say(`Not removed. ${err.message}`);
                } finally {
                  uploadingQueue = false;
                  render();
                }
              }
            }, "", uploadingQueue)
          )
        );
        savedVList.append(card);
      });
      videoSection.append(savedVList);
    }

    root.replaceChildren(
      el("h1", { textContent: "My Message" }),
      statusEl,
      picturesSection,
      audioSection,
      videoSection,
      ...((savedAudio.length > 0 || savedVideos.length > 0) ? [btn("Preview message & media", previewMessage)] : []),
      el("div", { id: "previewSlot" })
    );
  }

  async function refresh() {
    const mine = generation;
    const next = await call("get");
    if (mine !== generation) return;
    info = next;
    edited = false;
    info.photoList = (info.photoList || []).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    info.audioList = info.audioList || [];
    info.videoList = info.videoList || [];
    render();
    updateSummaryCallback();
  }

  function clear() {
    generation++;
    stopRecording("");
    for (const item of photoQueue) revokeItem(item);
    for (const item of audioQueue) revokeItem(item);
    for (const item of videoQueue) revokeItem(item);
    photoQueue = [];
    audioQueue = [];
    videoQueue = [];
    player?.destroy();
    id = null; info = null; player = null; edited = false; uploadingQueue = false;
    say("");
    root.textContent = "";
  }

  return {
    clear,
    dirty: () => Boolean(photoQueue.length || audioQueue.length || videoQueue.length || recorder || edited || uploadingQueue),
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
