import { handler, limitByIp, findInvitation } from "../lib/security.mjs";

export default handler(async (body, request, context) => {
  await limitByIp(context, "check", 30);
  const ref = await findInvitation(body.invitation);
  return { valid: true, stage: (await ref.get()).data()?.journeyStage || "connection" };
});
