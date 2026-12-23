// Creator dashboard. Firebase Auth verifies identity in the browser; the server authorises every request.
import "./creator.css";
import { createStudio } from "./studio.js";
import { askConfirm } from "./confirm.js";
import {
  firebaseAuth,
  signInCreator,
  sendCreatorPasswordReset,
  verifyCreatorResetCode,
  confirmCreatorPasswordReset,
  signOutCreator,
  onAuthStateChanged
} from "./firebase.js";
import { createVoiceStudio } from "./voice-studio.js";

const $ = (id) => document.getElementById(id);
const editor = $("editor");
const DRAFT = "lc-draft";
const LISTS = ["topicsToAvoid", "personalFacts"];
const PROFILE_LISTS = ["otherNames", "creatorAffectionNames", "favoriteFoods", "favoriteColors", "hobbies", "interests", "preferences"];
const PROFILE_STRINGS = ["realName", "householdName", "age", "personalityNotes"];
const DEFAULT_PROFILE = {
  realName: "Hauwa'uz",
  householdName: "Aunty ummidzc",
  otherNames: ["jidda", "jiddo", "kulu", "kululuwa Oum Abdulhaq"],
  creatorAffectionNames: ["habibty", "Babyn haidar", "Nurul hayat"],
  favoriteFoods: ["Tuwo"],
  favoriteColors: ["Onion colour"],
  age: "18, approaching 19",
  hobbies: [],
  interests: [],
  preferences: [],
  personalityNotes: ""
};
const AUTH_FORMS = ["signin", "register", "forgot", "resetConfirm"];
let currentUser = null, signingIn = false, activeResetCode = "";
let experiences = [], current = null, dirty = false, edits = 0, busy = false;

const say = (text = "") => {
  $("msg").textContent = text;
  if (text) $("msg").scrollIntoView?.({ behavior: "smooth", block: "nearest" });
};

function showAuthView(name, message = "") {
  for (const id of AUTH_FORMS) $(id).hidden = id !== name;
  $("authViews").hidden = false;
  $("app").hidden = true;
  document.body.dataset.view = "signin";
  say(message);
}

function friendlyAuthError(error) {
  const code = error?.code || "";
  if (code === "auth/invalid-credential" || code === "auth/wrong-password") {
    return "Email or password is incorrect.";
  }
  if (code === "auth/user-not-found") {
    return "No account was found with that email address.";
  }
  if (code === "auth/invalid-email") {
    return "Enter a valid email address.";
  }
  if (code === "auth/weak-password") {
    return "Choose a stronger password (at least 8 characters).";
  }
  if (code === "auth/expired-action-code") {
    return "This password reset link has expired. Request a new reset link.";
  }
  if (code === "auth/invalid-action-code") {
    return "This password reset link is invalid or has already been used. Request a new reset link.";
  }
  if (code === "auth/too-many-requests") {
    return "Too many attempts. Wait a few minutes and try again.";
  }
  if (code === "auth/user-disabled") {
    return "This Firebase account is disabled.";
  }
  if (code === "auth/network-request-failed") {
    return "Can’t reach Firebase Authentication. Check your internet connection and try again.";
  }
  return error?.message || "Authentication failed.";
}

async function request(url, body, headers = {}) {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body)
    });
  } catch {
    throw new Error("Can’t reach the server. Check your internet connection and try again.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const ours = url.startsWith("/.netlify/functions/");
    const message = data.error?.message || (typeof data.error === "string" && data.error) ||
      (ours && response.status === 404
        ? "The LOVECRAFT server functions were not found (404). Deploy from Git or with the Netlify CLI."
        : `The server returned an error (${response.status}).`);
    const err = Object.assign(new Error(message), {
      status: response.status,
      ...(data.stage && { stage: data.stage }),
      ...(data.code && { code: data.code })
    });
    throw err;
  }
  return data;
}

const fn = (name, body, headers) => request(`/.netlify/functions/${name}`, body, headers);

async function api(name, body) {
  const user = currentUser || firebaseAuth.currentUser;
  if (!user) throw Object.assign(new Error("Please sign in again."), { status: 401 });
  let token = await user.getIdToken();
  try {
    return await fn(name, body, { Authorization: `Bearer ${token}` });
  } catch (error) {
    if (error.status === 401) {
      try {
        token = await user.getIdToken(true);
        return await fn(name, body, { Authorization: `Bearer ${token}` });
      } catch (retryError) {
        if (retryError.status !== 401 && retryError.status !== 403) throw retryError;
        await signOutCreator().catch(() => {});
        signedOut("Please sign in again.");
        throw Object.assign(new Error("Please sign in again."), { status: 401 });
      }
    }
    if (error.status === 403) {
      const msg = error.message || "This account is not allowed to use the dashboard.";
      signedOut(msg);
      throw Object.assign(new Error(msg), { status: 403 });
    }
    throw error;
  }
}

// Unsaved text stays in this tab's sessionStorage until saved, so a reload does not lose it.
function signedOut(message = "") {
  studio.clear();
  currentUser = null; experiences = []; current = null; dirty = false;
  editor.reset();
  for (const id of ["inviteList", "summary", "others"]) $(id).textContent = "";
  $("link").value = ""; $("linkBox").hidden = true;
  showAuthView(activeResetCode ? "resetConfirm" : "signin", message);
}

const studio = createStudio($("studio"), (name, body) => api(name, body), (id, media) => {
  experiences = experiences.map((e) => (e.id === id ? { ...e, ...media } : e));
  if (current?.id === id) { current = { ...current, ...media }; render(); }
});

let voiceStudioInstance = null;
let pendingVoices = {
  welcomeVoice: { provider: "google", voiceId: "Kore", voiceName: "Kore" },
  liveConversationVoice: { provider: "google", voiceId: "Kore", voiceName: "Kore" }
};

function activeVoices() {
  const fallbackId = current?.voiceName || "Kore";
  const fallbackName = current?.voiceLabel || fallbackId;
  const welcomeVoice = current?.welcomeVoice?.voiceId
    ? { provider: "google", voiceId: current.welcomeVoice.voiceId, voiceName: current.welcomeVoice.voiceName || current.welcomeVoice.voiceId }
    : pendingVoices.welcomeVoice;
  const liveConversationVoice = current?.liveConversationVoice?.voiceId
    ? { provider: "google", voiceId: current.liveConversationVoice.voiceId, voiceName: current.liveConversationVoice.voiceName || current.liveConversationVoice.voiceId }
    : (current?.voiceName ? { provider: "google", voiceId: fallbackId, voiceName: fallbackName } : pendingVoices.liveConversationVoice);
  return { welcomeVoice, liveConversationVoice };
}

function initVoiceStudio() {
  voiceStudioInstance?.destroy();
  const initialConfig = activeVoices();
  voiceStudioInstance = createVoiceStudio(
    $("voiceStudio"),
    (name, body) => api(name, body),
    initialConfig,
    async (section, nextVoiceObj) => {
      if (section === "welcome") {
        pendingVoices.welcomeVoice = nextVoiceObj;
        if (current) current.welcomeVoice = nextVoiceObj;
      } else {
        pendingVoices.liveConversationVoice = nextVoiceObj;
        if (current) {
          current.liveConversationVoice = nextVoiceObj;
          current.voiceName = nextVoiceObj.voiceId;
          current.voiceLabel = nextVoiceObj.voiceName;
        }
      }

      if (current?.id) {
        const currentBoth = activeVoices();
        const payload = dirty
          ? {
              recipientName: current.recipientName || "",
              affectionateName: current.affectionateName || "Aunty Ummi",
              occasion: current.occasion || "New Year 2027",
              introNote: current.introNote || "",
              playfulness: current.playfulness || "moderate",
              codeSwitching: current.codeSwitching || "follow_her",
              mystery: current.mystery || "subtle",
              guidance: current.guidance || "",
              topicsToAvoid: Array.isArray(current.topicsToAvoid) ? current.topicsToAvoid : [],
              personalFacts: Array.isArray(current.personalFacts) ? current.personalFacts : [],
              personalization: current.personalization || DEFAULT_PROFILE,
              finalMessage: current.finalMessage || "",
              welcomeVoice: section === "welcome" ? nextVoiceObj : currentBoth.welcomeVoice,
              liveConversationVoice: section === "live" ? nextVoiceObj : currentBoth.liveConversationVoice,
              voiceName: (section === "live" ? nextVoiceObj : currentBoth.liveConversationVoice).voiceId,
              voiceLabel: (section === "live" ? nextVoiceObj : currentBoth.liveConversationVoice).voiceName
            }
          : formData();

        const { experience } = await api("experiences", {
          action: "save",
          id: current.id,
          version: current.updatedAt,
          data: payload
        });
        store(experience);
        if (!dirty) {
          sessionStorage.removeItem(DRAFT);
          setSaveState("Saved");
        }
        render();
        const roleLabel = section === "welcome" ? "Welcome Message Voice" : "Live AI Conversation Voice";
        return {
          persisted: true,
          message: `Saved "${nextVoiceObj.voiceName}" as your ${roleLabel}. Your other voice setting was left unchanged.`
        };
      }

      dirty = true;
      setSaveState("Unsaved changes");
      render();
      const roleLabel = section === "welcome" ? "Welcome Message Voice" : "Live AI Conversation Voice";
      return {
        persisted: false,
        message: `Selected "${nextVoiceObj.voiceName}" for ${roleLabel}. Go to Create and click Save to persist your new experience.`
      };
    },
    { hasSavedExperience: Boolean(current?.id) }
  );
}

const dedupeExact = (arr) => {
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    const cleaned = String(raw || "").trim();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
};

const formData = () => {
  const raw = Object.fromEntries(new FormData(editor));
  const data = {};
  const personalization = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith("p_")) {
      const pk = k.slice(2);
      personalization[pk] = PROFILE_LISTS.includes(pk)
        ? dedupeExact(String(v || "").split("\n"))
        : String(v || "").trim();
    } else {
      data[k] = v;
    }
  }
  for (const key of LISTS) data[key] = dedupeExact(String(data[key] || "").split("\n"));
  data.personalization = personalization;
  const { welcomeVoice, liveConversationVoice } = activeVoices();
  data.welcomeVoice = welcomeVoice;
  data.liveConversationVoice = liveConversationVoice;
  data.voiceName = liveConversationVoice.voiceId;
  data.voiceLabel = liveConversationVoice.voiceName;
  return data;
};

function fill(data = {}) {
  editor.reset();
  const fallbackLiveId = data.liveConversationVoice?.voiceId || data.voiceName || "Kore";
  const fallbackLiveName = data.liveConversationVoice?.voiceName || data.voiceLabel || fallbackLiveId;
  const fallbackWelcomeId = data.welcomeVoice?.voiceId || data.voiceName || "Kore";
  const fallbackWelcomeName = data.welcomeVoice?.voiceName || fallbackWelcomeId;

  pendingVoices = {
    welcomeVoice: { provider: "google", voiceId: fallbackWelcomeId, voiceName: fallbackWelcomeName },
    liveConversationVoice: { provider: "google", voiceId: fallbackLiveId, voiceName: fallbackLiveName }
  };

  if (current) {
    current.welcomeVoice = pendingVoices.welcomeVoice;
    current.liveConversationVoice = pendingVoices.liveConversationVoice;
    current.voiceName = pendingVoices.liveConversationVoice.voiceId;
    current.voiceLabel = pendingVoices.liveConversationVoice.voiceName;
  }

  const savedProfile = data.personalization && typeof data.personalization === "object" ? data.personalization : {};
  const hasProfileKey = (k) => Object.prototype.hasOwnProperty.call(savedProfile, k);

  for (const field of editor.elements) {
    if (!field.name) continue;
    if (field.name.startsWith("p_")) {
      const pk = field.name.slice(2);
      if (PROFILE_LISTS.includes(pk)) {
        const arr = hasProfileKey(pk) && Array.isArray(savedProfile[pk]) ? savedProfile[pk] : (DEFAULT_PROFILE[pk] || []);
        field.value = arr.join("\n");
      } else if (PROFILE_STRINGS.includes(pk)) {
        field.value = hasProfileKey(pk) ? String(savedProfile[pk] ?? "") : (DEFAULT_PROFILE[pk] || "");
      }
      continue;
    }
    if (data[field.name] !== undefined) {
      field.value = LISTS.includes(field.name) ? data[field.name].join("\n") : data[field.name];
    }
  }
}

function setSaveState(text) { $("saveState").textContent = text; }

function render() {
  const status = current ? current.status[0].toUpperCase() + current.status.slice(1) : "Not started";
  $("homeTitle").textContent = current?.recipientName ? `For ${current.recipientName} ❤️` : "Your New Year Surprise ❤️";
  $("homeOccasion").textContent = current?.occasion || "New Year 2027";
  $("homeStatus").textContent = status;
  $("continueBtn").textContent = current ? "Continue editing" : "Create experience";
  $("newExpBtn").hidden = !current && experiences.length === 0;
  const data = formData();
  const { welcomeVoice, liveConversationVoice } = activeVoices();
  $("summary").textContent = "";
  for (const [term, value] of [
    ["Her name", data.recipientName || data.personalization?.realName || "Not set"],
    ["Calls her", data.affectionateName || "Aunty Ummi"],
    ["Welcome Message Voice", welcomeVoice.voiceName],
    ["Live Conversation Voice", liveConversationVoice.voiceName],
    ["Occasion", data.occasion || "New Year 2027"],
    ["Avoiding", data.topicsToAvoid.join(", ") || "Nothing listed"],
    ["Profile foods / colours", [data.personalization?.favoriteFoods?.join(", "), data.personalization?.favoriteColors?.join(", ")].filter(Boolean).join(" · ") || "Not set"],
    ["Facts given", String(data.personalFacts.length)],
    ["1. Welcome audio", `Gemini English TTS (${welcomeVoice.voiceName})`],
    ["2. Incoming call ringtone", current?.hasRingtone ? "Uploaded" : "Default soft ring"],
    ["3. Personal voice message", current?.hasVoiceMessage || current?.hasAudio ? "Uploaded" : "Not uploaded yet"],
    ["4. Music tracks", String(current?.musicCount || 0)],
    ["5. Photos", String(current?.photoCount || 0)],
    ["6. Videos", String(current?.videoCount || 0)],
    ["Final romantic message", data.finalMessage?.trim() ? `${data.finalMessage.trim().length} chars` : "Not written yet"],
    ["Status", status]
  ]) {
    $("summary").append(
      Object.assign(document.createElement("dt"), { textContent: term }),
      Object.assign(document.createElement("dd"), { textContent: value })
    );
  }
  $("publishBtn").textContent = current?.status === "published" ? "Published" : "Publish";
  $("publishBtn").disabled = busy || current?.status === "published";
  $("disableBtn").hidden = current?.status !== "published";
  $("deleteBtn").hidden = !current || current.status === "published";
  $("invites").hidden = current?.status !== "published";
  $("saveBtn").disabled = busy;
  $("others").textContent = "";
  if (experiences.length > 0) {
    for (const item of experiences) {
      const button = Object.assign(document.createElement("button"), {
        type: "button",
        textContent: `${item.recipientName || "Unnamed"} (${item.status})`
      });
      if (item.id === current?.id) button.setAttribute("aria-pressed", "true");
      button.onclick = async () => {
        if ((!dirty && !studio.dirty()) || await askConfirm("Discard unsaved changes?", "Discard")) {
          open(item);
          tab("create");
        }
      };
      $("others").append(button);
    }
  }
}

function open(item) {
  current = item; dirty = false;
  sessionStorage.removeItem(DRAFT);
  fill(item || {});
  $("linkBox").hidden = true; $("link").value = ""; $("copyBtn").textContent = "Copy link";
  setSaveState(item ? "Saved" : "Not saved yet");
  render();
  loadInvites();
}

function store(experience) {
  current = experience;
  experiences = [experience, ...experiences.filter((e) => e.id !== experience.id)];
}

async function save() {
  const sent = edits;
  setSaveState("Saving…");
  try {
    const { experience } = await api("experiences", { action: "save", id: current?.id, version: current?.updatedAt, data: formData() });
    store(experience);
    dirty = sent !== edits; // typing during the save is still unsaved
    if (!dirty) sessionStorage.removeItem(DRAFT);
    setSaveState(dirty ? "Unsaved changes" : "Saved");
    render();
    return !dirty;
  } catch (error) {
    setSaveState(`Not saved. ${error.message}`);
    if (error.status === 409 && await askConfirm("This was changed somewhere else. Discard your changes here and load the latest?", "Reload latest")) {
      experiences = (await api("experiences", { action: "list" })).experiences;
      open(experiences.find((e) => e.id === current.id) || null);
    }
    return false;
  }
}

// One change at a time, so a double tap cannot create two experiences or links.
const once = (work) => async () => {
  if (busy) return;
  busy = true; say(); render();
  try { await work(); } catch (error) { say(error.message); }
  finally { busy = false; if (currentUser) render(); }
};

async function changeStatus(action) {
  const { experience } = await api("experiences", { action, id: current.id, version: current.updatedAt });
  store(experience);
  await loadInvites();
}

async function loadInvites() {
  $("inviteList").textContent = "";
  if (!current?.id) return;
  const id = current.id;
  const { invitations } = await api("admin-invitations", { action: "list", experienceId: id }).catch((e) => { say(e.message); return { invitations: [] }; });
  if (current?.id !== id) return;
  $("inviteList").textContent = "";
  if (invitations.length === 0) {
    const empty = document.createElement("li");
    empty.textContent = "No private links created yet for this experience.";
    empty.style.color = "rgba(243,233,230,0.8)";
    $("inviteList").append(empty);
    return;
  }
  for (const item of invitations) {
    const row = document.createElement("li");
    row.className = "invite-card";
    Object.assign(row.style, {
      background: "var(--white)",
      color: "var(--plum)",
      padding: "12px 14px",
      borderRadius: "10px",
      margin: "8px 0",
      border: "1px solid var(--soft)",
      display: "flex",
      flexDirection: "column",
      gap: "6px"
    });

    const topRow = document.createElement("div");
    Object.assign(topRow.style, { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" });

    const statusBadge = document.createElement("span");
    const isAct = item.status === "active";
    statusBadge.textContent = item.status.toUpperCase();
    Object.assign(statusBadge.style, {
      font: "700 .75rem 'Noto Sans',sans-serif",
      padding: "2px 8px",
      borderRadius: "12px",
      background: isAct ? "#d4edda" : "#f8d7da",
      color: isAct ? "#155724" : "#721c24"
    });

    const dates = document.createElement("small");
    const createdStr = new Date(item.createdAt).toLocaleDateString();
    const expiresStr = new Date(item.expiresAt).toLocaleDateString();
    const extra = [
      item.lastUsedAt ? "Opened" : null,
      item.experienceStage ? `Experience: ${item.experienceStage.replace("_", " ")}` : (item.journeyStage && item.journeyStage !== "connection" ? `Stage: ${item.journeyStage}` : null),
      item.listened ? "Heard voice message" : null
    ].filter(Boolean).join(" • ");
    dates.textContent = `Created: ${createdStr} | Expires: ${expiresStr}${extra ? ` | ${extra}` : ""}`;
    Object.assign(dates.style, { color: "#666", fontSize: "0.82rem" });

    topRow.append(statusBadge, dates);
    row.append(topRow);

    const actionsRow = document.createElement("div");
    Object.assign(actionsRow.style, { display: "flex", gap: "8px", marginTop: "4px" });

    if (isAct) {
      const copyLinkBtn = document.createElement("button");
      copyLinkBtn.type = "button";
      copyLinkBtn.textContent = "Copy Link";
      Object.assign(copyLinkBtn.style, { minHeight: "36px", padding: "4px 12px", fontSize: "0.85rem" });
      copyLinkBtn.onclick = async () => {
        // Since admin-invitations list does not return the raw token (it is hashed),
        // if this is the newly created link still in #link, copy that; otherwise inform creator.
        const currentLinkVal = $("link").value;
        if (currentLinkVal && currentLinkVal.includes("invite=")) {
          try {
            await navigator.clipboard.writeText(currentLinkVal);
            copyLinkBtn.textContent = "Copied!";
            setTimeout(() => { copyLinkBtn.textContent = "Copy Link"; }, 2500);
            say("Invitation link copied to clipboard.");
          } catch {
            say("Select and copy the link from the box above.");
          }
        } else {
          say("For security, raw invitation tokens are never stored once generated. Use the link shown immediately upon creation or generate a new link.");
        }
      };
      actionsRow.append(copyLinkBtn);

      const revokeBtn = document.createElement("button");
      revokeBtn.type = "button";
      revokeBtn.textContent = "Revoke Link";
      Object.assign(revokeBtn.style, { minHeight: "36px", padding: "4px 12px", fontSize: "0.85rem", borderColor: "#c82333", color: "#c82333" });
      revokeBtn.onclick = once(async () => {
        if (!await askConfirm("Revoke this invitation link? It will immediately stop working for the recipient.", "Revoke Link")) return;
        await api("admin-invitations", { action: "revoke", invitationId: item.invitationId });
        $("linkBox").hidden = true;
        say("Invitation link revoked successfully.");
        await loadInvites();
      });
      actionsRow.append(revokeBtn);
    } else {
      const infoSpan = document.createElement("span");
      infoSpan.textContent = item.status === "revoked" ? "This link has been revoked and is inactive." : "This link has expired.";
      infoSpan.style.fontSize = "0.85rem";
      infoSpan.style.color = "#666";
      actionsRow.append(infoSpan);
    }

    row.append(actionsRow);

    if (item.recipientRecording || item.memoryResponseCount > 0) {
      const recDiv = document.createElement("div");
      Object.assign(recDiv.style, { background: "rgba(112, 38, 77, 0.05)", padding: "10px", borderRadius: "8px", marginTop: "8px", display: "flex", flexDirection: "column", gap: "8px" });
      const recTitle = document.createElement("strong");
      recTitle.textContent = item.memoryResponseCount > 0
        ? `Her Memories (${item.memoryResponseCount} saved response${item.memoryResponseCount > 1 ? "s" : ""})`
        : "Her Memories (Recipient's Voice Message)";
      recTitle.style.fontSize = "0.9rem";
      recTitle.style.color = "var(--onion)";
      recDiv.append(recTitle);

      if (item.memoryResponseCount > 0) {
        const listBox = document.createElement("div");
        listBox.hidden = true;
        Object.assign(listBox.style, { display: "flex", flexDirection: "column", gap: "8px" });
        const viewBtn = document.createElement("button");
        viewBtn.type = "button";
        viewBtn.textContent = `View Her Memory Responses (${item.memoryResponseCount})`;
        Object.assign(viewBtn.style, { minHeight: "36px", padding: "6px 12px", fontSize: "0.85rem", background: "var(--gold)", color: "var(--plum)", border: "none", borderRadius: "18px", fontWeight: "700", cursor: "pointer", alignSelf: "flex-start" });
        viewBtn.onclick = async () => {
          if (!listBox.hidden) {
            listBox.hidden = true;
            viewBtn.textContent = `View Her Memory Responses (${item.memoryResponseCount})`;
            return;
          }
          viewBtn.disabled = true;
          viewBtn.textContent = "Loading responses…";
          try {
            const res = await api("memory-responses", { action: "list", invitationId: item.invitationId });
            listBox.textContent = "";
            if (!res.responses?.length) {
              listBox.textContent = "No submitted responses yet.";
            } else {
              for (const r of res.responses) {
                const card = document.createElement("div");
                Object.assign(card.style, { background: "#fff", border: "1px solid var(--soft)", borderRadius: "8px", padding: "10px", display: "flex", flexDirection: "column", gap: "6px" });
                const label = document.createElement("strong");
                label.textContent = r.memoryLabel || r.memoryId;
                label.style.fontSize = "0.85rem";
                label.style.color = "var(--onion)";
                const when = document.createElement("small");
                when.textContent = new Date(r.createdAt).toLocaleString();
                when.style.color = "#666";
                card.append(label, when);
                if (r.text) {
                  const p = document.createElement("p");
                  p.textContent = r.text;
                  Object.assign(p.style, { margin: "0", fontSize: "0.9rem", color: "#2b1622", whiteSpace: "pre-wrap", overflowWrap: "anywhere" });
                  card.append(p);
                }
                if (r.audio?.url) {
                  const audioEl = document.createElement("audio");
                  audioEl.controls = true;
                  audioEl.preload = "metadata";
                  audioEl.src = r.audio.url;
                  audioEl.style.width = "100%";
                  card.append(audioEl);
                }
                listBox.append(card);
              }
            }
            listBox.hidden = false;
            viewBtn.textContent = "Hide Memory Responses";
          } catch (err) {
            say(`Could not load memory responses: ${err.message}`);
            viewBtn.textContent = `View Her Memory Responses (${item.memoryResponseCount})`;
          } finally {
            viewBtn.disabled = false;
          }
        };
        recDiv.append(viewBtn, listBox);
      }

      if (item.recipientRecording) {
        const recInfo = document.createElement("small");
        const recDate = new Date(item.recipientRecording.createdAt).toLocaleString();
        recInfo.textContent = `Voice note duration: ${Math.round(item.recipientRecording.duration)}s | Received: ${recDate}`;
        recInfo.style.color = "#555";
        recDiv.append(recInfo);

        const listenRecBtn = document.createElement("button");
        listenRecBtn.type = "button";
        listenRecBtn.textContent = "Listen to Her Voice Note";
        Object.assign(listenRecBtn.style, { minHeight: "36px", padding: "4px 12px", fontSize: "0.85rem", background: "var(--onion)", color: "#fff", border: "none", borderRadius: "18px", fontWeight: "700", cursor: "pointer", alignSelf: "flex-start" });
        listenRecBtn.onclick = async () => {
          listenRecBtn.disabled = true;
          listenRecBtn.textContent = "Loading recording…";
          try {
            const res = await api("recipient-recording", { action: "get", invitationId: item.invitationId });
            if (res.hasRecording && res.url) {
              const audio = new Audio(res.url);
              audio.onended = () => { listenRecBtn.textContent = "Listen to Her Voice Note"; listenRecBtn.disabled = false; };
              audio.onerror = () => { say("Could not play audio."); listenRecBtn.textContent = "Listen to Her Voice Note"; listenRecBtn.disabled = false; };
              listenRecBtn.textContent = "Playing… (Tap to pause)";
              listenRecBtn.disabled = false;
              listenRecBtn.onclick = () => { if (audio.paused) audio.play(); else audio.pause(); };
              await audio.play();
            } else {
              say(res.legacyUnavailable ? "This older recording was stored before the Cloudinary migration." : "Recording file not found.");
              listenRecBtn.textContent = "Listen to Her Voice Note";
              listenRecBtn.disabled = false;
            }
          } catch (err) {
            say(`Could not load recording: ${err.message}`);
            listenRecBtn.textContent = "Listen to Her Voice Note";
            listenRecBtn.disabled = false;
          }
        };
        recDiv.append(listenRecBtn);
      }

      row.append(recDiv);
    }

    $("inviteList").append(row);
  }
}

const tab = (name) => {
  studio.pause();
  voiceStudioInstance?.destroy();
  if (name === "message") studio.show(current, () => tab("create"));
  if (name === "voice") initVoiceStudio();
  for (const section of document.querySelectorAll("[data-tab]")) section.hidden = section.dataset.tab !== name;
  for (const button of document.querySelectorAll("[data-go]")) button.setAttribute("aria-current", button.dataset.go === name);
  if (name === "create") step(document.querySelector("[data-step][aria-current=true]")?.dataset.step || "details");
};

const step = (name) => {
  for (const panel of document.querySelectorAll("[data-panel]")) panel.hidden = panel.dataset.panel !== name;
  for (const button of document.querySelectorAll("[data-step]")) button.setAttribute("aria-current", button.dataset.step === name);
  if (name === "publish") render();
};

async function enter(user) {
  currentUser = user;
  const list = await api("experiences", { action: "list" }); // proves authorisation before anything is shown
  experiences = list.experiences;
  $("authViews").hidden = true; $("app").hidden = false; say();
  document.body.dataset.view = "app";
  const email = user.email || "creator";
  $("email").textContent = email;
  $("greeting").textContent = `Welcome back, ${email.split("@")[0]}`;
  const draft = JSON.parse(sessionStorage.getItem(DRAFT) || "null");
  if (draft) {
    current = experiences.find((e) => e.id === draft.id) || null;
    if (current) current = { ...current, updatedAt: draft.version };
    fill(draft.data); dirty = true; setSaveState("Unsaved changes restored"); render(); loadInvites();
  } else open(experiences[0] || null);
  tab("home");
}

editor.addEventListener("input", () => {
  dirty = true; edits++;
  setSaveState("Unsaved changes");
  sessionStorage.setItem(DRAFT, JSON.stringify({ id: current?.id, version: current?.updatedAt, data: formData() }));
});
editor.addEventListener("submit", (e) => e.preventDefault());
window.addEventListener("beforeunload", (e) => { if (dirty || studio.dirty()) e.preventDefault(); });

$("signin").addEventListener("submit", async (event) => {
  event.preventDefault(); say();
  const { email, password } = event.target.elements;
  const buttons = [...$("signin").querySelectorAll("button[type=submit]")];
  buttons.forEach((b) => { b.disabled = true; });
  signingIn = true;
  try {
    const user = await signInCreator(email.value, password.value);
    password.value = "";
    if (event.submitter?.dataset.authAction === "initialize") {
      say("Securing your creator account…");
      const token = await user.getIdToken(true);
      await fn("creator-init", { action: "initialize" }, { Authorization: `Bearer ${token}` });
    }
    await enter(user);
  } catch (error) {
    say(friendlyAuthError(error));
  } finally {
    signingIn = false;
    buttons.forEach((b) => { b.disabled = false; });
  }
});

$("showRegisterBtn").onclick = () => {
  const email = $("signin").elements.email.value.trim();
  if (email && !$("register").elements.email.value) $("register").elements.email.value = email;
  showAuthView("register");
};
$("backFromRegisterBtn").onclick = () => showAuthView("signin");

$("register").addEventListener("submit", async (event) => {
  event.preventDefault(); say();
  const { email, password, confirm } = event.target.elements;
  const cleanEmail = email.value.trim().toLowerCase();
  if (password.value !== confirm.value) {
    say("The two passwords do not match.");
    confirm.focus();
    return;
  }
  const btn = event.target.querySelector("button[type=submit]");
  btn.disabled = true;
  signingIn = true;
  try {
    say("Creating creator account…");
    await fn("creator-init", { action: "register", email: cleanEmail, password: password.value });
    const user = await signInCreator(cleanEmail, password.value);
    password.value = "";
    confirm.value = "";
    await enter(user);
  } catch (error) {
    say(friendlyAuthError(error));
  } finally {
    signingIn = false;
    btn.disabled = false;
  }
});

$("forgotBtn").onclick = () => {
  const email = $("signin").elements.email.value.trim();
  if (email) $("forgot").elements.email.value = email;
  showAuthView("forgot");
};
$("backFromForgotBtn").onclick = () => showAuthView("signin");

$("forgot").addEventListener("submit", async (event) => {
  event.preventDefault(); say();
  const emailInput = event.target.elements.email;
  const email = emailInput.value.trim();
  const btn = event.target.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    await sendCreatorPasswordReset(email);
    $("signin").elements.email.value = email;
    showAuthView("signin", `Password reset email sent to ${email}. Check your inbox (and spam folder) and open the link to set a new password.`);
  } catch (error) {
    say(friendlyAuthError(error));
  } finally {
    btn.disabled = false;
  }
});

let resetTargetEmail = "";
async function startPasswordResetFlow(oobCode) {
  activeResetCode = oobCode;
  $("resetFields").hidden = true;
  $("resetInvalidRow").hidden = true;
  $("resetAccountNote").textContent = "Checking password reset link…";
  showAuthView("resetConfirm");
  try {
    resetTargetEmail = await verifyCreatorResetCode(oobCode);
    $("resetAccountNote").textContent = `Account: ${resetTargetEmail}`;
    $("resetFields").hidden = false;
  } catch (error) {
    activeResetCode = "";
    $("resetAccountNote").textContent = "";
    $("resetInvalidRow").hidden = false;
    say(friendlyAuthError(error));
  }
}

$("resetConfirm").addEventListener("submit", async (event) => {
  event.preventDefault(); say();
  const { password, confirm } = event.target.elements;
  if (password.value !== confirm.value) {
    say("The two passwords do not match.");
    confirm.focus();
    return;
  }
  const btn = event.target.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    await confirmCreatorPasswordReset(activeResetCode, password.value);
    activeResetCode = "";
    password.value = "";
    confirm.value = "";
    history.replaceState(null, "", location.pathname);
    await signOutCreator().catch(() => {});
    if (resetTargetEmail) $("signin").elements.email.value = resetTargetEmail;
    showAuthView("signin", "Your password has been changed. Sign in below with your new password.");
  } catch (error) {
    say(friendlyAuthError(error));
    if (error?.code === "auth/expired-action-code" || error?.code === "auth/invalid-action-code") {
      $("resetFields").hidden = true;
      $("resetInvalidRow").hidden = false;
    }
  } finally {
    btn.disabled = false;
  }
});

const cancelResetTo = (target) => {
  activeResetCode = "";
  history.replaceState(null, "", location.pathname);
  if (resetTargetEmail && target === "forgot") $("forgot").elements.email.value = resetTargetEmail;
  showAuthView(target);
};
$("backFromResetBtn").onclick = () => cancelResetTo("signin");
$("backFromInvalidResetBtn").onclick = () => cancelResetTo("signin");
$("requestNewResetBtn").onclick = () => cancelResetTo("forgot");

for (const button of document.querySelectorAll("[data-go]")) button.onclick = () => tab(button.dataset.go);
for (const button of document.querySelectorAll("[data-step]")) button.onclick = () => step(button.dataset.step);
$("openStudio").onclick = () => tab("message");
$("continueBtn").onclick = () => tab("create");
$("newExpBtn").onclick = async () => {
  if ((!dirty && !studio.dirty()) || await askConfirm("Discard unsaved changes and start a new experience?", "New experience")) {
    studio.clear();
    open(null);
    tab("create");
  }
};
$("saveBtn").onclick = once(save);
$("publishBtn").onclick = once(async () => {
  if (studio.dirty()) throw new Error("Save or discard your changes in My Message first.");
  if ((dirty || !current) && !(await save())) throw new Error("Save your changes first.");
  await changeStatus("publish");
  setSaveState("Published");
});
$("disableBtn").onclick = once(async () => {
  if (dirty && !(await save())) throw new Error("Save your changes first.");
  if (await askConfirm("Disable this experience? All its links stop working until you publish again.", "Disable")) {
    await changeStatus("disable");
  }
});
$("deleteBtn").onclick = once(async () => {
  if (!await askConfirm("Delete this experience, its recording, photos and links? This cannot be undone.", "Delete")) return;
  await api("experiences", { action: "delete", id: current.id });
  experiences = experiences.filter((e) => e.id !== current.id);
  studio.clear();
  open(experiences[0] || null);
  tab("home");
});
$("inviteBtn").onclick = once(async () => {
  const days = Number($("days").value) || 30;
  const { url } = await api("admin-invitations", { action: "create", experienceId: current.id, expiresInDays: days });
  $("link").value = url;
  $("linkBox").hidden = false; // held only in this field, never stored or logged
  $("copyBtn").textContent = "Copy link";
  await loadInvites();
});
$("copyBtn").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("link").value);
    $("copyBtn").textContent = "Copied";
    setTimeout(() => { if ($("copyBtn").textContent === "Copied") $("copyBtn").textContent = "Copy link"; }, 3000);
  } catch {
    $("link").select();
    say("Press and hold the link to copy it.");
  }
};
$("previewBtn").onclick = () => {
  $("preview").hidden = !$("preview").hidden;
  if (!$("preview").hidden && !$("frame").getAttribute("src")) {
    const frame = document.createElement("iframe");
    Object.assign(frame, { id: "frame", title: "Recipient preview", inert: true, src: "/journey#preview=welcome" });
    $("frame").replaceWith(frame);
  }
};
for (const button of document.querySelectorAll("[data-preview]")) button.onclick = () => {
  const frame = document.createElement("iframe"); // a new frame, so each preview loads cleanly
  Object.assign(frame, { id: "frame", title: "Recipient preview", inert: true, src: `/journey#preview=${button.dataset.preview}` });
  $("frame").replaceWith(frame);
};
$("days").value = localStorage.getItem("lc-days") || 30;
$("days").onchange = () => localStorage.setItem("lc-days", $("days").value);
$("signOutBtn").onclick = async () => {
  if ((dirty || studio.dirty()) && !await askConfirm("Sign out and discard unsaved changes?", "Sign out")) return;
  sessionStorage.removeItem(DRAFT);
  await signOutCreator().catch(() => {});
  signedOut("Signed out.");
};

const resetParams = new URLSearchParams(location.search);
if (resetParams.get("mode") === "resetPassword" && resetParams.get("oobCode")) {
  startPasswordResetFlow(resetParams.get("oobCode"));
}

onAuthStateChanged(firebaseAuth, (user) => {
  if (signingIn || activeResetCode) return;
  if (user) {
    if ($("app").hidden) {
      enter(user).catch((error) => {
        if (error.status !== 401 && error.status !== 403) say(error.message);
      });
    }
  } else if (currentUser) {
    signedOut();
  }
});
