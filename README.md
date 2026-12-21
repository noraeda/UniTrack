# UniTrack — Student & Friends PWA

Mobile-first, installable Progressive Web App built with plain **HTML, CSS, and vanilla JavaScript** (no build step, no npm) for **GitHub Pages**, backed by **Firebase Authentication** and **Cloud Firestore** (compat SDK `v10.12.2`) with offline persistence.

## Files Included
- `index.html` — App shell, 5-tab bottom navigation, views & bottom-sheet modals
- `style.css` — Light/Dark theme (`prefers-color-scheme`), responsive mobile-first design
- `app.js` — Auth, Firestore sync, dashboard, subjects, calendar, friends, free-time finder, timetable, planner & GPA notes
- `sw.js` — Service Worker with relative paths for GitHub Pages + offline caching
- `manifest.webmanifest` — Installable PWA metadata
- `config.js` — App name, username login domain, signup toggle, colors & Firebase config
- `firestore.rules` — Strict ownership & privacy Security Rules
- `icons/` — `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `icon.svg`

---

## Quick Setup (5 minutes)

### 1. Create a Firebase project
1. Go to [Firebase Console](https://console.firebase.google.com/) and click **Add project**.
2. Open **Build → Authentication → Sign-in method**, enable **Email/Password**, and save.
3. Open **Build → Firestore Database → Create database** (Production mode, pick the region closest to you, e.g. `asia-southeast1` for Singapore/Malaysia).
4. Open **Project settings → General → Your apps → Web (`</>`)**, register a web app (skip Hosting), and copy the `firebaseConfig` object.

### 2. Add your config to `config.js`
Paste your values into `window.APP_CONFIG.firebase` inside `config.js`:
```js
firebase: {
  apiKey: "...",
  authDomain: "...",
  projectId: "...",
  storageBucket: "...",
  messagingSenderId: "...",
  appId: "..."
}
```
Optional flags in `config.js`:
- `appName`: Rename the app anytime (default: `"UniTrack"`).
- `appDomain`: Silent domain appended to usernames (default: `"unitrack.app"`, so username `aina` maps to `aina@unitrack.app`).
- `allowSelfSignup`: Set to `false` if you want to create accounts manually in Firebase Console → Authentication → Add user (`username@unitrack.app`).

### 3. Deploy Firestore Security Rules
1. Go to **Build → Firestore Database → Rules**.
2. Replace everything in the editor with the contents of **`firestore.rules`**.
3. Click **Publish**.

> **Privacy note:** Exact assessment scores/marks live in `privateScores` and GPA memos live in `privateSettings` — both locked exclusively to `ownerUid == request.auth.uid`. Any assessment or planned course marked **Keep private** (`isPrivate: true`) is blocked at the Firestore rules level so friends cannot fetch it even via browser DevTools.

### 4. Host on GitHub Pages
1. Create a GitHub repository (e.g. `unitrack`).
2. Upload **all files and the `icons/` folder** to the **root** of the repository (so `index.html` is at the top level).
3. Go to **Settings → Pages → Build and deployment → Source**: choose **Deploy from a branch** → branch `main`, folder `/ (root)` → **Save**.
4. Wait ~1 minute, then open `https://<your-username>.github.io/<repo-name>/`.
5. **Install as app:**
   - **iPhone / iPad (Safari):** Tap **Share** → **Add to Home Screen**.
   - **Android (Chrome):** Open the app → **More → Install app** (or Chrome's menu → **Add to Home screen**).

---

## Updating the App Later
Whenever you edit `index.html`, `style.css`, or `app.js`, bump `CACHE_NAME` in `sw.js` (e.g. `unitrack-v1.0.1`) so phones pull the newest cached assets smoothly.
