// Server-only media rules and Backblaze B2 storage access.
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
  seconds: 180,
  audioBytes: 10 * 1024 * 1024,
  photoBytes: 2 * 1024 * 1024,
  photos: 8,
  caption: 140
};

export const TYPES = {
  audio: ["audio/webm", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav"],
  photo: ["image/jpeg", "image/png", "image/webp"]
};

// Supports both newly stored `objectKey` and legacy `path` records in Firestore.
export const keyOf = (item) => item?.objectKey || item?.path || "";

export function isValidExperienceKey(key, uid, experienceId, kind) {
  if (typeof key !== "string" || key.includes("..") || key.startsWith("/")) return false;
  const prefix = `creators/${uid}/${experienceId}/`;
  if (!key.startsWith(prefix)) return false;
  const rest = key.slice(prefix.length);
  if (kind) return new RegExp(`^${kind}-[0-9a-f-]{36}$`).test(rest);
  return /^(audio|photo)-[0-9a-f-]{36}$/.test(rest);
}

// Identifies a file by its contents, never by its name or the browser's claim.
export function sniff(kind, b) {
  if (!b || b.length < 4) return null;
  const at = (i, s) => b.length >= i + s.length && b.subarray(i, i + s.length).toString("latin1") === s;
  if (kind === "audio") {
    if (b.subarray(0, 4).toString("hex") === "1a45dfa3") return "audio/webm";
    if (at(0, "OggS")) return "audio/ogg";
    if (b.length >= 12 && at(0, "RIFF") && at(8, "WAVE")) return "audio/wav";
    if (b.length >= 8 && at(4, "ftyp")) return "audio/mp4";
    if (at(0, "ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0)) return "audio/mpeg";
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

export const hasExif = (b) => {
  const buf = Buffer.isBuffer(b) ? b : Buffer.from(b);
  return buf.includes("Exif\0\0") || buf.includes("eXIf") || buf.includes("EXIF");
};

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

// What a player needs: short-lived B2 links plus timing. No B2 keys, IDs or owner fields.
export async function playable(media) {
  const audioKey = keyOf(media.audio);
  const ordered = sortedPhotos(media.photos || []);
  return {
    duration: media.audio.duration,
    mimeType: media.audio.mimeType || undefined,
    size: media.audio.size || undefined,
    peaks: media.audio.peaks,
    url: await signedRead(audioKey, media.audio.mimeType),
    photos: await Promise.all(ordered.map(async (p, idx) => ({
      id: p.id,
      order: typeof p.order === "number" ? p.order : idx,
      at: p.at,
      caption: p.caption,
      mimeType: p.mimeType || undefined,
      url: await signedRead(keyOf(p), p.mimeType)
    })))
  };
}

// Publishing needs a recording, objects that still exist in B2, and times inside the recording.
export async function publishProblem(media) {
  if (!media?.audio || !keyOf(media.audio)) return "Record or upload your voice message before publishing.";
  for (const item of [media.audio, ...(media.photos || [])]) {
    const key = keyOf(item);
    if (!key || !(await head(key)).exists) {
      return "A media file is missing. Upload it again before publishing.";
    }
  }
  if ((media.photos || []).some((p) => p.at < 0 || p.at > media.audio.duration)) {
    return "A photo time is outside the recording.";
  }
  return null;
}
