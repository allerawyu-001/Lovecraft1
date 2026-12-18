// Secure recipient personal memory recording upload and creator retrieval.
import { HttpError, handler, db, limitByIp, findInvitation, requireCreatorAccess, logEvent } from "../lib/security.mjs";
import { sniff, signedRead, saveClean } from "../lib/media.mjs";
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

    const creatorUid = experience.ownerUid;
    const { audioData, duration, mimeType } = body;
    if (typeof audioData !== "string" || !audioData.length) throw new HttpError(400, "Audio data required.");
    if (typeof duration !== "number" || duration < 1 || duration > 180) throw new HttpError(400, "Invalid duration.");

    const buffer = Buffer.from(audioData, "base64");
    if (buffer.length > 15 * 1024 * 1024) throw new HttpError(400, "Audio file is too large (max 15MB).");

    const detectedMime = sniff("audio", buffer) || mimeType || "audio/webm";
    if (!detectedMime.startsWith("audio/")) throw new HttpError(400, "Invalid audio format.");

    const memoryId = randomUUID();
    const objectKey = `creators/${creatorUid}/${experienceId}/recipients/${ref.id}/memory-${memoryId}.webm`;

    await saveClean(objectKey, buffer, detectedMime);

    const recordingMeta = {
      objectKey,
      duration: Math.round(duration * 10) / 10,
      createdAt: Date.now(),
      size: buffer.length,
      contentType: detectedMime,
      status: "uploaded"
    };

    await ref.update({
      recipientRecording: recordingMeta,
      journeyStage: "ready"
    });

    logEvent("recipient_recording_uploaded", { invitationId: ref.id, experienceId });
    return { ok: true, status: "uploaded", duration: recordingMeta.duration };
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
    if (!rec || !rec.objectKey) {
      return { hasRecording: false };
    }

    const url = await signedRead(rec.objectKey, rec.contentType || "audio/webm");
    return {
      hasRecording: true,
      duration: rec.duration,
      createdAt: rec.createdAt,
      size: rec.size,
      contentType: rec.contentType,
      status: rec.status,
      url
    };
  }

  throw new HttpError(400, "Unknown action.");
});
