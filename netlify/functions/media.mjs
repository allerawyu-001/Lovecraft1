// Creator-only media management backed by Backblaze B2 private storage.
// Every action checks creator sign-in, ownership, and strict key confinement.
import { randomUUID } from "node:crypto";
import { HttpError, handler, db, limitByIp, requireCreatorAccess, logEvent } from "../lib/security.mjs";
import {
  LIMITS,
  TYPES,
  keyOf,
  isValidExperienceKey,
  sniff,
  stripMp3Tags,
  hasExif,
  signedUpload,
  signedRead,
  head,
  download,
  saveClean,
  remove,
  experienceRef,
  sortedPhotos,
  playable
} from "../lib/media.mjs";

const bad = (message) => new HttpError(400, message);
const summary = (media = {}) => ({
  audio: media.audio ? { duration: media.audio.duration, mimeType: media.audio.mimeType || null, size: media.audio.size || null } : null,
  photos: (media.photos || []).length
});

export default handler(async (body, request, context) => {
  await limitByIp(context, "media", 150);
  const access = await requireCreatorAccess(request);
  const { action, experienceId: id, kind } = body;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new HttpError(404, "Not found.");
  const ref = experienceRef(id);
  const experience = (await ref.get()).data();
  if (!access.owns(experience?.ownerUid)) throw new HttpError(404, "Not found.");
  const storageOwner = experience.ownerUid || access.uid;
  const prefix = `creators/${storageOwner}/${id}/`;

  if (action === "get") {
    const media = experience.media || {};
    const ordered = sortedPhotos(media.photos || []);
    return {
      limits: LIMITS,
      ...summary(media),
      player: media.audio && keyOf(media.audio) ? await playable(media) : null,
      photoList: await Promise.all(ordered.map(async (p, idx) => ({
        id: p.id,
        order: typeof p.order === "number" ? p.order : idx,
        at: p.at,
        caption: p.caption,
        mimeType: p.mimeType || null,
        size: p.size || null,
        uploadedAt: p.uploadedAt || null,
        url: await signedRead(keyOf(p), p.mimeType)
      })))
    };
  }

  if (action === "uploadUrl") {
    const max = kind === "audio" ? LIMITS.audioBytes : LIMITS.photoBytes;
    if (!TYPES[kind]?.includes(body.contentType)) throw bad("That file type is not supported.");
    if (!Number.isInteger(body.size) || body.size < 1 || body.size > max) {
      throw bad(kind === "photo" ? "Photos can be at most 2 MB." : "Audio files can be at most 10 MB.");
    }
    if (kind === "photo" && !body.replaceId && (experience.media?.photos?.length || 0) >= LIMITS.photos) {
      throw bad(`You can add up to ${LIMITS.photos} photos.`);
    }
    const key = `${prefix}${kind}-${randomUUID()}`;
    const signed = await signedUpload(key, body.contentType);
    return { url: signed.url, path: key, key, headers: signed.headers, expiresIn: signed.expiresIn };
  }

  if (action === "downloadUrl") {
    const media = experience.media || {};
    if (kind === "audio") {
      const k = keyOf(media.audio);
      if (!k) throw new HttpError(404, "No saved audio recording.");
      return { url: await signedRead(k, media.audio.mimeType), expiresIn: 600 };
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
    const committed = keyOf(media.audio) === key || (media.photos || []).some((p) => keyOf(p) === key);
    if (!committed) await remove(key);
    return { ok: true };
  }

  if (action === "finalize") {
    const key = body.key || body.path;
    const { replaceId } = body;
    if (!TYPES[kind] || !isValidExperienceKey(key, storageOwner, id, kind)) throw bad("Unknown upload.");
    if (keyOf(experience.media?.audio) === key || experience.media?.photos?.some((p) => keyOf(p) === key)) {
      return { ok: true };
    }

    const max = kind === "audio" ? LIMITS.audioBytes : LIMITS.photoBytes;
    const reject = async (message) => { await remove(key); throw bad(message); };
    const info = await head(key);
    if (!info.exists) throw bad("The upload did not finish. Please try again.");
    if (typeof info.size === "number" && info.size > max) {
      await reject(kind === "photo" ? "Photos can be at most 2 MB." : "Audio files can be at most 10 MB.");
    }

    let bytes;
    try {
      bytes = await download(key, max);
    } catch {
      await reject("That file is too large or could not be read.");
    }

    const type = sniff(kind, bytes);
    if (!type || bytes.length > max) await reject("That file is not a supported recording or photo.");
    if (kind === "photo" && hasExif(bytes)) await reject("This photo still contains camera information. Choose it again.");

    let changed = false;
    if (type === "audio/mpeg") {
      const stripped = stripMp3Tags(bytes);
      if (stripped.length !== bytes.length) { bytes = stripped; changed = true; }
    }
    if (changed || info.contentType !== type) {
      await saveClean(key, bytes, type);
    }

    const { duration, peaks } = body;
    if (kind === "audio") {
      if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) {
        await reject("That recording is empty or unreadable.");
      }
      if (duration > LIMITS.seconds + 1) {
        await reject(`Recordings can be at most ${LIMITS.seconds} seconds.`);
      }
      if (!Array.isArray(peaks) || peaks.length !== 48 || !peaks.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1)) {
        await reject("Audio waveform data is invalid. Please try again.");
      }
    }

    const now = Date.now();
    let old;
    await db().runTransaction(async (tx) => {
      const media = (await tx.get(ref)).data().media || {};
      const photos = [...(media.photos || [])];
      if (kind === "audio") {
        old = keyOf(media.audio);
        // Photo times never end up beyond a shorter new recording.
        const adjustedPhotos = sortedPhotos(photos).map((p, idx) => ({
          ...p,
          order: idx,
          at: Math.min(p.at, duration)
        }));
        tx.update(ref, {
          media: {
            audio: {
              experienceId: id,
              objectKey: key,
              path: key,
              mimeType: type,
              size: bytes.length,
              duration,
              peaks,
              uploadedAt: now
            },
            photos: adjustedPhotos
          }
        });
      } else {
        const index = photos.findIndex((p) => p.id === replaceId);
        if (replaceId && index < 0) throw bad("That photo no longer exists.");
        if (index >= 0) {
          old = keyOf(photos[index]);
          photos[index] = {
            ...photos[index],
            experienceId: id,
            objectKey: key,
            path: key,
            mimeType: type,
            size: bytes.length,
            order: typeof photos[index].order === "number" ? photos[index].order : index,
            uploadedAt: now
          };
        } else {
          if (photos.length >= LIMITS.photos) throw bad(`You can add up to ${LIMITS.photos} photos.`);
          photos.push({
            id: randomUUID(),
            experienceId: id,
            objectKey: key,
            path: key,
            mimeType: type,
            size: bytes.length,
            order: photos.length,
            at: Math.min(photos.length * 10, media.audio?.duration ?? LIMITS.seconds),
            caption: "",
            uploadedAt: now
          });
        }
        tx.update(ref, { media: { audio: media.audio || null, photos } });
      }
    }).catch(async (error) => { await remove(key); throw error; });

    if (old && old !== key) await remove(old);
    logEvent("media_saved", { experienceId: id, kind });
    return { ok: true };
  }

  if (!["timeline", "removePhoto", "removeAudio"].includes(action)) throw bad("Unknown action.");
  if (action === "removeAudio" && experience.status === "published") {
    throw new HttpError(409, "Disable the experience before deleting its recording.");
  }
  let gone;
  await db().runTransaction(async (tx) => {
    const media = (await tx.get(ref)).data().media || {};
    let photos = media.photos || [], audio = media.audio || null;
    if (action === "removeAudio") {
      gone = keyOf(audio);
      audio = null;
    } else if (action === "removePhoto") {
      const target = photos.find((p) => p.id === body.photoId);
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
    tx.update(ref, { media: { audio, photos } });
  });
  if (gone) await remove(gone);
  return { ok: true };
});
