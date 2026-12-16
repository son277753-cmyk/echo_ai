# Echo

Echo is a task and note manager with search and statistics. It runs three ways:

- **Android app** (`Echo-1.0.0.apk`)
- **Desktop app** for Windows and Linux
- **Web app** served by a small Node.js server

The Android and desktop apps work fully offline. Accounts and data are stored on the device and nothing is sent anywhere.

## Features

- **Accounts:** register, sign in, sign out. Passwords are hashed (scrypt on the server, PBKDF2 in the apps).
- **Tasks:** create, edit, complete, delete. Each task has a priority, due date, time estimate, tags and category.
- **Notes:** free-text notes with categories, tags and pinning.
- **Today page:** what is due or overdue, what is coming up, a suggested order, a 7-day chart and recent notes.
- **Search** across tasks and notes:
  - Phrases like "overdue", "due this week", "urgent", "done" or "notes about …" act as filters.
  - Misspellings still match ("meetng" finds "meeting").
  - Related words match: "money" finds "Pay electricity bill" and "Budget plan".
- **Automatic categories:** new tasks and notes are filed under Work, Finance, Health, Learning, Home, Shopping, Social, Travel, Ideas or General, based on their words. If you change a category by hand, Echo learns from it. A task title like "Pay rent by Friday" also sets the due date.
- **Suggested order:** open tasks are ranked by due date, priority, estimate and age, with the reasons shown. "Plan a time slot" picks the tasks that fit into 15 min, 30 min, 1 h or 2 h.
- **Stats:**
  - completion rate, week-over-week count, on-time rate, average time to finish, streak
  - completions per day (7 to 90 days), by category, by priority and by weekday
  - each chart has a table view
- Works on phone and desktop screen sizes, in light and dark mode.

Categories, search and suggestions are plain JavaScript in `src/intelligence/`: word lists, stemming, trigram matching, BM25 ranking and simple scoring. No AI service or network access is involved.

## Install

**Android:** copy `Echo-1.0.0.apk` to the phone and open it. Android will ask you to allow installs from that source. Requires Android 8.0 or newer.

**Windows:** unzip `Echo-1.0.0-windows-x64.zip` and run `Echo\Echo.exe`. The app is not code-signed, so SmartScreen may warn the first time; choose *More info → Run anyway*.

**Linux:** extract `Echo-1.0.0-linux-x64.tar.gz` and run `echo/echo`.

Where the apps keep data:
- Android: the app's private storage, removed if you uninstall.
- Windows: `%APPDATA%\Echo`.
- Linux: `~/.config/Echo`.

## Run the web version

Requires Node.js 22.13 or newer.

```bash
npm install
npm start            # http://localhost:3000, data in data/echo.db
npm run seed         # optional demo account: demo@echo.local / demo-password
npm test
```

`PORT`, `DATA_DIR` and `DB_FILE` can be set as environment variables.

## Build the apps

```bash
npm run build:app        # dist/app: front end + bundled API, no server needed
npm run build:desktop    # dist/Echo-<version>-windows-x64.zip and -linux-x64.tar.gz
npm run build:android    # dist/Echo-<version>.apk
```

- **Desktop:** downloads the Electron runtime from GitHub and checks its SHA-256.
- **Android:** needs:
  - JDK 21
  - the Android SDK (platform 37 and build-tools), with `ANDROID_HOME` set
  - Node 24 for the Capacitor CLI

  On first run it creates a signing key in `android/echo-release.jks` and `android/keystore.properties`, which are not committed. Keep a copy: an installed app can only be updated by an APK signed with the same key. Otherwise uninstall the old one first.

## How it fits together

The API (routes, validation, categories, search, suggestions, stats) lives in `src/core/api.js` and does not depend on HTTP or a particular database:

- **Web:** `src/app.js` exposes it over HTTP with Express, storing data in SQLite (`src/core/sqlite-store.js`).
- **Android and desktop:** `client/local.js` runs the same code inside the app, storing data in the WebView's local storage (`src/core/local-store.js`). The front end in `public/` calls it directly instead of making HTTP requests.

```
src/core/          API, storage adapters, password hashing
src/intelligence/  categories, search, suggestions, date parsing
src/analytics.js   statistics
src/app.js         Express server
public/            front end (no framework, no build step)
client/local.js    entry point for the offline app bundle
desktop/main.js    Electron window
android/           Capacitor Android project
scripts/           app builds and demo data
test/              API tests for both the server and the offline mode
```

## HTTP API

All endpoints except register, login, `meta` and `health` require `Authorization: Bearer <token>`.

| Method | Path | |
|---|---|---|
| POST | `/api/auth/register`, `/api/auth/login` | `{name?, email, password}` returns `{token, user}` |
| POST | `/api/auth/logout` | end the session |
| GET | `/api/auth/me` | current user |
| GET, POST | `/api/tasks` | list (`?status=&category=&priority=`), create |
| GET, PATCH, DELETE | `/api/tasks/:id` | read, update, delete |
| POST | `/api/tasks/:id/complete` | mark done (`{done:false}` reopens) |
| GET, POST | `/api/notes` | list, create |
| PATCH, DELETE | `/api/notes/:id` | update, delete |
| GET | `/api/search?q=` | search tasks and notes |
| POST | `/api/classify` | `{text}` returns category, priority and due date |
| GET | `/api/recommendations?minutes=` | suggested order, optional time-slot plan |
| GET | `/api/analytics?days=` | statistics |
| GET | `/api/dashboard` | data for the Today page |
| GET | `/api/meta`, `/api/health` | categories and priorities; health check |
