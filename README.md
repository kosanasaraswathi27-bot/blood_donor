# RedPulse — Emergency Blood Donor Matching Network

A standalone, static web app (plain HTML/CSS/JS, no build step, no Claude
account or API key needed) implementing the donor–recipient matching MVP:

- Donor registration (blood type + location)
- Urgent request broadcast to compatible, nearby donors
- Donor accept/decline
- Live request status tracking with a running stopwatch (useful for the
  "time the donor-notification loop" judging criterion)
- Donor location is **never** shown to requesters exactly — only a bucketed
  proximity range ("Within 2 km", "Within 5 km", etc.)
- Full blood-type compatibility matrix (not just exact-type matching)

## Run it locally

No build tools required. Either:

1. Open `index.html` directly in a browser, or
2. Serve it (recommended, geolocation needs a secure-ish context in some
   browsers):
   ```bash
   npx serve .
   # or
   python3 -m http.server 8080
   ```

## Deploy it

It's three static files — deploy anywhere that serves static content:

- **GitHub Pages**: push this folder to a repo, enable Pages on the branch.
- **Netlify / Vercel**: drag-and-drop the folder in their dashboard, or
  `netlify deploy` / `vercel` from the CLI. No environment variables needed.
- **Firebase Hosting**: `firebase init hosting` → point public dir here →
  `firebase deploy`.

## How data works right now (demo-mode storage)

Donors and requests are stored in the browser's `localStorage`, and the UI
updates via the `storage` event across tabs on the **same device/browser**.
This is enough to demo the full flow live: open the requester view in one
tab and the donor view in another, register a donor, then broadcast a
request and watch it appear, get accepted, and update in real time.

**It does not sync across different devices** — for that you need a real
backend. The code is structured so this is a small swap:

1. Open `app.js` and find the `Store` object — it's the only place that
   reads/writes data (`Store.donors()`, `Store.saveDonors()`,
   `Store.requests()`, `Store.saveRequests()`).
2. Replace its internals with calls to a real-time backend, e.g. Firebase:
   - `donors` → a Firestore collection or Realtime Database node, with
     `onSnapshot` / `on('value')` firing the same `bus.dispatchEvent(...)`
     used today so the rest of the UI code doesn't need to change.
   - Keep exact donor coordinates in a field only the matching logic reads
     server-side (e.g. a Cloud Function), and only ever send the requester
     a proximity bucket — don't just hide it in the client, since a
     browser devtools user could still read it. The MVP here computes
     proximity client-side for the demo; a production build should do the
     match + bucketing server-side so raw coordinates never reach the
     requester's browser at all.
3. For push notifications to donors (Twilio / Web Push), add the call
   inside the same block in `requestForm`'s submit handler where donors are
   matched — that's the single point where "who got notified" is decided.

## Blood type compatibility

Uses the standard donor → compatible-recipient matrix (e.g. O- can donate
to everyone, AB+ can only donate to AB+, etc.) rather than exact-type
matching only, so the donor pool for a request is realistic.

## Notes for your demo

- Register 2–3 donors first (some with location enabled, some without) to
  show both a proximity-ranked match and the "location unavailable"
  fallback.
- Broadcast a request compatible with at least one of them.
- Switch to the donor view, accept the request, and point out the
  requester's timeline and stopwatch updating live.
- Point out that the donor card on the requester side only ever shows a
  distance bucket, never coordinates or an address.
