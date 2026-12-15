// Public landing page. It holds no secrets and makes no server calls: the invitation is
// validated by the /journey page and the server, exactly as before.
import "./home.css";

const TOKEN = /^[A-Za-z0-9_-]{43}$/; // same shape the server accepts (netlify/lib/security.mjs)

// Accepts a full link, "#invite=…", "invite=…" or the bare token. Returns the token or null.
export function extractToken(text) {
  const value = String(text || "").trim();
  if (TOKEN.test(value)) return value;
  const fragment = value.includes("#") ? value.slice(value.indexOf("#") + 1) : value;
  const token = new URLSearchParams(fragment).get("invite");
  return token && TOKEN.test(token) ? token : null;
}

const $ = (id) => document.getElementById(id);
const link = $("openInvite"), panel = $("invitePanel"), input = $("inviteInput"), error = $("inviteError");

// Without JavaScript the button is a plain link to /journey; with it, it opens the paste box.
link.addEventListener("click", (event) => {
  event.preventDefault();
  panel.hidden = !panel.hidden;
  link.setAttribute("aria-expanded", String(!panel.hidden));
  if (!panel.hidden) input.focus();
});

panel.addEventListener("submit", (event) => {
  event.preventDefault();
  const token = extractToken(input.value);
  if (!token) { error.textContent = "That doesn’t look like a LOVECRAFT invitation link."; input.focus(); return; }
  error.textContent = "";
  location.assign(`/journey#invite=${token}`);
});
input.addEventListener("input", () => { error.textContent = ""; });
