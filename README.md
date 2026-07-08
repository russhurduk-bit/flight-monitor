# Flight Monitor

A flight-price monitor with a Telegram bot front-end. Track popular routes, get a rebuilt price snapshot on a schedule, and receive an alert whenever a new all-time-low fare appears.

## Features

- **Telegram bot UI** (`bot.js`) — inline-keyboard flow to create, start, stop and delete monitoring jobs. Pick from popular routes or enter a custom IATA route, choose passenger count, and select depart/return dates via a built-in calendar.
- **Popular route presets** — one-tap setup for common CIS/international routes (Moscow → Tbilisi, Yerevan, Almaty, Istanbul, Dubai, Bangkok, Antalya, St. Petersburg).
- **Dual-source scraping** (`monitor.js`) — pulls fares from both Google Flights and Aviasales, extracts the cheapest options, and attaches screenshots to the report.
- **All-time-low alerts** — each job records its minimum price; a new minimum triggers a highlighted "🔥 new low" message showing the delta and savings.
- **USD/RUB conversion** — live rate via exchangerate-api with a static fallback, so every price is shown in both currencies.
- **CLI management** (`cli.js`) — add/list/start/stop/remove jobs and check status without touching Telegram.
- **Admin allow-list** — only user IDs in `ADMIN_IDS` may operate the bot; reports are posted to a fixed channel.

## Tech stack

- Node.js (no runtime dependencies — uses built-in `fs`, `crypto`, `child_process`)
- Telegram Bot API (called via `curl`)
- External browser helper for headless scraping (see Notes)
- JSON file (`jobs.json`) as the job store

## Setup

```bash
# 1. Install (no npm dependencies, but keeps scripts consistent)
npm install

# 2. Configure environment
cp .env.example .env
# edit .env and set BOT_TOKEN, CHANNEL_ID, ADMIN_IDS

# 3. Load the env vars before running (the code reads process.env)
export $(grep -v '^#' .env | xargs)
```

## Usage

**Run the Telegram bot (long-polling loop):**

```bash
node bot.js
```

Then message the bot with `/start` or `/menu`.

**Run a monitoring pass** (checks every active job once, scrapes fares, sends reports):

```bash
node monitor.js
# or
npm run check
```

Schedule this on cron (e.g. every 30 minutes) for continuous monitoring.

**Manage jobs from the CLI:**

```bash
node cli.js add --from MOW --to EVN --depart 2026-03-30 --return 2026-04-04 --pax 2 --chat <chat_id> --from-city Москва --to-city Ереван
node cli.js list
node cli.js status
node cli.js stop <job-id|all>
node cli.js start <job-id>
node cli.js remove <job-id>
```

## Notes

- **External browser dependency:** `monitor.js` imports a headless-browser helper via `require('/root/browser-pilot/pilot')` and calls `launchBrowser(...)` (Playwright-style `page` API). This helper is **not** included in the repo — provide a compatible module that exports `launchBrowser(profile, opts)` returning `{ context, page }`, or edit the import path to your own scraper.
- **Telegram calls use `curl`:** the Telegram API is invoked through `child_process` + `curl` rather than an HTTP library, so `curl` must be available on the host.
- **Scraping is best-effort:** Google Flights / Aviasales markup changes frequently; the extractors use multiple fallback strategies but may return no results if the sites change or block the request.
- `jobs.json` is the single source of truth for jobs and is shared between `bot.js`, `cli.js` and `monitor.js`.
