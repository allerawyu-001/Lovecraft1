# Phase 10: unified website

## Files changed
- `index.html` (now the public homepage), `src/home.js`, `src/home.css`, `public/legacy-redirect.js` — new.
- `journey.html` — the previous recipient page, unchanged, moved from `index.html`.
- `vite.config.js` — three entries (index, journey, creator) plus dev/preview rewrites.
- `netlify.toml` — rewrites for `/creator` and `/journey`; SAMEORIGIN and no-store headers for `/journey*`.
- `src/creator.js` — dashboard preview iframe now `/journey#preview=...`.
- `netlify/functions/admin-invitations.mjs` — new links are `${APP_ORIGIN}/journey#invite=TOKEN`.
- Docs: README, SECURITY, PRODUCTION_CHECKLIST, CHANGELOG.

Not touched: Firebase auth, creator-init, all other functions, rules, journey/Gemini code, environment variables.

## Verified (static, in a sandbox without network)
- Syntax check of all `src` files and all Netlify functions.
- Homepage token parser and legacy-redirect script tested in Node against valid and invalid inputs.
- Each HTML entry points at an existing script; the unavailable-link text exists only in `journey.html`.

## NOT verified
- `npm install` and `npm run build` could not run (no network), so the Vite build and `dist/` contents are untested.
- Netlify rewrites, live Firebase sign-in, Gemini Live, serverless functions and Android Chrome were not tested.

## Follow-up: sign-in error messages
`src/creator.js` no longer shows a bare "Request failed". It now reports a network failure, a missing server function (404, usually a deploy without functions), or the HTTP status. Sign-in, first-time setup and authorization logic are unchanged. No account-creation feature was added: public registration stays off by design.

## Follow-up: Firebase web API key
The public Firebase web API key in `netlify/functions/experiences.mjs` is set to the key from the Firebase console for project `<firebase-project-id>`. The previous value differed by two transposed characters. It is a public identifier, not a secret, and needs no Netlify variable. The service-account variables (`FIREBASE_PRIVATE_KEY`, `FIREBASE_CLIENT_EMAIL`) remain server secrets in Netlify.

## Follow-up: sign-in no longer depends on Firebase Admin for its first call
`experiences` answers `action: "config"` (the public web key) before the Firestore rate-limit step. Every other action is unchanged: it is still rate-limited and still requires the authorized creator. A 502 after this change comes from a later call (creator-init or the dashboard load), which narrows the cause to the server's Firebase Admin setup.
