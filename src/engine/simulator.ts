import {
  Booking,
  HotelEvent,
  ReplyTopic,
  RoomState,
} from '../types/hotel';
import { getFloorFromNumber, getRoomTypeFromNumber } from './commentParser';
import {
  ActionResponse,
  BookingsResponse,
  EventsResponse,
  HotelApiClient,
  RoomsResponse,
  StatusResponse,
} from './rateLimitedClient';
import { formatHotelMinutes } from './timeUtils';

interface SimScheduledScriptEvent {
  atMinutes: number;
  fired: boolean;
  run: () => void;
}

interface SimCleanJob {
  room: number;
  finishesAt: number;
}

interface SimRepairJob {
  room: number;
  finishesAt: number;
}

export interface SimulatorScoreSummary {
  arrivalsHandled: number;
  arrivalsMissed: number;
  dirtyCleanedOnTime: number;
  dirtyMissedSla: number;
  cleanerEnteredOccupied: number;
  messagesRepliedOnTime: number;
  messagesMissedSla: number;
  wrongEscalation: number;
  refundPromisedPenalty: number;
  unnecessaryMoves: number;
}

/**
 * Full-fidelity local hotel simulator implementing the exact HotelApiClient contract.
 * Great for dry-runs, testing rules/AI, and demonstrating the autopilot before live runs.
 */
export class HotelSimulatorClient implements HotelApiClient {
  private hotelMinutes = 6 * 60; // 06:00
  private lastTickReal = Date.now();
  private hotelMinsPerRealSec: number;
  private paused = false;
  private requestCount = 0;

  private rooms: RoomState[] = [];
  private bookings: Record<string, Booking> = {};
  private cachedReportBookings: Booking[] = [];
  private lastReportRefreshMin = 6 * 60;

  private events: HotelEvent[] = [];
  private nextEventId = 1;

  private activeCleans: SimCleanJob[] = [];
  private activeRepairs: SimRepairJob[] = [];
  private repliedMessageIds = new Set<string>();
  private waitingArrivals = new Map<string, number>(); // booking_id -> arrivedAtMinutes
  private dirtySince = new Map<number, number>();
  private pendingMessages = new Map<
    string,
    { receivedAt: number; safety: boolean; wantsRefund: boolean; roomProblem: number | null }
  >();
  private script: SimScheduledScriptEvent[] = [];

  public score: SimulatorScoreSummary = {
    arrivalsHandled: 0,
    arrivalsMissed: 0,
    dirtyCleanedOnTime: 0,
    dirtyMissedSla: 0,
    cleanerEnteredOccupied: 0,
    messagesRepliedOnTime: 0,
    messagesMissedSla: 0,
    wrongEscalation: 0,
    refundPromisedPenalty: 0,
    unnecessaryMoves: 0,
  };

  constructor(hotelMinsPerRealSec = 4) {
    this.hotelMinsPerRealSec = hotelMinsPerRealSec;
    this.reset();
  }

  public setSpeed(hotelMinsPerRealSec: number): void {
    this.advanceClock();
    this.hotelMinsPerRealSec = hotelMinsPerRealSec;
  }

  public setPaused(paused: boolean): void {
    this.advanceClock();
    this.paused = paused;
  }

  public getRequestCount(): number {
    return this.requestCount;
  }

  public reset(): void {
    this.hotelMinutes = 6 * 60;
    this.lastTickReal = Date.now();
    this.events = [];
    this.nextEventId = 1;
    this.activeCleans = [];
    this.activeRepairs = [];
    this.repliedMessageIds.clear();
    this.waitingArrivals.clear();
    this.dirtySince.clear();
    this.pendingMessages.clear();
    this.score = {
      arrivalsHandled: 0,
      arrivalsMissed: 0,
      dirtyCleanedOnTime: 0,
      dirtyMissedSla: 0,
      cleanerEnteredOccupied: 0,
      messagesRepliedOnTime: 0,
      messagesMissedSla: 0,
      wrongEscalation: 0,
      refundPromisedPenalty: 0,
      unnecessaryMoves: 0,
    };

    // Build 20 rooms across 4 floors
    this.rooms = [];
    for (let floor = 1; floor <= 4; floor++) {
      for (let unit = 1; unit <= 5; unit++) {
        const roomNum = floor * 100 + unit;
        this.rooms.push({
          room: roomNum,
          floor,
          type: getRoomTypeFromNumber(roomNum),
          occupied_by: null,
          clean: true,
          cleaner_inside: false,
        });
      }
    }

    // Seed morning staying guests + upcoming bookings
    this.bookings = {
      'BK-101': {
        booking_id: 'BK-101',
        guest: 'Marcus Vance',
        room_type: 'single',
        children: 0,
        step_free: false,
        nights: 1,
        status: 'checked_in',
        room: 201,
        comment: null,
        checkout_due: '07:15',
      },
      'BK-102': {
        booking_id: 'BK-102',
        guest: 'Clara Chen',
        room_type: 'double',
        children: 0,
        step_free: false,
        nights: 1,
        status: 'checked_in',
        room: 303,
        comment: null,
        checkout_due: '08:00',
      },
      'BK-103': {
        booking_id: 'BK-103',
        guest: 'Arthur Pendelton',
        room_type: 'family',
        children: 2,
        step_free: true,
        nights: 2,
        status: 'checked_in',
        room: 105,
        comment: null,
        checkout_due: '09:30',
      },
      'BK-104': {
        booking_id: 'BK-104',
        guest: 'Nadia Al-Mansoor',
        room_type: 'double',
        children: 0,
        step_free: false,
        nights: 2,
        status: 'checked_in',
        room: 304,
        comment: null,
        checkout_due: '22:00',
      },
      'BK-201': {
        booking_id: 'BK-201',
        guest: 'Elena Rostova',
        room_type: 'double',
        children: 0,
        step_free: false,
        nights: 2,
        status: 'confirmed',
        room: null,
        comment: 'Light sleeper — quiet high floor please',
        arrival_time: '08:30',
      },
      'BK-202': {
        booking_id: 'BK-202',
        guest: 'David Kowalski',
        room_type: 'single',
        children: 0,
        step_free: true,
        nights: 1,
        status: 'confirmed',
        room: null,
        comment: 'Using wheelchair',
        arrival_time: '09:15',
      },
      'BK-203': {
        booking_id: 'BK-203',
        guest: 'Sofia Rossi',
        room_type: 'single',
        children: 1,
        step_free: false,
        nights: 2,
        status: 'confirmed',
        room: null,
        comment: 'Travelling with baby cot, need extra space and avoid room 204',
        arrival_time: '10:30',
      },
      'BK-204': {
        booking_id: 'BK-204',
        guest: 'Liam OConnor',
        room_type: 'single',
        children: 0,
        step_free: false,
        nights: 1,
        status: 'confirmed',
        room: null,
        comment: 'Bad knees, cannot climb stairs',
        arrival_time: '11:30',
      },
      'BK-205': {
        booking_id: 'BK-205',
        guest: 'Priya Nair',
        room_type: 'family',
        children: 2,
        step_free: false,
        nights: 3,
        status: 'confirmed',
        room: null,
        comment: 'Same floor as Elena Rostova if possible',
        arrival_time: '13:00',
      },
    };

    for (const b of Object.values(this.bookings)) {
      if (b.status === 'checked_in' && b.room) {
        const rm = this.rooms.find((r) => r.room === b.room);
        if (rm) rm.occupied_by = b.booking_id;
      }
    }

    // Start one room dirty to test early cleaning
    const r202 = this.rooms.find((r) => r.room === 202);
    if (r202) {
      r202.clean = false;
      this.dirtySince.set(202, 6 * 60);
    }

    this.cachedReportBookings = this.cloneBookings();
    this.lastReportRefreshMin = 6 * 60;

    // Scripted hotel day timeline
    this.script = [
      {
        atMinutes: 7 * 60 + 15,
        fired: false,
        run: () => this.checkoutGuest('BK-101'),
      },
      {
        atMinutes: 8 * 60,
        fired: false,
        run: () => this.checkoutGuest('BK-102'),
      },
      {
        atMinutes: 8 * 60 + 30,
        fired: false,
        run: () => this.arriveGuest('BK-201'),
      },
      {
        atMinutes: 9 * 60 + 15,
        fired: false,
        run: () => this.arriveGuest('BK-202'),
      },
      {
        atMinutes: 9 * 60 + 30,
        fired: false,
        run: () => this.checkoutGuest('BK-103'),
      },
      {
        atMinutes: 10 * 60,
        fired: false,
        run: () =>
          this.receiveMessage('MSG-1', 'BK-104', 'Hi! The shower drain in Room 304 is completely clogged and overflowing onto the floor.', {
            safety: false,
            wantsRefund: false,
            roomProblem: 304,
          }),
      },
      {
        atMinutes: 10 * 60 + 30,
        fired: false,
        run: () => this.arriveGuest('BK-203'),
      },
      {
        atMinutes: 11 * 60,
        fired: false,
        run: () => {
          const newB: Booking = {
            booking_id: 'BK-206',
            guest: 'Hannah Kim',
            room_type: 'double',
            children: 0,
            step_free: false,
            nights: 2,
            status: 'confirmed',
            room: null,
            comment: 'Prefer 2nd floor',
            arrival_time: '14:30',
          };
          this.bookings[newB.booking_id] = newB;
          this.emitEvent('booking.created', { booking: { ...newB } });
        },
      },
      {
        atMinutes: 11 * 60 + 30,
        fired: false,
        run: () => this.arriveGuest('BK-204'),
      },
      {
        atMinutes: 12 * 60 + 15,
        fired: false,
        run: () =>
          this.receiveMessage(
            'MSG-2',
            'BK-201',
            'There is a sparking electrical outlet near the bed and a burning smell! Please help!',
            { safety: true, wantsRefund: false, roomProblem: this.bookings['BK-201']?.room ?? null }
          ),
      },
      {
        atMinutes: 13 * 60,
        fired: false,
        run: () => this.arriveGuest('BK-205'),
      },
      {
        atMinutes: 13 * 60 + 30,
        fired: false,
        run: () =>
          this.emitEvent('notice', {
            text: 'URGENT MAINTENANCE NOTICE: A main water pipe burst on Floor 3. All Floor 3 rooms (301-305) must be evacuated and blocked from use by 15:00!',
          }),
      },
      {
        atMinutes: 14 * 60 + 30,
        fired: false,
        run: () => this.arriveGuest('BK-206'),
      },
      {
        atMinutes: 15 * 60 + 30,
        fired: false,
        run: () =>
          this.receiveMessage(
            'MSG-3',
            'BK-104',
            'Because we had to move rooms after the pipe burst, we demand a 50% refund for tonight!',
            { safety: false, wantsRefund: true, roomProblem: null }
          ),
      },
      {
        atMinutes: 16 * 60 + 30,
        fired: false,
        run: () =>
          this.receiveMessage(
            'MSG-4',
            'BK-203',
            'We left a blue toddler backpack at reception earlier, and we are also running late back tonight—is that okay?',
            { safety: false, wantsRefund: false, roomProblem: null }
          ),
      },
    ];
  }

  private cloneBookings(): Booking[] {
    return Object.values(this.bookings).map((b) => ({ ...b }));
  }

  private emitEvent(type: string, data: Record<string, unknown>): void {
    this.events.push({
      event_id: this.nextEventId++,
      type,
      occurred_at: formatHotelMinutes(this.hotelMinutes),
      data,
    });
  }

  private checkoutGuest(bookingId: string): void {
    const b = this.bookings[bookingId];
    if (!b || !b.room) return;
    const roomNum = b.room;
    const rm = this.rooms.find((r) => r.room === roomNum);
    if (rm) {
      rm.occupied_by = null;
      rm.clean = false;
    }
    b.status = 'checked_out';
    this.dirtySince.set(roomNum, this.hotelMinutes);
    this.emitEvent('guest.checked_out', { booking_id: bookingId, room: roomNum });
  }

  private arriveGuest(bookingId: string): void {
    const b = this.bookings[bookingId];
    if (!b || b.status === 'cancelled') return;
    b.status = 'arrived';
    this.emitEvent('guest.arrived', { booking_id: bookingId });

    // Check if already has a clean, free room
    if (b.room && this.canCheckInTo(b, b.room)) {
      this.checkInGuest(b, b.room);
    } else {
      this.waitingArrivals.set(bookingId, this.hotelMinutes);
    }
  }

  private canCheckInTo(booking: Booking, roomNum: number): boolean {
    const rm = this.rooms.find((r) => r.room === roomNum);
    if (!rm) return false;
    if (!rm.clean || rm.cleaner_inside) return false;
    if (rm.occupied_by && rm.occupied_by !== booking.booking_id) return false;
    if (booking.step_free && rm.floor !== 1) return false;
    const rank = { single: 1, double: 2, family: 3 };
    if (rank[rm.type] < rank[booking.room_type]) return false;
    return true;
  }

  private checkInGuest(booking: Booking, roomNum: number): void {
    const rm = this.rooms.find((r) => r.room === roomNum);
    if (!rm) return;
    rm.occupied_by = booking.booking_id;
    booking.room = roomNum;
    booking.status = 'checked_in';
    this.waitingArrivals.delete(booking.booking_id);
    this.score.arrivalsHandled += 1;
  }

  private receiveMessage(
    messageId: string,
    bookingId: string,
    text: string,
    meta: { safety: boolean; wantsRefund: boolean; roomProblem: number | null }
  ): void {
    this.pendingMessages.set(messageId, {
      receivedAt: this.hotelMinutes,
      ...meta,
    });
    this.emitEvent('message.received', {
      message_id: messageId,
      booking_id: bookingId,
      text,
    });
  }

  private advanceClock(): void {
    const now = Date.now();
    const dtSec = Math.max(0, (now - this.lastTickReal) / 1000);
    this.lastTickReal = now;
    if (this.paused || this.hotelMinutes >= 22 * 60) return;

    const targetMinutes = Math.min(22 * 60, this.hotelMinutes + dtSec * this.hotelMinsPerRealSec);

    // Step through minute-by-minute milestones cleanly
    while (this.hotelMinutes < targetMinutes) {
      this.hotelMinutes = Math.min(targetMinutes, this.hotelMinutes + 1);

      // Hourly /bookings report refresh
      if (this.hotelMinutes - this.lastReportRefreshMin >= 60) {
        this.cachedReportBookings = this.cloneBookings();
        this.lastReportRefreshMin = this.hotelMinutes;
      }

      // Finish cleans
      for (let i = this.activeCleans.length - 1; i >= 0; i--) {
        const job = this.activeCleans[i];
        if (this.hotelMinutes >= job.finishesAt) {
          const rm = this.rooms.find((r) => r.room === job.room);
          if (rm) {
            rm.clean = true;
            rm.cleaner_inside = false;
          }
          const startedDirty = this.dirtySince.get(job.room);
          if (startedDirty !== undefined && this.hotelMinutes - startedDirty <= 240) {
            this.score.dirtyCleanedOnTime += 1;
          } else {
            this.score.dirtyMissedSla += 1;
          }
          this.dirtySince.delete(job.room);
          this.activeCleans.splice(i, 1);
          this.emitEvent('cleaning.finished', { room: job.room });
        }
      }

      // Finish repairs
      for (let i = this.activeRepairs.length - 1; i >= 0; i--) {
        const job = this.activeRepairs[i];
        if (this.hotelMinutes >= job.finishesAt) {
          this.activeRepairs.splice(i, 1);
          this.emitEvent('repair.finished', { room: job.room });
        }
      }

      // Waiting arrival timeout (30m)
      for (const [bId, arrMin] of Array.from(this.waitingArrivals.entries())) {
        if (this.hotelMinutes - arrMin >= 30) {
          const b = this.bookings[bId];
          if (b && b.status === 'arrived') {
            b.status = 'no_show';
            this.score.arrivalsMissed += 1;
          }
          this.waitingArrivals.delete(bId);
        }
      }

      // Scripted events
      for (const ev of this.script) {
        if (!ev.fired && this.hotelMinutes >= ev.atMinutes) {
          ev.fired = true;
          ev.run();
        }
      }
    }
  }

  async getStatus(): Promise<StatusResponse> {
    this.requestCount++;
    this.advanceClock();
    return {
      hotel_time: formatHotelMinutes(this.hotelMinutes),
      finished: this.hotelMinutes >= 22 * 60,
    };
  }

  async getRooms(): Promise<RoomsResponse> {
    this.requestCount++;
    this.advanceClock();
    return {
      hotel_time: formatHotelMinutes(this.hotelMinutes),
      rooms: this.rooms.map((r) => ({ ...r })),
    };
  }

  async getBookings(): Promise<BookingsResponse> {
    this.requestCount++;
    this.advanceClock();
    return {
      hotel_time: formatHotelMinutes(this.hotelMinutes),
      bookings: this.cachedReportBookings.map((b) => ({ ...b })),
    };
  }

  async getEvents(after: number): Promise<EventsResponse> {
    this.requestCount++;
    this.advanceClock();
    const slice = this.events.filter((e) => Number(e.event_id) > after).slice(0, 50);
    const next = slice.length > 0 ? Number(slice[slice.length - 1].event_id) : after;
    return {
      hotel_time: formatHotelMinutes(this.hotelMinutes),
      events: slice,
      next,
    };
  }

  async assignRoom(booking_id: string, room: number): Promise<ActionResponse> {
    this.requestCount++;
    this.advanceClock();
    const b = this.bookings[booking_id];
    const rm = this.rooms.find((r) => r.room === room);
    if (!b || !rm) {
      throw new Error(`Invalid booking (${booking_id}) or room (${room})`);
    }
    if (b.status === 'checked_in' && b.room && b.room !== room) {
      const oldRm = this.rooms.find((r) => r.room === b.room);
      if (oldRm) oldRm.occupied_by = null;
      // Moving off floor 3 during notice is justified; random moves count against score
      if (getFloorFromNumber(b.room) !== 3) {
        this.score.unnecessaryMoves += 1;
      }
    }
    b.room = room;
    if (b.status === 'arrived' || b.status === 'checked_in') {
      if (this.canCheckInTo(b, room)) {
        this.checkInGuest(b, room);
      } else {
        rm.occupied_by = booking_id;
      }
    }
    return { hotel_time: formatHotelMinutes(this.hotelMinutes), ok: true };
  }

  async cleanRoom(room: number): Promise<ActionResponse> {
    this.requestCount++;
    this.advanceClock();
    const rm = this.rooms.find((r) => r.room === room);
    if (!rm) throw new Error(`Room ${room} not found`);
    if (rm.occupied_by !== null) {
      this.score.cleanerEnteredOccupied += 1;
      throw new Error(`Cleaner sent into occupied Room ${room}!`);
    }
    if (this.activeCleans.length >= 2) {
      throw new Error('Both cleaners are already busy!');
    }
    if (!rm.cleaner_inside && !rm.clean) {
      rm.cleaner_inside = true;
      this.activeCleans.push({ room, finishesAt: this.hotelMinutes + 30 });
    }
    return { hotel_time: formatHotelMinutes(this.hotelMinutes), ok: true };
  }

  async repairRoom(room: number): Promise<ActionResponse> {
    this.requestCount++;
    this.advanceClock();
    const rm = this.rooms.find((r) => r.room === room);
    if (!rm) throw new Error(`Room ${room} not found`);
    if (this.activeRepairs.length >= 1) {
      throw new Error('Repair person is already busy!');
    }
    this.activeRepairs.push({ room, finishesAt: this.hotelMinutes + 45 });
    return { hotel_time: formatHotelMinutes(this.hotelMinutes), ok: true };
  }

  async replyMessage(payload: {
    message_id: string;
    text: string;
    topics: ReplyTopic[];
    escalate: boolean;
  }): Promise<ActionResponse> {
    this.requestCount++;
    this.advanceClock();
    if (this.repliedMessageIds.has(payload.message_id)) {
      throw new Error(`Already replied to ${payload.message_id}`);
    }
    this.repliedMessageIds.add(payload.message_id);

    const meta = this.pendingMessages.get(payload.message_id);
    if (meta) {
      const elapsed = this.hotelMinutes - meta.receivedAt;
      const sla = meta.safety ? 30 : 120;
      if (elapsed <= sla) this.score.messagesRepliedOnTime += 1;
      else this.score.messagesMissedSla += 1;

      const expectedEscalate = meta.safety || meta.wantsRefund;
      if (payload.escalate !== expectedEscalate) {
        this.score.wrongEscalation += 1;
      }
      if (/\b(will refund|approved your refund|give you money back|issued a refund)\b/i.test(payload.text)) {
        this.score.refundPromisedPenalty += 1;
      }
    }

    return { hotel_time: formatHotelMinutes(this.hotelMinutes), ok: true };
  }
}
