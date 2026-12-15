// Creator tool until the dashboard exists. Usage: node scripts/creator.mjs create <experienceId> [days] | status <id> | revoke <id>
const { FIREBASE_WEB_API_KEY, CREATOR_EMAIL, CREATOR_PASSWORD, APP_ORIGIN } = process.env;
const [action, arg, days] = process.argv.slice(2);
if (!FIREBASE_WEB_API_KEY || !CREATOR_EMAIL || !CREATOR_PASSWORD || !APP_ORIGIN || !["create", "status", "revoke"].includes(action)) {
  console.error("Set FIREBASE_WEB_API_KEY, CREATOR_EMAIL, CREATOR_PASSWORD, APP_ORIGIN; action: create <experienceId> [days] | status <id> | revoke <id>");
  process.exit(1);
}
const post = async (url, body, headers = {}) => {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${data.error?.message || data.error}`);
  return data;
};
const { idToken } = await post(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FIREBASE_WEB_API_KEY}`,
  { email: CREATOR_EMAIL, password: CREATOR_PASSWORD, returnSecureToken: true });
const body = action === "create" ? { action, experienceId: arg, ...(days && { expiresInDays: Number(days) }) } : { action, invitationId: arg };
console.log(await post(new URL("/.netlify/functions/admin-invitations", APP_ORIGIN), body, { Authorization: `Bearer ${idToken}` }));
