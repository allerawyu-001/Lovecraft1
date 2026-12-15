# Changelog
## Phase 10: unified website
- New public homepage at `/`; recipient journey moved to `/journey`; creator dashboard at `/creator`.
- Netlify rewrites for `/creator` and `/journey`; no catch-all, functions untouched.
- Old `/#invite=` links forwarded to `/journey`; new invitation links use `/journey#invite=`.
- Dashboard preview now loads `/journey#preview=`. Vite builds three HTML entries.
## Phase 8: recovery, goodbye and privacy
- Returning visitors skip the welcome audio; clear handling for microphone loss and no reply.
- Fallback to the message after two failed attempts; playback completion is remembered.
- Spoken goodbye closes the call; recipient privacy notice; delete experience; security headers.
## Phase 7: voice message and photos
- My Message: record or upload, up to 8 photos with captions and times, preview.
- Private Storage with server-checked uploads and 10-minute signed links; deny-all `storage.rules`.
- Recipient player, closing line and optional return to the companion.
- Publishing now requires a voice recording. New variable: `FIREBASE_STORAGE_BUCKET`.
## Phase 6: creator dashboard
- `/creator.html`: sign-in, experience editor, preview, publish, invitation links.
- Recipients need a published experience; earlier test links stop working.
- New server variable on Netlify: `FIREBASE_WEB_API_KEY`.
## Phase 5: five-stage journey
- Invisible stages guided by the AI, ordered and stored by the server (stage only).
- Final introduction, then the live session closes and `lovecraft:final-message-ready` fires.
## Phase 4: Gentle Companion
- Server-side personality with everyday Hausa (`netlify/lib/persona.mjs`), replacing the English test prompt.
- The AI is cued to greet first after session setup; no repeat greeting on reconnect.
## Phase 3: recipient interface
- Welcome, conversation and completion screens in the official palette; diagnostics panel removed.
- Orb and mic meter driven by real audio levels; live captions; plain-language errors.
- Optional `public/welcome.mp3` for the welcome voice; otherwise the phone's English voice is used.
## Phase 2: access control
- Gemini tokens require a valid invitation; per-IP and per-invitation limits; one-session lock.
- Creator-only invitation create, status and revoke (Firebase Auth + UID allowlist).
- Deny-all Firestore rules. Token lifetime 30 -> 15 minutes. Errors no longer expose internals.
## Phase 1: voice reliability
- Server-side system instruction, disconnect recovery, 15-second connect timeout, stale-callback protection.


## Firebase Web API key configuration update
- Configured the supplied public Firebase Web API key in `netlify/functions/experiences.mjs` for the deployed creator dashboard sign-in flow.
- Kept `FIREBASE_WEB_API_KEY` in `.env.example` for the optional local creator-management script only.
- No Firebase Admin credentials or Gemini secrets were added to browser code.

## Phase 9 preparation (2026-12-14)
- Added a one-time creator initialization endpoint that authorizes the existing Firebase email/password account without asking the owner to copy a UID.
- Bootstrap is allowed only when the Firebase Auth project contains exactly one user; it is protected by an atomic Firestore singleton record and an IP rate limit.
- Creator authorization now accepts the initialized singleton creator record while retaining the legacy CREATOR_UIDS allowlist for existing deployments.
- Added a first-time creator setup action to the creator sign-in screen; it authenticates the existing account and initializes it server-side.
- Updated environment and deployment documentation, security notes, and production acceptance checklist.
- This is a Phase 8-based Phase 9 preparation build; live Firebase, Gemini, Netlify and Android tests remain outstanding.
