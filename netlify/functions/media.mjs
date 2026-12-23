// Creator-only media management backed by Cloudinary authenticated storage.
// Supports 6 distinct roles: welcomeAudio, ringtone, personal voice message (audio),
// musicTracks[] (kind: "music"), photos[] (kind: "photo"), and videos[] (kind: "video").
import { randomUUID } from "node:crypto";
import { HttpError, handler, db, limitByIp, requireCreatorAccess, logEvent } from "../lib/security.mjs";
import {
  LIMITS,
  TYPES,
  isAudioKind,
  resourceTypeForKind,
  mediaCategoryForKind,
  maxBytesForKind,
  maxSecondsForKind,
  keyOf,
  isCloudinaryAsset,
  normalizeContentType,
  isAllowedFormat,
  mimeFromFormat,
  sanitizeFileName,
  makePublicId,
  isValidExperiencePublicId,
  sniff,
  stripMp3Tags,
  hasExif,
  defaultPeaks,
  signedUploadParams,
  uploadCleanBuffer,
  lookupAsset,
  signedAssetUrl,
  signedAssetDownloadUrl,
  removeAsset,
  experienceRef,
  sortedPhotos,
  normalizeVoiceMessage,
  normalizeMusicTracks,
  normalizeAudioFiles,
  normalizeVideos,
  mediaFlagsFor,
  playable
} from "../lib/media.mjs";

const bad = (message) => new HttpError(400, message);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const validPeaks = (peaks) =>
  Array.isArray(peaks) && peaks.length === 48 && peaks.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1);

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

const sizeErrorForKind = (kind) => {
  if (kind === "photo") return "Photos can be at most 2 MB.";
  if (kind === "video") return "Videos can be at most 50 MB.";
  if (kind === "ringtone") return "Ringtone files can be at most 10 MB.";
  return "Audio files can be at most 20 MB.";
};

const durationErrorForKind = (kind) => {
  const maxSeconds = maxSecondsForKind(kind);
  if (kind === "video") return `Videos can be at most ${Math.round(maxSeconds / 60)} minutes.`;
  if (kind === "ringtone") return `Ringtones can be at most ${maxSeconds} seconds.`;
  return `Audio files can be at most ${Math.round(maxSeconds / 60)} minutes.`;
};

function summarize(media = {}) {
  const voice = normalizeVoiceMessage(media);
  const musicTracks = normalizeMusicTracks(media);
  const videos = normalizeVideos(media);
  const photos = sortedPhotos(media.photos || []);
  const flags = mediaFlagsFor(media);
  const primary = voice;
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
    audioCount: (voice ? 1 : 0) + musicTracks.length,
    musicCount: musicTracks.length,
    videoCount: videos.length,
    photos: photos.length,
    ...flags
  };
}

function buildNextMediaState(current = {}, overrides = {}) {
  const next = {
    welcomeAudio: overrides.welcomeAudio !== undefined ? overrides.welcomeAudio : (current.welcomeAudio || null),
    ringtone: overrides.ringtone !== undefined ? overrides.ringtone : (current.ringtone || null),
    audio: overrides.audio !== undefined ? overrides.audio : normalizeVoiceMessage(current),
    musicTracks: overrides.musicTracks !== undefined ? overrides.musicTracks : normalizeMusicTracks(current),
    videos: overrides.videos !== undefined ? overrides.videos : normalizeVideos(current),
    photos: overrides.photos !== undefined ? overrides.photos : sortedPhotos(current.photos || [])
  };
  // Keep legacy audioFiles mirrored for older code paths / exports.
  next.audioFiles = [
    ...(next.audio ? [next.audio] : []),
    ...next.musicTracks.filter((m) => keyOf(m) !== keyOf(next.audio))
  ];
  return cleanForFirestore(next);
}

function sanitizeTitle(raw, fallback) {
  const s = String(raw || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80);
  return s || fallback;
}

async function persistMediaRecord({
  ref,
  id,
  kind,
  asset,
  fileName,
  title,
  mimeType,
  duration,
  peaks,
  replaceId,
  clientUploadId,
  now
}) {
  let oldItem = null;
  let savedItem = null;
  let deduplicated = false;
  const uploadId = UUID_RE.test(String(clientUploadId || "")) ? String(clientUploadId).toLowerCase() : null;
  const resourceType = resourceTypeForKind(kind);
  const mediaCategory = mediaCategoryForKind(kind);
  const publicId = asset.public_id;
  const serverBytes = typeof asset.bytes === "number" ? asset.bytes : null;
  const serverDuration = typeof asset.duration === "number" && Number.isFinite(asset.duration) && asset.duration > 0
    ? Math.round(asset.duration * 10) / 10
    : null;
  const clientDuration = typeof duration === "number" && Number.isFinite(duration) && duration > 0
    ? Math.round(duration * 10) / 10
    : null;

  try {
    await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const media = snap.data()?.media || {};
      const photos = sortedPhotos(media.photos || []);
      const voice = normalizeVoiceMessage(media);
      const musicTracks = normalizeMusicTracks(media);
      const videos = normalizeVideos(media);

      if (uploadId) {
        const list =
          kind === "welcomeAudio" ? (media.welcomeAudio ? [media.welcomeAudio] : [])
            : kind === "ringtone" ? (media.ringtone ? [media.ringtone] : [])
              : kind === "audio" ? (voice ? [voice] : [])
                : kind === "music" ? musicTracks
                  : kind === "video" ? videos
                    : photos;
        const existing = list.find((item) => item && (item.clientUploadId === uploadId || keyOf(item) === publicId));
        if (existing) {
          savedItem = existing;
          deduplicated = true;
          return;
        }
      }

      const commonCloudinary = {
        storageProvider: "cloudinary",
        publicId,
        resourceType: asset.resource_type || resourceType,
        deliveryType: "authenticated",
        format: asset.format || undefined,
        version: asset.version || undefined,
        assetId: asset.asset_id || undefined,
        mediaCategory,
        fileType: mediaCategory,
        contentType: mimeType,
        mimeType,
        size: serverBytes,
        ...(typeof asset.width === "number" && { width: asset.width }),
        ...(typeof asset.height === "number" && { height: asset.height }),
        invitationId: id,
        experienceId: id,
        uploadedAt: now,
        status: "uploaded"
      };

      const finalDuration = serverDuration ?? clientDuration;

      if (kind === "welcomeAudio" || kind === "ringtone" || kind === "audio") {
        const currentSingle = kind === "welcomeAudio" ? media.welcomeAudio : kind === "ringtone" ? media.ringtone : voice;
        const record = {
          id: currentSingle?.id || randomUUID(),
          ...(uploadId && { clientUploadId: uploadId }),
          ...commonCloudinary,
          fileName: sanitizeFileName(
            fileName,
            kind === "welcomeAudio" ? "welcome-audio" : kind === "ringtone" ? "ringtone" : "voice-message"
          ),
          duration: finalDuration ?? (kind === "ringtone" ? 15 : 60),
          durationKnown: finalDuration !== null,
          peaks: validPeaks(peaks) ? peaks : defaultPeaks(),
          order: 0
        };
        if (currentSingle && keyOf(currentSingle) && keyOf(currentSingle) !== publicId) {
          oldItem = currentSingle;
        }
        savedItem = record;
        const overrides = { [kind]: record };
        if (kind === "audio") {
          overrides.photos = photos.map((p, i) => ({ ...p, order: i, at: Math.min(p.at ?? 0, record.duration) }));
        }
        tx.update(ref, { media: buildNextMediaState(media, overrides) });
      } else if (kind === "music") {
        const idx = replaceId ? musicTracks.findIndex((m) => m.id === replaceId) : -1;
        if (replaceId && idx < 0) throw bad("That music track no longer exists.");
        const cleanName = sanitizeFileName(fileName, `track-${musicTracks.length + 1}`);
        const record = {
          id: idx >= 0 ? musicTracks[idx].id : randomUUID(),
          ...(uploadId && { clientUploadId: uploadId }),
          ...commonCloudinary,
          fileName: cleanName,
          title: sanitizeTitle(title, idx >= 0 ? (musicTracks[idx].title || cleanName) : cleanName.replace(/\.[^.]+$/, "")),
          duration: finalDuration ?? 180,
          durationKnown: finalDuration !== null,
          peaks: validPeaks(peaks) ? peaks : defaultPeaks(),
          order: idx >= 0 ? musicTracks[idx].order : musicTracks.length
        };
        if (idx >= 0) {
          oldItem = musicTracks[idx];
          musicTracks[idx] = record;
        } else {
          if (musicTracks.length >= LIMITS.musicTracks) {
            throw bad(`You can add up to ${LIMITS.musicTracks} music tracks.`);
          }
          musicTracks.push(record);
        }
        const orderedMusic = musicTracks.map((m, i) => ({ ...m, order: i }));
        savedItem = record;
        tx.update(ref, { media: buildNextMediaState(media, { musicTracks: orderedMusic }) });
      } else if (kind === "video") {
        const idx = replaceId ? videos.findIndex((v) => v.id === replaceId) : -1;
        if (replaceId && idx < 0) throw bad("That video no longer exists.");
        const record = {
          id: idx >= 0 ? videos[idx].id : randomUUID(),
          ...(uploadId && { clientUploadId: uploadId }),
          ...commonCloudinary,
          fileName: sanitizeFileName(fileName, `video-${videos.length + 1}`),
          duration: finalDuration ?? null,
          durationKnown: finalDuration !== null,
          order: idx >= 0 ? videos[idx].order : videos.length
        };
        if (idx >= 0) {
          oldItem = videos[idx];
          videos[idx] = record;
        } else {
          if (videos.length >= LIMITS.videos) {
            throw bad(`You can add up to ${LIMITS.videos} videos.`);
          }
          videos.push(record);
        }
        const orderedVideos = videos.map((v, i) => ({ ...v, order: i }));
        savedItem = record;
        tx.update(ref, { media: buildNextMediaState(media, { videos: orderedVideos }) });
      } else {
        const idx = replaceId ? photos.findIndex((p) => p.id === replaceId) : -1;
        if (replaceId && idx < 0) throw bad("That photo no longer exists.");
        const record = idx >= 0
          ? {
              ...photos[idx],
              ...(uploadId && { clientUploadId: uploadId }),
              ...commonCloudinary,
              fileName: sanitizeFileName(fileName, photos[idx].fileName || `photo-${idx + 1}`),
              order: typeof photos[idx].order === "number" ? photos[idx].order : idx
            }
          : {
              id: randomUUID(),
              ...(uploadId && { clientUploadId: uploadId }),
              ...commonCloudinary,
              fileName: sanitizeFileName(fileName, `photo-${photos.length + 1}`),
              order: photos.length,
              at: Math.min(photos.length * 10, voice?.duration ?? LIMITS.seconds),
              caption: ""
            };
        if (idx >= 0) {
          oldItem = photos[idx];
          photos[idx] = record;
        } else {
          if (photos.length >= LIMITS.photos) {
            throw bad(`You can add up to ${LIMITS.photos} photos.`);
          }
          photos.push(record);
        }
        savedItem = record;
        tx.update(ref, { media: buildNextMediaState(media, { photos }) });
      }
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(
      500,
      `File reached Cloudinary, but saving its metadata in Firestore failed (${error?.code || error?.name || "DB_ERROR"}).`,
      { stage: "firestore_save", code: String(error?.code || error?.name || "DB_ERROR") }
    );
  }
  return { oldItem, savedItem, deduplicated };
}

function serializeListItem(item, id, kind, idx = 0) {
  if (!item || !keyOf(item)) return null;
  const isCloud = isCloudinaryAsset(item);
  const url = isCloud ? signedAssetUrl(item) : null;
  const mediaCategory = mediaCategoryForKind(kind);
  return {
    id: item.id,
    invitationId: item.invitationId || id,
    order: typeof item.order === "number" ? item.order : idx,
    fileName: item.fileName || `${mediaCategory} ${idx + 1}`,
    ...(kind === "music" && { title: item.title || item.fileName || `Track ${idx + 1}` }),
    fileType: mediaCategory,
    mediaCategory,
    storageProvider: isCloud ? "cloudinary" : "legacy",
    resourceType: item.resourceType || resourceTypeForKind(kind),
    deliveryType: item.deliveryType || "authenticated",
    format: item.format || null,
    duration: item.duration ?? null,
    durationKnown: item.durationKnown !== false,
    ...(kind === "photo" && {
      at: item.at ?? 0,
      caption: item.caption || "",
      meaningful: Boolean(item.meaningful),
      ...(typeof item.displaySeconds === "number" && Number.isFinite(item.displaySeconds) ? { displaySeconds: item.displaySeconds } : {})
    }),
    ...(kind === "audio" && item.transcript && { transcript: item.transcript }),
    mimeType: item.mimeType || null,
    contentType: item.contentType || item.mimeType || null,
    size: item.size || null,
    uploadedAt: item.uploadedAt || null,
    status: isCloud ? (item.status || "uploaded") : "legacy_unmigrated",
    url,
    legacyMissing: !isCloud
  };
}

function checkKindLimit(kind, media, replaceId) {
  if (kind === "photo" && !replaceId && (media.photos?.length || 0) >= LIMITS.photos) {
    throw bad(`You can add up to ${LIMITS.photos} photos.`);
  }
  if (kind === "music" && !replaceId && normalizeMusicTracks(media).length >= LIMITS.musicTracks) {
    throw bad(`You can add up to ${LIMITS.musicTracks} music tracks.`);
  }
  if (kind === "video" && !replaceId && normalizeVideos(media).length >= LIMITS.videos) {
    throw bad(`You can add up to ${LIMITS.videos} videos.`);
  }
}

export default handler(async (body, request, context) => {
  await limitByIp(context, "media", 200);
  const access = await requireCreatorAccess(request);
  const { action, experienceId: id, kind } = body;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new HttpError(404, "Not found.");
  const ref = experienceRef(id);
  const experience = (await ref.get()).data();
  if (!access.owns(experience?.ownerUid)) throw new HttpError(404, "Not found.");

  if (action === "get") {
    const media = experience.media || {};
    const orderedPhotos = sortedPhotos(media.photos || []);
    const voice = normalizeVoiceMessage(media);
    const orderedMusic = normalizeMusicTracks(media);
    const orderedVideos = normalizeVideos(media);
    const orderedAudioLegacy = normalizeAudioFiles(media);
    const allItems = [media.welcomeAudio, media.ringtone, voice, ...orderedMusic, ...orderedVideos, ...orderedPhotos].filter(Boolean);
    const hasCloudMedia = allItems.some((i) => isCloudinaryAsset(i));
    return {
      limits: LIMITS,
      ...summarize(media),
      player: hasCloudMedia ? await playable(media) : null,
      welcomeAudio: serializeListItem(media.welcomeAudio, id, "welcomeAudio", 0),
      ringtone: serializeListItem(media.ringtone, id, "ringtone", 0),
      voiceMessage: serializeListItem(voice, id, "audio", 0),
      musicList: orderedMusic.map((m, idx) => serializeListItem(m, id, "music", idx)),
      videoList: orderedVideos.map((v, idx) => serializeListItem(v, id, "video", idx)),
      photoList: orderedPhotos.map((p, idx) => serializeListItem(p, id, "photo", idx)),
      audioList: orderedAudioLegacy.map((a, idx) => serializeListItem(a, id, idx === 0 && voice ? "audio" : "music", idx))
    };
  }

  if (action === "uploadSignature") {
    if (!TYPES[kind]) throw bad("Unknown media kind.");
    const normalizedType = normalizeContentType(kind, body.contentType, body.fileName);
    if (!normalizedType) throw bad("That file type is not supported.");
    const max = maxBytesForKind(kind);
    if (!Number.isInteger(body.size) || body.size < 1 || body.size > max) {
      throw bad(sizeErrorForKind(kind));
    }
    checkKindLimit(kind, experience.media || {}, body.replaceId);

    const resourceType = resourceTypeForKind(kind);
    const publicId = makePublicId(id, kind, body.fileName, body.clientUploadId);
    const signed = signedUploadParams({ publicId, resourceType });
    logEvent("cloudinary_upload_signed", { experienceId: id, kind, resourceType });
    return { ...signed, contentType: normalizedType };
  }

  if (action === "uploadDirect") {
    if (!TYPES[kind]) throw bad("Unknown media kind.");
    const { dataBase64, fileName, title, replaceId, duration, peaks } = body;
    if (typeof dataBase64 !== "string" || !dataBase64.length) throw bad("Missing file payload.");
    const normalizedType = normalizeContentType(kind, body.contentType, fileName);
    if (!normalizedType) throw bad("That file type is not supported.");
    checkKindLimit(kind, experience.media || {}, replaceId);

    const rawBytes = Buffer.from(dataBase64, "base64");
    const maxDirect = Math.min(LIMITS.directUploadBytes, maxBytesForKind(kind));
    if (!rawBytes.length || rawBytes.length > maxDirect) {
      throw bad(
        kind === "photo"
          ? "Photos can be at most 2 MB."
          : "Server proxy uploads support files up to 4 MB. Please retry direct upload."
      );
    }

    let bytes = rawBytes;
    const type = sniff(kind, bytes);
    if (!type) throw bad("That file is not a supported image, audio, or video format.");
    if (kind === "photo" && hasExif(bytes)) {
      throw bad("This photo still contains camera information. Choose it again.");
    }
    if (type === "audio/mpeg") {
      bytes = stripMp3Tags(bytes);
    }
    const maxSeconds = maxSecondsForKind(kind);
    if ((isAudioKind(kind) || kind === "video") && typeof duration === "number" && Number.isFinite(duration) && duration > maxSeconds + 1) {
      throw bad(durationErrorForKind(kind));
    }

    const resourceType = resourceTypeForKind(kind);
    const publicId = makePublicId(id, kind, fileName, body.clientUploadId);
    logEvent("media_upload_direct_start", { experienceId: id, kind, resourceType, size: bytes.length });

    let asset;
    try {
      asset = await uploadCleanBuffer({ bytes, publicId, resourceType, contentType: type });
    } catch (error) {
      if (error?.code === "ASSET_EXISTS") {
        asset = await lookupAsset(publicId, resourceType);
      }
      if (!asset) throw error;
    }

    const resolvedMime = mimeFromFormat(kind, asset.format, type);
    const now = Date.now();
    let oldItem = null, savedItem = null, deduplicated = false;
    try {
      const res = await persistMediaRecord({
        ref, id, kind, asset, fileName, title, mimeType: resolvedMime, duration, peaks, replaceId,
        clientUploadId: body.clientUploadId, now
      });
      oldItem = res.oldItem;
      savedItem = res.savedItem;
      deduplicated = res.deduplicated;
    } catch (error) {
      if (!deduplicated) await removeAsset({ publicId: asset.public_id, resourceType });
      throw error;
    }

    if (oldItem && keyOf(oldItem) !== asset.public_id) await removeAsset(oldItem);
    logEvent("media_saved_direct", { experienceId: id, kind, resourceType, deduplicated });
    return {
      ok: true,
      mode: "cloudinary-server",
      deduplicated,
      id: savedItem?.id,
      publicId: asset.public_id,
      resourceType: asset.resource_type || resourceType,
      deliveryType: "authenticated",
      fileName: savedItem?.fileName,
      contentType: resolvedMime,
      size: asset.bytes ?? bytes.length,
      url: signedAssetUrl(savedItem)
    };
  }

  if (action === "downloadUrl") {
    const media = experience.media || {};
    let target = null;
    if (kind === "welcomeAudio") {
      target = media.welcomeAudio || null;
    } else if (kind === "ringtone") {
      target = media.ringtone || null;
    } else if (kind === "audio") {
      target = normalizeVoiceMessage(media);
    } else if (kind === "music") {
      const tracks = normalizeMusicTracks(media);
      target = typeof body.trackId === "string" ? tracks.find((m) => m.id === body.trackId) : tracks[0];
    } else if (kind === "video") {
      const vids = normalizeVideos(media);
      target = typeof body.videoId === "string" ? vids.find((v) => v.id === body.videoId) : vids[0];
    } else if (kind === "photo" && typeof body.photoId === "string") {
      target = (media.photos || []).find((p) => p.id === body.photoId);
    }
    if (!target) throw new HttpError(404, "Media item not found.");
    const url = signedAssetDownloadUrl(target, { expiresIn: 600, attachment: Boolean(body.attachment) });
    if (!url) throw new HttpError(404, "This older media item needs to be re-uploaded to Cloudinary.");
    return { url, expiresIn: 600 };
  }

  if (action === "abortUpload") {
    const publicId = body.publicId;
    if (!isValidExperiencePublicId(publicId, id, kind)) throw bad("Unknown upload.");
    const media = experience.media || {};
    const committed =
      keyOf(media.welcomeAudio) === publicId ||
      keyOf(media.ringtone) === publicId ||
      keyOf(normalizeVoiceMessage(media)) === publicId ||
      normalizeMusicTracks(media).some((m) => keyOf(m) === publicId) ||
      normalizeVideos(media).some((v) => keyOf(v) === publicId) ||
      (media.photos || []).some((p) => keyOf(p) === publicId);
    if (!committed) {
      const resourceType = resourceTypeForKind(kind) || (publicId.includes("/images/") ? "image" : "video");
      await removeAsset({ publicId, resourceType, storageProvider: "cloudinary" });
    }
    return { ok: true };
  }

  if (action === "finalize") {
    const publicId = body.publicId;
    const { replaceId, fileName, title, duration, peaks } = body;
    if (!TYPES[kind] || !isValidExperiencePublicId(publicId, id, kind)) throw bad("Unknown upload.");
    const media = experience.media || {};
    const existingList =
      kind === "welcomeAudio" ? (media.welcomeAudio ? [media.welcomeAudio] : [])
        : kind === "ringtone" ? (media.ringtone ? [media.ringtone] : [])
          : kind === "audio" ? (normalizeVoiceMessage(media) ? [normalizeVoiceMessage(media)] : [])
            : kind === "music" ? normalizeMusicTracks(media)
              : kind === "video" ? normalizeVideos(media)
                : (media.photos || []);
    const already = existingList.find((item) => item && keyOf(item) === publicId);
    if (already) {
      return {
        ok: true,
        deduplicated: true,
        id: already.id,
        url: signedAssetUrl(already)
      };
    }

    const resourceType = resourceTypeForKind(kind);
    const max = maxBytesForKind(kind);
    const asset = await lookupAsset(publicId, resourceType);
    if (!asset) {
      throw bad("The upload did not finish on Cloudinary. Please try again.");
    }
    if (asset.type !== "authenticated") {
      await removeAsset({ publicId, resourceType, storageProvider: "cloudinary" });
      throw bad("Uploaded asset is not set to authenticated delivery. Check the Lovecraft upload preset.");
    }
    if (asset.resource_type !== resourceType) {
      await removeAsset({ publicId, resourceType: asset.resource_type, storageProvider: "cloudinary" });
      throw bad("Uploaded asset has an unexpected resource type.");
    }
    if (typeof asset.bytes === "number" && asset.bytes > max) {
      await removeAsset({ publicId, resourceType, storageProvider: "cloudinary" });
      throw bad(sizeErrorForKind(kind));
    }
    if (!isAllowedFormat(kind, asset.format)) {
      await removeAsset({ publicId, resourceType, storageProvider: "cloudinary" });
      throw bad("That file format is not supported for this media category.");
    }
    const maxSeconds = maxSecondsForKind(kind);
    const effectiveDuration = typeof asset.duration === "number" && asset.duration > 0 ? asset.duration : duration;
    if ((isAudioKind(kind) || kind === "video") && typeof effectiveDuration === "number" && Number.isFinite(effectiveDuration) && effectiveDuration > maxSeconds + 1) {
      await removeAsset({ publicId, resourceType, storageProvider: "cloudinary" });
      throw bad(durationErrorForKind(kind));
    }

    const fallbackMime = normalizeContentType(kind, body.contentType, fileName);
    const resolvedMime = mimeFromFormat(kind, asset.format, fallbackMime);
    const now = Date.now();
    let oldItem = null, savedItem = null, deduplicated = false;
    try {
      const res = await persistMediaRecord({
        ref, id, kind, asset, fileName, title, mimeType: resolvedMime, duration, peaks, replaceId,
        clientUploadId: body.clientUploadId, now
      });
      oldItem = res.oldItem;
      savedItem = res.savedItem;
      deduplicated = res.deduplicated;
    } catch (error) {
      if (!deduplicated) await removeAsset({ publicId, resourceType, storageProvider: "cloudinary" });
      throw error;
    }

    if (oldItem && keyOf(oldItem) !== asset.public_id) await removeAsset(oldItem);
    logEvent("media_saved", { experienceId: id, kind, resourceType, deduplicated });
    return {
      ok: true,
      mode: "cloudinary-signed",
      deduplicated,
      id: savedItem?.id,
      publicId: asset.public_id,
      resourceType: asset.resource_type,
      deliveryType: "authenticated",
      fileName: savedItem?.fileName,
      contentType: resolvedMime,
      size: asset.bytes,
      url: signedAssetUrl(savedItem)
    };
  }

  const allowedMutations = [
    "timeline",
    "reorderMusic",
    "removeWelcomeAudio",
    "removeRingtone",
    "removeAudio",
    "removeMusic",
    "removePhoto",
    "removeVideo"
  ];
  if (!allowedMutations.includes(action)) throw bad("Unknown action.");

  let goneItem = null;
  await db().runTransaction(async (tx) => {
    const media = (await tx.get(ref)).data()?.media || {};
    let welcomeAudio = media.welcomeAudio || null;
    let ringtone = media.ringtone || null;
    let voice = normalizeVoiceMessage(media);
    let musicTracks = normalizeMusicTracks(media);
    let videos = normalizeVideos(media);
    let photos = sortedPhotos(media.photos || []);

    if (action === "removeWelcomeAudio") {
      goneItem = welcomeAudio;
      welcomeAudio = null;
    } else if (action === "removeRingtone") {
      goneItem = ringtone;
      ringtone = null;
    } else if (action === "removeAudio") {
      if (typeof body.audioId === "string" && body.audioId && musicTracks.some((m) => m.id === body.audioId) && body.audioId !== voice?.id) {
        goneItem = musicTracks.find((m) => m.id === body.audioId);
        musicTracks = musicTracks.filter((m) => m.id !== body.audioId).map((m, i) => ({ ...m, order: i }));
      } else {
        goneItem = voice;
        voice = null;
      }
    } else if (action === "removeMusic") {
      const target = musicTracks.find((m) => m.id === body.trackId);
      if (!target) throw bad("That music track no longer exists.");
      goneItem = target;
      musicTracks = musicTracks.filter((m) => m.id !== body.trackId).map((m, i) => ({ ...m, order: i }));
    } else if (action === "reorderMusic") {
      const edits = body.tracks;
      if (!Array.isArray(edits) || edits.length !== musicTracks.length) {
        throw bad("The music list changed. Reload and try again.");
      }
      const next = [];
      for (const e of edits) {
        const found = musicTracks.find((m) => m.id === e.id);
        if (!found) throw bad("The music list changed. Reload and try again.");
        next.push({
          ...found,
          order: next.length,
          title: sanitizeTitle(e.title, found.title || found.fileName || `Track ${next.length + 1}`)
        });
      }
      musicTracks = next;
    } else if (action === "removeVideo") {
      const target = videos.find((v) => v.id === body.videoId);
      if (!target) throw bad("That video no longer exists.");
      goneItem = target;
      videos = videos.filter((v) => v.id !== body.videoId).map((v, i) => ({ ...v, order: i }));
    } else if (action === "removePhoto") {
      const target = photos.find((p) => p.id === body.photoId);
      if (!target) throw bad("That photo no longer exists.");
      goneItem = target;
      photos = sortedPhotos(photos.filter((p) => p.id !== body.photoId)).map((p, i) => ({ ...p, order: i }));
    } else {
      const edits = body.photos;
      if (!Array.isArray(edits) || edits.length !== photos.length) {
        throw bad("The photo list changed. Reload and try again.");
      }
      const byId = new Map(photos.map((p) => [p.id, p]));
      const seen = new Set();
      const ordered = [];
      for (const e of edits) {
        const p = byId.get(e?.id);
        if (!p || seen.has(p.id) || !Number.isFinite(e.at) || e.at < 0 || e.at > (voice?.duration ?? LIMITS.seconds)) {
          throw bad("Photo times must be inside the voice message.");
        }
        if (typeof e.caption !== "string" || e.caption.length > LIMITS.caption) throw bad("A caption is too long.");
        seen.add(p.id);
        const explicitOrder = typeof e.order === "number" && Number.isFinite(e.order) ? e.order : ordered.length;
        const meaningful = typeof e.meaningful === "boolean" ? e.meaningful : Boolean(p.meaningful);
        const displaySeconds =
          typeof e.displaySeconds === "number" && Number.isFinite(e.displaySeconds)
            ? Math.max(4, Math.min(30, Math.round(e.displaySeconds)))
            : (e.displaySeconds === null ? undefined : p.displaySeconds);
        ordered.push({
          ...p,
          at: e.at,
          caption: e.caption.trim(),
          order: explicitOrder,
          meaningful,
          ...(typeof displaySeconds === "number" ? { displaySeconds } : {})
        });
      }
      if (ordered.length !== photos.length) throw bad("The photo list changed. Reload and try again.");
      photos = ordered
        .sort((a, b) => a.order - b.order)
        .map((p, idx, arr) => ({ ...p, order: idx, isFinal: idx === arr.length - 1 }));
    }

    tx.update(ref, {
      media: buildNextMediaState(media, { welcomeAudio, ringtone, audio: voice, musicTracks, videos, photos })
    });
  });

  if (goneItem) await removeAsset(goneItem);
  return { ok: true };
});
