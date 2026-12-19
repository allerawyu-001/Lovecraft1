// Server-only media rules and Backblaze B2 storage access.
import { randomUUID } from "node:crypto";
import { db } from "./security.mjs";
import {
  presignPut,
  presignGet,
  headObject,
  getObjectBytes,
  putObjectBytes,
  deleteObject,
  deletePrefix
} from "./b2.mjs";

// THE one place to change media limits. The dashboard reads them from the server.
export const LIMITS = {
  seconds: 600,
  audioBytes: 20 * 1024 * 1024,
  audioFiles: 6,
  photoBytes: 2 * 1024 * 1024,
  photos: 12,
  directUploadBytes: 4 * 1024 * 1024, // safe ceiling under Netlify's 6 MB JSON payload limit
  caption: 140
};

export const TYPES = {
  audio: ["audio/webm", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/aac", "audio/flac"],
  photo: ["image/jpeg", "image/png", "image/webp"]
};

const AUDIO_MIME_ALIASES = {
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

const PHOTO_MIME_ALIASES = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg"
};

const MIME_EXT = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "audio/webm": "webm",
  "audio/aac": "aac",
  "audio/flac": "flac"
};

const EXT_TO_MIME = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  webm: "audio/webm",
  aac: "audio/aac",
  flac: "audio/flac"
};

export function normalizeContentType(kind, rawType, fileName = "") {
  const clean = String(rawType || "").split(";")[0].trim().toLowerCase();
  if (kind === "audio") {
    if (AUDIO_MIME_ALIASES[clean]) return AUDIO_MIME_ALIASES[clean];
    if (TYPES.audio.includes(clean)) return clean;
    const ext = String(fileName || "").split(".").pop()?.toLowerCase() || "";
    const fromExt = EXT_TO_MIME[ext];
    return fromExt && TYPES.audio.includes(fromExt) ? fromExt : "";
  }
  if (kind === "photo") {
    if (PHOTO_MIME_ALIASES[clean]) return PHOTO_MIME_ALIASES[clean];
    if (TYPES.photo.includes(clean)) return clean;
    const ext = String(fileName || "").split(".").pop()?.toLowerCase() || "";
    const fromExt = EXT_TO_MIME[ext];
    return fromExt && TYPES.photo.includes(fromExt) ? fromExt : "";
  }
  return "";
}

export function sanitizeFileName(rawName, fallback = "file") {
  const base = String(rawName || "")
    .replace(/\\/g, "/")
    .split("/")
    .pop() || "";
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\.\.+/g, ".")
    .trim();
  return (cleaned || fallback).slice(0, 120);
}

function safeSlug(rawName, fallback) {
  const file = sanitizeFileName(rawName, fallback).replace(/\.[^.]+$/, "");
  const slug = file.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return slug || fallback;
}

export function extForMime(mimeType, fallback = "bin") {
  return MIME_EXT[mimeType] || fallback;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Clear invitation-scoped storage prefix with UUID to guarantee zero overwrites while allowing idempotent retries.
export function makeMediaKey(experienceId, kind, fileName, mimeType, clientUploadId = "") {
  const folder = kind === "photo" ? "images" : "audio";
  const slug = safeSlug(fileName, kind === "photo" ? "image" : "audio");
  const ext = extForMime(mimeType, kind === "photo" ? "jpg" : "bin");
  const idPart = UUID_RE.test(String(clientUploadId || "")) ? String(clientUploadId).toLowerCase() : randomUUID();
  return `invitations/${experienceId}/${folder}/${idPart}-${slug}.${ext}`;
}

// Supports both newly stored `objectKey` and legacy `path` records in Firestore.
export const keyOf = (item) => item?.objectKey || item?.path || "";

// Accepts new invitations/{experienceId}/(images|audio)/<uuid>-... keys
// and legacy creators/{uid}/{experienceId}/(photo|audio)-<uuid> keys.
export function isValidExperienceKey(key, uid, experienceId, kind) {
  if (typeof key !== "string" || !key || key.includes("..") || key.startsWith("/") || /[\u0000-\u001f\u007f\\]/.test(key)) {
    return false;
  }
  const newImgPrefix = `invitations/${experienceId}/images/`;
  const newAudPrefix = `invitations/${experienceId}/audio/`;
  const filePattern = /^[0-9a-f-]{36}-[a-z0-9_-]{1,48}\.[a-z0-9]{2,5}$/;
  if (key.startsWith(newImgPrefix)) {
    if (kind && kind !== "photo") return false;
    return filePattern.test(key.slice(newImgPrefix.length));
  }
  if (key.startsWith(newAudPrefix)) {
    if (kind && kind !== "audio") return false;
    return filePattern.test(key.slice(newAudPrefix.length));
  }
  const legacyPrefix = `creators/${uid}/${experienceId}/`;
  if (key.startsWith(legacyPrefix)) {
    const rest = key.slice(legacyPrefix.length);
    if (kind) return new RegExp(`^${kind}-[0-9a-f-]{36}$`).test(rest);
    return /^(audio|photo)-[0-9a-f-]{36}$/.test(rest);
  }
  return false;
}

// Identifies a file by its contents, never by its name or the browser's claim.
export function sniff(kind, b) {
  if (!b || b.length < 4) return null;
  const at = (i, s) => b.length >= i + s.length && b.subarray(i, i + s.length).toString("latin1") === s;
  if (kind === "audio") {
    if (b.subarray(0, 4).toString("hex") === "1a45dfa3") return "audio/webm";
    if (at(0, "OggS")) return "audio/ogg";
    if (at(0, "fLaC")) return "audio/flac";
    if (b.length >= 12 && at(0, "RIFF") && at(8, "WAVE")) return "audio/wav";
    if (b.length >= 8 && at(4, "ftyp")) return "audio/mp4";
    if (at(0, "ID3")) return "audio/mpeg";
    // ADTS AAC frame sync: 12-bit syncword 0xFFF, layer bits (bits 2-1 of byte 1) == 00
    if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return "audio/aac";
    // MPEG-1/2/2.5 audio frame sync: 11-bit syncword 0xFFE, layer bits != 00
    if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0) return "audio/mpeg";
  } else {
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
    if (b.length >= 8 && b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
    if (b.length >= 12 && at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  }
  return null;
}

// MP3 tags can carry a name or location, so they are removed.
export function stripMp3Tags(b) {
  let start = 0, end = b.length;
  if (b.length >= 10 && b.subarray(0, 3).toString() === "ID3") {
    start = 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]);
  }
  if (end - start >= 128 && b.subarray(end - 128, end - 125).toString() === "TAG") {
    end -= 128;
  }
  return start < end ? b.subarray(start, end) : b;
}

// Inspects real container headers/chunks for EXIF metadata rather than matching arbitrary compressed bytes.
export function hasExif(b) {
  const buf = Buffer.isBuffer(b) ? b : Buffer.from(b);
  if (buf.length < 12) return false;
  // JPEG: walk marker segments before Start of Scan (0xFFDA) looking for APP1 Exif header
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 3 < buf.length && buf[i] === 0xff) {
      const marker = buf[i + 1];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const segLen = buf.readUInt16BE(i + 2);
      if (segLen < 2 || i + 2 + segLen > buf.length) break;
      if (marker === 0xe1 && segLen >= 8 && buf.subarray(i + 4, i + 10).toString("latin1") === "Exif\0\0") {
        return true;
      }
      i += 2 + segLen;
    }
    return false;
  }
  // PNG: walk chunks looking for eXIf
  if (buf.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") {
    let i = 8;
    while (i + 8 <= buf.length) {
      const len = buf.readUInt32BE(i);
      const type = buf.subarray(i + 4, i + 8).toString("latin1");
      if (type === "eXIf") return true;
      if (type === "IEND") break;
      i += 12 + len;
    }
    return false;
  }
  // WebP: walk RIFF chunks looking for EXIF
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") {
    let i = 12;
    while (i + 8 <= buf.length) {
      const chunkId = buf.subarray(i, i + 4).toString("latin1");
      const size = buf.readUInt32LE(i + 4);
      if (chunkId === "EXIF") return true;
      i += 8 + size + (size % 2);
    }
    return false;
  }
  return false;
}

export const defaultPeaks = () => Array.from({ length: 48 }, (_, i) => Number((0.28 + Math.abs(Math.sin(i * 0.45)) * 0.48).toFixed(2)));

export const signedUpload = (key, contentType) => presignPut({ key, contentType, expiresIn: 600 });
export const signedRead = (key, responseContentType) => presignGet({ key, expiresIn: 600, responseContentType });
export const head = (key) => headObject(key);
export const download = (key, maxBytes) => getObjectBytes(key, maxBytes);
export const saveClean = (key, bytes, contentType) => putObjectBytes({ key, bytes, contentType, cacheControl: "private, no-store" });
export const remove = (key) => deleteObject(key).catch(() => {});
export const removeAll = (prefix) => deletePrefix(prefix);
export const experienceRef = (id) => db().collection("experiences").doc(id);

export const sortedPhotos = (photos = []) =>
  [...photos].sort((a, b) => {
    const ao = typeof a.order === "number" ? a.order : Number.MAX_SAFE_INTEGER;
    const bo = typeof b.order === "number" ? b.order : Number.MAX_SAFE_INTEGER;
    if (ao !== bo && (a.at ?? 0) === (b.at ?? 0)) return ao - bo;
    return (a.at ?? 0) - (b.at ?? 0) || ao - bo;
  });

export const sortedAudio = (items = []) =>
  [...items].sort((a, b) => {
    const ao = typeof a.order === "number" ? a.order : Number.MAX_SAFE_INTEGER;
    const bo = typeof b.order === "number" ? b.order : Number.MAX_SAFE_INTEGER;
    return ao - bo || (a.uploadedAt ?? 0) - (b.uploadedAt ?? 0);
  });

// Returns the unified list of audio tracks, migrating legacy single `media.audio` seamlessly.
export function normalizeAudioFiles(media = {}) {
  const list = Array.isArray(media?.audioFiles) ? media.audioFiles.filter((a) => keyOf(a)) : [];
  if (list.length > 0) {
    return sortedAudio(list).map((a, idx) => ({
      ...a,
      id: a.id || `legacy-audio-${idx}`,
      order: typeof a.order === "number" ? a.order : idx,
      fileName: a.fileName || `Audio ${idx + 1}`,
      fileType: "audio",
      contentType: a.contentType || a.mimeType || "audio/mpeg",
      mimeType: a.mimeType || a.contentType || "audio/mpeg",
      peaks: Array.isArray(a.peaks) && a.peaks.length === 48 ? a.peaks : defaultPeaks(),
      status: a.status || "uploaded"
    }));
  }
  if (media?.audio && keyOf(media.audio)) {
    return [{
      ...media.audio,
      id: media.audio.id || "primary-audio",
      order: 0,
      fileName: media.audio.fileName || "Saved voice message",
      fileType: "audio",
      contentType: media.audio.contentType || media.audio.mimeType || "audio/mpeg",
      mimeType: media.audio.mimeType || media.audio.contentType || "audio/mpeg",
      peaks: Array.isArray(media.audio.peaks) && media.audio.peaks.length === 48 ? media.audio.peaks : defaultPeaks(),
      status: media.audio.status || "uploaded"
    }];
  }
  return [];
}

// What a player needs: short-lived B2 links plus timing. No B2 keys, IDs or owner fields on primary player.
export async function playable(media) {
  const audioTracks = normalizeAudioFiles(media);
  const primary = audioTracks[0];
  if (!primary) return null;
  const audioKey = keyOf(primary);
  const ordered = sortedPhotos(media.photos || []);
  return {
    duration: primary.duration,
    mimeType: primary.mimeType || undefined,
    size: primary.size || undefined,
    fileName: primary.fileName || undefined,
    peaks: primary.peaks,
    url: await signedRead(audioKey, primary.mimeType),
    audioFiles: await Promise.all(audioTracks.map(async (track, idx) => ({
      id: track.id,
      order: idx,
      fileName: track.fileName,
      duration: track.duration,
      mimeType: track.mimeType || undefined,
      size: track.size || undefined,
      url: await signedRead(keyOf(track), track.mimeType)
    }))),
    photos: await Promise.all(ordered.map(async (p, idx) => ({
      id: p.id,
      order: typeof p.order === "number" ? p.order : idx,
      at: p.at,
      caption: p.caption,
      fileName: p.fileName || undefined,
      mimeType: p.mimeType || undefined,
      url: await signedRead(keyOf(p), p.mimeType)
    })))
  };
}

// Publishing requires objects that still exist in B2 (if any), and times inside the primary recording (if audio exists).
export async function publishProblem(media) {
  const audioTracks = normalizeAudioFiles(media);
  for (const item of [...audioTracks, ...(media?.photos || [])].filter(Boolean)) {
    const key = keyOf(item);
    if (!key || !(await head(key)).exists) {
      return "A media file is missing. Upload it again before publishing.";
    }
  }
  const primary = audioTracks[0];
  if (primary && (media?.photos || []).some((p) => p.at < 0 || p.at > primary.duration)) {
    return "A photo time is outside the recording.";
  }
  return null;
}
