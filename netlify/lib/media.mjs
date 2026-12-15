// Server-only media rules and Storage access.
import { getStorage } from "firebase-admin/storage";
import { db, app, storageBucket } from "./security.mjs";

// THE one place to change media limits. The dashboard reads them from the server.
export const LIMITS = { seconds: 180, audioBytes: 10 * 1024 * 1024, photoBytes: 5 * 1024 * 1024, photos: 8, caption: 140 };
export const TYPES = {
  audio: ["audio/webm", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav"],
  photo: ["image/jpeg", "image/png", "image/webp"]
};

// Identifies a file by its contents, never by its name or the browser's claim.
export function sniff(kind, b) {
  const at = (i, s) => b.subarray(i, i + s.length).toString("latin1") === s;
  if (kind === "audio") {
    if (b.subarray(0, 4).toString("hex") === "1a45dfa3") return "audio/webm";
    if (at(0, "OggS")) return "audio/ogg";
    if (at(0, "RIFF") && at(8, "WAVE")) return "audio/wav";
    if (at(4, "ftyp")) return "audio/mp4";
    if (at(0, "ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0)) return "audio/mpeg";
  } else {
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
    if (b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
    if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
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

export const file = (path) => getStorage(app()).bucket(storageBucket()).file(path);
export const signedRead = async (path) =>
  (await file(path).getSignedUrl({ version: "v4", action: "read", expires: Date.now() + 10 * 60 * 1000 }))[0];
export const remove = (path) => file(path).delete({ ignoreNotFound: true }).catch(() => {});
export const removeAll = (prefix) => getStorage(app()).bucket(storageBucket()).deleteFiles({ prefix, force: true });
export const experienceRef = (id) => db().collection("experiences").doc(id);

// What a player needs: short-lived links plus timing. No paths, IDs or owner fields.
export async function playable(media) {
  return {
    duration: media.audio.duration, peaks: media.audio.peaks, url: await signedRead(media.audio.path),
    photos: await Promise.all([...(media.photos || [])].sort((a, b) => a.at - b.at)
      .map(async (p) => ({ id: p.id, at: p.at, caption: p.caption, url: await signedRead(p.path) })))
  };
}

// Publishing needs a recording, files that still exist, and times inside the recording.
export async function publishProblem(media) {
  if (!media?.audio) return "Record or upload your voice message before publishing.";
  for (const item of [media.audio, ...(media.photos || [])]) {
    if (!(await file(item.path).exists())[0]) return "A media file is missing. Upload it again before publishing.";
  }
  if ((media.photos || []).some((p) => p.at < 0 || p.at > media.audio.duration)) return "A photo time is outside the recording.";
  return null;
}
