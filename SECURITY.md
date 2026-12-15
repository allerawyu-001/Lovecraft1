# LOVECRAFT Security and Deployment Notes

## Creator authentication and one-time initialization

The creator signs in with Firebase Email/Password. For a new installation, the owner can choose **First-time creator setup** on `/creator`. The browser obtains a Firebase ID token using the configured Firebase Web API key and sends only that token to `/.netlify/functions/creator-init`.

The server verifies the token with Firebase Admin, requires the password sign-in provider, checks that the Firebase Authentication project contains exactly one user, and creates `system/creator` in a Firestore transaction. The browser cannot supply a UID. The transaction makes concurrent first-claim attempts safe. Subsequent attempts cannot replace the initialized creator. Keep Firebase Email/Password public sign-up disabled. If the project contains more than one Auth user, initialization fails closed; use the legacy `CREATOR_UIDS` environment variable configured by an administrator instead.

The initialized creator is authorized by the server-side `system/creator` record. Existing installations using `CREATOR_UIDS` remain supported. Do not delete the singleton creator record unless intentionally resetting ownership through a controlled administrative process.

## Required Netlify environment variables

| Variable | Required | Purpose |
|---|---:|---|
| `GEMINI_API_KEY` | Yes | Permanent Gemini API key; server-side only |
| `FIREBASE_PROJECT_ID` | Yes | Firebase project ID for Admin SDK |
| `FIREBASE_CLIENT_EMAIL` | Yes | Service-account email |
| `FIREBASE_PRIVATE_KEY` | Yes | Service-account private key; preserve escaped `\\n` line breaks |
| `FIREBASE_STORAGE_BUCKET` | Yes for media | Private media bucket |
| `RATE_LIMIT_SECRET` | Yes | HMAC secret for rate-limit identifiers; use a long random value |
| `APP_ORIGIN` | Yes | Exact production origin, e.g. `https://your-site.netlify.app` |
| `CREATOR_UIDS` | No, legacy fallback | Comma-separated trusted UIDs for existing installations or bootstrap fallback |

The Firebase Web API key is currently returned by the `experiences` config action and is a public Firebase client identifier, not an Admin credential. Restrict it in Google Cloud API key settings to the APIs and HTTP referrers required by the deployed site. Never expose the service-account private key or Gemini key.

## Firebase setup

1. Enable Firebase Authentication Email/Password.
2. Create the owner's single account manually in Authentication > Users.
3. Keep public sign-up disabled; do not add other Auth users before first-time initialization.
4. Create Firestore and Storage.
5. Deploy `firestore.rules` and `storage.rules` using the Firebase CLI.
6. Configure the required Netlify environment variables and redeploy.
7. Open `/creator`, sign in with the manually created account, and choose **First-time creator setup**.
8. If initialization says the project has more than one user, use the legacy `CREATOR_UIDS` route or remove unintended test accounts in Firebase Console before retrying.

## Security controls and limitations

- Firestore and Storage client rules deny all direct browser access; server functions use Firebase Admin and perform authorization.
- Invitation tokens are stored as SHA-256 hashes; invitation access checks expiry, revocation and published state.
- Media uses short-lived signed URLs. A URL remains usable until its expiry even if the invitation is revoked during that window.
- The creator initialization endpoint is rate-limited and requires a valid Firebase password-authenticated ID token. It is intentionally restricted to a project with exactly one Auth user; this is a bootstrap guard, not a substitute for disabling public sign-up.
- Existing session-lock limitations remain: a modified client may bypass cooperative client restrictions within server rate limits.
- The project has not undergone a professional penetration test.
- Gemini provider processing and retention are governed by Google's applicable terms and account settings; the application does not save recipient microphone recordings or transcripts by default.

## Production verification still required

Real deployment tests must verify Firebase Admin credentials, the single-user bootstrap, Firestore transaction behavior, Firebase Storage signed URLs/CORS, Gemini Live model/API compatibility, microphone permissions and audio playback on Android Chrome. A successful local syntax check or build does not prove these external integrations work.
