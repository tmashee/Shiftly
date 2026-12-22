# Shiftly

Shiftly is a mobile-friendly shift calendar for Intel C shift and Pfizer Shift D. It keeps the previous Shiftly layout — header, selected-day hero card, month panel with Intel/Pfizer badges side by side in each day cell, bottom-sheet day editor — in Flow/iPlan dark polish (frosted-glass bottom menu, avatar account panel), optimised for iOS (no visible scrollbars, safe-area insets, 44px tap targets). Tap a date or the floating + button to add an event, note or shift override. Swipe the calendar to change month.

Shift data: Intel is explicit day-by-day CWW calendar data (28 Dec 2025 – 1 Jan 2028, in `shifts.js`); Pfizer is the confirmed repeating 28-day pattern anchored 1 Jan 2027 — dates outside the photographed Jan–Jun 2027 roster card are pattern-based projections, not confirmed roster dates. Shift start/end times are not known and are not shown. One colour for day shifts (orange), one for nights (blue), I/P letter badges, faint gold wash on both-working days.

It is a static web app: there is no build step or application server. The calendar runs in the browser and can be deployed to GitHub Pages or any other HTTPS static host.

## Features

- Month, Week, Day and Schedule views from the frosted bottom menu.
- Summary card: days off together this month, tap to expand the list.
- Account panel (top-right avatar): sync status, Google sign-in/out, calendar names.
- Edit an individual date without changing the underlying repeating pattern.
- Add annual leave, hospital appointments, overtime, or free-form notes to a date.
- Navigate by month, jump to today, or swipe across the calendar on touch devices.
- Install the app as a standalone progressive web app on supported browsers.
- Sign in with Google to sync (rules restrict the shared calendar to the two allowlisted accounts). Tap the Intel/Pfizer hero tile to show/hide that person's shifts.
- Activity feed (bell icon): every edit records who changed what and when, stored in the shared document (latest 100); unread partner changes are badged and highlighted. Day sheet shows "Last edited by".
- Both-off finder: next day off together with countdown, upcoming list, and a warning for long both-working stretches.
- Leave planner: per-person annual leave allowance/balance (editable in the account panel; marking Annual leave deducts), best bridge-day opportunities for the next 6 months, and clash/wasted-leave warnings.
- Notifications: in-app toast + unread badge on partner edits; browser notifications (enable in the account panel) for partner edits, both-off tomorrow and leave warnings while the app is open or in a background tab.

## Run locally

Because the app uses ES modules, Firebase authentication, and a service worker, serve it from an HTTP(S) origin. Do not open `index.html` directly with `file://`.

For example, with Python installed:

```sh
python3 -m http.server 8080
```

Then open <http://localhost:8080>.

## Firebase setup

The Firebase web configuration is defined near the top of [`app.js`](app.js) and the SDK is loaded lazily, so the calendar renders and works offline even if Firebase is unreachable. For a separate Firebase project:

1. Create a Firebase project and register a Web app.
2. Replace the `firebaseConfig` object in `app.js` with the configuration for that app.
3. Enable **Authentication > Sign-in method > Anonymous**.
4. Enable **Authentication > Sign-in method > Google**.
5. Create a Firestore database.
6. Publish [`firestore.rules`](firestore.rules).
7. Add the local and production hostnames under **Authentication > Settings > Authorized domains**.

The app uses one shared Firestore document:

```text
shared/schedule
```

The document contains schedule settings (including leave allowances and any FCM tokens), date overrides, notes, the activity feed (latest 100 entries), and sync metadata. Firestore listeners make updates from another signed-in device appear automatically.

### Access model

- Only the two Google accounts allowlisted in `firestore.rules` can read or write `shared/schedule`; everyone else (including anonymous sign-ins) is denied, as is every other document.
- Signed out, the app works from on-device data; each person signs in with Google once to sync.

The Firebase web configuration is necessarily visible to browsers. Protect the project with Firebase Authentication and Firestore Security Rules; do not put server credentials or service-account keys in this repository.

### Sign-in troubleshooting

The account panel always shows the exact state — "Not signed in — on-device only", "Signed in · Syncing…", or "Signed in · Synced HH:MM" — and any sign-in failure is shown inline with its Firebase error code. Common causes:

- **`auth/unauthorized-domain`** — the site's hostname is not allowlisted. In the Firebase console go to **Authentication > Settings > Authorized domains** and add both the production hostname (e.g. `tmashee.github.io`) and `localhost` for local testing.
- **`auth/operation-not-allowed`** — the Google provider is off. Enable **Authentication > Sign-in method > Google** (and **Anonymous**, which the app uses before sign-in).
- **`auth/popup-blocked` / popup does nothing on iPhone** — iOS Safari and in-app browsers often block auth popups. The app automatically falls back to a full-page redirect to Google and completes sign-in on return; just tap **Continue with Google** again if the first attempt is blocked.
- **A second Google popup appears** — older builds linked the anonymous session to Google, which could demand a second sign-in and hang. Current builds sign in directly (the anonymous session is replaced), so exactly one Google popup/redirect happens, and the panel follows `onAuthStateChanged` immediately.
- **`auth/network-request-failed`** — no connection to Google; check the network and retry.
- **Installed to the iOS Home Screen** — sign in once in Safari first if the installed app keeps returning signed out, then open the Home Screen app and sign in there; iOS keeps web-app storage separate from Safari's. The sync line in the account panel tells you definitively whether that copy is signed in and synced.

## Data and offline behavior

Schedule settings, date overrides, notes, calendar visibility, and theme preference are also stored in the browser's `localStorage`. This allows the UI to load immediately and preserves device preferences between visits.

Cloud sync requires a working Firebase connection. If a user is anonymous, changes remain local until they sign in with Google and can be saved to the shared document.

## Deploy

Deploy the repository contents as static files. GitHub Pages is supported, and the app can also be hosted by Netlify, Cloudflare Pages, an object-storage website host, or another HTTPS static host.

After deployment:

1. Add the deployed hostname to Firebase Authentication's authorized domains.
2. Open the deployed URL and verify that Google sign-in and Firestore sync work for both allowlisted accounts.
3. Publish `firestore.rules` whenever the rules change (below).

The service worker is network-first for HTML and cache-first only for versioned assets (`?v=N` in `index.html`/`app.js` imports); bump the version and the cache name in [`sw.js`](sw.js) together on each release so clients never mix a new shell with stale assets.

## Tests

```sh
node test/shifts.test.mjs
node test/features.test.mjs
```

Checks the pattern logic against known dates (Intel nights 21–23 Dec 2026, Pfizer days 23–24 Dec 2026, both off 25–26 Dec 2026, 86 both-off days in 2027).

## Security note — publish the tightened rules

`firestore.rules` restricts `shared/schedule` to an email allowlist (the two people's Google accounts) and denies everything else. **The real addresses are kept out of this public repo** — the file has `PERSON_ONE@example.com` / `PERSON_TWO@example.com` placeholders. Before publishing, replace them with the real Google account addresses in the Firebase console copy (or a local copy you do not commit).

Publishing needs the Firebase project owner's account (it cannot be done from this repo alone). Either:

- Firebase console > Firestore Database > Rules: paste the contents of `firestore.rules` and click **Publish**, or
- with the Firebase CLI logged in as the project owner: `firebase deploy --only firestore:rules` (uses `firebase.json`).

Until the new rules are published, the old rules remain live: any authenticated user can read the shared calendar and any Google account can write it. After publishing, anonymous reads stop working — both people sign in with Google once, and signed-out devices keep working from on-device data.

## Notifications

Live now, no extra setup:

- In-app: toast and bell badge when a partner edit arrives via the Firestore listener.
- Browser notifications (account panel > Enable notifications): partner edits, "both off tomorrow", and leave warnings — delivered while Shiftly is open or in a background tab.

Closed-app web push is scaffolded but needs two Firebase console steps before it can send:

1. Firebase console > Project settings > Cloud Messaging > Web configuration: generate a Web Push certificate and paste the public (VAPID) key into `FCM_VAPID_KEY` at the top of `app.js`. The app then registers each device's FCM token into `settings.fcmTokens` in the shared document, and `sw.js` already handles incoming pushes.
2. A sender: a Cloud Function (e.g. on update of `shared/schedule`) that reads `settings.fcmTokens` and sends via FCM to the other person's tokens. Without this, nothing sends pushes when the app is closed — the app does not pretend otherwise.

Note: iOS web push requires the PWA to be installed to the Home Screen (iOS 16.4+).
