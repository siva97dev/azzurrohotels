# Azzurro Hotel Autopilot

An autonomous React + TypeScript hotel operations engine and live control dashboard built for the Azzurro Hotels engineering challenge.

## Features

- **Autonomous Operations Loop** (`src/hooks/useHotelAutopilot.ts`):
  - Polls `/status`, `/rooms`, `/bookings`, and `/events?after=cursor` through a rate-limited client (`<= 3.8 req/s`, safely under the `5 req/s` ceiling).
  - Maintains an **event-sourced live booking ledger** so hourly-cached `GET /bookings` snapshots never overwrite real-time check-ins, cancellations, or assignments.
- **Constraint-Aware Room Allocator** (`src/engine/roomAllocator.ts` + `src/engine/commentParser.ts`):
  - Enforces `step_free` (and mobility comments) on Floor 1 (`101–105`).
  - Preserves Floor 1 and `family` (`X05`) inventory by matching exact sizes first and reserving Floor 1 for guests who need it.
  - Parses booking comments for floor preferences, quietness, specific room inclusions/exclusions, cribs/extra space, and companion proximity.
  - Never relocates checked-in guests unless blocked by a notice/override.
- **Housekeeping & Maintenance Schedulers** (`src/engine/scheduler.ts`):
  - Dispatches up to 2 concurrent cleaners (30m/room, 4h SLA), **never** entering occupied rooms, prioritizing arriving guests, scarce Floor 1/family rooms, and oldest dirty rooms.
  - Queues and dispatches the repair person (1 at a time, 45m/job, 2h SLA), prioritizing safety hazards and occupied rooms.
- **Guest Message Responder & Safety Guardrails** (`src/engine/messageResponder.ts` + `src/engine/aiService.ts`):
  - Classifies every applicable topic (`room_problem`, `noise`, `late_arrival`, `early_checkin`, `refund`, `lost_property`, `safety`, `question`).
  - Enforces `escalate = true` **only** for `refund` or `safety`, and runs a strict refund-promise sanitizer so money back is never promised.
  - Works out-of-the-box with deterministic rules + NLP, and optionally integrates **Google Gemini** or **OpenAI** when an API key is provided in Settings.
- **Mid-Day Notice Handling & Manual Override Console** (`src/components/NoticeBanner.tsx`, `HotelFloorGrid.tsx`, `BookingsTable.tsx`):
  - Parses plain-English notices (deadlines, floor closures, room blocks, cleaner shortages) into one-click actions.
  - Allows instant manual `POST /assign`, `POST /clean`, `POST /repair`, `POST /reply`, room/floor blocking, and pausing autopilot at any moment.
- **Built-in Hotel Day Simulator** (`src/engine/simulator.ts`):
  - Run a full simulated 06:00–22:00 day locally with realistic arrivals, checkouts, comments, safety/refund messages, and a mid-day Floor 3 pipe burst notice.

## Running Locally

```bash
npm install
npm run dev
```

Vite automatically proxies `/hotel-api/*` to `https://ai-interview.azzurrohotels.com:3007/api/hotel/v1/*` so the browser UI connects cleanly without CORS issues.

## Running Tests & Build

```bash
npm test
npm run build
```
