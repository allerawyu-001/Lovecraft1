// Per-memory recipient response collection (written text and/or optional voice recording).
// Strictly invitation-scoped: one recipient can never read or modify another's responses.
// Responses are persisted ONLY on explicit submission — never auto-saved as completed.
import { randomUUID } from "node:crypto";
import { HttpError, handler, db, limitByIp, resolveInvitation, requireCreatorAccess, logEvent } from "../lib/security.mjs";
import { MEMORY_IDS, MEMORY_LABELS, mergeMemoryProgress } from "../lib/journey.mjs";
import {
  sniff,
  stripMp3Tags,
  makeRecipientPublicId,
  uploadCleanBuffer,
  signedAssetUrl,
  isCloudinaryAsset
} from "../lib/media.mjs";

const MAX_TEXT = 3000;
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;

export default handler(async (body, request, context) => {
  await limitByIp(context, "memory-responses", 40);
  const action = String(body.action || "");

  if (action === "submit") {
    const { ref, invitation, experience } = await resolveInvitation(body.invitation);
    const memoryId = String(body.memoryId || "");
    if (!MEMORY_IDS.includes(memoryId)) throw new HttpError(400, "Unknown memory.");

    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (text.length > MAX_TEXT) throw new HttpError(400, `Written response is too long (max ${MAX_TEXT} characters).`);

    const hasAudio = typeof body.audioData === "string" && body.audioData.length > 0;
    if (!text && !hasAudio) {
      throw new HttpError(400, "Please write a response or record a voice note before submitting.");
    }

    let audioMeta = null;
    if (hasAudio) {
      const duration = Number(body.duration);
      if (!Number.isFinite(duration) || duration < 1 || duration > 180) {
        throw new HttpError(400, "Voice recording must be between 1 and 180 seconds.");
      }
      let buffer = Buffer.from(body.audioData, "base64");
      if (!buffer.length || buffer.length > MAX_AUDIO_BYTES) {
        throw new HttpError(400, "Voice recording is too large (max 4 MB).");
      }
      const detectedMime = sniff("audio", buffer) || (String(body.mimeType || "").startsWith("audio/") ? body.mimeType : "audio/webm");
      if (!detectedMime.startsWith("audio/")) throw new HttpError(400, "Invalid audio format.");
      if (detectedMime === "audio/mpeg") buffer = stripMp3Tags(buffer);

      const responseId = randomUUID();
      const publicId = makeRecipientPublicId(invitation.experienceId, ref.id, `${memoryId}-${responseId}`);
      const asset = await uploadCleanBuffer({
        bytes: buffer,
        publicId,
        resourceType: "video",
        contentType: detectedMime
      });
      audioMeta = Object.fromEntries(Object.entries({
        storageProvider: "cloudinary",
        publicId: asset.public_id,
        resourceType: asset.resource_type || "video",
        deliveryType: "authenticated",
        format: asset.format || undefined,
        version: asset.version || undefined,
        mediaCategory: "audio",
        duration: Math.round((asset.duration || duration) * 10) / 10,
        size: asset.bytes ?? buffer.length,
        contentType: detectedMime,
        mimeType: detectedMime
      }).filter(([, v]) => v !== undefined));
    }

    const now = Date.now();
    const docRef = ref.collection("memoryResponses").doc();
    const record = {
      id: docRef.id,
      invitationId: ref.id,
      experienceId: invitation.experienceId,
      memoryId,
      memoryLabel: MEMORY_LABELS[memoryId] || memoryId,
      text,
      hasText: Boolean(text),
      hasAudio: Boolean(audioMeta),
      ...(audioMeta ? { audio: audioMeta } : {}),
      createdAt: now,
      status: "submitted"
    };

    await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.data() || {};
      const memoryProgress = mergeMemoryProgress(data.memoryProgress);
      memoryProgress[memoryId].introduced = true;
      memoryProgress[memoryId].discussed = true;
      memoryProgress[memoryId].responseSubmitted = true;
      memoryProgress[memoryId].declined = false;

      tx.set(docRef, record);
      const patch = {
        memoryProgress,
        memoryResponseCount: (data.memoryResponseCount || 0) + 1
      };
      if (memoryId === "open_memories" && audioMeta && !data.recipientRecording) {
        patch.recipientRecording = { ...audioMeta, createdAt: now, status: "uploaded" };
      }
      tx.update(ref, patch);
    });

    logEvent("memory_response_submitted", { invitationId: ref.id, memoryId, hasText: Boolean(text), hasAudio: Boolean(audioMeta) });
    return {
      ok: true,
      id: record.id,
      memoryId,
      memoryLabel: record.memoryLabel,
      hasText: record.hasText,
      hasAudio: record.hasAudio,
      createdAt: now
    };
  }

  if (action === "decline") {
    const { ref } = await resolveInvitation(body.invitation);
    const memoryId = String(body.memoryId || "");
    if (!MEMORY_IDS.includes(memoryId)) throw new HttpError(400, "Unknown memory.");

    await db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.data() || {};
      const memoryProgress = mergeMemoryProgress(data.memoryProgress);
      memoryProgress[memoryId].introduced = true;
      memoryProgress[memoryId].discussed = true;
      if (!memoryProgress[memoryId].responseSubmitted) {
        memoryProgress[memoryId].declined = true;
      }
      tx.update(ref, { memoryProgress });
    });
    logEvent("memory_response_declined", { invitationId: ref.id, memoryId });
    return { ok: true, memoryId, declined: true };
  }

  if (action === "list") {
    const access = await requireCreatorAccess(request);
    const invitationId = String(body.invitationId || "");
    if (!/^[A-Za-z0-9_-]{1,60}$/.test(invitationId)) throw new HttpError(400, "Invalid invitation ID.");

    const invRef = db().collection("invitations").doc(invitationId);
    const invSnap = await invRef.get();
    if (!invSnap.exists) throw new HttpError(404, "Invitation not found.");
    const invData = invSnap.data();

    const expSnap = await db().collection("experiences").doc(invData.experienceId).get();
    const expData = expSnap.data();
    if (!expData || !access.owns(expData.ownerUid)) throw new HttpError(403, "Forbidden");

    const snaps = await invRef.collection("memoryResponses").orderBy("createdAt", "asc").limit(50).get();
    const responses = snaps.docs.map((d) => {
      const r = d.data();
      let audio = null;
      if (r.audio && isCloudinaryAsset(r.audio)) {
        audio = {
          duration: r.audio.duration ?? null,
          mimeType: r.audio.mimeType || r.audio.contentType || "audio/webm",
          url: signedAssetUrl(r.audio, 900)
        };
      }
      return {
        id: r.id || d.id,
        memoryId: r.memoryId,
        memoryLabel: r.memoryLabel || MEMORY_LABELS[r.memoryId] || r.memoryId,
        text: r.text || "",
        hasText: Boolean(r.text),
        hasAudio: Boolean(audio),
        audio,
        createdAt: r.createdAt
      };
    });

    return {
      invitationId,
      memoryProgress: mergeMemoryProgress(invData.memoryProgress),
      responses
    };
  }

  throw new HttpError(400, "Unknown action.");
});
