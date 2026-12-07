import {
  Booking,
  DirtyRoomTracker,
  PolicyOverrides,
  RepairTicket,
  RoomState,
} from '../types/hotel';
import { parseBookingConstraints, roomSizeRank } from './commentParser';
import { isCancelledOrDoneStatus } from './roomAllocator';
import { hotelMinutesBetween, parseHotelMinutes } from './timeUtils';

export interface CleanDispatchPlan {
  room: number;
  priorityScore: number;
  reason: string;
}

/**
 * Selects dirty rooms to clean right now, respecting:
 * - maxCleaners (default 2)
 * - NEVER enter an occupied room (occupied_by !== null)
 * - NEVER double-dispatch a room with cleaner_inside === true or clean === true
 * - Prioritize:
 *   1. Rooms assigned to a guest arriving soon (or already waiting)
 *   2. Floor 1 (step-free) & Family rooms (scarce inventory)
 *   3. Longest dirty duration (closest to 240-min / 4-hour SLA)
 */
export function planCleaningDispatches(
  rooms: RoomState[],
  bookings: Record<string, Booking>,
  dirtyTrackers: Record<number, DirtyRoomTracker>,
  overrides: PolicyOverrides,
  hotelTime: string,
  pendingCleanRooms: Set<number>
): CleanDispatchPlan[] {
  const activeCleanersCount = rooms.filter(
    (r) => r.cleaner_inside || pendingCleanRooms.has(r.room)
  ).length;

  const freeCleaners = Math.max(0, overrides.maxCleaners - activeCleanersCount);
  if (freeCleaners === 0) return [];

  const nowMins = parseHotelMinutes(hotelTime) ?? 360;

  // Map room -> earliest upcoming/arrived booking arrival (including virtual demand for unassigned bookings!)
  const roomArrivalMap = new Map<number, { mins: number; arrived: boolean; guest: string }>();
  for (const b of Object.values(bookings)) {
    if (isCancelledOrDoneStatus(b.status) || b.room === null) continue;
    const isArrived = b.status === 'arrived' || b.status === 'waiting';
    const arrMins = isArrived ? nowMins : (parseHotelMinutes(b.arrival_time) ?? 9999);
    const existing = roomArrivalMap.get(b.room);
    if (!existing || arrMins < existing.mins) {
      roomArrivalMap.set(b.room, { mins: arrMins, arrived: isArrived, guest: b.guest });
    }
  }

  // Also match unassigned arriving/upcoming bookings to dirty rooms that could serve them
  const unassignedUpcoming = Object.values(bookings)
    .filter((b) => !isCancelledOrDoneStatus(b.status) && b.room === null)
    .sort((a, b) => {
      const aArr = a.status === 'arrived' ? nowMins : (parseHotelMinutes(a.arrival_time) ?? 9999);
      const bArr = b.status === 'arrived' ? nowMins : (parseHotelMinutes(b.arrival_time) ?? 9999);
      return aArr - bArr;
    });

  const reservedForDemand = new Set<number>();
  for (const b of unassignedUpcoming) {
    const constraints = b._parsedConstraints || parseBookingConstraints(b);
    const neededRank = Math.max(roomSizeRank(b.room_type), roomSizeRank(constraints.minRoomSize));
    const mustFloor = b.step_free || constraints.stepFree ? 1 : constraints.mustFloor;

    // Check if there is already an unreserved clean vacant room for this booking
    const hasCleanMatch = rooms.some(
      (r) =>
        r.clean &&
        !r.cleaner_inside &&
        r.occupied_by === null &&
        !overrides.blockedRooms.includes(r.room) &&
        !overrides.blockedFloors.includes(r.floor) &&
        !reservedForDemand.has(r.room) &&
        roomSizeRank(r.type) >= neededRank &&
        (mustFloor === undefined || r.floor === mustFloor)
    );
    if (hasCleanMatch) {
      const cleanMatch = rooms.find(
        (r) =>
          r.clean &&
          !r.cleaner_inside &&
          r.occupied_by === null &&
          !overrides.blockedRooms.includes(r.room) &&
          !overrides.blockedFloors.includes(r.floor) &&
          !reservedForDemand.has(r.room) &&
          roomSizeRank(r.type) >= neededRank &&
          (mustFloor === undefined || r.floor === mustFloor)
      );
      if (cleanMatch) reservedForDemand.add(cleanMatch.room);
      continue;
    }

    // Find best dirty room to clean for this booking
    const candidateDirty = rooms.find(
      (r) =>
        !r.clean &&
        r.occupied_by === null &&
        !overrides.blockedRooms.includes(r.room) &&
        !overrides.blockedFloors.includes(r.floor) &&
        !reservedForDemand.has(r.room) &&
        roomSizeRank(r.type) >= neededRank &&
        (mustFloor === undefined || r.floor === mustFloor)
    );
    if (candidateDirty) {
      reservedForDemand.add(candidateDirty.room);
      const isArrived = b.status === 'arrived' || b.status === 'waiting';
      const arrMins = isArrived ? nowMins : (parseHotelMinutes(b.arrival_time) ?? 9999);
      const existing = roomArrivalMap.get(candidateDirty.room);
      if (!existing || arrMins < existing.mins) {
        roomArrivalMap.set(candidateDirty.room, { mins: arrMins, arrived: isArrived, guest: b.guest });
      }
    }
  }

  const eligibleDirty = rooms.filter(
    (r) =>
      !r.clean &&
      !r.cleaner_inside &&
      !pendingCleanRooms.has(r.room) &&
      r.occupied_by === null
  );

  const scored: CleanDispatchPlan[] = eligibleDirty.map((r) => {
    let score = 0;
    const reasons: string[] = [];

    const tracker = dirtyTrackers[r.room];
    const dirtyMinutes = tracker ? Math.max(0, hotelMinutesBetween(tracker.dirty_since, hotelTime)) : 30;
    // SLA urgency (4 hours = 240 mins)
    score += dirtyMinutes * 3;
    if (dirtyMinutes >= 180) {
      score += 500;
      reasons.push(`SLA critical (${dirtyMinutes}m dirty)`);
    } else if (dirtyMinutes >= 120) {
      score += 200;
      reasons.push(`${dirtyMinutes}m dirty`);
    } else {
      reasons.push(`${dirtyMinutes}m dirty`);
    }

    const upcoming = roomArrivalMap.get(r.room);
    if (upcoming) {
      if (upcoming.arrived) {
        score += 2200;
        reasons.push(`Guest ${upcoming.guest} arrived`);
      } else {
        const minsUntil = upcoming.mins - nowMins;
        if (minsUntil <= 60) {
          score += 1400;
          reasons.push(`Arrival in ${Math.max(0, minsUntil)}m`);
        } else if (minsUntil <= 120) {
          score += 700;
          reasons.push(`Arrival in ${minsUntil}m`);
        } else {
          score += 300;
          reasons.push(`Needed by ${upcoming.guest}`);
        }
      }
    }

    if (r.floor === 1) {
      score += 120;
      reasons.push('Floor 1 (step-free)');
    }
    if (overrides.maxFloorForChildren != null && r.floor <= overrides.maxFloorForChildren) {
      score += 200;
      reasons.push(`Floor <= ${overrides.maxFloorForChildren} (lift notice)`);
    }
    if (r.type === 'family') {
      score += 100;
      reasons.push('Family room');
    }
    if (overrides.blockedRooms.includes(r.room)) {
      score += 900;
      reasons.push('Blocked/inspection room must be clean');
    }

    return {
      room: r.room,
      priorityScore: score,
      reason: reasons.join(' · '),
    };
  });

  scored.sort((a, b) => b.priorityScore - a.priorityScore);
  return scored.slice(0, freeCleaners);
}

/**
 * Selects the next repair job to dispatch if the repair worker is idle.
 * Max concurrent repairs = overrides.maxRepairWorkers (default 1, 45m each, 2h SLA).
 */
export function planNextRepairDispatch(
  repairs: RepairTicket[],
  rooms: RoomState[],
  overrides: PolicyOverrides,
  pendingRepairRooms: Set<number>
): RepairTicket | null {
  const activeCount = repairs.filter(
    (r) => r.status === 'in_progress' || pendingRepairRooms.has(r.room)
  ).length;

  if (activeCount >= overrides.maxRepairWorkers) return null;

  const queued = repairs
    .filter((r) => r.status === 'queued' && !pendingRepairRooms.has(r.room))
    .sort((a, b) => {
      // Safety/urgent first
      if (a.urgent !== b.urgent) return a.urgent ? -1 : 1;
      // Occupied rooms next
      const aOcc = rooms.find((rm) => rm.room === a.room)?.occupied_by ? 0 : 1;
      const bOcc = rooms.find((rm) => rm.room === b.room)?.occupied_by ? 0 : 1;
      if (aOcc !== bOcc) return aOcc - bOcc;
      // Earlier reported first
      const aMins = parseHotelMinutes(a.reported_at) ?? 0;
      const bMins = parseHotelMinutes(b.reported_at) ?? 0;
      return aMins - bMins;
    });

  return queued[0] ?? null;
}
