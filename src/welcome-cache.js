// Lightweight IndexedDB cache for generated Gemini welcome audio.
// Keyed by invitation hash + part so repeated opens/reloads start instantly
// and invalidate automatically if the creator changes welcomeVoice.
const DB_NAME = "lovecraft-welcome-cache";
const STORE = "audio";
const VERSION = 1;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function openDb() {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

const keyFor = (invite, part = "welcome") => {
  const safeInvite = String(invite || "").slice(0, 12);
  return safeInvite ? `${safeInvite}:${part}` : "";
};

export async function readCachedWelcome(invite, part = "welcome", expectedVoiceId = "") {
  const key = keyFor(invite, part);
  if (!key) return null;
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => {
        const entry = req.result;
        if (!entry || !entry.payload?.audio) return resolve(null);
        if (Date.now() - (entry.savedAt || 0) > MAX_AGE_MS) return resolve(null);
        if (expectedVoiceId && entry.payload.voiceId && entry.payload.voiceId !== expectedVoiceId) {
          return resolve(null);
        }
        resolve(entry.payload);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function writeCachedWelcome(invite, part = "welcome", payload) {
  const key = keyFor(invite, part);
  if (!key || !payload?.audio) return;
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put({ savedAt: Date.now(), payload }, key);
  } catch {}
}

export async function deleteCachedWelcome(invite, part = "welcome") {
  const key = keyFor(invite, part);
  if (!key) return;
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(key);
  } catch {}
}
