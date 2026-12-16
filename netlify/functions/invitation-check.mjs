import { handler, db, limitByIp, findInvitation } from "../lib/security.mjs";

export default handler(async (body, request, context) => {
  await limitByIp(context, "check", 30);
  const ref = await findInvitation(body.invitation);
  const data = (await ref.get()).data();
  const stage = data?.journeyStage || "connection";
  let welcomeVoice = "Kore";
  if (data?.experienceId) {
    const exp = (await db().collection("experiences").doc(data.experienceId).get()).data();
    welcomeVoice = exp?.welcomeVoice?.voiceId || exp?.voiceName || "Kore";
  }
  return { valid: true, stage, welcomeVoice };
});
