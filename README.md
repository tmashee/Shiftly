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
- View shared data anonymously and sign in with Google to save changes.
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

- Anonymous authentication is used to read the shared calendar and establish a device identity.
- Google authentication is required to write schedule changes to Firestore.
- The rules in `firestore.rules` allow authenticated reads and restrict writes to the Google provider.

The Firebase web configuration is necessarily visible to browsers. Protect the project with Firebase Authentication and Firestore Security Rules; do not put server credentials or service-account keys in this repository.

## Data and offline behavior

Schedule settings, date overrides, notes, calendar visibility, and theme preference are also stored in the browser's `localStorage`. This allows the UI to load immediately and preserves device preferences between visits.

Cloud sync requires a working Firebase connection. If a user is anonymous, changes remain local until they sign in with Google and can be saved to the shared document.

## Deploy

Deploy the repository contents as static files. GitHub Pages is supported, and the app can also be hosted by Netlify, Cloudflare Pages, an object-storage website host, or another HTTPS static host.

After deployment:

1. Add the deployed hostname to Firebase Authentication's authorized domains.
2. Open the deployed URL and verify that anonymous sign-in, Google sign-in, Firestore sync, and calendar exports work.
3. Keep `firestore.rules` deployed whenever the rules change.

The service worker caches the app shell for repeat visits. Update the cache name in [`sw.js`](sw.js) when a release needs to invalidate an older cached asset set.

## Tests

```sh
node test/shifts.test.mjs
node test/features.test.mjs
```

Checks the pattern logic against known dates (Intel nights 21–23 Dec 2026, Pfizer days 23–24 Dec 2026, both off 25–26 Dec 2026, 86 both-off days in 2027).

## Security note

The current rules let any authenticated user (including anonymous) read `shared/schedule`, and any Google account write it. To restrict writes to specific people, tighten `firestore.rules` to an email allowlist, e.g. `request.auth.token.email in ['you@example.com', 'partner@example.com']`, and publish the updated rules.

## Notifications

Live now, no extra setup:

- In-app: toast and bell badge when a partner edit arrives via the Firestore listener.
- Browser notifications (account panel > Enable notifications): partner edits, "both off tomorrow", and leave warnings — delivered while Shiftly is open or in a background tab.

Closed-app web push is scaffolded but needs two Firebase console steps before it can send:

1. Firebase console > Project settings > Cloud Messaging > Web configuration: generate a Web Push certificate and paste the public (VAPID) key into `FCM_VAPID_KEY` at the top of `app.js`. The app then registers each device's FCM token into `settings.fcmTokens` in the shared document, and `sw.js` already handles incoming pushes.
2. A sender: a Cloud Function (e.g. on update of `shared/schedule`) that reads `settings.fcmTokens` and sends via FCM to the other person's tokens. Without this, nothing sends pushes when the app is closed — the app does not pretend otherwise.

Note: iOS web push requires the PWA to be installed to the Home Screen (iOS 16.4+).
