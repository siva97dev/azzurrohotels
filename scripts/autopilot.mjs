import fs from 'node:fs';
import path from 'node:path';
import { buildSync } from 'esbuild';

// Load key from env or .env.local (never hardcoded)
function loadApiKey() {
  if (process.env.HOTEL_API_KEY) return process.env.HOTEL_API_KEY.trim();
  if (process.env.VITE_HOTEL_API_KEY) return process.env.VITE_HOTEL_API_KEY.trim();
  const envPath = path.resolve(process.cwd(), '.env.local');
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, 'utf8');
    const match = raw.match(/^VITE_HOTEL_API_KEY=(.+)$/m);
    if (match) return match[1].trim();
  }
  return '';
}

const API_KEY = loadApiKey();
if (!API_KEY) {
  console.error('Missing HOTEL_API_KEY or VITE_HOTEL_API_KEY in environment / .env.local');
  process.exit(1);
}

const BASE_URL = process.env.HOTEL_BASE_URL || 'https://ai-interview.azzurrohotels.com:3007/api/hotel/v1';

// Bundle the exact TypeScript engine modules on-the-fly so Node executes identical logic to the React UI
const outDir = path.resolve(process.cwd(), 'node_modules/.cache/autopilot');
fs.mkdirSync(outDir, { recursive: true });
const entryTs = path.join(outDir, 'entry.ts');
const bundleJs = path.join(outDir, 'bundle.mjs');

fs.writeFileSync(
  entryTs,
  `
export { LiveHotelApiClient } from ${JSON.stringify(path.resolve(process.cwd(), 'src/engine/rateLimitedClient.ts'))};
export { parseBookingConstraints } from ${JSON.stringify(path.resolve(process.cwd(), 'src/engine/commentParser.ts'))};
export { planRoomAllocations, isActiveOccupancyStatus, isCancelledOrDoneStatus } from ${JSON.stringify(path.resolve(process.cwd(), 'src/engine/roomAllocator.ts'))};
export { planCleaningDispatches, planNextRepairDispatch } from ${JSON.stringify(path.resolve(process.cwd(), 'src/engine/scheduler.ts'))};
export { classifyAndDraftReply, parseNoticeHeuristics } from ${JSON.stringify(path.resolve(process.cwd(), 'src/engine/messageResponder.ts'))};
export { parseHotelMinutes } from ${JSON.stringify(path.resolve(process.cwd(), 'src/engine/timeUtils.ts'))};
`
);

buildSync({
  entryPoints: [entryTs],
  outfile: bundleJs,
  bundle: true,
  platform: 'node',
  format: 'esm',
});

const engine = await import('file://' + bundleJs.replace(/\\/g, '/'));
const {
  LiveHotelApiClient,
  parseBookingConstraints,
  planRoomAllocations,
  isActiveOccupancyStatus,
  isCancelledOrDoneStatus,
  planCleaningDispatches,
  planNextRepairDispatch,
  classifyAndDraftReply,
  parseNoticeHeuristics,
} = engine;

const client = new LiveHotelApiClient(BASE_URL, API_KEY);

const overrides = {
  autoPilot: true,
  autoAssign: true,
  autoClean: true,
  autoRepair: true,
  autoReply: true,
  maxCleaners: 2,
  maxRepairWorkers: 1,
  blockedRooms: [],
  blockedFloors: [],
  avoidFloor1ForNonStepFree: true,
  maxFloorForChildren: null,
};

let eventCursor = 0;
const processedEventIds = new Set();
const cancelledBookingIds = new Set();
const locallyModifiedBookingIds = new Set();
const repliedMessageIds = new Set();
const pendingCleanRooms = new Set();
const pendingRepairRooms = new Set();
const lastRepairFinishedAt = new Map();

const bookings = {};
const dirtyRooms = {};
const messages = [];
const repairs = [];
let lastBookingsSync = 0;

function toMins(t) {
  return engine.parseHotelMinutes(t) ?? -1;
}

function log(hotelTime, tag, msg) {
  console.log(`[${hotelTime}] [${tag}] ${msg}`);
}

async function tick() {
  const status = await client.getStatus();
  const hotelTime = status.hotel_time || '06:00';
  const finished = Boolean(status.finished || status.day_finished || status.status === 'finished');

  const roomsRes = await client.getRooms();
  const rooms = roomsRes.rooms;

  if (Object.keys(bookings).length === 0 || Date.now() - lastBookingsSync > 25000) {
    const bRes = await client.getBookings();
    lastBookingsSync = Date.now();
    for (const b of bRes.bookings) {
      const existing = bookings[b.booking_id];
      if (!existing) {
        bookings[b.booking_id] = { ...b, _parsedConstraints: parseBookingConstraints(b) };
      } else if (!locallyModifiedBookingIds.has(b.booking_id) && !isCancelledOrDoneStatus(existing.status)) {
        bookings[b.booking_id] = {
          ...existing,
          ...b,
          room: existing.room ?? b.room,
          status: existing.status === 'arrived' || existing.status === 'checked_in' ? existing.status : b.status,
          _parsedConstraints: existing._parsedConstraints || parseBookingConstraints(b),
        };
      }
    }
  }

  for (const r of rooms) {
    if (!r.clean && !dirtyRooms[r.room]) {
      dirtyRooms[r.room] = { room: r.room, dirty_since: hotelTime };
    }
    if (r.clean) {
      delete dirtyRooms[r.room];
      pendingCleanRooms.delete(r.room);
    }
    if (r.occupied_by && bookings[r.occupied_by]) {
      bookings[r.occupied_by] = {
        ...bookings[r.occupied_by],
        room: r.room,
        status: 'checked_in',
      };
    }
  }

  // Drain events
  for (let p = 0; p < 5; p++) {
    const evRes = await client.getEvents(eventCursor);
    const batch = evRes.events || [];
    if (batch.length === 0) break;

    for (const ev of batch) {
      const evKey = String(ev.event_id);
      if (typeof ev.seq === 'number' && ev.seq > eventCursor) eventCursor = ev.seq;
      if (processedEventIds.has(evKey)) continue;
      processedEventIds.add(evKey);

      const d = ev.data || {};
      switch (ev.type) {
        case 'booking.created': {
          const raw = d.booking || d;
          if (raw.booking_id) {
            const wasCancelled = cancelledBookingIds.has(raw.booking_id);
            const existing = bookings[raw.booking_id];
            bookings[raw.booking_id] = {
              ...raw,
              status: wasCancelled ? 'cancelled' : existing?.status || raw.status || 'expected',
              room: wasCancelled ? null : existing?.room ?? raw.room ?? null,
              _parsedConstraints: parseBookingConstraints(raw),
            };
            log(ev.occurred_at, 'EVENT', `booking.created ${raw.booking_id} (${raw.guest})`);
          }
          break;
        }
        case 'booking.changed': {
          const bId = String(d.booking_id || '');
          if (bookings[bId]) {
            const changes = d.changes || d;
            bookings[bId] = { ...bookings[bId], ...changes };
            bookings[bId]._parsedConstraints = parseBookingConstraints(bookings[bId]);
            locallyModifiedBookingIds.add(bId);
            log(ev.occurred_at, 'EVENT', `booking.changed ${bId}`);
          }
          break;
        }
        case 'booking.cancelled': {
          const bId = String(d.booking_id || '');
          cancelledBookingIds.add(bId);
          if (bookings[bId]) {
            bookings[bId] = { ...bookings[bId], status: 'cancelled', room: null };
            locallyModifiedBookingIds.add(bId);
          }
          log(ev.occurred_at, 'EVENT', `booking.cancelled ${bId}`);
          break;
        }
        case 'guest.arrived': {
          const bId = String(d.booking_id || '');
          if (bookings[bId]) {
            const liveRm = rooms.find((r) => r.occupied_by === bId);
            bookings[bId] = {
              ...bookings[bId],
              status: liveRm ? 'checked_in' : 'arrived',
              room: liveRm ? liveRm.room : bookings[bId].room,
              _arrivedAt: ev.occurred_at,
            };
            locallyModifiedBookingIds.add(bId);
            log(ev.occurred_at, 'EVENT', `guest.arrived ${bId} (${bookings[bId].guest})`);
          }
          break;
        }
        case 'guest.checked_out': {
          const bId = String(d.booking_id || '');
          const roomNum = Number(d.room || bookings[bId]?.room || 0);
          if (bookings[bId]) {
            bookings[bId] = { ...bookings[bId], status: 'checked_out', room: null };
            locallyModifiedBookingIds.add(bId);
          }
          if (roomNum) dirtyRooms[roomNum] = { room: roomNum, dirty_since: ev.occurred_at };
          log(ev.occurred_at, 'EVENT', `guest.checked_out ${bId} Room ${roomNum}`);
          break;
        }
        case 'message.received': {
          const msgId = String(d.message_id || '');
          if (msgId && !messages.some((m) => m.message_id === msgId)) {
            messages.push({
              message_id: msgId,
              booking_id: String(d.booking_id || ''),
              text: String(d.text || ''),
              received_at: ev.occurred_at,
              replied: false,
            });
            log(ev.occurred_at, 'EVENT', `message.received ${msgId}: "${String(d.text).slice(0, 70)}"`);
          }
          break;
        }
        case 'cleaning.finished': {
          const roomNum = Number(d.room || 0);
          delete dirtyRooms[roomNum];
          pendingCleanRooms.delete(roomNum);
          log(ev.occurred_at, 'CLEAN', `cleaning.finished Room ${roomNum}`);
          break;
        }
        case 'repair.finished': {
          const roomNum = Number(d.room || 0);
          pendingRepairRooms.delete(roomNum);
          const finMins = toMins(ev.occurred_at);
          if (finMins > (lastRepairFinishedAt.get(roomNum) ?? -1)) {
            lastRepairFinishedAt.set(roomNum, finMins);
          }
          for (const r of repairs) {
            if (r.room === roomNum && r.status !== 'done') {
              r.status = 'done';
              r.finished_at = ev.occurred_at;
            }
          }
          log(ev.occurred_at, 'REPAIR', `repair.finished Room ${roomNum}`);
          break;
        }
        case 'notice': {
          const text = String(d.text || '');
          log(ev.occurred_at, 'NOTICE', text);
          const parsed = parseNoticeHeuristics(text);
          for (const act of parsed.actions) {
            if (act.kind === 'block_floor') {
              const fl = Number(act.payload.floor);
              if (!overrides.blockedFloors.includes(fl)) {
                overrides.blockedFloors.push(fl);
                log(hotelTime, 'NOTICE-ACTION', `Blocked Floor ${fl}`);
              }
            } else if (act.kind === 'block_room') {
              const rm = Number(act.payload.room);
              if (!overrides.blockedRooms.includes(rm)) {
                overrides.blockedRooms.push(rm);
                log(hotelTime, 'NOTICE-ACTION', `Blocked Room ${rm}`);
              }
            } else if (act.kind === 'set_cleaners') {
              overrides.maxCleaners = Number(act.payload.maxCleaners);
              log(hotelTime, 'NOTICE-ACTION', `Set maxCleaners = ${overrides.maxCleaners}`);
            } else if (act.kind === 'set_child_max_floor') {
              overrides.maxFloorForChildren = Number(act.payload.maxFloor);
              log(hotelTime, 'NOTICE-ACTION', `Set maxFloorForChildren = ${overrides.maxFloorForChildren}`);
            }
          }
          break;
        }
      }
    }

    if (typeof evRes.next === 'number') eventCursor = Math.max(eventCursor, evRes.next);
    if (batch.length < 50) break;
  }

  // 1. Reply to unreplied messages
  for (const msg of messages) {
    if (msg.replied || repliedMessageIds.has(msg.message_id)) continue;
    const analysis = classifyAndDraftReply(msg, bookings[msg.booking_id], rooms);
    try {
      await client.replyMessage({
        message_id: msg.message_id,
        text: analysis.draftReply,
        topics: analysis.topics,
        escalate: analysis.escalate,
      });
      msg.replied = true;
      repliedMessageIds.add(msg.message_id);
      log(hotelTime, 'REPLY', `${msg.message_id} -> topics=[${analysis.topics.join(',')}] escalate=${analysis.escalate}`);

      if (analysis.needsRepair && analysis.mentionedRoom) {
        const rm = analysis.mentionedRoom;
        const msgMins = toMins(msg.received_at);
        const alreadyRepairedAfter = (lastRepairFinishedAt.get(rm) ?? -1) >= msgMins;
        if (!alreadyRepairedAfter && !repairs.some((r) => r.room === rm && r.status !== 'done')) {
          repairs.push({
            room: rm,
            booking_id: msg.booking_id,
            reason: msg.text.slice(0, 120),
            urgent: analysis.urgentSafety,
            reported_at: hotelTime,
            status: 'queued',
          });
          log(hotelTime, 'REPAIR', `Queued Room ${rm} (urgent=${analysis.urgentSafety})`);
        }
      }
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      if (/already/i.test(errMsg)) {
        msg.replied = true;
        repliedMessageIds.add(msg.message_id);
        log(hotelTime, 'SKIP', `${msg.message_id} already replied`);
      } else {
        log(hotelTime, 'ERROR', `reply ${msg.message_id}: ${errMsg}`);
      }
    }
  }

  // 2. Room allocations
  const recs = planRoomAllocations(rooms, bookings, overrides, repairs);
  for (const rec of recs) {
    if (rec.recommended_room === null) continue;
    try {
      await client.assignRoom(rec.booking_id, rec.recommended_room);
      locallyModifiedBookingIds.add(rec.booking_id);
      const prevRoom = bookings[rec.booking_id]?.room;
      bookings[rec.booking_id].room = rec.recommended_room;
      if (prevRoom && prevRoom !== rec.recommended_room) {
        const oldR = rooms.find((r) => r.room === prevRoom);
        if (oldR && oldR.occupied_by === rec.booking_id) oldR.occupied_by = null;
      }
      if (isActiveOccupancyStatus(bookings[rec.booking_id].status)) {
        const newR = rooms.find((r) => r.room === rec.recommended_room);
        if (newR) newR.occupied_by = rec.booking_id;
      }
      log(hotelTime, 'ASSIGN', `${rec.booking_id} (${bookings[rec.booking_id].guest}) -> Room ${rec.recommended_room} (${rec.reason})`);
    } catch (e) {
      log(hotelTime, 'ERROR', `assign ${rec.booking_id}: ${e instanceof Error ? e.message : e}`);
    }
  }

  // 3. Cleaning dispatches
  const cleanPlans = planCleaningDispatches(
    rooms,
    bookings,
    dirtyRooms,
    overrides,
    hotelTime,
    pendingCleanRooms
  );
  for (const plan of cleanPlans) {
    pendingCleanRooms.add(plan.room);
    try {
      await client.cleanRoom(plan.room);
      const rm = rooms.find((r) => r.room === plan.room);
      if (rm) rm.cleaner_inside = true;
      log(hotelTime, 'CLEAN', `Dispatched cleaner -> Room ${plan.room} (${plan.reason})`);
    } catch (e) {
      pendingCleanRooms.delete(plan.room);
      log(hotelTime, 'ERROR', `clean ${plan.room}: ${e instanceof Error ? e.message : e}`);
    }
  }

  // 4. Repair dispatch
  const nextRepair = planNextRepairDispatch(repairs, rooms, overrides, pendingRepairRooms);
  if (nextRepair) {
    pendingRepairRooms.add(nextRepair.room);
    try {
      await client.repairRoom(nextRepair.room);
      nextRepair.status = 'in_progress';
      nextRepair.started_at = hotelTime;
      log(hotelTime, 'REPAIR', `Dispatched repair -> Room ${nextRepair.room} (${nextRepair.reason})`);
    } catch (e) {
      pendingRepairRooms.delete(nextRepair.room);
      log(hotelTime, 'ERROR', `repair ${nextRepair.room}: ${e instanceof Error ? e.message : e}`);
    }
  }

  if (finished) {
    log(hotelTime, 'SYSTEM', 'Hotel day finished (22:00). Exiting cleanly.');
    process.exit(0);
  }
}

console.log(`Starting Azzurro Hotel Autopilot against ${BASE_URL}`);
const keepAlive = setInterval(() => {}, 30000);
let tickCount = 0;

async function runLoop() {
  try {
    await Promise.race([
      tick(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Tick timed out after 25s')), 25000)
      ),
    ]);
    tickCount += 1;
    if (tickCount % 12 === 0) {
      const dirtyCount = Object.keys(dirtyRooms).length;
      const reqs = client.getRequestCount();
      console.log(`[HEARTBEAT] tick=${tickCount} reqs=${reqs} dirtyTracked=${dirtyCount} cursor=${eventCursor}`);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('Tick error:', msg);
    if (/hotel day is over/i.test(msg)) {
      console.log('Hotel day ended. Exiting cleanly.');
      process.exit(0);
    }
  }
  setTimeout(runLoop, 2500);
}

process.on('exit', (code) => {
  clearInterval(keepAlive);
  console.log(`Autopilot exiting with code ${code}`);
});

void runLoop();
