// Secure recipient personal memory recording upload and creator retrieval backed by Cloudinary.
import { HttpError, handler, db, limitByIp, findInvitation, requireCreatorAccess, logEvent } from "../lib/security.mjs";
import {
  sniff,
  stripMp3Tags,
  makeRecipientPublicId,
  uploadCleanBuffer,
  signedAssetUrl,
  isCloudinaryAsset
} from "../lib/media.mjs";
import { randomUUID } from "node:crypto";

export default handler(async (body, request, context) => {
  await limitByIp(context, "recipient-recording", 20);

  if (body.action === "upload") {
    const ref = await findInvitation(body.invitation);
    const invitationData = (await ref.get()).data();
    const experienceId = invitationData?.experienceId;
    if (!experienceId) throw new HttpError(404, "Experience not found.");

    const experienceDoc = await db().collection("experiences").doc(experienceId).get();
    const experience = experienceDoc.data();
    if (!experience || experience.status !== "published") throw new HttpError(403, "Experience not published.");

    const { audioData, duration, mimeType } = body;
    if (typeof audioData !== "string" || !audioData.length) throw new HttpError(400, "Audio data required.");
    if (typeof duration !== "number" || duration < 1 || duration > 180) throw new HttpError(400, "Invalid duration.");

    let buffer = Buffer.from(audioData, "base64");
    if (!buffer.length || buffer.length > 4 * 1024 * 1024) {
      throw new HttpError(400, "Audio recording is too large (max 4 MB).");
    }

    const detectedMime = sniff("audio", buffer) || (String(mimeType || "").startsWith("audio/") ? mimeType : "audio/webm");
    if (!detectedMime.startsWith("audio/")) throw new HttpError(400, "Invalid audio format.");
    if (detectedMime === "audio/mpeg") buffer = stripMp3Tags(buffer);

    const memoryId = randomUUID();
    const publicId = makeRecipientPublicId(experienceId, ref.id, memoryId);

    // Cloudinary stores audio under resource_type: "video".
    const asset = await uploadCleanBuffer({
      bytes: buffer,
      publicId,
      resourceType: "video",
      contentType: detectedMime
    });

    const recordingMeta = {
      storageProvider: "cloudinary",
      publicId: asset.public_id,
      resourceType: asset.resource_type || "video",
      deliveryType: "authenticated",
      format: asset.format || undefined,
      version: asset.version || undefined,
      mediaCategory: "audio",
      duration: Math.round((asset.duration || duration) * 10) / 10,
      createdAt: Date.now(),
      size: asset.bytes ?? buffer.length,
      contentType: detectedMime,
      mimeType: detectedMime,
      status: "uploaded"
    };
    const cleaned = Object.fromEntries(Object.entries(recordingMeta).filter(([, v]) => v !== undefined));

    await ref.update({
      recipientRecording: cleaned,
      journeyStage: "ready"
    });

    logEvent("recipient_recording_uploaded", { invitationId: ref.id, experienceId });
    return { ok: true, status: "uploaded", duration: cleaned.duration };
  }

  if (body.action === "get") {
    const access = await requireCreatorAccess(request);
    const { invitationId } = body;
    if (typeof invitationId !== "string" || !invitationId) throw new HttpError(400, "Invitation ID required.");

    const invRef = db().collection("invitations").doc(invitationId);
    const invSnap = await invRef.get();
    if (!invSnap.exists) throw new HttpError(404, "Recording not found.");

    const invData = invSnap.data();
    const expSnap = await db().collection("experiences").doc(invData.experienceId).get();
    const expData = expSnap.data();

    if (!expData || !access.owns(expData.ownerUid)) throw new HttpError(403, "Forbidden");

    const rec = invData.recipientRecording;
    if (!rec) return { hasRecording: false };
    if (!isCloudinaryAsset(rec)) {
      return {
        hasRecording: false,
        legacyUnavailable: true,
        duration: rec.duration,
        createdAt: rec.createdAt
      };
    }

    const url = signedAssetUrl(rec);
    return {
      hasRecording: true,
      duration: rec.duration,
      createdAt: rec.createdAt,
      size: rec.size,
      contentType: rec.contentType || rec.mimeType,
      status: rec.status,
      url
    };
  }

  throw new HttpError(400, "Unknown action.");
});
