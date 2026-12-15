// Creator-only media management. Every action checks sign-in and ownership.
import { randomUUID } from "node:crypto";
import { HttpError, handler, db, limitByIp, requireCreator, logEvent } from "../lib/security.mjs";
import { LIMITS, TYPES, sniff, stripMp3Tags, hasExif, file, remove, signedRead, experienceRef, playable } from "../lib/media.mjs";

const bad = (message) => new HttpError(400, message);
const summary = (media = {}) => ({ audio: media.audio ? { duration: media.audio.duration } : null, photos: (media.photos || []).length });

export default handler(async (body, request, context) => {
  await limitByIp(context, "media", 150);
  const uid = await requireCreator(request);
  const { action, experienceId: id, kind } = body;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new HttpError(404, "Not found.");
  const ref = experienceRef(id);
  const experience = (await ref.get()).data();
  if (experience?.ownerUid !== uid) throw new HttpError(404, "Not found.");
  const prefix = `creators/${uid}/${id}/`;

  if (action === "get") {
    const media = experience.media || {};
    return {
      limits: LIMITS, ...summary(media),
      player: media.audio ? await playable(media) : null,
      photoList: await Promise.all((media.photos || []).map(async (p) => ({ id: p.id, at: p.at, caption: p.caption, url: await signedRead(p.path) })))
    };
  }

  if (action === "uploadUrl") {
    const max = kind === "audio" ? LIMITS.audioBytes : LIMITS.photoBytes;
    if (!TYPES[kind]?.includes(body.contentType)) throw bad("That file type is not supported.");
    if (!Number.isInteger(body.size) || body.size < 1 || body.size > max) throw bad("That file is too large.");
    const path = `${prefix}${kind}-${randomUUID()}`;
    const headers = { "x-goog-content-length-range": `0,${max}`, "x-goog-if-generation-match": "0" }; // create only, never overwrite
    const [url] = await file(path).getSignedUrl({ version: "v4", action: "write", expires: Date.now() + 10 * 60 * 1000, contentType: body.contentType, extensionHeaders: headers });
    return { url, path, headers: { ...headers, "Content-Type": body.contentType } };
  }

  if (action === "finalize") {
    const { path, replaceId } = body;
    if (!TYPES[kind] || typeof path !== "string" || !path.startsWith(`${prefix}${kind}-`) || !/^[a-z]+-[0-9a-f-]{36}$/.test(path.slice(prefix.length))) throw bad("Unknown upload.");
    if (experience.media?.audio?.path === path || experience.media?.photos?.some((p) => p.path === path)) return { ok: true };
    if (!(await file(path).exists())[0]) throw bad("The upload did not finish. Please try again.");
    let [bytes] = await file(path).download();
    const type = sniff(kind, bytes);
    const reject = async (message) => { await remove(path); throw bad(message); };
    if (!type || bytes.length > (kind === "audio" ? LIMITS.audioBytes : LIMITS.photoBytes)) await reject("That file is not a supported recording or photo.");
    if (kind === "photo" && hasExif(bytes)) await reject("This photo still contains camera information. Choose it again.");
    if (type === "audio/mpeg") bytes = stripMp3Tags(bytes);
    await file(path).save(bytes, { contentType: type, resumable: false, metadata: { cacheControl: "private, no-store" } });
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
    let old;
    await db().runTransaction(async (tx) => {
      const media = (await tx.get(ref)).data().media || {};
      const photos = [...(media.photos || [])];
      if (kind === "audio") {
        old = media.audio?.path;
        // Photo times never end up beyond a shorter new recording.
        tx.update(ref, { media: { audio: { path, duration, peaks }, photos: photos.map((p) => ({ ...p, at: Math.min(p.at, duration) })) } });
      } else {
        const index = photos.findIndex((p) => p.id === replaceId);
        if (replaceId && index < 0) throw bad("That photo no longer exists.");
        if (index >= 0) { old = photos[index].path; photos[index] = { ...photos[index], path }; }
        else {
          if (photos.length >= LIMITS.photos) throw bad(`You can add up to ${LIMITS.photos} photos.`);
          photos.push({ id: randomUUID(), path, at: Math.min(photos.length * 10, media.audio?.duration ?? 180), caption: "" });
        }
        tx.update(ref, { media: { audio: media.audio || null, photos } });
      }
    }).catch(async (error) => { await remove(path); throw error; });
    if (old) await remove(old);
    logEvent("media_saved", { experienceId: id, kind });
    return { ok: true };
  }

  if (!["timeline", "removePhoto", "removeAudio"].includes(action)) throw bad("Unknown action.");
  if (action === "removeAudio" && experience.status === "published") throw new HttpError(409, "Disable the experience before deleting its recording.");
  let gone;
  await db().runTransaction(async (tx) => {
    const media = (await tx.get(ref)).data().media || {};
    let photos = media.photos || [], audio = media.audio || null;
    if (action === "removeAudio") { gone = audio?.path; audio = null; }
    else if (action === "removePhoto") { gone = photos.find((p) => p.id === body.photoId)?.path; photos = photos.filter((p) => p.id !== body.photoId); }
    else {
      const edits = body.photos;
      if (!Array.isArray(edits) || edits.length !== photos.length) throw bad("The photo list changed. Reload and try again.");
      photos = photos.map((p) => {
        const e = edits.find((x) => x.id === p.id);
        if (!e || !Number.isFinite(e.at) || e.at < 0 || e.at > (audio?.duration ?? LIMITS.seconds)) throw bad("Photo times must be inside the recording.");
        if (typeof e.caption !== "string" || e.caption.length > LIMITS.caption) throw bad("A caption is too long.");
        return { ...p, at: e.at, caption: e.caption.trim() };
      });
    }
    tx.update(ref, { media: { audio, photos } });
  });
  if (gone) await remove(gone);
  return { ok: true };
});
