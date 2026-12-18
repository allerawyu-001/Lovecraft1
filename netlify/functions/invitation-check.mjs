import { handler, limitByIp, resolveInvitation } from "../lib/security.mjs";

export default handler(async (body, request, context) => {
  await limitByIp(context, "check", 30);
  const { invitation, experience } = await resolveInvitation(body.invitation);
  const stage = invitation?.journeyStage || "connection";
  const welcomeVoice = experience?.welcomeVoice?.voiceId || experience?.voiceName || "Kore";
  return { valid: true, stage, welcomeVoice };
});
