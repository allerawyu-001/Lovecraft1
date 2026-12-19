// Creator-only media management backed by Backblaze B2 private storage.
// Every action checks creator sign-in, ownership, and strict key confinement.
import { randomUUID } from "node:crypto";
import { HttpError, handler, db, limitByIp, requireCreatorAccess, logEvent } from "../lib/security.mjs";
import {
  LIMITS,
  TYPES,
  keyOf,
  normalizeContentType,
  sanitizeFileName,
  makeMediaKey,
  isValidExperienceKey,
  sniff,
  stripMp3Tags,
  hasExif,
  defaultPeaks,
  signedUpload,
  signedRead,
  head,
  download,
  saveClean,
  remove,
  experienceRef,
  sortedPhotos,
  normalizeAudioFiles,
  playable
} from "../lib/media.mjs";

const bad = (message) => new HttpError(400, message);

const validPeaks = (peaks) =>
  Array.isArray(peaks) && peaks.length === 48 && peaks.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1);

const summarize = (media = {}) => {
  const audioFiles = normalizeAudioFiles(media);
  const primary = audioFiles[0] || null;
  return {
    audio: primary
      ? {
          id: primary.id,
          fileName: primary.fileName,
          duration: primary.duration,
          mimeType: primary.mimeType || null,
          contentType: primary.contentType || primary.mimeType || null,
          size: primary.size || null
        }
      : null,
    audioCount: audioFiles.length,
    photos: (media.photos || []).length
  };
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cleanForFirestore = (value) => {
  if (Array.isArray(value)) return value.map(cleanForFirestore);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = cleanForFirestore(v);
    }
    return out;
  }
  return value;
};

async function persistMediaRecord({ ref, id, kind, key, fileName, type, size, duration, peaks, replaceId, clientUploadId, now }) {
  let old = "";
  let savedItem = null;
  let deduplicated = false;
  const uploadId = UUID_RE.test(String(clientUploadId || "")) ? String(clientUploadId).toLowerCase() : null;
  try {
    await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const media = snap.data()?.media || {};
      const photos = sortedPhotos(media.photos || []);
      const audioFiles = normalizeAudioFiles(media);

      if (uploadId) {
        const existing = kind === "audio"
          ? audioFiles.find((a) => a.clientUploadId === uploadId || keyOf(a) === key)
          : photos.find((p) => p.clientUploadId === uploadId || keyOf(p) === key);
        if (existing) {
          savedItem = existing;
          deduplicated = true;
          return;
        }
      }

      if (kind === "audio") {
        const idx = replaceId ? audioFiles.findIndex((a) => a.id === replaceId) : -1;
        if (replaceId && idx < 0) throw bad("That audio file no longer exists.");
        const cleanDuration = typeof duration === "number" && Number.isFinite(duration) && duration > 0
          ? Math.round(duration * 10) / 10
          : null;
        const cleanPeaks = validPeaks(peaks) ? peaks : defaultPeaks();
        const record = {
          id: idx >= 0 ? audioFiles[idx].id : randomUUID(),
          ...(uploadId && { clientUploadId: uploadId }),
          invitationId: id,
          experienceId: id,
          fileName: sanitizeFileName(fileName, `audio-${audioFiles.length + 1}`),
          fileType: "audio",
          objectKey: key,
          path: key,
          contentType: type,
          mimeType: type,
          size,
          duration: cleanDuration ?? 60,
          durationKnown: cleanDuration !== null,
          peaks: cleanPeaks,
          order: idx >= 0 ? audioFiles[idx].order : audioFiles.length,
          uploadedAt: now,
          status: "uploaded"
        };
        if (idx >= 0) {
          old = keyOf(audioFiles[idx]);
          audioFiles[idx] = record;
        } else {
          if (audioFiles.length >= LIMITS.audioFiles) {
            throw bad(`You can add up to ${LIMITS.audioFiles} audio files.`);
          }
          audioFiles.push(record);
        }
        const orderedAudio = audioFiles.map((a, i) => ({ ...a, order: i }));
        const primary = orderedAudio[0] || null;
        const adjustedPhotos = primary
          ? photos.map((p, i) => ({ ...p, order: i, at: Math.min(p.at ?? 0, primary.duration) }))
          : photos;
        savedItem = record;
        tx.update(ref, {
          media: cleanForFirestore({
            audio: primary,
            audioFiles: orderedAudio,
            photos: adjustedPhotos
          })
        });
      } else {
        const idx = replaceId ? photos.findIndex((p) => p.id === replaceId) : -1;
        if (replaceId && idx < 0) throw bad("That photo no longer exists.");
        const primary = audioFiles[0] || null;
        const record = idx >= 0
          ? {
              ...photos[idx],
              ...(uploadId && { clientUploadId: uploadId }),
              invitationId: id,
              experienceId: id,
              fileName: sanitizeFileName(fileName, photos[idx].fileName || `photo-${idx + 1}`),
              fileType: "image",
              objectKey: key,
              path: key,
              contentType: type,
              mimeType: type,
              size,
              order: typeof photos[idx].order === "number" ? photos[idx].order : idx,
              uploadedAt: now,
              status: "uploaded"
            }
          : {
              id: randomUUID(),
              ...(uploadId && { clientUploadId: uploadId }),
              invitationId: id,
              experienceId: id,
              fileName: sanitizeFileName(fileName, `photo-${photos.length + 1}`),
              fileType: "image",
              objectKey: key,
              path: key,
              contentType: type,
              mimeType: type,
              size,
              order: photos.length,
              at: Math.min(photos.length * 10, primary?.duration ?? LIMITS.seconds),
              caption: "",
              uploadedAt: now,
              status: "uploaded"
            };
        if (idx >= 0) {
          old = keyOf(photos[idx]);
          photos[idx] = record;
        } else {
          if (photos.length >= LIMITS.photos) {
            throw bad(`You can add up to ${LIMITS.photos} photos.`);
          }
          photos.push(record);
        }
        savedItem = record;
        tx.update(ref, {
          media: cleanForFirestore({
            audio: primary,
            audioFiles,
            photos
          })
        });
      }
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(
      500,
      `File reached storage, but saving its metadata in Firestore failed (${error?.code || error?.name || "DB_ERROR"}).`,
      { stage: "firestore_save", code: String(error?.code || error?.name || "DB_ERROR") }
    );
  }
  return { old, savedItem, deduplicated };
}

export default handler(async (body, request, context) => {
  await limitByIp(context, "media", 200);
  const access = await requireCreatorAccess(request);
  const { action, experienceId: id, kind } = body;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new HttpError(404, "Not found.");
  const ref = experienceRef(id);
  const experience = (await ref.get()).data();
  if (!access.owns(experience?.ownerUid)) throw new HttpError(404, "Not found.");
  const storageOwner = experience.ownerUid || access.uid;

  if (action === "get") {
    const media = experience.media || {};
    const orderedPhotos = sortedPhotos(media.photos || []);
    const orderedAudio = normalizeAudioFiles(media);
    return {
      limits: LIMITS,
      ...summarize(media),
      player: orderedAudio.length ? await playable(media) : null,
      audioList: await Promise.all(orderedAudio.map(async (a, idx) => ({
        id: a.id,
        invitationId: a.invitationId || id,
        order: idx,
        fileName: a.fileName,
        fileType: "audio",
        duration: a.duration,
        durationKnown: a.durationKnown !== false,
        mimeType: a.mimeType || null,
        contentType: a.contentType || a.mimeType || null,
        size: a.size || null,
        uploadedAt: a.uploadedAt || null,
        status: a.status || "uploaded",
        url: await signedRead(keyOf(a), a.mimeType)
      }))),
      photoList: await Promise.all(orderedPhotos.map(async (p, idx) => ({
        id: p.id,
        invitationId: p.invitationId || id,
        order: typeof p.order === "number" ? p.order : idx,
        fileName: p.fileName || `Photo ${idx + 1}`,
        fileType: "image",
        at: p.at,
        caption: p.caption || "",
        mimeType: p.mimeType || null,
        contentType: p.contentType || p.mimeType || null,
        size: p.size || null,
        uploadedAt: p.uploadedAt || null,
        status: p.status || "uploaded",
        url: await signedRead(keyOf(p), p.mimeType)
      })))
    };
  }

  if (action === "uploadUrl") {
    if (!TYPES[kind]) throw bad("Unknown media kind.");
    const normalizedType = normalizeContentType(kind, body.contentType, body.fileName);
    if (!normalizedType) throw bad("That file type is not supported.");
    const max = kind === "audio" ? LIMITS.audioBytes : LIMITS.photoBytes;
    if (!Number.isInteger(body.size) || body.size < 1 || body.size > max) {
      throw bad(kind === "photo" ? "Photos can be at most 2 MB." : "Audio files can be at most 20 MB.");
    }
    if (kind === "photo" && !body.replaceId && (experience.media?.photos?.length || 0) >= LIMITS.photos) {
      throw bad(`You can add up to ${LIMITS.photos} photos.`);
    }
    if (kind === "audio" && !body.replaceId && normalizeAudioFiles(experience.media).length >= LIMITS.audioFiles) {
      throw bad(`You can add up to ${LIMITS.audioFiles} audio files.`);
    }
    const key = makeMediaKey(id, kind, body.fileName, normalizedType, body.clientUploadId);
    const signed = await signedUpload(key, normalizedType);
    return {
      url: signed.url,
      path: key,
      key,
      contentType: normalizedType,
      headers: signed.headers,
      expiresIn: signed.expiresIn
    };
  }

  // Server-side B2 upload fallback (<= 4 MB binary) used automatically when direct browser PUT is blocked by B2 CORS.
  if (action === "uploadDirect") {
    if (!TYPES[kind]) throw bad("Unknown media kind.");
    const { dataBase64, fileName, replaceId, duration, peaks } = body;
    if (typeof dataBase64 !== "string" || !dataBase64.length) throw bad("Missing file payload.");
    const normalizedType = normalizeContentType(kind, body.contentType, fileName);
    if (!normalizedType) throw bad("That file type is not supported.");
    if (kind === "photo" && !replaceId && (experience.media?.photos?.length || 0) >= LIMITS.photos) {
      throw bad(`You can add up to ${LIMITS.photos} photos.`);
    }
    if (kind === "audio" && !replaceId && normalizeAudioFiles(experience.media).length >= LIMITS.audioFiles) {
      throw bad(`You can add up to ${LIMITS.audioFiles} audio files.`);
    }

    const rawBytes = Buffer.from(dataBase64, "base64");
    const maxDirect = Math.min(LIMITS.directUploadBytes, kind === "audio" ? LIMITS.audioBytes : LIMITS.photoBytes);
    if (!rawBytes.length || rawBytes.length > maxDirect) {
      throw bad(
        kind === "photo"
          ? "Photos can be at most 2 MB."
          : "Direct proxy uploads support audio up to 4 MB. Update Backblaze B2 CORS to allow PUT for larger audio files."
      );
    }

    let bytes = rawBytes;
    const type = sniff(kind, bytes);
    if (!type) throw bad("That file is not a supported image or audio format.");
    if (kind === "photo" && hasExif(bytes)) {
      throw bad("This photo still contains camera information. Choose it again.");
    }
    if (type === "audio/mpeg") {
      bytes = stripMp3Tags(bytes);
    }
    if (kind === "audio" && typeof duration === "number" && Number.isFinite(duration) && duration > LIMITS.seconds + 1) {
      throw bad(`Audio files can be at most ${Math.round(LIMITS.seconds / 60)} minutes.`);
    }

    const key = makeMediaKey(id, kind, fileName, type, body.clientUploadId);
    logEvent("media_upload_direct_start", { experienceId: id, kind, size: bytes.length, contentType: type });
    await saveClean(key, bytes, type);

    const now = Date.now();
    let old = "", savedItem = null, deduplicated = false;
    try {
      const res = await persistMediaRecord({
        ref, id, kind, key, fileName, type, size: bytes.length, duration, peaks, replaceId,
        clientUploadId: body.clientUploadId, now
      });
      old = res.old;
      savedItem = res.savedItem;
      deduplicated = res.deduplicated;
    } catch (error) {
      await remove(key);
      throw error;
    }

    if (old && old !== key) await remove(old);
    logEvent("media_saved_direct", { experienceId: id, kind, deduplicated });
    return {
      ok: true,
      mode: "server-proxy",
      deduplicated,
      id: savedItem?.id,
      key: keyOf(savedItem) || key,
      fileName: savedItem?.fileName,
      contentType: type,
      size: bytes.length,
      url: await signedRead(keyOf(savedItem) || key, type)
    };
  }

  if (action === "downloadUrl") {
    const media = experience.media || {};
    if (kind === "audio") {
      const tracks = normalizeAudioFiles(media);
      const target = typeof body.audioId === "string"
        ? tracks.find((a) => a.id === body.audioId)
        : tracks[0];
      const k = keyOf(target);
      if (!k) throw new HttpError(404, "No saved audio recording.");
      return { url: await signedRead(k, target.mimeType), expiresIn: 600 };
    }
    if (kind === "photo" && typeof body.photoId === "string") {
      const photo = (media.photos || []).find((p) => p.id === body.photoId);
      const k = keyOf(photo);
      if (!k) throw new HttpError(404, "Photo not found.");
      return { url: await signedRead(k, photo.mimeType), expiresIn: 600 };
    }
    throw bad("Specify audio or a valid photoId.");
  }

  if (action === "abortUpload") {
    const key = body.key || body.path;
    if (!isValidExperienceKey(key, storageOwner, id)) throw bad("Unknown upload.");
    const media = experience.media || {};
    const committed =
      keyOf(media.audio) === key ||
      normalizeAudioFiles(media).some((a) => keyOf(a) === key) ||
      (media.photos || []).some((p) => keyOf(p) === key);
    if (!committed) await remove(key);
    return { ok: true };
  }

  if (action === "finalize") {
    const key = body.key || body.path;
    const { replaceId, fileName, duration, peaks } = body;
    if (!TYPES[kind] || !isValidExperienceKey(key, storageOwner, id, kind)) throw bad("Unknown upload.");
    const existingAudio = normalizeAudioFiles(experience.media);
    if (
      keyOf(experience.media?.audio) === key ||
      existingAudio.some((a) => keyOf(a) === key) ||
      experience.media?.photos?.some((p) => keyOf(p) === key)
    ) {
      return { ok: true };
    }

    const max = kind === "audio" ? LIMITS.audioBytes : LIMITS.photoBytes;
    const reject = async (message) => { await remove(key); throw bad(message); };
    const info = await head(key);
    if (!info.exists) throw bad("The upload did not finish. Please try again.");
    if (typeof info.size === "number" && info.size > max) {
      await reject(kind === "photo" ? "Photos can be at most 2 MB." : "Audio files can be at most 20 MB.");
    }

    let bytes;
    try {
      bytes = await download(key, max);
    } catch {
      await reject("That file is too large or could not be read.");
    }

    const type = sniff(kind, bytes);
    if (!type || bytes.length > max) await reject("That file is not a supported image or audio format.");
    if (kind === "photo" && hasExif(bytes)) await reject("This photo still contains camera information. Choose it again.");

    let changed = false;
    if (type === "audio/mpeg") {
      const stripped = stripMp3Tags(bytes);
      if (stripped.length !== bytes.length) { bytes = stripped; changed = true; }
    }
    if (changed || info.contentType !== type) {
      await saveClean(key, bytes, type);
    }

    if (kind === "audio" && typeof duration === "number" && Number.isFinite(duration) && duration > LIMITS.seconds + 1) {
      await reject(`Audio files can be at most ${Math.round(LIMITS.seconds / 60)} minutes.`);
    }

    const now = Date.now();
    let old = "", savedItem = null, deduplicated = false;
    try {
      const res = await persistMediaRecord({
        ref, id, kind, key, fileName, type, size: bytes.length, duration, peaks, replaceId,
        clientUploadId: body.clientUploadId, now
      });
      old = res.old;
      savedItem = res.savedItem;
      deduplicated = res.deduplicated;
    } catch (error) {
      await remove(key);
      throw error;
    }

    if (old && old !== key) await remove(old);
    logEvent("media_saved", { experienceId: id, kind, deduplicated });
    return {
      ok: true,
      mode: "b2-presigned",
      deduplicated,
      id: savedItem?.id,
      key: keyOf(savedItem) || key,
      fileName: savedItem?.fileName,
      contentType: type,
      size: bytes.length,
      url: await signedRead(keyOf(savedItem) || key, type)
    };
  }

  if (!["timeline", "removePhoto", "removeAudio"].includes(action)) throw bad("Unknown action.");

  let gone;
  await db().runTransaction(async (tx) => {
    const media = (await tx.get(ref)).data()?.media || {};
    let photos = sortedPhotos(media.photos || []);
    let audioFiles = normalizeAudioFiles(media);
    let audio = audioFiles[0] || null;

    if (action === "removeAudio") {
      if (typeof body.audioId === "string" && body.audioId) {
        const target = audioFiles.find((a) => a.id === body.audioId);
        if (!target) throw bad("That audio file no longer exists.");
        if (experience.status === "published" && audioFiles.length <= 1) {
          throw new HttpError(409, "Disable the experience before deleting its last audio file.");
        }
        gone = keyOf(target);
        audioFiles = audioFiles.filter((a) => a.id !== body.audioId).map((a, idx) => ({ ...a, order: idx }));
        audio = audioFiles[0] || null;
      } else {
        if (experience.status === "published" && audioFiles.length <= 1) {
          throw new HttpError(409, "Disable the experience before deleting its recording.");
        }
        const target = audioFiles[0];
        gone = keyOf(target);
        audioFiles = audioFiles.slice(1).map((a, idx) => ({ ...a, order: idx }));
        audio = audioFiles[0] || null;
      }
      if (audio) {
        photos = photos.map((p, idx) => ({ ...p, order: idx, at: Math.min(p.at ?? 0, audio.duration) }));
      }
    } else if (action === "removePhoto") {
      const target = photos.find((p) => p.id === body.photoId);
      if (!target) throw bad("That photo no longer exists.");
      gone = keyOf(target);
      photos = sortedPhotos(photos.filter((p) => p.id !== body.photoId)).map((p, idx) => ({ ...p, order: idx }));
    } else {
      const edits = body.photos;
      if (!Array.isArray(edits) || edits.length !== photos.length) throw bad("The photo list changed. Reload and try again.");
      photos = photos.map((p) => {
        const e = edits.find((x) => x.id === p.id);
        if (!e || !Number.isFinite(e.at) || e.at < 0 || e.at > (audio?.duration ?? LIMITS.seconds)) {
          throw bad("Photo times must be inside the recording.");
        }
        if (typeof e.caption !== "string" || e.caption.length > LIMITS.caption) throw bad("A caption is too long.");
        return { ...p, at: e.at, caption: e.caption.trim() };
      });
      photos = [...photos].sort((a, b) => a.at - b.at).map((p, idx) => ({ ...p, order: idx }));
    }
    tx.update(ref, { media: { audio, audioFiles, photos } });
  });
  if (gone) await remove(gone);
  return { ok: true };
});
