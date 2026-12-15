# LOVECRAFT

A private, mobile-first voice experience: a Gentle Companion conversation using Gemini Live, followed by the creator's own recorded message and photographs.

## Architecture

- Vite + plain JavaScript frontend
- Netlify Functions backend
- Firebase Authentication, Firestore and Storage
- Gemini Live API
- Firebase Admin SDK used only in Netlify Functions

## Routes

- `/` — public LOVECRAFT homepage (no token, no private data). Buttons: Creator Dashboard and Open an Invitation.
- `/creator` — creator sign-in and dashboard (`/creator.html` still works).
- `/journey` — private recipient journey. A valid invitation token is required; without one it shows the unavailable-link screen.
- `/journey#invite=TOKEN` — private recipient invitation (new links use this form).
- `/#invite=TOKEN` — older invitation links. `public/legacy-redirect.js` forwards them to `/journey#invite=TOKEN` in the browser, so they keep working.

The unavailable-link message appears only on `/journey`, for a missing, invalid, expired or revoked invitation.

## First-time creator setup

1. In Firebase Console, enable Email/Password Authentication.
2. Manually create exactly one owner account in Authentication > Users.
3. Keep public sign-up disabled and do not add other Auth users before setup.
4. Configure the required Netlify environment variables listed in `SECURITY.md`.
5. Deploy the site.
6. Open `/creator.html`, enter the existing Firebase email and password, and choose **First-time creator setup**.
7. The backend verifies the signed-in account and creates a one-time Firestore creator record. No UID copy/paste is needed.
8. Thereafter use **Sign in** normally.

The bootstrap fails closed if more than one Firebase Auth user exists. Existing deployments can continue using the optional `CREATOR_UIDS` allowlist. Never enable public registration to bypass this restriction.

## Deploy

1. Create Firebase project and Firestore database.
2. Enable Email/Password Authentication and create the single owner user.
3. Create Firebase Storage (the project may require the Blaze billing plan for Cloud Storage).
4. Deploy `firestore.rules` and `storage.rules`.
5. Configure Netlify environment variables: `GEMINI_API_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, `FIREBASE_STORAGE_BUCKET`, `RATE_LIMIT_SECRET`, and `APP_ORIGIN`. `CREATOR_UIDS` is optional for legacy deployments.
6. Deploy using Netlify's configured build command `npm run build`, publish directory `dist`, and functions directory `netlify/functions`.
7. Complete first-time creator setup as described above.
8. Follow `LIVE_TEST_CHECKLIST.md` and the acceptance checklist in `PRODUCTION_CHECKLIST.md`.

## Media design

- Files are stored under `creators/<uid>/<experienceId>/...`.
- Upload URLs are short-lived and create-only; the server checks file contents before associating them with an experience.
- Recipient media links are short-lived and issued only after invitation and journey checks.
- A signed media URL can remain usable until it expires even if an invitation is revoked.

## Build and test

- `npm ci`
- `npm run build`
- `node --check` each file under `netlify/functions` and `netlify/lib`

A successful build does not verify real Firebase, Gemini, Netlify or Android behavior. See `PRODUCTION_CHECKLIST.md`.
