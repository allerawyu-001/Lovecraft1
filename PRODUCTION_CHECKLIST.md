# LOVECRAFT Production Acceptance Checklist

## Build and repository
- [ ] `npm ci` completes from the committed lockfile.
- [ ] `npm run build` completes.
- [ ] All Netlify Function and shared server modules pass `node --check`.
- [ ] Netlify build settings use `npm run build`, `dist`, and `netlify/functions`.
- [ ] No `.env`, service-account JSON, Gemini key, or private key is committed or present in `dist`.

## Firebase and creator bootstrap
- [ ] Email/Password provider enabled; public sign-up disabled.
- [ ] Exactly one manually created owner account exists before initialization.
- [ ] Netlify server environment variables are set correctly.
- [ ] `/creator.html` sign-in works.
- [ ] First-time creator setup creates `system/creator` once.
- [ ] Repeated and concurrent setup attempts cannot change creator ownership.
- [ ] A second Firebase Auth user causes bootstrap to fail closed.
- [ ] Normal creator sign-in and sign-out work after initialization.
- [ ] Cross-creator access is denied.

## Recipient and invitation
- [ ] `/` shows the public homepage; `/creator` and `/creator.html` open the dashboard; refreshing `/creator` and `/journey` does not 404.
- [ ] `/journey` with no token shows the unavailable-link screen.
- [ ] An older `/#invite=TOKEN` link redirects to `/journey` and opens normally.
- [ ] `/.netlify/functions/invitation-check` still answers (POST) and is not served the homepage.
- [ ] A valid invitation opens the recipient experience.
- [ ] Invalid, expired, revoked, draft and disabled invitations are rejected.
- [ ] Invitation creation and revocation work from the creator dashboard.

## Media and privacy
- [ ] Firestore and Storage client rules deny direct client access.
- [ ] Creator media upload, replacement, deletion and playback work.
- [ ] Recipient signed media URLs require a valid invitation and final-stage authorization.
- [ ] Expired signed URLs fail; revocation behavior within the URL lifetime is understood.
- [ ] No recipient transcript or microphone recording is persisted by the app by default.

## Gemini and Android
- [ ] Gemini Live model/API version works against the deployed project.
- [ ] Initial Hausa greeting occurs once after connection.
- [ ] Reconnect and expired-token handling work.
- [ ] No AI speech overlaps the creator recording.
- [ ] Android Chrome microphone permission, recording, playback and photo synchronization work.
- [ ] Low-bandwidth, refresh, tab close and resume scenarios are tested.

## Sign-off
Do not invite the recipient until all critical creator authorization, invitation validation, media authorization, Gemini connection and Android playback checks pass. Record each test as pass/fail/not tested; do not mark simulated tests as real integration tests.
