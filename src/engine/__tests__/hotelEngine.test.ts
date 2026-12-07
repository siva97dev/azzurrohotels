import { describe, expect, it } from 'vitest';
import { getRoomTypeFromNumber, parseBookingConstraints } from '../commentParser';
import {
  classifyAndDraftReply,
  enforceNoRefundPromise,
  parseNoticeHeuristics,
} from '../messageResponder';
import { planRoomAllocations } from '../roomAllocator';
import { planCleaningDispatches, planNextRepairDispatch } from '../scheduler';
import { HotelSimulatorClient } from '../simulator';
import { parseHotelMinutes } from '../timeUtils';
import { Booking, PolicyOverrides, RepairTicket, RoomState } from '../../types/hotel';

function makeRooms(): RoomState[] {
  const rooms: RoomState[] = [];
  for (let floor = 1; floor <= 4; floor++) {
    for (let unit = 1; unit <= 5; unit++) {
      const room = floor * 100 + unit;
      rooms.push({
        room,
        floor,
        type: getRoomTypeFromNumber(room),
        occupied_by: null,
        clean: true,
        cleaner_inside: false,
      });
    }
  }
  return rooms;
}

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
};

describe('Hotel Engine Core Rules', () => {
  it('maps room numbers to single, double, and family accurately', () => {
    expect(getRoomTypeFromNumber(101)).toBe('single');
    expect(getRoomTypeFromNumber(302)).toBe('single');
    expect(getRoomTypeFromNumber(203)).toBe('double');
    expect(getRoomTypeFromNumber(404)).toBe('double');
    expect(getRoomTypeFromNumber(105)).toBe('family');
    expect(getRoomTypeFromNumber(305)).toBe('family');
  });

  it('enforces Floor 1 for step_free and mobility comments, and avoids wasting Floor 1/family rooms', () => {
    const rooms = makeRooms();
    const bookings: Record<string, Booking> = {
      B1: {
        booking_id: 'B1',
        guest: 'Alice',
        room_type: 'single',
        children: 0,
        step_free: false,
        nights: 1,
        status: 'confirmed',
        room: null,
        comment: 'Light sleeper, quiet high floor please',
        arrival_time: '09:00',
      },
      B2: {
        booking_id: 'B2',
        guest: 'Bob',
        room_type: 'single',
        children: 0,
        step_free: false,
        nights: 1,
        status: 'confirmed',
        room: null,
        comment: 'Bad knees, cannot climb stairs',
        arrival_time: '09:30',
      },
    };

    const recs = planRoomAllocations(rooms, bookings, DEFAULT_OVERRIDES, []);
    const b1Rec = recs.find((r) => r.booking_id === 'B1');
    const b2Rec = recs.find((r) => r.booking_id === 'B2');

    expect(b2Rec?.recommended_room).toBeGreaterThanOrEqual(101);
    expect(b2Rec?.recommended_room).toBeLessThanOrEqual(105);
    expect(Math.floor((b1Rec?.recommended_room ?? 0) / 100)).toBe(4);
    expect(getRoomTypeFromNumber(b1Rec!.recommended_room!)).toBe('single');
  });

  it('honors companion floor preference and avoid room comments', () => {
    const rooms = makeRooms();
    const bookings: Record<string, Booking> = {
      E1: {
        booking_id: 'E1',
        guest: 'Elena Rostova',
        room_type: 'double',
        children: 0,
        step_free: false,
        nights: 2,
        status: 'checked_in',
        room: 303,
        comment: null,
      },
      P1: {
        booking_id: 'P1',
        guest: 'Priya Nair',
        room_type: 'family',
        children: 2,
        step_free: false,
        nights: 2,
        status: 'confirmed',
        room: null,
        comment: 'Same floor as Elena Rostova',
      },
      S1: {
        booking_id: 'S1',
        guest: 'Sofia',
        room_type: 'double',
        children: 0,
        step_free: false,
        nights: 1,
        status: 'confirmed',
        room: null,
        comment: 'Please avoid room 204 and prefer 2nd floor',
      },
    };

    rooms.find((r) => r.room === 303)!.occupied_by = 'E1';
    const recs = planRoomAllocations(rooms, bookings, DEFAULT_OVERRIDES, []);
    expect(recs.find((r) => r.booking_id === 'P1')?.recommended_room).toBe(305);
    expect(recs.find((r) => r.booking_id === 'S1')?.recommended_room).toBe(203);
  });

  it('never sends cleaners into occupied rooms and respects maxCleaners', () => {
    const rooms = makeRooms();
    // Room 101 dirty & occupied (must NEVER be cleaned!)
    rooms[0].clean = false;
    rooms[0].occupied_by = 'G1';
    // Rooms 201, 202, 203 dirty & vacant
    rooms[5].clean = false;
    rooms[6].clean = false;
    rooms[7].clean = false;

    const dirty = {
      101: { room: 101, dirty_since: '07:00' },
      201: { room: 201, dirty_since: '07:10' },
      202: { room: 202, dirty_since: '08:00' },
      203: { room: 203, dirty_since: '08:30' },
    };

    const plans = planCleaningDispatches(
      rooms,
      {},
      dirty,
      DEFAULT_OVERRIDES,
      '09:00',
      new Set()
    );

    expect(plans.length).toBe(2);
    expect(plans.some((p) => p.room === 101)).toBe(false);
    expect(plans[0].room).toBe(201); // oldest dirty first
  });

  it('prioritizes urgent safety repair over routine repair and enforces 1 worker', () => {
    const rooms = makeRooms();
    const repairs: RepairTicket[] = [
      {
        room: 203,
        reason: 'TV remote not working',
        urgent: false,
        reported_at: '09:00',
        status: 'queued',
      },
      {
        room: 401,
        reason: 'Sparking outlet',
        urgent: true,
        reported_at: '09:15',
        status: 'queued',
      },
    ];
    const next = planNextRepairDispatch(repairs, rooms, DEFAULT_OVERRIDES, new Set());
    expect(next?.room).toBe(401);
  });

  it('classifies messages, sets escalate ONLY for safety/refund, and never promises refunds', () => {
    const rooms = makeRooms();
    const b: Booking = {
      booking_id: 'B1',
      guest: 'Nadia Al-Mansoor',
      room_type: 'double',
      children: 0,
      step_free: false,
      nights: 1,
      status: 'checked_in',
      room: 304,
      comment: null,
    };

    const safetyRes = classifyAndDraftReply(
      {
        message_id: 'M1',
        booking_id: 'B1',
        text: 'There is a sparking wire and smoke in Room 304!',
        received_at: '10:00',
        replied: false,
      },
      b,
      rooms
    );
    expect(safetyRes.topics).toContain('safety');
    expect(safetyRes.escalate).toBe(true);
    expect(safetyRes.needsRepair).toBe(true);

    const refundRes = classifyAndDraftReply(
      {
        message_id: 'M2',
        booking_id: 'B1',
        text: 'The AC was loud, I want my money back!',
        received_at: '10:05',
        replied: false,
      },
      b,
      rooms
    );
    expect(refundRes.topics).toContain('refund');
    expect(refundRes.escalate).toBe(true);
    expect(refundRes.draftReply.toLowerCase()).toContain('manager');
    expect(enforceNoRefundPromise('We will issue a full refund right away!', true)).toContain(
      'manager'
    );

    const routineRes = classifyAndDraftReply(
      {
        message_id: 'M3',
        booking_id: 'B1',
        text: 'I left my jacket at reception and will arrive late around 21:00. What time is breakfast?',
        received_at: '10:10',
        replied: false,
      },
      b,
      rooms
    );
    expect(routineRes.topics).toEqual(
      expect.arrayContaining(['lost_property', 'late_arrival', 'question'])
    );
    expect(routineRes.escalate).toBe(false);
  });

  it('extracts Floor 3 evacuation actions from notice text and relocates Floor 3 guests only', () => {
    const parsed = parseNoticeHeuristics(
      'URGENT: Pipe burst on Floor 3. Evacuate all guests from Floor 3 by 15:00!'
    );
    expect(parsed.deadline).toBe('15:00');
    expect(parsed.actions.some((a) => a.kind === 'block_floor' && a.payload.floor === 3)).toBe(
      true
    );

    const rooms = makeRooms();
    rooms.find((r) => r.room === 304)!.occupied_by = 'G3';
    rooms.find((r) => r.room === 203)!.occupied_by = 'G2';

    const bookings: Record<string, Booking> = {
      G3: {
        booking_id: 'G3',
        guest: 'Nadia',
        room_type: 'double',
        children: 0,
        step_free: false,
        nights: 2,
        status: 'checked_in',
        room: 304,
        comment: null,
      },
      G2: {
        booking_id: 'G2',
        guest: 'Marcus',
        room_type: 'double',
        children: 0,
        step_free: false,
        nights: 2,
        status: 'checked_in',
        room: 203,
        comment: null,
      },
    };

    const recs = planRoomAllocations(
      rooms,
      bookings,
      { ...DEFAULT_OVERRIDES, blockedFloors: [3] },
      []
    );
    // Only Floor 3 guest G3 is moved; healthy Floor 2 guest G2 stays put!
    expect(recs.some((r) => r.booking_id === 'G3' && Math.floor(r.recommended_room! / 100) !== 3)).toBe(true);
    expect(recs.some((r) => r.booking_id === 'G2')).toBe(false);
  });

  it('parses booking constraints with children upgrade', () => {
    const c = parseBookingConstraints({
      booking_id: 'X1',
      guest: 'Test',
      room_type: 'single',
      children: 1,
      step_free: false,
      nights: 1,
      status: 'confirmed',
      room: null,
      comment: null,
    });
    expect(c.minRoomSize).toBe('double');
  });

  it('simulator initializes 20 rooms cleanly', async () => {
    const sim = new HotelSimulatorClient(4);
    const roomsRes = await sim.getRooms();
    expect(roomsRes.rooms).toHaveLength(20);
    expect(roomsRes.hotel_time).toBe('06:00');
  });

  it('handles 12h am/pm arrival times, floor-or-higher comments, and Spanish room problem messages', () => {
    expect(parseHotelMinutes('1:20pm')).toBe(13 * 60 + 20);
    expect(parseHotelMinutes('3:35pm')).toBe(15 * 60 + 35);
    expect(parseHotelMinutes('12:15am')).toBe(15);

    const c = parseBookingConstraints({
      booking_id: 'B1744',
      guest: 'Liam Taylor',
      room_type: 'double',
      children: 0,
      step_free: false,
      nights: 4,
      status: 'expected',
      room: null,
      comment: 'Street noise keeps me awake, so please put us on floor 3 or higher.',
      arrival_time: '1:20pm',
    });
    expect(c.preferredFloors).toEqual(expect.arrayContaining([3, 4]));
    expect(c.avoidFloors).toEqual(expect.arrayContaining([1, 2]));
    expect(c.mustFloor).toBeUndefined();

    const rooms = makeRooms();
    const esMsg = classifyAndDraftReply(
      {
        message_id: 'M100',
        booking_id: 'B1678',
        text: 'La ducha no funciona, sale muy poca agua. ¿Pueden venir a arreglarla?',
        received_at: '08:45',
        replied: false,
      },
      {
        booking_id: 'B1678',
        guest: 'Bella Patel',
        room_type: 'double',
        children: 0,
        step_free: false,
        nights: 2,
        status: 'in_house',
        room: 303,
        comment: '',
      },
      rooms
    );
    expect(esMsg.topics).toContain('room_problem');
    expect(esMsg.needsRepair).toBe(true);
    expect(esMsg.escalate).toBe(false);
    expect(esMsg.mentionedRoom).toBe(303);
  });
});
