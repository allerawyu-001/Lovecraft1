// Invitation and session-lock calls. The server makes every access decision.
const KEY = "lovecraft-session";
let lease = null;
export const known = { stage: "connection" }; // copy of the server's journey stage

export async function getMessage(action) {
  const response = await post("message", { invitation: getInvitation(), action });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.error || "Message unavailable"), { status: response.status });
  return payload;
}

export async function postJourney(action, extra = {}) {
  if (!lease && action !== "ready") throw new Error("No session");
  const { invitation, sessionId } = lease || last;
  const response = await post("journey", { action, invitation, sessionId, ...extra });
  if (!response.ok) throw new Error("Journey update failed");
  return response.json();
}
let last = null;

export const getInvitation = () => new URLSearchParams(location.hash.slice(1)).get("invite");

const post = (name, body, options = {}) => fetch(`/.netlify/functions/${name}`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
  ...options
});

export async function uploadRecipientRecording(audioData, duration, mimeType) {
  const response = await post("recipient-recording", {
    action: "upload",
    invitation: getInvitation(),
    audioData,
    duration,
    mimeType
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.error || "Recording upload failed"), { status: response.status });
  return payload;
}

export async function getWelcomeAudio(signal, part = "welcome") {
  const response = await post("welcome-audio", { invitation: getInvitation(), part }, { signal });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.error || "Welcome voice unavailable"), { status: response.status });
  if (!payload.audio) throw new Error("Welcome voice returned no audio.");
  return payload;
}

// "valid" | "invalid" | "unreachable"
export async function checkInvitation() {
  if (!getInvitation()) return "invalid";
  try {
    const response = await post("invitation-check", { invitation: getInvitation() });
    if (!response.ok) return response.status === 403 ? "invalid" : "unreachable";
    const data = await response.json().catch(() => ({}));
    known.stage = data.stage || "connection";
    if (data.welcomeVoice) known.welcomeVoice = data.welcomeVoice;
    return known.stage === "ready" ? "ready" : "valid";
  } catch { return "unreachable"; }
}

export async function getEphemeralToken(signal) {
  endLease();
  const sessionId = crypto.randomUUID();
  let previousSessionId;
  // Lets this tab take back its own lock after a reload or a lost release.
  try { previousSessionId = sessionStorage.getItem(KEY); sessionStorage.setItem(KEY, sessionId); } catch {}
  lease = { sessionId, invitation: getInvitation(), previousSessionId, timer: null };
  const response = await post("live-token", { invitation: lease.invitation, sessionId, previousSessionId }, { signal });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.error || "Token request failed"), { status: response.status });
  if (!payload.token) throw new Error("The token endpoint returned no token.");
  known.stage = payload.stage || known.stage;
  if (payload.model) known.model = payload.model;
  if (payload.voiceName) known.voiceName = payload.voiceName;
  return payload.token;
}

export function startHeartbeat(onEnded) {
  const mine = lease;
  if (!mine) return;
  mine.timer = setInterval(async () => {
    try {
      const response = await post("session", { action: "heartbeat", invitation: mine.invitation, sessionId: mine.sessionId });
      if (lease === mine && (response.status === 403 || response.status === 409)) onEnded(response.status);
    } catch {} // brief network loss: try again at the next beat
  }, 30000);
}

export function endLease() {
  if (!lease) return;
  const { sessionId, invitation, timer } = lease;
  last = lease;
  lease = null;
  clearInterval(timer);
  post("session", { action: "release", invitation, sessionId }, { keepalive: true }).catch(() => {});
}
