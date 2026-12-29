# ARCHITECTURE.md — Label Keeper

## Mast Platform Context

Label Keeper is a standalone application — not part of the Mast tenant architecture. However, it integrates with Mast tenants as a service: Shir Glassworks admin calls the Label Keeper API for print card sessions.

## Overview

Single-file HTML app for label/tag management.

**Repo:** `stewartdavidp-ship-it/labelkeeper` (prod), `labelkeepertest` (test)
**Firebase project:** `labelkeeper-e8a79`
**RTDB:** `https://labelkeeper-e8a79-default-rtdb.firebaseio.com`
**GCP project:** `labelkeeper-e8a79` (project number `1075204398975`)
**Hosting:** GitHub Pages (`stewartdavidp-ship-it/labelkeeper`)
**API:** Cloud Run `https://labelkeeper-api-1075204398975.us-central1.run.app`

## Deployment

### Client (Label Keeper app)
- GitHub Pages from `main` branch
- Push to `stewartdavidp-ship-it/labelkeeper` → auto-deploys

### API
- Cloud Run service on `labelkeeper-e8a79` GCP project
- Deploy: `cd ~/Developer/labelkeeper-api && bash deploy.sh`
- API key in GCP Secret Manager (`lk-api-key`)

### Test
- Test repo: `stewartdavidp-ship-it/labelkeepertest`
- Test app at: `/Users/davidstewart/Developer/labelkeepertest/`

## Data Model

**Firebase RTDB paths:**
- `/labelkeeper_sync/` — Retired 2026-12 (device sync removed, security finding A9). Closed to all reads and writes.
- `/labelkeeper/{uid}/` — One account's data: sheets, texts, inventory, histories, jobs, lists, settings. The browser keeps the same data in localStorage.

**How a device and its account are combined** (`CLOUD_MERGE` in `index.html`):
- Nothing is dropped just because one side lacks it. Deletions are recorded by date in `deletedItems`, which is kept in both places.
- Sheets, texts and stock counts carry `updatedAt`, set by `noteChanges()` at save time. The newer copy wins.
- Label spots are combined one by one: `spotTimes` holds when each spot was last used (positive) or freed (negative), and `clearedAt` when the whole sheet was reset or split. The latest change to a spot wins; with no record, used wins. Set a whole sheet with `setSheetSpots()`.
- Data from another account is only added after a yes, and nothing is sent before the answer (`cloudStore.paused`).
- Lists are written with a transaction that combines them with what is already in the cloud, so an old open tab can't wipe out newer work.
- Always save through the `save…()` functions. They date-stamp changes and show a warning when a save fails.
- `/labelkeeper_api/sessions/` — Print card sessions

## API Endpoints

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| GET | /health | None | Health check |
| POST | /sessions | API key | Create print card session |
| GET | /sessions/:id | None | Get session data |

## External Integrations

- **Shir Glassworks admin** — Calls POST /sessions for print cards. LK is a dependency.
- **Firebase REST API** — LK client uses API wrappers with Firebase REST fallback.

## Key Patterns

- **Single-file architecture.** All UI in `index.html`, no framework, no build system.
- **Separate API service.** Business logic in `labelkeeper-api` Cloud Run service, client is purely UI.
- **Firebase REST fallback.** Client can operate via Firebase REST API when SDK isn't available.
