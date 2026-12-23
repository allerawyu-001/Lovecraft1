// Server-only media rules and Cloudinary authenticated storage access.
// Supports distinct roles: welcomeAudio, ringtone, personal voice message (audio),
// musicTracks[], photos[], and videos[].
import { randomUUID } from "node:crypto";
import { db } from "./security.mjs";
import {
  createSignedUpload,
  uploadBuffer,
  getAsset,
  signedDeliveryUrl,
  signedDownloadUrl,
  destroyAsset,
  destroyPrefix
} from "./cloudinary.mjs";

// THE one place to change media limits. The dashboard reads them from the server.
export const LIMITS = {
  seconds: 600,             // max 10 min audio / voice message / music
  ringtoneSeconds: 90,      // max 90 sec ringtone
  videoSeconds: 300,        // max 5 min video
  audioBytes: 20 * 1024 * 1024,
  ringtoneBytes: 10 * 1024 * 1024,
  audioFiles: 6,            // legacy alias kept for backwards compatibility
  musicTracks: 6,
  photoBytes: 2 * 1024 * 1024,
  photos: 12,
  videoBytes: 50 * 1024 * 1024,
  videos: 4,
  directUploadBytes: 4 * 1024 * 1024, // safe ceiling under Netlify's 6 MB JSON payload limit
  caption: 140
};

const AUDIO_TYPES = ["audio/webm", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/aac", "audio/flac"];

export const TYPES = {
  welcomeAudio: AUDIO_TYPES,
  ringtone: AUDIO_TYPES,
  audio: AUDIO_TYPES,
  music: AUDIO_TYPES,
  photo: ["image/jpeg", "image/png", "image/webp"],
  video: ["video/mp4", "video/webm", "video/quicktime", "video/ogg"]
};

export const isAudioKind = (kind) =>
  kind === "welcomeAudio" || kind === "ringtone" || kind === "audio" || kind === "music";

// Cloudinary uses "video" resource_type for BOTH video and audio assets.
export function resourceTypeForKind(kind) {
  if (kind === "photo") return "image";
  if (isAudioKind(kind) || kind === "video") return "video";
  return "";
}

export function mediaCategoryForKind(kind) {
  if (kind === "photo") return "image";
  if (kind === "video") return "video";
  if (kind === "welcomeAudio") return "welcome_audio";
  if (kind === "ringtone") return "ringtone";
  if (kind === "music") return "music";
  if (kind === "audio") return "voice_message";
  return "";
}

export function folderForKind(kind) {
  if (kind === "photo") return "images";
  if (kind === "video") return "videos";
  if (kind === "welcomeAudio") return "welcome";
  if (kind === "ringtone") return "ringtone";
  if (kind === "music") return "music";
  if (kind === "audio") return "audio";
  return "";
}

export function maxBytesForKind(kind) {
  if (kind === "photo") return LIMITS.photoBytes;
  if (kind === "video") return LIMITS.videoBytes;
  if (kind === "ringtone") return LIMITS.ringtoneBytes;
  return LIMITS.audioBytes;
}

export function maxSecondsForKind(kind) {
  if (kind === "video") return LIMITS.videoSeconds;
  if (kind === "ringtone") return LIMITS.ringtoneSeconds;
  return LIMITS.seconds;
}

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

const VIDEO_MIME_ALIASES = {
  "video/x-m4v": "video/mp4",
  "video/mov": "video/quicktime",
  "video/x-quicktime": "video/quicktime"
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
  "audio/flac": "flac",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/ogg": "ogv"
};

const AUDIO_FORMATS = new Set(["mp3", "m4a", "mp4", "wav", "ogg", "opus", "webm", "aac", "flac"]);
const ALLOWED_CLOUDINARY_FORMATS = {
  welcomeAudio: AUDIO_FORMATS,
  ringtone: AUDIO_FORMATS,
  audio: AUDIO_FORMATS,
  music: AUDIO_FORMATS,
  photo: new Set(["jpg", "jpeg", "png", "webp"]),
  video: new Set(["mp4", "webm", "mov", "ogv", "ogg", "m4v", "qt"])
};

const EXT_TO_MIME = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  qt: "video/quicktime",
  ogv: "video/ogg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  webm: "video/webm",
  aac: "audio/aac",
  flac: "audio/flac"
};

export function normalizeContentType(kind, rawType, fileName = "") {
  const clean = String(rawType || "").split(";")[0].trim().toLowerCase();
  const ext = String(fileName || "").split(".").pop()?.toLowerCase() || "";
  if (isAudioKind(kind)) {
    if (AUDIO_MIME_ALIASES[clean]) return AUDIO_MIME_ALIASES[clean];
    if (AUDIO_TYPES.includes(clean)) return clean;
    if (ext === "mp4") return "audio/mp4";
    if (ext === "webm") return "audio/webm";
    const fromExt = EXT_TO_MIME[ext];
    return fromExt && AUDIO_TYPES.includes(fromExt) ? fromExt : "";
  }
  if (kind === "video") {
    if (VIDEO_MIME_ALIASES[clean]) return VIDEO_MIME_ALIASES[clean];
    if (TYPES.video.includes(clean)) return clean;
    const fromExt = EXT_TO_MIME[ext];
    return fromExt && TYPES.video.includes(fromExt) ? fromExt : "";
  }
  if (kind === "photo") {
    if (PHOTO_MIME_ALIASES[clean]) return PHOTO_MIME_ALIASES[clean];
    if (TYPES.photo.includes(clean)) return clean;
    const fromExt = EXT_TO_MIME[ext];
    return fromExt && TYPES.photo.includes(fromExt) ? fromExt : "";
  }
  return "";
}

export function isAllowedFormat(kind, format) {
  const allowed = ALLOWED_CLOUDINARY_FORMATS[kind];
  if (!allowed) return false;
  return allowed.has(String(format || "").trim().toLowerCase());
}

export function mimeFromFormat(kind, format, fallback = "") {
  const f = String(format || "").trim().toLowerCase();
  if (isAudioKind(kind)) {
    if (f === "mp4" || f === "m4a") return "audio/mp4";
    if (f === "webm") return "audio/webm";
    if (f === "ogg" || f === "opus") return "audio/ogg";
    if (f === "mp3") return "audio/mpeg";
    if (f === "wav") return "audio/wav";
    if (f === "aac") return "audio/aac";
    if (f === "flac") return "audio/flac";
  }
  if (kind === "video") {
    if (f === "mp4" || f === "m4v") return "video/mp4";
    if (f === "webm") return "video/webm";
    if (f === "mov" || f === "qt") return "video/quicktime";
    if (f === "ogv" || f === "ogg") return "video/ogg";
  }
  if (kind === "photo") {
    if (f === "jpg" || f === "jpeg") return "image/jpeg";
    if (f === "png") return "image/png";
    if (f === "webp") return "image/webp";
  }
  return fallback || EXT_TO_MIME[f] || "";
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

// Invitation-scoped unique Cloudinary public_id (no extension) inside lovecraft/ folder.
export function makePublicId(experienceId, kind, fileName, clientUploadId = "") {
  const folder = folderForKind(kind) || "misc";
  const slug = safeSlug(fileName, kind === "photo" ? "image" : folder);
  const idPart = UUID_RE.test(String(clientUploadId || "")) ? String(clientUploadId).toLowerCase() : randomUUID();
  return `lovecraft/invitations/${experienceId}/${folder}/${idPart}-${slug}`;
}

export function makeRecipientPublicId(experienceId, invitationId, memoryId = randomUUID()) {
  return `lovecraft/invitations/${experienceId}/recipients/${invitationId}/memory-${memoryId}`;
}

export const keyOf = (item) => item?.publicId || item?.objectKey || item?.path || "";

export const isCloudinaryAsset = (item) => Boolean(item?.publicId && (item?.storageProvider === "cloudinary" || !item?.objectKey));

const ALL_FOLDERS = ["images", "audio", "videos", "welcome", "ringtone", "music"];

// Strict confinement check preventing cross-invitation access or path traversal.
export function isValidExperiencePublicId(publicId, experienceId, kind) {
  if (
    typeof publicId !== "string" ||
    !publicId ||
    publicId.includes("..") ||
    publicId.startsWith("/") ||
    /[\u0000-\u001f\u007f\\]/.test(publicId)
  ) {
    return false;
  }
  const filePattern = /^[0-9a-f-]{36}-[a-z0-9_-]{1,48}$/;
  const folders = kind ? [folderForKind(kind)].filter(Boolean) : ALL_FOLDERS;
  for (const folder of folders) {
    const prefix = `lovecraft/invitations/${experienceId}/${folder}/`;
    if (publicId.startsWith(prefix)) {
      return filePattern.test(publicId.slice(prefix.length));
    }
  }
  return false;
}

// Identifies a file by its contents for server-side fallback uploads.
export function sniff(kind, b) {
  if (!b || b.length < 4) return null;
  const at = (i, s) => b.length >= i + s.length && b.subarray(i, i + s.length).toString("latin1") === s;
  if (isAudioKind(kind)) {
    if (b.subarray(0, 4).toString("hex") === "1a45dfa3") return "audio/webm";
    if (at(0, "OggS")) return "audio/ogg";
    if (at(0, "fLaC")) return "audio/flac";
    if (b.length >= 12 && at(0, "RIFF") && at(8, "WAVE")) return "audio/wav";
    if (b.length >= 8 && at(4, "ftyp")) return "audio/mp4";
    if (at(0, "ID3")) return "audio/mpeg";
    if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return "audio/aac";
    if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0) return "audio/mpeg";
  } else if (kind === "video") {
    if (b.subarray(0, 4).toString("hex") === "1a45dfa3") return "video/webm";
    if (at(0, "OggS")) return "video/ogg";
    if (b.length >= 12 && at(4, "ftyp")) {
      const brand = b.subarray(8, 12).toString("latin1").toLowerCase();
      if (brand === "qt  ") return "video/quicktime";
      return "video/mp4";
    }
  } else {
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
    if (b.length >= 8 && b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
    if (b.length >= 12 && at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  }
  return null;
}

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

export function hasExif(b) {
  const buf = Buffer.isBuffer(b) ? b : Buffer.from(b);
  if (buf.length < 12) return false;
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

export const signedUploadParams = ({ publicId, resourceType }) =>
  createSignedUpload({ publicId, resourceType, expiresIn: 3600 });

export const uploadCleanBuffer = ({ bytes, publicId, resourceType, contentType }) =>
  uploadBuffer({ bytes, publicId, resourceType, contentType });

export const lookupAsset = (publicId, resourceType) => getAsset(publicId, resourceType);

export const signedAssetUrl = (item, expiresIn = 600) => {
  if (!isCloudinaryAsset(item)) return null;
  const resourceType = item.resourceType || (item.mediaCategory === "image" || item.fileType === "image" ? "image" : "video");
  return signedDeliveryUrl({
    publicId: item.publicId,
    resourceType,
    format: item.format || undefined,
    version: item.version || undefined,
    expiresIn
  });
};

export const signedAssetDownloadUrl = (item, { expiresIn = 600, attachment = false } = {}) => {
  if (!isCloudinaryAsset(item)) return null;
  const resourceType = item.resourceType || (item.mediaCategory === "image" || item.fileType === "image" ? "image" : "video");
  return signedDownloadUrl({
    publicId: item.publicId,
    resourceType,
    format: item.format || undefined,
    expiresIn,
    attachment
  });
};

export const removeAsset = async (item) => {
  if (!isCloudinaryAsset(item)) return;
  const resourceType = item.resourceType || (item.mediaCategory === "image" || item.fileType === "image" ? "image" : "video");
  await destroyAsset(item.publicId, resourceType).catch(() => {});
};

export const removeAll = (prefix) => destroyPrefix(prefix);
export const experienceRef = (id) => db().collection("experiences").doc(id);

export const sortedPhotos = (photos = []) =>
  [...photos].sort((a, b) => {
    const aHas = typeof a.order === "number" && Number.isFinite(a.order);
    const bHas = typeof b.order === "number" && Number.isFinite(b.order);
    if (aHas && bHas && a.order !== b.order) return a.order - b.order;
    const ao = aHas ? a.order : Number.MAX_SAFE_INTEGER;
    const bo = bHas ? b.order : Number.MAX_SAFE_INTEGER;
    return (a.at ?? 0) - (b.at ?? 0) || ao - bo;
  });

export const sortedByOrder = (items = []) =>
  [...items].sort((a, b) => {
    const ao = typeof a.order === "number" ? a.order : Number.MAX_SAFE_INTEGER;
    const bo = typeof b.order === "number" ? b.order : Number.MAX_SAFE_INTEGER;
    return ao - bo || (a.uploadedAt ?? 0) - (b.uploadedAt ?? 0);
  });

export function normalizeVoiceMessage(media = {}) {
  if (media?.audio && keyOf(media.audio)) {
    return {
      ...media.audio,
      id: media.audio.id || "primary-audio",
      fileName: media.audio.fileName || "Personal voice message",
      fileType: "voice_message",
      mediaCategory: "voice_message",
      contentType: media.audio.contentType || media.audio.mimeType || "audio/mpeg",
      mimeType: media.audio.mimeType || media.audio.contentType || "audio/mpeg",
      peaks: Array.isArray(media.audio.peaks) && media.audio.peaks.length === 48 ? media.audio.peaks : defaultPeaks(),
      status: media.audio.status || "uploaded"
    };
  }
  const firstLegacy = Array.isArray(media?.audioFiles) ? media.audioFiles.find((a) => keyOf(a)) : null;
  if (firstLegacy) {
    return {
      ...firstLegacy,
      id: firstLegacy.id || "primary-audio",
      fileName: firstLegacy.fileName || "Personal voice message",
      fileType: "voice_message",
      mediaCategory: "voice_message",
      contentType: firstLegacy.contentType || firstLegacy.mimeType || "audio/mpeg",
      mimeType: firstLegacy.mimeType || firstLegacy.contentType || "audio/mpeg",
      peaks: Array.isArray(firstLegacy.peaks) && firstLegacy.peaks.length === 48 ? firstLegacy.peaks : defaultPeaks(),
      status: firstLegacy.status || "uploaded"
    };
  }
  return null;
}

// Preserves legacy audioFiles[1..] as music tracks if musicTracks[] is empty.
export function normalizeMusicTracks(media = {}) {
  const explicit = Array.isArray(media?.musicTracks) ? media.musicTracks.filter((m) => keyOf(m)) : [];
  if (explicit.length > 0) {
    return sortedByOrder(explicit).map((m, idx) => ({
      ...m,
      id: m.id || `music-${idx}`,
      order: typeof m.order === "number" ? m.order : idx,
      fileName: m.fileName || `Track ${idx + 1}`,
      title: m.title || m.fileName || `Track ${idx + 1}`,
      fileType: "music",
      mediaCategory: "music",
      contentType: m.contentType || m.mimeType || "audio/mpeg",
      mimeType: m.mimeType || m.contentType || "audio/mpeg",
      peaks: Array.isArray(m.peaks) && m.peaks.length === 48 ? m.peaks : defaultPeaks(),
      status: m.status || "uploaded"
    }));
  }
  const legacyList = Array.isArray(media?.audioFiles) ? sortedByOrder(media.audioFiles.filter((a) => keyOf(a))) : [];
  if (legacyList.length > 1) {
    return legacyList.slice(1).map((m, idx) => ({
      ...m,
      id: m.id || `legacy-music-${idx}`,
      order: idx,
      fileName: m.fileName || `Track ${idx + 1}`,
      title: m.title || m.fileName || `Track ${idx + 1}`,
      fileType: "music",
      mediaCategory: "music",
      contentType: m.contentType || m.mimeType || "audio/mpeg",
      mimeType: m.mimeType || m.contentType || "audio/mpeg",
      peaks: Array.isArray(m.peaks) && m.peaks.length === 48 ? m.peaks : defaultPeaks(),
      status: m.status || "uploaded"
    }));
  }
  return [];
}

// Backwards-compatible unified audio list helper (voice message first, then music).
export function normalizeAudioFiles(media = {}) {
  const primary = normalizeVoiceMessage(media);
  const music = normalizeMusicTracks(media);
  if (primary) {
    const primaryKey = keyOf(primary);
    return [primary, ...music.filter((m) => keyOf(m) !== primaryKey)];
  }
  return music;
}

export function normalizeVideos(media = {}) {
  const list = Array.isArray(media?.videos) ? media.videos.filter((v) => keyOf(v)) : [];
  return sortedByOrder(list).map((v, idx) => ({
    ...v,
    id: v.id || `video-${idx}`,
    order: typeof v.order === "number" ? v.order : idx,
    fileName: v.fileName || `Video ${idx + 1}`,
    fileType: "video",
    mediaCategory: "video",
    contentType: v.contentType || v.mimeType || "video/mp4",
    mimeType: v.mimeType || v.contentType || "video/mp4",
    status: v.status || "uploaded"
  }));
}

export function mediaFlagsFor(media = {}) {
  const welcomeAudio = media?.welcomeAudio;
  const ringtone = media?.ringtone;
  const voiceMessage = normalizeVoiceMessage(media);
  const musicTracks = normalizeMusicTracks(media);
  const photos = sortedPhotos(media?.photos || []);
  const videos = normalizeVideos(media);
  return {
    hasWelcomeAudio: isCloudinaryAsset(welcomeAudio),
    hasRingtone: isCloudinaryAsset(ringtone),
    hasVoiceMessage: isCloudinaryAsset(voiceMessage),
    musicCount: musicTracks.filter((m) => isCloudinaryAsset(m)).length,
    photoCount: photos.filter((p) => isCloudinaryAsset(p)).length,
    videoCount: videos.filter((v) => isCloudinaryAsset(v)).length
  };
}

// What the recipient/preview player needs: signed authenticated Cloudinary URLs only.
// Never returns Cloudinary API keys, secrets, internal publicIds, or owner UIDs.
export async function playable(media = {}) {
  const voiceRaw = normalizeVoiceMessage(media);
  const voiceMessage = isCloudinaryAsset(voiceRaw) ? voiceRaw : null;
  const musicTracks = normalizeMusicTracks(media).filter((m) => isCloudinaryAsset(m));
  const videoItems = normalizeVideos(media).filter((v) => isCloudinaryAsset(v));
  const photoItems = sortedPhotos(media.photos || []).filter((p) => isCloudinaryAsset(p));

  const serializeTrack = (track, idx) => ({
    id: track.id,
    order: idx,
    title: track.title || track.fileName || `Track ${idx + 1}`,
    fileName: track.fileName,
    duration: track.duration ?? null,
    peaks: track.peaks,
    mimeType: track.mimeType || undefined,
    size: track.size || undefined,
    ...(track.transcript && Array.isArray(track.transcript.segments) ? { transcript: track.transcript } : {}),
    url: signedAssetUrl(track)
  });

  if (!voiceMessage && musicTracks.length === 0 && videoItems.length === 0 && photoItems.length === 0) {
    return null;
  }

  return {
    ...(voiceMessage && {
      duration: voiceMessage.duration,
      mimeType: voiceMessage.mimeType || undefined,
      size: voiceMessage.size || undefined,
      fileName: voiceMessage.fileName || undefined,
      peaks: voiceMessage.peaks,
      ...(voiceMessage.transcript && Array.isArray(voiceMessage.transcript.segments) ? { transcript: voiceMessage.transcript } : {}),
      url: signedAssetUrl(voiceMessage)
    }),
    hasAudio: Boolean(voiceMessage),
    voiceMessage: voiceMessage ? serializeTrack(voiceMessage, 0) : null,
    musicTracks: musicTracks.map(serializeTrack),
    audioFiles: [
      ...(voiceMessage ? [serializeTrack(voiceMessage, 0)] : []),
      ...musicTracks.map((m, i) => serializeTrack(m, i + (voiceMessage ? 1 : 0)))
    ],
    videos: videoItems.map((video, idx) => ({
      id: video.id,
      order: idx,
      fileName: video.fileName,
      duration: video.duration,
      mimeType: video.mimeType || undefined,
      size: video.size || undefined,
      url: signedAssetUrl(video)
    })),
    photos: photoItems.map((p, idx) => ({
      id: p.id,
      order: typeof p.order === "number" ? p.order : idx,
      at: p.at,
      caption: p.caption,
      meaningful: Boolean(p.meaningful),
      ...(typeof p.displaySeconds === "number" && Number.isFinite(p.displaySeconds) ? { displaySeconds: p.displaySeconds } : {}),
      isFinal: idx === photoItems.length - 1,
      fileName: p.fileName || undefined,
      mimeType: p.mimeType || undefined,
      url: signedAssetUrl(p)
    }))
  };
}

// Publishing requires all saved Cloudinary assets to exist and remain authenticated.
export async function publishProblem(media = {}) {
  const voiceMessage = normalizeVoiceMessage(media);
  const musicTracks = normalizeMusicTracks(media);
  const videoItems = normalizeVideos(media);
  const photoItems = media?.photos || [];
  const singles = [media?.welcomeAudio, media?.ringtone, voiceMessage].filter(Boolean);

  for (const item of [...singles, ...musicTracks, ...videoItems, ...photoItems].filter(Boolean)) {
    if (!isCloudinaryAsset(item)) {
      return "An older media file needs to be re-uploaded to Cloudinary before publishing.";
    }
    const resourceType = item.resourceType || (item.fileType === "image" ? "image" : "video");
    const asset = await lookupAsset(item.publicId, resourceType);
    if (!asset || asset.type !== "authenticated") {
      return "A media file is missing or not authenticated. Upload it again before publishing.";
    }
  }
  if (voiceMessage && photoItems.some((p) => p.at < 0 || p.at > voiceMessage.duration)) {
    return "A photo time is outside the voice message duration.";
  }
  return null;
}
