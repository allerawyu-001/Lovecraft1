// Invitation, session-lock, ringtone, welcome, media, and sequential 6-stage progress calls.
// The server makes every access and stage-order decision.
const KEY = "lovecraft-session";
let lease = null;
let last = null;

export const known = {
  stage: "connection",
  conversationStage: "MESSENGER_INTRODUCTION",
  memoryProgress: {
    memory_1: { introduced: false, discussed: false, responseSubmitted: false, declined: false },
    memory_2: { introduced: false, discussed: false, responseSubmitted: false, declined: false },
    memory_3: { introduced: false, discussed: false, responseSubmitted: false, declined: false },
    open_memories: { introduced: false, discussed: false, responseSubmitted: false, declined: false }
  },
  experienceStage: "welcome",
  completedStages: [],
  mediaFlags: {},
  hasFinalMessage: false,
  listened: false
};

export const getInvitation = () => new URLSearchParams(location.hash.slice(1)).get("invite");

const post = (name, body, options = {}) => fetch(`/.netlify/functions/${name}`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
  ...options
});

export async function getMessage(action, extra = {}) {
  const response = await post("message", { invitation: getInvitation(), action, ...extra });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.error || "Message unavailable"), { status: response.status });
  if (payload.experienceStage) known.experienceStage = payload.experienceStage;
  if (Array.isArray(payload.completedStages)) known.completedStages = payload.completedStages;
  if (payload.mediaFlags) known.mediaFlags = payload.mediaFlags;
  if (payload.listened) known.listened = true;
  return payload;
}

export async function getRingtone() {
  try {
    const response = await post("message", { invitation: getInvitation(), action: "ringtone" });
    if (!response.ok) return { hasRingtone: false };
    return await response.json().catch(() => ({ hasRingtone: false }));
  } catch {
    return { hasRingtone: false };
  }
}

export async function completeStage(stage) {
  const response = await post("message", { invitation: getInvitation(), action: "completeStage", stage });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(payload.error || "Could not update progress."), { status: response.status });
  }
  if (payload.experienceStage) known.experienceStage = payload.experienceStage;
  if (Array.isArray(payload.completedStages)) known.completedStages = payload.completedStages;
  return payload;
}

export async function postJourney(action, extra = {}) {
  if (!lease && action !== "ready") throw new Error("No session");
  const { invitation, sessionId } = lease || last;
  const response = await post("journey", { action, invitation, sessionId, ...extra });
  if (!response.ok) throw new Error("Journey update failed");
  return response.json();
}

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

export async function submitMemoryResponse({ memoryId, text = "", audioData = "", duration = 0, mimeType = "" }) {
  const response = await post("memory-responses", {
    action: "submit",
    invitation: getInvitation(),
    memoryId,
    text,
    ...(audioData ? { audioData, duration, mimeType } : {})
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.error || "Could not submit your response."), { status: response.status });
  if (known.memoryProgress?.[memoryId]) {
    known.memoryProgress[memoryId] = { ...known.memoryProgress[memoryId], introduced: true, discussed: true, responseSubmitted: true, declined: false };
  }
  return payload;
}

export async function declineMemoryResponse(memoryId) {
  const response = await post("memory-responses", {
    action: "decline",
    invitation: getInvitation(),
    memoryId
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) return { ok: false };
  if (known.memoryProgress?.[memoryId] && !known.memoryProgress[memoryId].responseSubmitted) {
    known.memoryProgress[memoryId].declined = true;
  }
  return payload;
}

export async function getWelcomeAudio(signal, part = "welcome") {
  const response = await post("welcome-audio", { invitation: getInvitation(), part }, { signal });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.error || "Welcome voice unavailable"), { status: response.status });
  if (!payload.audio && !payload.url) throw new Error("Welcome voice returned no audio.");
  return payload;
}

// "valid" | "invalid" | "unreachable" | "ready"
export async function checkInvitation() {
  if (!getInvitation()) return "invalid";
  try {
    const response = await post("invitation-check", { invitation: getInvitation() });
    if (!response.ok) return response.status === 403 ? "invalid" : "unreachable";
    const data = await response.json().catch(() => ({}));
    known.stage = data.stage || "connection";
    if (data.conversationStage) known.conversationStage = data.conversationStage;
    if (data.memoryProgress) known.memoryProgress = data.memoryProgress;
    known.experienceStage = data.experienceStage || (known.stage === "ready" ? "voice_message" : "welcome");
    known.completedStages = Array.isArray(data.completedStages) ? data.completedStages : [];
    known.mediaFlags = data.mediaFlags || {};
    known.hasFinalMessage = Boolean(data.hasFinalMessage);
    known.listened = Boolean(data.listened);
    if (data.welcomeVoice) known.welcomeVoice = data.welcomeVoice;
    return known.stage === "ready" ? "ready" : "valid";
  } catch { return "unreachable"; }
}

export async function getEphemeralToken(signal) {
  endLease();
  const sessionId = crypto.randomUUID();
  let previousSessionId;
  try { previousSessionId = sessionStorage.getItem(KEY); sessionStorage.setItem(KEY, sessionId); } catch {}
  lease = { sessionId, invitation: getInvitation(), previousSessionId, timer: null };
  const response = await post("live-token", { invitation: lease.invitation, sessionId, previousSessionId }, { signal });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.error || "Token request failed"), { status: response.status });
  if (!payload.token) throw new Error("The token endpoint returned no token.");
  known.stage = payload.stage || known.stage;
  if (payload.conversationStage) known.conversationStage = payload.conversationStage;
  if (payload.memoryProgress) known.memoryProgress = payload.memoryProgress;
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
    } catch {}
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
