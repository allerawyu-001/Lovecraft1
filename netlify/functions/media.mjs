// Creator-only media management backed by Cloudinary authenticated storage.
// Every action checks creator sign-in, ownership, strict public_id confinement, and resource_type validation.
import { randomUUID } from "node:crypto";
import { HttpError, handler, db, limitByIp, requireCreatorAccess, logEvent } from "../lib/security.mjs";
import {
  LIMITS,
  TYPES,
  resourceTypeForKind,
  mediaCategoryForKind,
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
  normalizeAudioFiles,
  normalizeVideos,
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

const summarize = (media = {}) => {
  const audioFiles = normalizeAudioFiles(media);
  const videos = normalizeVideos(media);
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
    videoCount: videos.length,
    photos: (media.photos || []).length
  };
};

const maxBytesForKind = (kind) => {
  if (kind === "photo") return LIMITS.photoBytes;
  if (kind === "video") return LIMITS.videoBytes;
  return LIMITS.audioBytes;
};

const sizeErrorForKind = (kind) => {
  if (kind === "photo") return "Photos can be at most 2 MB.";
  if (kind === "video") return "Videos can be at most 50 MB.";
  return "Audio files can be at most 20 MB.";
};

async function persistMediaRecord({
  ref,
  id,
  kind,
  asset,
  fileName,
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
      const audioFiles = normalizeAudioFiles(media);
      const videos = normalizeVideos(media);

      if (uploadId) {
        const list = kind === "audio" ? audioFiles : kind === "video" ? videos : photos;
        const existing = list.find((item) => item.clientUploadId === uploadId || keyOf(item) === publicId);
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

      if (kind === "audio") {
        const idx = replaceId ? audioFiles.findIndex((a) => a.id === replaceId) : -1;
        if (replaceId && idx < 0) throw bad("That audio file no longer exists.");
        const finalDuration = serverDuration ?? clientDuration;
        const record = {
          id: idx >= 0 ? audioFiles[idx].id : randomUUID(),
          ...(uploadId && { clientUploadId: uploadId }),
          ...commonCloudinary,
          fileName: sanitizeFileName(fileName, `audio-${audioFiles.length + 1}`),
          duration: finalDuration ?? 60,
          durationKnown: finalDuration !== null,
          peaks: validPeaks(peaks) ? peaks : defaultPeaks(),
          order: idx >= 0 ? audioFiles[idx].order : audioFiles.length
        };
        if (idx >= 0) {
          oldItem = audioFiles[idx];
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
            videos,
            photos: adjustedPhotos
          })
        });
      } else if (kind === "video") {
        const idx = replaceId ? videos.findIndex((v) => v.id === replaceId) : -1;
        if (replaceId && idx < 0) throw bad("That video no longer exists.");
        const finalDuration = serverDuration ?? clientDuration;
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
        const primary = audioFiles[0] || null;
        savedItem = record;
        tx.update(ref, {
          media: cleanForFirestore({
            audio: primary,
            audioFiles,
            videos: orderedVideos,
            photos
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
              at: Math.min(photos.length * 10, primary?.duration ?? LIMITS.seconds),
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
        tx.update(ref, {
          media: cleanForFirestore({
            audio: primary,
            audioFiles,
            videos,
            photos
          })
        });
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

function serializeListItem(item, id, kind, idx) {
  const isCloud = isCloudinaryAsset(item);
  const url = isCloud ? signedAssetUrl(item) : null;
  const mediaCategory = mediaCategoryForKind(kind);
  return {
    id: item.id,
    invitationId: item.invitationId || id,
    order: typeof item.order === "number" ? item.order : idx,
    fileName: item.fileName || `${mediaCategory} ${idx + 1}`,
    fileType: mediaCategory,
    mediaCategory,
    storageProvider: isCloud ? "cloudinary" : "legacy",
    resourceType: item.resourceType || resourceTypeForKind(kind),
    deliveryType: item.deliveryType || "authenticated",
    format: item.format || null,
    duration: item.duration ?? null,
    durationKnown: item.durationKnown !== false,
    ...(kind === "photo" && { at: item.at ?? 0, caption: item.caption || "" }),
    mimeType: item.mimeType || null,
    contentType: item.contentType || item.mimeType || null,
    size: item.size || null,
    uploadedAt: item.uploadedAt || null,
    status: isCloud ? (item.status || "uploaded") : "legacy_unmigrated",
    url,
    legacyMissing: !isCloud
  };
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
    const orderedAudio = normalizeAudioFiles(media);
    const orderedVideos = normalizeVideos(media);
    const hasCloudMedia = [...orderedAudio, ...orderedVideos, ...orderedPhotos].some((i) => isCloudinaryAsset(i));
    return {
      limits: LIMITS,
      ...summarize(media),
      player: hasCloudMedia ? await playable(media) : null,
      audioList: orderedAudio.map((a, idx) => serializeListItem(a, id, "audio", idx)),
      videoList: orderedVideos.map((v, idx) => serializeListItem(v, id, "video", idx)),
      photoList: orderedPhotos.map((p, idx) => serializeListItem(p, id, "photo", idx))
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
    const media = experience.media || {};
    if (kind === "photo" && !body.replaceId && (media.photos?.length || 0) >= LIMITS.photos) {
      throw bad(`You can add up to ${LIMITS.photos} photos.`);
    }
    if (kind === "audio" && !body.replaceId && normalizeAudioFiles(media).length >= LIMITS.audioFiles) {
      throw bad(`You can add up to ${LIMITS.audioFiles} audio files.`);
    }
    if (kind === "video" && !body.replaceId && normalizeVideos(media).length >= LIMITS.videos) {
      throw bad(`You can add up to ${LIMITS.videos} videos.`);
    }

    const resourceType = resourceTypeForKind(kind);
    const publicId = makePublicId(id, kind, body.fileName, body.clientUploadId);
    const signed = signedUploadParams({ publicId, resourceType });
    logEvent("cloudinary_upload_signed", { experienceId: id, kind, resourceType });
    return {
      ...signed,
      contentType: normalizedType
    };
  }

  // Server-side streaming upload fallback (<= 4 MB binary).
  if (action === "uploadDirect") {
    if (!TYPES[kind]) throw bad("Unknown media kind.");
    const { dataBase64, fileName, replaceId, duration, peaks } = body;
    if (typeof dataBase64 !== "string" || !dataBase64.length) throw bad("Missing file payload.");
    const normalizedType = normalizeContentType(kind, body.contentType, fileName);
    if (!normalizedType) throw bad("That file type is not supported.");
    const media = experience.media || {};
    if (kind === "photo" && !replaceId && (media.photos?.length || 0) >= LIMITS.photos) {
      throw bad(`You can add up to ${LIMITS.photos} photos.`);
    }
    if (kind === "audio" && !replaceId && normalizeAudioFiles(media).length >= LIMITS.audioFiles) {
      throw bad(`You can add up to ${LIMITS.audioFiles} audio files.`);
    }
    if (kind === "video" && !replaceId && normalizeVideos(media).length >= LIMITS.videos) {
      throw bad(`You can add up to ${LIMITS.videos} videos.`);
    }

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
    if (kind === "audio" && typeof duration === "number" && Number.isFinite(duration) && duration > LIMITS.seconds + 1) {
      throw bad(`Audio files can be at most ${Math.round(LIMITS.seconds / 60)} minutes.`);
    }
    if (kind === "video" && typeof duration === "number" && Number.isFinite(duration) && duration > LIMITS.videoSeconds + 1) {
      throw bad(`Videos can be at most ${Math.round(LIMITS.videoSeconds / 60)} minutes.`);
    }

    const resourceType = resourceTypeForKind(kind);
    const publicId = makePublicId(id, kind, fileName, body.clientUploadId);
    logEvent("media_upload_direct_start", { experienceId: id, kind, resourceType, size: bytes.length });

    let asset;
    try {
      asset = await uploadCleanBuffer({ bytes, publicId, resourceType, contentType: type });
    } catch (error) {
      // If overwrite was blocked on retry, recover existing asset cleanly.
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
        ref, id, kind, asset, fileName, mimeType: resolvedMime, duration, peaks, replaceId,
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
    if (kind === "audio") {
      const tracks = normalizeAudioFiles(media);
      target = typeof body.audioId === "string" ? tracks.find((a) => a.id === body.audioId) : tracks[0];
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
      keyOf(media.audio) === publicId ||
      normalizeAudioFiles(media).some((a) => keyOf(a) === publicId) ||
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
    const { replaceId, fileName, duration, peaks } = body;
    if (!TYPES[kind] || !isValidExperiencePublicId(publicId, id, kind)) throw bad("Unknown upload.");
    const media = experience.media || {};
    const existingList = kind === "audio"
      ? normalizeAudioFiles(media)
      : kind === "video"
        ? normalizeVideos(media)
        : (media.photos || []);
    const already = existingList.find((item) => keyOf(item) === publicId);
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
    const maxSeconds = kind === "video" ? LIMITS.videoSeconds : LIMITS.seconds;
    const effectiveDuration = typeof asset.duration === "number" && asset.duration > 0 ? asset.duration : duration;
    if ((kind === "audio" || kind === "video") && typeof effectiveDuration === "number" && Number.isFinite(effectiveDuration) && effectiveDuration > maxSeconds + 1) {
      await removeAsset({ publicId, resourceType, storageProvider: "cloudinary" });
      throw bad(`${kind === "video" ? "Videos" : "Audio files"} can be at most ${Math.round(maxSeconds / 60)} minutes.`);
    }

    const fallbackMime = normalizeContentType(kind, body.contentType, fileName);
    const resolvedMime = mimeFromFormat(kind, asset.format, fallbackMime);
    const now = Date.now();
    let oldItem = null, savedItem = null, deduplicated = false;
    try {
      const res = await persistMediaRecord({
        ref, id, kind, asset, fileName, mimeType: resolvedMime, duration, peaks, replaceId,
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

  if (!["timeline", "removePhoto", "removeAudio", "removeVideo"].includes(action)) throw bad("Unknown action.");

  let goneItem = null;
  await db().runTransaction(async (tx) => {
    const media = (await tx.get(ref)).data()?.media || {};
    let photos = sortedPhotos(media.photos || []);
    let audioFiles = normalizeAudioFiles(media);
    let videos = normalizeVideos(media);
    let audio = audioFiles[0] || null;

    if (action === "removeAudio") {
      if (typeof body.audioId === "string" && body.audioId) {
        const target = audioFiles.find((a) => a.id === body.audioId);
        if (!target) throw bad("That audio file no longer exists.");
        if (experience.status === "published" && audioFiles.length <= 1) {
          throw new HttpError(409, "Disable the experience before deleting its last audio file.");
        }
        goneItem = target;
        audioFiles = audioFiles.filter((a) => a.id !== body.audioId).map((a, idx) => ({ ...a, order: idx }));
        audio = audioFiles[0] || null;
      } else {
        if (experience.status === "published" && audioFiles.length <= 1) {
          throw new HttpError(409, "Disable the experience before deleting its recording.");
        }
        goneItem = audioFiles[0] || null;
        audioFiles = audioFiles.slice(1).map((a, idx) => ({ ...a, order: idx }));
        audio = audioFiles[0] || null;
      }
      if (audio) {
        photos = photos.map((p, idx) => ({ ...p, order: idx, at: Math.min(p.at ?? 0, audio.duration) }));
      }
    } else if (action === "removeVideo") {
      const target = videos.find((v) => v.id === body.videoId);
      if (!target) throw bad("That video no longer exists.");
      goneItem = target;
      videos = videos.filter((v) => v.id !== body.videoId).map((v, idx) => ({ ...v, order: idx }));
    } else if (action === "removePhoto") {
      const target = photos.find((p) => p.id === body.photoId);
      if (!target) throw bad("That photo no longer exists.");
      goneItem = target;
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
    tx.update(ref, { media: cleanForFirestore({ audio, audioFiles, videos, photos }) });
  });
  if (goneItem) await removeAsset(goneItem);
  return { ok: true };
});
