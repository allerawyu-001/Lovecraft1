// Creator dashboard. Firebase Auth verifies identity in the browser; the server authorises every request.
import "./creator.css";
import { createStudio } from "./studio.js";
import { askConfirm } from "./confirm.js";
import { firebaseAuth, signInCreator, signOutCreator, onAuthStateChanged } from "./firebase.js";

const $ = (id) => document.getElementById(id);
const editor = $("editor");
const DRAFT = "lc-draft";
const LISTS = ["topicsToAvoid", "personalFacts"];
let currentUser = null, signingIn = false;
let experiences = [], current = null, dirty = false, edits = 0, busy = false;

const say = (text = "") => {
  $("msg").textContent = text;
  if (text) $("msg").scrollIntoView?.({ behavior: "smooth", block: "nearest" });
};

function friendlyAuthError(error) {
  const code = error?.code || "";
  if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found" || code === "auth/invalid-email") {
    return "Email or password is incorrect.";
  }
  if (code === "auth/too-many-requests") {
    return "Too many sign-in attempts. Wait a few minutes and try again.";
  }
  if (code === "auth/user-disabled") {
    return "This Firebase account is disabled.";
  }
  if (code === "auth/network-request-failed") {
    return "Can’t reach Firebase Authentication. Check your internet connection and try again.";
  }
  return error?.message || "Sign-in failed.";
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
    throw Object.assign(new Error(message), { status: response.status });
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
  $("app").hidden = true; $("signin").hidden = false;
  document.body.dataset.view = "signin";
  say(message);
}

const studio = createStudio($("studio"), (name, body) => api(name, body), (id, media) => {
  experiences = experiences.map((e) => (e.id === id ? { ...e, ...media } : e));
  if (current?.id === id) { current = { ...current, ...media }; render(); }
});

const formData = () => {
  const data = Object.fromEntries(new FormData(editor));
  for (const key of LISTS) data[key] = data[key].split("\n").map((v) => v.trim()).filter(Boolean);
  return data;
};

function fill(data = {}) {
  editor.reset();
  for (const field of editor.elements) {
    if (field.name && data[field.name] !== undefined) {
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
  $("summary").textContent = "";
  for (const [term, value] of [
    ["Her name", data.recipientName || "Not set"],
    ["Calls her", data.affectionateName || "Habibti"],
    ["Occasion", data.occasion || "New Year 2027"],
    ["Avoiding", data.topicsToAvoid.join(", ") || "Nothing listed"],
    ["Facts given", String(data.personalFacts.length)],
    ["Voice message", current?.hasAudio ? "Saved" : "Not added (needed to publish)"],
    ["Photos", String(current?.photoCount || 0)],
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
  for (const item of invitations) {
    const row = document.createElement("li");
    const extra = [
      item.lastUsedAt ? "opened" : null,
      item.journeyStage && item.journeyStage !== "connection" ? `stage: ${item.journeyStage}` : null,
      item.listened ? "played" : null
    ].filter(Boolean).join(", ");
    row.textContent = `Link made ${new Date(item.createdAt).toLocaleDateString()}: ${item.status}${extra ? ` (${extra})` : ""} `;
    if (item.status === "active") {
      const button = Object.assign(document.createElement("button"), { type: "button", textContent: "Revoke" });
      button.onclick = once(async () => {
        if (!await askConfirm("Revoke this link? It will stop working immediately.", "Revoke link")) return;
        await api("admin-invitations", { action: "revoke", invitationId: item.invitationId });
        $("linkBox").hidden = true;
        await loadInvites();
      });
      row.append(button);
    }
    $("inviteList").append(row);
  }
}

const tab = (name) => {
  studio.pause();
  if (name === "message") studio.show(current, () => tab("create"));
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
  $("signin").hidden = true; $("app").hidden = false; say();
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
      await fn("creator-init", {}, { Authorization: `Bearer ${token}` });
    }
    await enter(user);
  } catch (error) {
    say(friendlyAuthError(error));
  } finally {
    signingIn = false;
    buttons.forEach((b) => { b.disabled = false; });
  }
});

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

onAuthStateChanged(firebaseAuth, (user) => {
  if (signingIn) return;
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
