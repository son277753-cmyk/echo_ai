# Echo AI

Echo is an intelligent personal productivity and information management platform. It keeps your **tasks** and **notes** in one calm place and helps you decide **what to do next**, without becoming complicated.

Everything runs locally: the intelligence layer is plain JavaScript with no external AI service, no API keys and no network calls, so your data never leaves your machine.

## Quick start

Requires **Node.js 22.13+**. It uses the built-in `node:sqlite`, so there is no native build step.

```bash
npm install
npm run seed     # optional: demo account with two weeks of history
npm start        # http://localhost:3000
```

Demo login (after `npm run seed`): `demo@echo.local` / `demo-password`. You can also create your own account from the sign-in page.

| Script | What it does |
|---|---|
| `npm start` | Start the server (`PORT`, `DATA_DIR` / `DB_FILE` env vars optional) |
| `npm run dev` | Start with auto-reload |
| `npm test` | Run the API and intelligence test suite (`node:test`) |
| `npm run seed` | Create or reset the demo account |

## Features

| Requirement | How Echo meets it |
|---|---|
| **Authentication** | Register and log in. Passwords are hashed with scrypt; sessions are random bearer tokens stored only as SHA-256 hashes, expire after 30 days, and can be revoked on logout. Login and registration are rate-limited. |
| **Dashboard** | Greeting, key numbers (open, due today, overdue, done this week, streak), a *What to do next* card, today's and overdue tasks, upcoming deadlines, a 7-day completion chart, insights and recent notes. |
| **Task management** | Create, edit, delete and complete tasks, with title, details, category, priority, due date, time estimate and tags. Quick-add takes plain language ("Call the dentist tomorrow"). |
| **Search** | Smart search across tasks *and* notes (see below), from the top bar or the Search page. |
| **Analytics** | Completion rate, week-over-week trend, on-time rate, average time to finish, streak, completions per day (7/14/30/90-day ranges), by category, by priority, by weekday, plus written insights. Every chart has a table view. |
| **Data persistence** | SQLite database file (`data/echo.db` by default), WAL mode, foreign keys. A test restarts the app and checks the data survives. |
| **Responsive design** | Sidebar layout on desktop; on phones a bottom tab bar, stacked cards and full-width forms. Follows the system light/dark setting. |
| **API** | REST/JSON API with 21 endpoints (listed below). |

## The intelligence layer

The challenge asked for at least one intelligent feature. Echo implements **three** of the four options, and they share one NLP core (`src/intelligence/`).

### 1. Smart search: understands meaning, not just words (`search.js`)

A query is interpreted in three layers:

1. **Intent parsing.** Phrases become structured filters: `overdue`, `due today`, `tomorrow`, `this week`, `next week`, `urgent` / `high priority`, `completed`, `open`, `tasks`, `notes about …`.
2. **Lexical relevance.** BM25 ranking over stemmed tokens. Typos are tolerated by matching character trigrams (`meetng` finds *meeting*).
3. **Semantic relevance.** The query and each document are projected into a concept space: categories such as finance, health and work, plus finer concepts such as medical, fitness, bills and communication. Results are ranked by cosine similarity in that space. So `money stuff` finds *Pay electricity bill* and *Budget plan 2027* without sharing a single word, and `doctor` finds *Book dentist appointment* ahead of a running routine.

Each result shows **why** it matched (keywords, similar spelling, related concept, matched filter), and the UI shows how the query was understood.

### 2. Automated classification (`classifier.js`)

Each new task or note is categorised automatically into Work, Finance, Health, Learning, Home, Shopping, Social, Travel, Ideas or General. The form shows a confidence score and alternative categories as you type.

- **Lexicon prior:** works from the very first item.
- **Personal learning:** when you change a category by hand, Echo learns from it. Words you have filed under a category outweigh the generic lexicon. For example, after a few "Rollout …" tasks filed as Work, "Rollout dry run" becomes Work even though "run" usually means Health.
- **Priority and due-date suggestions** from wording: "ASAP" gives *urgent*, "tomorrow" or "by Friday" give a due date, "someday" gives *low*.

Items keep `category_source = auto | manual`. Auto-categorised items are re-classified when edited; manual choices are never overwritten.

### 3. Recommendation engine (`recommender.js`)

Ranks open tasks with a transparent, additive score:

- **Urgency:** overdue, due today, tomorrow or within 3 or 7 days.
- **Importance:** priority.
- **Effort:** quick wins under 15 or 30 minutes.
- **Staleness:** tasks waiting 14+ days.
- **Balance:** categories with no completions in the last week.

Each recommendation lists its reasons, and the dashboard adds a one-line focus statement. **Plan my time** (15 min / 30 min / 1 h / 2 h) packs the best-ranked tasks into the time you have.

## API

All endpoints except auth, `meta` and `health` require `Authorization: Bearer <token>`.

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/auth/register` | `{name, email, password}` → `{token, user}` |
| POST | `/api/auth/login` | `{email, password}` → `{token, user}` |
| POST | `/api/auth/logout` | Revoke the current session |
| GET | `/api/auth/me` | Current user |
| GET | `/api/tasks` | List tasks (`?status=todo\|done&category=&priority=`) |
| POST | `/api/tasks` | Create; category, priority and due date are inferred when omitted |
| GET | `/api/tasks/:id` | Get one task |
| PATCH | `/api/tasks/:id` | Update any field |
| POST | `/api/tasks/:id/complete` | Complete (`{done:false}` reopens) |
| DELETE | `/api/tasks/:id` | Delete |
| GET / POST | `/api/notes` | List / create notes (auto-categorised) |
| PATCH / DELETE | `/api/notes/:id` | Update / delete a note |
| GET | `/api/search?q=` | Smart search across tasks and notes |
| POST | `/api/classify` | `{text}` → category, confidence, suggested priority and due date |
| GET | `/api/recommendations?minutes=` | Ranked next actions, plus an optional time-boxed plan |
| GET | `/api/analytics?days=` | Statistics and insights |
| GET | `/api/dashboard` | Everything the dashboard needs in one call |
| GET | `/api/meta`, `/api/health` | Categories and priorities; liveness |

Example:

```bash
TOKEN=$(curl -s -X POST localhost:3000/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"demo@echo.local","password":"demo-password"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
curl -s -G localhost:3000/api/search --data-urlencode 'q=urgent work due this week' -H "Authorization: Bearer $TOKEN"
```

## Project structure

```
src/
  server.js            entry point (port, database path, graceful shutdown)
  app.js               Express app: validation, routes, error handling
  db.js                SQLite schema and connection
  auth.js              password hashing, sessions, rate limiting
  analytics.js         statistics and insights
  intelligence/
    text.js            tokeniser, stemmer, trigram similarity, concept lexicon
    search.js          smart search
    classifier.js      automatic categorisation and personal learning
    recommender.js     prioritisation and time planning
    dates.js           date helpers and natural-language due dates
public/                dependency-free single-page front end (HTML/CSS/JS)
scripts/seed-demo.js   demo data
test/api.test.js       end-to-end API and intelligence tests
```

## Design choices

- **Few dependencies.** Express is the only runtime dependency. Storage uses Node's built-in SQLite, and the front end is plain JavaScript with no build step.
- **Explainable intelligence.** Every search result, category and recommendation can say *why*. Nothing is a black box, and the behaviour is deterministic and testable.
- **Privacy.** Each user's data is isolated by `user_id` on every query (covered by a test), and nothing is sent to third parties.
