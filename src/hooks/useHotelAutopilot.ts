import { useCallback, useEffect, useRef, useState } from 'react';
import {
  analyzeBookingWithAi,
  analyzeMessageWithAi,
  analyzeNoticeWithAi,
} from '../engine/aiService';
import { parseBookingConstraints } from '../engine/commentParser';
import { classifyAndDraftReply, parseNoticeHeuristics } from '../engine/messageResponder';
import {
  HotelApiClient,
  LiveHotelApiClient,
} from '../engine/rateLimitedClient';
import { parseHotelMinutes } from '../engine/timeUtils';
import {
  isActiveOccupancyStatus,
  isCancelledOrDoneStatus,
  planRoomAllocations,
} from '../engine/roomAllocator';
import {
  planCleaningDispatches,
  planNextRepairDispatch,
} from '../engine/scheduler';
import { HotelSimulatorClient, SimulatorScoreSummary } from '../engine/simulator';
import {
  AiConfig,
  Booking,
  ConnectionMode,
  DecisionLogEntry,
  DirtyRoomTracker,
  GuestMessage,
  HotelEvent,
  HotelRuntimeState,
  NoticeItem,
  PolicyOverrides,
  RepairTicket,
  ReplyTopic,
  RoomState,
} from '../types/hotel';

const DEFAULT_OVERRIDES: PolicyOverrides = {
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

const INITIAL_ROOMS: RoomState[] = Array.from({ length: 20 }, (_, idx) => {
  const floor = Math.floor(idx / 5) + 1;
  const unit = (idx % 5) + 1;
  const room = floor * 100 + unit;
  const type = unit <= 2 ? 'single' : unit <= 4 ? 'double' : 'family';
  return {
    room,
    floor,
    type,
    occupied_by: null,
    clean: true,
    cleaner_inside: false,
  };
});

function createInitialState(): HotelRuntimeState {
  return {
    connected: false,
    mode: 'simulator',
    dayFinished: false,
    hotelTime: '06:00',
    eventCursor: 0,
    rooms: INITIAL_ROOMS,
    bookings: {},
    events: [],
    messages: [],
    notices: [],
    repairs: [],
    dirtyRooms: {},
    logs: [],
    lastBookingsSyncReal: 0,
    lastError: null,
    requestCount: 0,
  };
}

function makeLog(
  hotelTime: string,
  category: DecisionLogEntry['category'],
  message: string,
  details?: string
): DecisionLogEntry {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    real_time: new Date().toLocaleTimeString(),
    hotel_time: hotelTime,
    category,
    message,
    details,
  };
}

export function useHotelAutopilot() {
  const [state, setState] = useState<HotelRuntimeState>(createInitialState);
  const [overrides, setOverrides] = useState<PolicyOverrides>(DEFAULT_OVERRIDES);
  const [aiConfig, setAiConfig] = useState<AiConfig>({
    provider: 'none',
    apiKey: '',
    model: 'gemini-2.0-flash',
  });
  const [simSpeed, setSimSpeed] = useState<number>(4);
  const [simPaused, setSimPaused] = useState<boolean>(false);
  const [simScore, setSimScore] = useState<SimulatorScoreSummary | null>(null);

  const clientRef = useRef<HotelApiClient | null>(null);
  const simRef = useRef<HotelSimulatorClient | null>(null);
  const stateRef = useRef<HotelRuntimeState>(state);
  const overridesRef = useRef<PolicyOverrides>(overrides);
  const aiConfigRef = useRef<AiConfig>(aiConfig);

  stateRef.current = state;
  overridesRef.current = overrides;
  aiConfigRef.current = aiConfig;

  // In-flight deduplication guards across async poll cycles
  const busyTickRef = useRef(false);
  const inFlightMessagesRef = useRef(new Set<string>());
  const repliedMessageIdsRef = useRef(new Set<string>());
  const pendingCleanRoomsRef = useRef(new Set<number>());
  const pendingRepairRoomsRef = useRef(new Set<number>());
  const locallyModifiedBookingIdsRef = useRef(new Set<string>());
  const processedEventIdsRef = useRef(new Set<string>());
  const cancelledBookingIdsRef = useRef(new Set<string>());

  const appendLog = useCallback(
    (
      hotelTime: string,
      category: DecisionLogEntry['category'],
      message: string,
      details?: string
    ) => {
      const entry = makeLog(hotelTime, category, message, details);
      setState((prev) => ({
        ...prev,
        logs: [entry, ...prev.logs].slice(0, 250),
      }));
    },
    []
  );

  const runAutomationCycle = useCallback(
    async (
      client: HotelApiClient,
      snapshot: HotelRuntimeState,
      currentOverrides: PolicyOverrides,
      currentAi: AiConfig
    ) => {
      if (!currentOverrides.autoPilot || snapshot.dayFinished) return;

      let workingBookings = { ...snapshot.bookings };
      let workingRooms = snapshot.rooms.map((r) => ({ ...r }));
      let workingRepairs = [...snapshot.repairs];
      const workingDirty = { ...snapshot.dirtyRooms };

      // 1. Messages: classify & draft/reply (safety < 30m SLA!)
      const unreplied = snapshot.messages
        .filter((m) => !m.replied && !repliedMessageIdsRef.current.has(m.message_id))
        .sort((a, b) => (a.urgent_safety === b.urgent_safety ? 0 : a.urgent_safety ? -1 : 1));

      for (const msg of unreplied) {
        if (inFlightMessagesRef.current.has(msg.message_id)) continue;
        inFlightMessagesRef.current.add(msg.message_id);

        try {
          const booking = workingBookings[msg.booking_id];
          const analysis = await analyzeMessageWithAi(msg, booking, workingRooms, currentAi);

          // Queue repair if room_problem or safety on a room (skip if already repaired after message)
          if (analysis.needsRepair && analysis.mentionedRoom) {
            const roomNum = analysis.mentionedRoom;
            const msgMins = parseHotelMinutes(msg.received_at) ?? 0;
            const alreadyHandled = workingRepairs.some(
              (r) =>
                r.room === roomNum &&
                (r.status !== 'done' || (parseHotelMinutes(r.finished_at) ?? -1) >= msgMins)
            );
            if (!alreadyHandled) {
              const ticket: RepairTicket = {
                room: roomNum,
                booking_id: msg.booking_id,
                reason: msg.text.slice(0, 120),
                urgent: analysis.urgentSafety,
                reported_at: snapshot.hotelTime,
                status: 'queued',
              };
              workingRepairs.push(ticket);
              setState((prev) => ({
                ...prev,
                repairs: prev.repairs.some((r) => r.room === roomNum && r.status !== 'done')
                  ? prev.repairs
                  : [...prev.repairs, ticket],
              }));
              appendLog(
                snapshot.hotelTime,
                'repair',
                `Queued repair for Room ${roomNum}`,
                analysis.urgentSafety ? 'Safety urgent' : 'Guest reported room issue'
              );
            }
          }

          if (currentOverrides.autoReply) {
            await client.replyMessage({
              message_id: msg.message_id,
              text: analysis.draftReply,
              topics: analysis.topics,
              escalate: analysis.escalate,
            });
            repliedMessageIdsRef.current.add(msg.message_id);
            setState((prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.message_id === msg.message_id
                  ? {
                      ...m,
                      replied: true,
                      reply_text: analysis.draftReply,
                      reply_topics: analysis.topics,
                      escalate: analysis.escalate,
                      replied_at: prev.hotelTime,
                      urgent_safety: analysis.urgentSafety,
                      ai_drafted: analysis.aiDrafted,
                    }
                  : m
              ),
            }));
            appendLog(
              snapshot.hotelTime,
              'reply',
              `Replied to ${booking?.guest || msg.booking_id} [${analysis.topics.join(', ')}]`,
              `escalate=${analysis.escalate} · ${analysis.aiDrafted ? 'AI' : 'Rules'}`
            );
          } else {
            // Store draft for operator approval
            setState((prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.message_id === msg.message_id
                  ? {
                      ...m,
                      reply_text: m.reply_text || analysis.draftReply,
                      reply_topics: m.reply_topics || analysis.topics,
                      escalate: m.escalate ?? analysis.escalate,
                      urgent_safety: analysis.urgentSafety,
                      ai_drafted: analysis.aiDrafted,
                    }
                  : m
              ),
            }));
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          if (/already/i.test(errMsg)) {
            repliedMessageIdsRef.current.add(msg.message_id);
            setState((prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.message_id === msg.message_id ? { ...m, replied: true } : m
              ),
            }));
          } else {
            appendLog(
              snapshot.hotelTime,
              'error',
              `Reply failed for ${msg.message_id}`,
              errMsg
            );
          }
        } finally {
          inFlightMessagesRef.current.delete(msg.message_id);
        }
      }

      // 2. Room Allocations
      if (currentOverrides.autoAssign) {
        const recs = planRoomAllocations(
          workingRooms,
          workingBookings,
          currentOverrides,
          workingRepairs
        );
        for (const rec of recs) {
          if (rec.recommended_room === null) {
            if (rec.urgent) {
              appendLog(snapshot.hotelTime, 'error', `Booking ${rec.booking_id}: ${rec.reason}`);
            }
            continue;
          }
          try {
            await client.assignRoom(rec.booking_id, rec.recommended_room);
            locallyModifiedBookingIdsRef.current.add(rec.booking_id);
            const prevBooking = workingBookings[rec.booking_id];
            if (prevBooking) {
              const oldRoom = prevBooking.room;
              workingBookings[rec.booking_id] = {
                ...prevBooking,
                room: rec.recommended_room,
                status:
                  prevBooking.status === 'arrived' &&
                  workingRooms.find((r) => r.room === rec.recommended_room)?.clean
                    ? 'checked_in'
                    : prevBooking.status,
              };
              workingRooms = workingRooms.map((r) => {
                if (oldRoom && r.room === oldRoom && r.occupied_by === rec.booking_id) {
                  return { ...r, occupied_by: null };
                }
                if (
                  r.room === rec.recommended_room &&
                  isActiveOccupancyStatus(workingBookings[rec.booking_id].status)
                ) {
                  return { ...r, occupied_by: rec.booking_id };
                }
                return r;
              });
            }
            setState((prev) => ({
              ...prev,
              bookings: {
                ...prev.bookings,
                [rec.booking_id]: workingBookings[rec.booking_id],
              },
              rooms: workingRooms,
            }));
            appendLog(
              snapshot.hotelTime,
              'assign',
              `Assigned ${workingBookings[rec.booking_id]?.guest || rec.booking_id} -> Room ${rec.recommended_room}`,
              rec.reason
            );
          } catch (err) {
            appendLog(
              snapshot.hotelTime,
              'error',
              `Assign failed for ${rec.booking_id}`,
              err instanceof Error ? err.message : String(err)
            );
          }
        }
      }

      // 3. Cleaning Dispatch
      if (currentOverrides.autoClean) {
        const cleanPlans = planCleaningDispatches(
          workingRooms,
          workingBookings,
          workingDirty,
          currentOverrides,
          snapshot.hotelTime,
          pendingCleanRoomsRef.current
        );
        for (const plan of cleanPlans) {
          pendingCleanRoomsRef.current.add(plan.room);
          try {
            await client.cleanRoom(plan.room);
            workingRooms = workingRooms.map((r) =>
              r.room === plan.room ? { ...r, cleaner_inside: true } : r
            );
            setState((prev) => ({
              ...prev,
              rooms: prev.rooms.map((r) =>
                r.room === plan.room ? { ...r, cleaner_inside: true } : r
              ),
            }));
            appendLog(snapshot.hotelTime, 'clean', `Dispatched cleaner -> Room ${plan.room}`, plan.reason);
          } catch (err) {
            pendingCleanRoomsRef.current.delete(plan.room);
            appendLog(
              snapshot.hotelTime,
              'error',
              `Clean failed for Room ${plan.room}`,
              err instanceof Error ? err.message : String(err)
            );
          }
        }
      }

      // 4. Repair Dispatch
      if (currentOverrides.autoRepair) {
        const nextRepair = planNextRepairDispatch(
          workingRepairs,
          workingRooms,
          currentOverrides,
          pendingRepairRoomsRef.current
        );
        if (nextRepair) {
          pendingRepairRoomsRef.current.add(nextRepair.room);
          try {
            await client.repairRoom(nextRepair.room);
            setState((prev) => ({
              ...prev,
              repairs: prev.repairs.map((r) =>
                r.room === nextRepair.room && r.status === 'queued'
                  ? { ...r, status: 'in_progress', started_at: prev.hotelTime }
                  : r
              ),
            }));
            appendLog(
              snapshot.hotelTime,
              'repair',
              `Dispatched repair person -> Room ${nextRepair.room}`,
              nextRepair.reason
            );
          } catch (err) {
            pendingRepairRoomsRef.current.delete(nextRepair.room);
            appendLog(
              snapshot.hotelTime,
              'error',
              `Repair dispatch failed for Room ${nextRepair.room}`,
              err instanceof Error ? err.message : String(err)
            );
          }
        }
      }
    },
    [appendLog]
  );

  const pollOnce = useCallback(async () => {
    const client = clientRef.current;
    if (!client || busyTickRef.current) return;
    busyTickRef.current = true;

    try {
      const prev = stateRef.current;
      const statusRes = await client.getStatus();
      const hotelTime = statusRes.hotel_time || prev.hotelTime;
      const dayFinished = Boolean(
        statusRes.finished || statusRes.day_finished || statusRes.status === 'finished'
      );

      const roomsRes = await client.getRooms();

      // Sync /bookings initially and every ~25s (it refreshes hourly on server, so merge carefully!)
      const shouldSyncBookings =
        Object.keys(prev.bookings).length === 0 || Date.now() - prev.lastBookingsSyncReal > 25000;
      const bookingsList = shouldSyncBookings ? (await client.getBookings()).bookings : null;

      // Drain new events (up to 3 batches of 50 per tick)
      let cursor = prev.eventCursor;
      const newEvents: HotelEvent[] = [];
      for (let page = 0; page < 3; page++) {
        const evRes = await client.getEvents(cursor);
        const batch = evRes.events || [];
        if (batch.length === 0) break;
        for (const ev of batch) {
          const evKey = String(ev.event_id);
          if (!processedEventIdsRef.current.has(evKey)) {
            processedEventIdsRef.current.add(evKey);
            newEvents.push(ev);
          }
          if (typeof ev.seq === 'number' && ev.seq > cursor) {
            cursor = ev.seq;
          } else if (typeof ev.event_id === 'number' && ev.event_id > cursor) {
            cursor = ev.event_id;
          }
        }
        const nextCursor = evRes.next ?? evRes.next_after ?? cursor;
        cursor = Math.max(cursor, nextCursor);
        if (batch.length < 50) break;
      }

      // Apply merged state
      let nextBookings: Record<string, Booking> = { ...prev.bookings };
      const nextDirty: Record<number, DirtyRoomTracker> = { ...prev.dirtyRooms };
      let nextMessages: GuestMessage[] = [...prev.messages];
      let nextRepairs: RepairTicket[] = [...prev.repairs];
      let nextNotices: NoticeItem[] = [...prev.notices];
      const newLogs: DecisionLogEntry[] = [];

      if (bookingsList) {
        for (const b of bookingsList) {
          const existing = nextBookings[b.booking_id];
          if (!existing) {
            const parsed: Booking = {
              ...b,
              _parsedConstraints: parseBookingConstraints(b),
            };
            nextBookings[b.booking_id] = parsed;
            if (b.comment && aiConfigRef.current.provider !== 'none' && aiConfigRef.current.apiKey) {
              void analyzeBookingWithAi(parsed, aiConfigRef.current).then((aiC) => {
                setState((s) => {
                  const cur = s.bookings[b.booking_id];
                  if (!cur) return s;
                  return {
                    ...s,
                    bookings: { ...s.bookings, [b.booking_id]: { ...cur, _parsedConstraints: aiC } },
                  };
                });
              });
            }
          } else if (!locallyModifiedBookingIdsRef.current.has(b.booking_id)) {
            // Update non-conflicting metadata if not cancelled/checked_out by live events
            if (!isCancelledOrDoneStatus(existing.status)) {
              const merged = {
                ...existing,
                ...b,
                room: existing.room ?? b.room,
                status: existing.status === 'arrived' || existing.status === 'checked_in' ? existing.status : b.status,
              };
              merged._parsedConstraints = existing._parsedConstraints || parseBookingConstraints(merged);
              nextBookings[b.booking_id] = merged;
            }
          }
        }
      }

      // Reconcile room occupancy & cleanliness from live /rooms
      for (const r of roomsRes.rooms) {
        if (!r.clean && !nextDirty[r.room]) {
          nextDirty[r.room] = { room: r.room, dirty_since: hotelTime };
        }
        if (r.clean) {
          delete nextDirty[r.room];
          pendingCleanRoomsRef.current.delete(r.room);
        }
        if (r.occupied_by && nextBookings[r.occupied_by]) {
          nextBookings[r.occupied_by] = {
            ...nextBookings[r.occupied_by],
            room: r.room,
            status: 'checked_in',
          };
        }
      }

      // Process newly arrived events sequentially
      const newNoticesToAnalyzeWithAi: { event_id: string | number; text: string }[] = [];
      for (const ev of newEvents) {
        const d = ev.data || {};
        switch (ev.type) {
          case 'booking.created': {
            const raw = ((d.booking as Booking) || d) as Booking;
            if (raw.booking_id) {
              const wasCancelled = cancelledBookingIdsRef.current.has(raw.booking_id);
              const existing = nextBookings[raw.booking_id];
              const bObj: Booking = {
                ...raw,
                status: wasCancelled
                  ? 'cancelled'
                  : existing?.status || raw.status || 'confirmed',
                room: wasCancelled ? null : existing?.room ?? raw.room ?? null,
                _parsedConstraints: parseBookingConstraints(raw),
              };
              nextBookings[raw.booking_id] = bObj;
              newLogs.push(makeLog(ev.occurred_at, 'event', `New booking: ${bObj.guest} (${bObj.room_type})`));
              if (bObj.comment && aiConfigRef.current.provider !== 'none' && aiConfigRef.current.apiKey) {
                void analyzeBookingWithAi(bObj, aiConfigRef.current).then((aiC) => {
                  setState((s) => {
                    const cur = s.bookings[bObj.booking_id];
                    if (!cur) return s;
                    return {
                      ...s,
                      bookings: { ...s.bookings, [bObj.booking_id]: { ...cur, _parsedConstraints: aiC } },
                    };
                  });
                });
              }
            }
            break;
          }
          case 'booking.changed': {
            const bId = String(d.booking_id || '');
            const existing = nextBookings[bId];
            if (existing) {
              const changes = (d.changes as Partial<Booking>) || (d as Partial<Booking>);
              const updated: Booking = { ...existing, ...changes };
              updated._parsedConstraints = parseBookingConstraints(updated);
              nextBookings[bId] = updated;
              locallyModifiedBookingIdsRef.current.add(bId);
              newLogs.push(makeLog(ev.occurred_at, 'event', `Booking changed: ${updated.guest}`));
            }
            break;
          }
          case 'booking.cancelled': {
            const bId = String(d.booking_id || '');
            cancelledBookingIdsRef.current.add(bId);
            const existing = nextBookings[bId];
            if (existing) {
              nextBookings[bId] = { ...existing, status: 'cancelled', room: null };
              locallyModifiedBookingIdsRef.current.add(bId);
              newLogs.push(makeLog(ev.occurred_at, 'event', `Booking cancelled: ${existing.guest}`));
            }
            break;
          }
          case 'guest.arrived': {
            const bId = String(d.booking_id || '');
            const existing = nextBookings[bId];
            if (existing) {
              const liveRoom = roomsRes.rooms.find((r) => r.occupied_by === bId);
              nextBookings[bId] = {
                ...existing,
                status: liveRoom ? 'checked_in' : 'arrived',
                room: liveRoom ? liveRoom.room : existing.room,
                _arrivedAt: ev.occurred_at,
              };
              locallyModifiedBookingIdsRef.current.add(bId);
              newLogs.push(
                makeLog(
                  ev.occurred_at,
                  'event',
                  `Guest arrived: ${existing.guest}`,
                  liveRoom ? `Checked into Room ${liveRoom.room}` : 'Needs room check/assignment'
                )
              );
            }
            break;
          }
          case 'guest.checked_out': {
            const bId = String(d.booking_id || '');
            const roomNum = Number(d.room || nextBookings[bId]?.room || 0);
            if (nextBookings[bId]) {
              nextBookings[bId] = { ...nextBookings[bId], status: 'checked_out', room: null };
              locallyModifiedBookingIdsRef.current.add(bId);
            }
            if (roomNum) {
              nextDirty[roomNum] = { room: roomNum, dirty_since: ev.occurred_at };
            }
            newLogs.push(
              makeLog(ev.occurred_at, 'event', `Checked out: ${nextBookings[bId]?.guest || bId} (Room ${roomNum})`)
            );
            break;
          }
          case 'message.received': {
            const message_id = String(d.message_id || '');
            const booking_id = String(d.booking_id || '');
            const text = String(d.text || '');
            if (message_id && !nextMessages.some((m) => m.message_id === message_id)) {
              const preview = classifyAndDraftReply(
                { message_id, booking_id, text, received_at: ev.occurred_at, replied: false },
                nextBookings[booking_id],
                roomsRes.rooms
              );
              nextMessages = [
                {
                  message_id,
                  booking_id,
                  text,
                  received_at: ev.occurred_at,
                  replied: false,
                  urgent_safety: preview.urgentSafety,
                  reply_topics: preview.topics,
                  escalate: preview.escalate,
                  reply_text: preview.draftReply,
                },
                ...nextMessages,
              ];
              newLogs.push(
                makeLog(
                  ev.occurred_at,
                  'event',
                  `Message from ${nextBookings[booking_id]?.guest || booking_id}`,
                  text.slice(0, 90)
                )
              );
            }
            break;
          }
          case 'cleaning.finished': {
            const roomNum = Number(d.room || 0);
            delete nextDirty[roomNum];
            pendingCleanRoomsRef.current.delete(roomNum);
            newLogs.push(makeLog(ev.occurred_at, 'clean', `Cleaning finished: Room ${roomNum}`));
            break;
          }
          case 'repair.finished': {
            const roomNum = Number(d.room || 0);
            pendingRepairRoomsRef.current.delete(roomNum);
            nextRepairs = nextRepairs.map((r) =>
              r.room === roomNum && r.status !== 'done'
                ? { ...r, status: 'done', finished_at: ev.occurred_at }
                : r
            );
            newLogs.push(makeLog(ev.occurred_at, 'repair', `Repair finished: Room ${roomNum}`));
            break;
          }
          case 'notice': {
            const text = String(d.text || '');
            const parsed = parseNoticeHeuristics(text);
            const item: NoticeItem = {
              event_id: ev.event_id,
              text,
              received_at: ev.occurred_at,
              deadline_time: parsed.deadline,
              parsed_summary: parsed.summary,
              suggested_actions: parsed.actions,
              resolved: false,
            };
            nextNotices = [item, ...nextNotices];
            newLogs.push(makeLog(ev.occurred_at, 'notice', 'URGENT NOTICE RECEIVED', text));
            if (aiConfigRef.current.provider !== 'none' && aiConfigRef.current.apiKey) {
              newNoticesToAnalyzeWithAi.push({ event_id: ev.event_id, text });
            }
            break;
          }
          default:
            break;
        }
      }

      const nextSnapshot: HotelRuntimeState = {
        ...prev,
        connected: true,
        dayFinished,
        hotelTime,
        eventCursor: cursor,
        rooms: roomsRes.rooms,
        bookings: nextBookings,
        events: [...newEvents.reverse(), ...prev.events].slice(0, 200),
        messages: nextMessages,
        notices: nextNotices,
        repairs: nextRepairs,
        dirtyRooms: nextDirty,
        logs: [...newLogs, ...prev.logs].slice(0, 250),
        lastBookingsSyncReal: shouldSyncBookings ? Date.now() : prev.lastBookingsSyncReal,
        lastError: null,
        requestCount: client.getRequestCount(),
      };

      setState(nextSnapshot);

      if (simRef.current && nextSnapshot.mode === 'simulator') {
        setSimScore({ ...simRef.current.score });
      }

      // Async AI enhancement for newly received notices
      for (const nItem of newNoticesToAnalyzeWithAi) {
        void analyzeNoticeWithAi(
          nItem.text,
          roomsRes.rooms,
          nextBookings,
          aiConfigRef.current
        ).then((aiRes) => {
          setState((s) => ({
            ...s,
            notices: s.notices.map((n) =>
              n.event_id === nItem.event_id
                ? {
                    ...n,
                    deadline_time: aiRes.deadline || n.deadline_time,
                    parsed_summary: aiRes.summary,
                    suggested_actions: aiRes.actions,
                  }
                : n
            ),
          }));
        });
      }

      // Run autonomous decision tick on the fresh snapshot
      await runAutomationCycle(client, nextSnapshot, overridesRef.current, aiConfigRef.current);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setState((prev) => ({ ...prev, lastError: msg }));
    } finally {
      busyTickRef.current = false;
    }
  }, [runAutomationCycle]);

  const resetTrackingRefs = () => {
    inFlightMessagesRef.current.clear();
    repliedMessageIdsRef.current.clear();
    pendingCleanRoomsRef.current.clear();
    pendingRepairRoomsRef.current.clear();
    locallyModifiedBookingIdsRef.current.clear();
    processedEventIdsRef.current.clear();
    cancelledBookingIdsRef.current.clear();
  };

  const connect = useCallback(
    async (mode: ConnectionMode, apiKey: string, baseUrl: string) => {
      resetTrackingRefs();
      const fresh = { ...createInitialState(), mode };
      setState(fresh);
      stateRef.current = fresh;

      if (mode === 'simulator') {
        const sim = new HotelSimulatorClient(simSpeed);
        sim.setPaused(simPaused);
        simRef.current = sim;
        clientRef.current = sim;
        setSimScore({ ...sim.score });
      } else {
        simRef.current = null;
        clientRef.current = new LiveHotelApiClient(baseUrl, apiKey);
        setSimScore(null);
      }

      appendLog(
        '06:00',
        'system',
        mode === 'simulator' ? 'Started Local Hotel Simulator' : 'Connected to Live Hotel API',
        mode === 'live' ? baseUrl : `Speed: ${simSpeed} hotel min/sec`
      );

      await pollOnce();
    },
    [appendLog, pollOnce, simPaused, simSpeed]
  );

  const disconnect = useCallback(() => {
    clientRef.current = null;
    simRef.current = null;
    setState((prev) => ({ ...prev, connected: false }));
  }, []);

  // Polling loop while connected
  useEffect(() => {
    if (!state.connected) return;
    const intervalMs = state.mode === 'simulator' ? 1200 : 2800;
    const id = setInterval(() => {
      void pollOnce();
    }, intervalMs);
    return () => clearInterval(id);
  }, [state.connected, state.mode, pollOnce]);

  // Keep simulator speed/pause in sync
  useEffect(() => {
    if (simRef.current) {
      simRef.current.setSpeed(simSpeed);
    }
  }, [simSpeed]);

  useEffect(() => {
    if (simRef.current) {
      simRef.current.setPaused(simPaused);
    }
  }, [simPaused]);

  // --- Manual operator actions ---
  const manualAssign = useCallback(
    async (bookingId: string, room: number) => {
      const client = clientRef.current;
      if (!client) return;
      await client.assignRoom(bookingId, room);
      locallyModifiedBookingIdsRef.current.add(bookingId);
      appendLog(stateRef.current.hotelTime, 'assign', `Manual assign: ${bookingId} -> Room ${room}`);
      await pollOnce();
    },
    [appendLog, pollOnce]
  );

  const manualClean = useCallback(
    async (room: number) => {
      const client = clientRef.current;
      if (!client) return;
      await client.cleanRoom(room);
      pendingCleanRoomsRef.current.add(room);
      appendLog(stateRef.current.hotelTime, 'clean', `Manual clean dispatched: Room ${room}`);
      await pollOnce();
    },
    [appendLog, pollOnce]
  );

  const manualRepair = useCallback(
    async (room: number, reason = 'Manual maintenance dispatch') => {
      const client = clientRef.current;
      if (!client) return;
      await client.repairRoom(room);
      pendingRepairRoomsRef.current.add(room);
      setState((prev) => ({
        ...prev,
        repairs: [
          ...prev.repairs,
          {
            room,
            reason,
            urgent: false,
            reported_at: prev.hotelTime,
            started_at: prev.hotelTime,
            status: 'in_progress',
          },
        ],
      }));
      appendLog(stateRef.current.hotelTime, 'repair', `Manual repair dispatched: Room ${room}`);
      await pollOnce();
    },
    [appendLog, pollOnce]
  );

  const manualReply = useCallback(
    async (messageId: string, text: string, topics: ReplyTopic[], escalate: boolean) => {
      const client = clientRef.current;
      if (!client) return;
      await client.replyMessage({ message_id: messageId, text, topics, escalate });
      repliedMessageIdsRef.current.add(messageId);
      setState((prev) => ({
        ...prev,
        messages: prev.messages.map((m) =>
          m.message_id === messageId
            ? { ...m, replied: true, reply_text: text, reply_topics: topics, escalate, replied_at: prev.hotelTime }
            : m
        ),
      }));
      appendLog(stateRef.current.hotelTime, 'reply', `Manual reply sent (${messageId})`, `escalate=${escalate}`);
      await pollOnce();
    },
    [appendLog, pollOnce]
  );

  const applyNoticeAction = useCallback(
    async (eventId: string | number, actionId: string) => {
      const notice = stateRef.current.notices.find((n) => n.event_id === eventId);
      const action = notice?.suggested_actions.find((a) => a.id === actionId);
      if (!notice || !action || action.applied) return;

      if (action.kind === 'block_floor') {
        const floor = Number(action.payload.floor);
        setOverrides((prev) => ({
          ...prev,
          blockedFloors: prev.blockedFloors.includes(floor) ? prev.blockedFloors : [...prev.blockedFloors, floor],
        }));
        appendLog(stateRef.current.hotelTime, 'notice', `Blocked Floor ${floor} (auto-relocating affected guests)`);
      } else if (action.kind === 'block_room') {
        const room = Number(action.payload.room);
        setOverrides((prev) => ({
          ...prev,
          blockedRooms: prev.blockedRooms.includes(room) ? prev.blockedRooms : [...prev.blockedRooms, room],
        }));
        appendLog(stateRef.current.hotelTime, 'notice', `Blocked Room ${room}`);
      } else if (action.kind === 'set_cleaners') {
        const maxCleaners = Number(action.payload.maxCleaners);
        setOverrides((prev) => ({ ...prev, maxCleaners }));
        appendLog(stateRef.current.hotelTime, 'notice', `Updated max cleaners to ${maxCleaners}`);
      } else if (action.kind === 'set_child_max_floor') {
        const maxFloor = Number(action.payload.maxFloor);
        setOverrides((prev) => ({ ...prev, maxFloorForChildren: maxFloor }));
        appendLog(
          stateRef.current.hotelTime,
          'notice',
          `Restricted guests with children to Floor <= ${maxFloor}`
        );
      } else if (action.kind === 'repair_room') {
        const room = Number(action.payload.room);
        await manualRepair(room, 'Dispatched from notice');
      } else if (action.kind === 'move_guest') {
        const bId = String(action.payload.booking_id);
        const room = Number(action.payload.room);
        await manualAssign(bId, room);
      }

      setState((prev) => ({
        ...prev,
        notices: prev.notices.map((n) =>
          n.event_id === eventId
            ? {
                ...n,
                suggested_actions: n.suggested_actions.map((a) =>
                  a.id === actionId ? { ...a, applied: true } : a
                ),
              }
            : n
        ),
      }));
    },
    [appendLog, manualAssign, manualRepair]
  );

  const resolveNotice = useCallback((eventId: string | number) => {
    setState((prev) => ({
      ...prev,
      notices: prev.notices.map((n) =>
        n.event_id === eventId ? { ...n, resolved: true } : n
      ),
    }));
  }, []);

  return {
    state,
    overrides,
    setOverrides,
    aiConfig,
    setAiConfig,
    simSpeed,
    setSimSpeed,
    simPaused,
    setSimPaused,
    simScore,
    connect,
    disconnect,
    pollOnce,
    manualAssign,
    manualClean,
    manualRepair,
    manualReply,
    applyNoticeAction,
    resolveNotice,
  };
}
