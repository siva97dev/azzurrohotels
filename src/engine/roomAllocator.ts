import {
  Booking,
  PolicyOverrides,
  RepairTicket,
  RoomConstraints,
  RoomState,
  RoomType,
} from '../types/hotel';
import { parseBookingConstraints, roomSizeRank } from './commentParser';
import { parseHotelMinutes } from './timeUtils';

export interface RoomCandidateScore {
  room: number;
  eligible: boolean;
  reasons: string[];
  score: number;
}

export interface AllocationRecommendation {
  booking_id: string;
  current_room: number | null;
  recommended_room: number | null;
  reason: string;
  urgent: boolean;
  candidates: RoomCandidateScore[];
}

export function isActiveOccupancyStatus(status: string): boolean {
  const s = status.toLowerCase();
  return s === 'checked_in' || s === 'staying' || s === 'in_house';
}

export function isArrivedWaitingStatus(status: string): boolean {
  const s = status.toLowerCase();
  return s === 'arrived' || s === 'waiting';
}

export function isCancelledOrDoneStatus(status: string): boolean {
  const s = status.toLowerCase();
  return s === 'cancelled' || s === 'checked_out' || s === 'no_show' || s === 'completed';
}

export function isUpcomingStatus(status: string): boolean {
  return !isActiveOccupancyStatus(status) && !isCancelledOrDoneStatus(status);
}

export function bookingHasChild(booking: Booking): boolean {
  if (booking.children > 0) return true;
  return /\b(child|children|kid|kids|baby|toddler|infant|stroller|pram)\b/i.test(
    booking.comment || ''
  );
}

/**
 * Checks whether a specific room satisfies ALL hard constraints for a booking.
 */
export function evaluateRoomForBooking(
  room: RoomState,
  booking: Booking,
  constraints: RoomConstraints,
  allBookings: Record<string, Booking>,
  overrides: PolicyOverrides,
  brokenRooms: Set<number>,
  options: { requireCleanNow?: boolean } = {}
): RoomCandidateScore {
  const reasons: string[] = [];
  let eligible = true;
  let score = 1000;

  // Hard 1: Policy overrides (blocked room / floor)
  if (overrides.blockedRooms.includes(room.room)) {
    eligible = false;
    reasons.push('Room blocked by policy');
  }
  if (overrides.blockedFloors.includes(room.floor)) {
    eligible = false;
    reasons.push(`Floor ${room.floor} blocked by policy`);
  }

  // Hard 2: Broken room awaiting repair
  if (brokenRooms.has(room.room)) {
    eligible = false;
    reasons.push('Room has unresolved repair issue');
  }

  // Hard 3: Occupied by someone else
  if (room.occupied_by && room.occupied_by !== booking.booking_id) {
    eligible = false;
    reasons.push(`Occupied by ${room.occupied_by}`);
  }

  // Hard 4: Reserved/assigned to another active or upcoming booking
  for (const other of Object.values(allBookings)) {
    if (other.booking_id === booking.booking_id) continue;
    if (isCancelledOrDoneStatus(other.status)) continue;
    if (other.room === room.room) {
      eligible = false;
      reasons.push(`Assigned to ${other.guest} (${other.booking_id})`);
      break;
    }
  }

  // Hard 5: Step-free MUST be Floor 1
  if ((booking.step_free || constraints.stepFree) && room.floor !== 1) {
    eligible = false;
    reasons.push('step_free requires Floor 1');
  }

  // Hard 5b: Lift outage / notice constraint for guests with children
  const hasChild = bookingHasChild(booking);
  if (
    overrides.maxFloorForChildren != null &&
    hasChild &&
    room.floor > overrides.maxFloorForChildren
  ) {
    eligible = false;
    reasons.push(`Children restricted to Floor <= ${overrides.maxFloorForChildren}`);
  }

  // Hard 6: Room size cannot be smaller than booked/required
  const neededRank = Math.max(
    roomSizeRank(booking.room_type),
    roomSizeRank(constraints.minRoomSize)
  );
  const roomRank = roomSizeRank(room.type);
  if (roomRank < neededRank) {
    eligible = false;
    reasons.push(`Room (${room.type}) smaller than required (${constraints.minRoomSize})`);
  }

  // Hard 7: Cleanliness check for immediate arrival
  if (options.requireCleanNow && (!room.clean || room.cleaner_inside)) {
    eligible = false;
    reasons.push(room.cleaner_inside ? 'Cleaner inside right now' : 'Room is dirty');
  }

  if (!eligible) {
    return { room: room.room, eligible: false, reasons, score: -9999 };
  }

  // --- Soft scoring ---
  // Clean rooms strongly preferred even for pre-assignment
  if (room.clean && !room.cleaner_inside) {
    score += 200;
    reasons.push('Clean & ready');
  } else if (room.cleaner_inside) {
    score += 60;
    reasons.push('Being cleaned now');
  } else {
    score -= 120;
    reasons.push('Needs cleaning');
  }

  // Exact room size match preserves larger rooms (doubles/families) for guests who need them
  const sizeDiff = roomRank - neededRank;
  if (sizeDiff === 0) {
    score += 300;
    reasons.push('Exact size match');
  } else if (sizeDiff === 1) {
    score -= 60;
    reasons.push('1-tier upgrade');
  } else {
    score -= 180;
    reasons.push('2-tier upgrade (saves family room if avoided)');
  }

  // Preserve Floor 1 for step_free guests, and Floors <= maxFloorForChildren for families with children!
  if (!booking.step_free && !constraints.stepFree && overrides.avoidFloor1ForNonStepFree) {
    if (room.floor === 1) {
      score -= 150;
      reasons.push('Reserve Floor 1 for step-free');
    } else {
      score += 40;
    }
  }
  if (
    overrides.maxFloorForChildren != null &&
    !hasChild &&
    !booking.step_free &&
    !constraints.stepFree &&
    constraints.mustFloor === undefined &&
    room.floor <= overrides.maxFloorForChildren
  ) {
    score -= 140;
    reasons.push(`Reserve Floor <= ${overrides.maxFloorForChildren} for families with children`);
  }

  // Comment constraint: mustFloor
  if (constraints.mustFloor !== undefined) {
    if (room.floor === constraints.mustFloor) {
      score += 400;
      reasons.push(`Matches requested Floor ${constraints.mustFloor}`);
    } else {
      score -= 500;
      reasons.push(`Misses requested Floor ${constraints.mustFloor}`);
    }
  }

  // Comment constraint: preferredFloors & avoidFloors
  if (constraints.preferredFloors.includes(room.floor)) {
    score += 120;
    reasons.push(`Preferred Floor ${room.floor}`);
  }
  if (constraints.avoidFloors.includes(room.floor)) {
    score -= 220;
    reasons.push(`Avoid Floor ${room.floor}`);
  }

  // Comment constraint: preferRooms & avoidRooms
  if (constraints.preferRooms.includes(room.room)) {
    score += 500;
    reasons.push(`Explicitly requested Room ${room.room}`);
  }
  if (constraints.avoidRooms.includes(room.room)) {
    score -= 600;
    reasons.push(`Guest asked to avoid Room ${room.room}`);
  }

  // Quiet preference: higher floor, end of corridor (X01 or X05)
  if (constraints.preferQuiet) {
    score += room.floor * 25;
    const unit = room.room % 10;
    if (unit === 1 || unit === 5) {
      score += 20;
    }
    reasons.push('Quietness score applied');
  }

  // Proximity / same floor as companion guest
  if (constraints.sameFloorAsGuest) {
    const targetName = constraints.sameFloorAsGuest.toLowerCase();
    const companion = Object.values(allBookings).find(
      (b) =>
        b.booking_id !== booking.booking_id &&
        !isCancelledOrDoneStatus(b.status) &&
        b.guest.toLowerCase().includes(targetName) &&
        b.room !== null
    );
    if (companion && companion.room !== null) {
      const compFloor = Math.floor(companion.room / 100);
      if (room.floor === compFloor) {
        score += 350;
        if (Math.abs(room.room - companion.room) <= 2) {
          score += 100;
          reasons.push(`Adjacent to ${companion.guest} (${companion.room})`);
        } else {
          reasons.push(`Same floor as ${companion.guest} (${companion.room})`);
        }
      } else {
        score -= 150;
      }
    }
  }

  // Keep current room if already valid to avoid churn
  if (booking.room === room.room) {
    score += 35;
  }

  return { room: room.room, eligible: true, reasons, score };
}

/**
 * Checks if a booking's currently assigned room is still valid and appropriate.
 */
export function isCurrentAssignmentValid(
  booking: Booking,
  rooms: RoomState[],
  allBookings: Record<string, Booking>,
  overrides: PolicyOverrides,
  brokenRooms: Set<number>,
  options: { requireCleanNow?: boolean } = {}
): { valid: boolean; reason: string } {
  if (!booking.room) {
    return { valid: false, reason: 'No room assigned' };
  }
  const room = rooms.find((r) => r.room === booking.room);
  if (!room) {
    return { valid: false, reason: `Room ${booking.room} not found` };
  }
  const constraints = booking._parsedConstraints || parseBookingConstraints(booking);
  const evaluation = evaluateRoomForBooking(
    room,
    booking,
    constraints,
    allBookings,
    overrides,
    brokenRooms,
    options
  );
  if (!evaluation.eligible) {
    return { valid: false, reason: evaluation.reasons.join('; ') };
  }
  // If mustFloor / avoidRooms was violated (e.g. pre-assigned before comment parsed, or policy change)
  if (
    !isActiveOccupancyStatus(booking.status) &&
    constraints.mustFloor !== undefined &&
    room.floor !== constraints.mustFloor
  ) {
    return { valid: false, reason: `Floor ${room.floor} != requested Floor ${constraints.mustFloor}` };
  }
  if (!isActiveOccupancyStatus(booking.status) && constraints.avoidRooms.includes(room.room)) {
    return { valid: false, reason: `Guest requested to avoid room ${room.room}` };
  }
  // Hard check: if maxFloorForChildren is active and booking has child, current room above limit is invalid
  if (
    overrides.maxFloorForChildren != null &&
    bookingHasChild(booking) &&
    room.floor > overrides.maxFloorForChildren
  ) {
    return {
      valid: false,
      reason: `Floor ${room.floor} exceeds child max Floor ${overrides.maxFloorForChildren}`,
    };
  }
  return { valid: true, reason: 'Valid' };
}

/**
 * Computes room assignments across all bookings that need a room (arrived first, then upcoming by arrival_time).
 * Never moves already checked-in guests unless their room is blocked/broken/invalid!
 */
export function planRoomAllocations(
  rooms: RoomState[],
  bookings: Record<string, Booking>,
  overrides: PolicyOverrides,
  repairs: RepairTicket[]
): AllocationRecommendation[] {
  const brokenRooms = new Set(
    repairs.filter((r) => r.status !== 'done').map((r) => r.room)
  );

  // Clone bookings map so sequential recommendations don't double-book the same room
  const virtualBookings: Record<string, Booking> = {};
  for (const [id, b] of Object.entries(bookings)) {
    virtualBookings[id] = { ...b };
  }

  const recommendations: AllocationRecommendation[] = [];

  // Sort order:
  // 1. Arrived guests without a valid clean room (CRITICAL: 30-min walkout SLA!)
  // 2. Checked-in guests whose current room became blocked/broken (must relocate!)
  // 3. Upcoming bookings sorted by step_free first (scarce Floor 1), then earliest arrival_time, then largest room_type
  const needingCheck = Object.values(virtualBookings)
    .filter((b) => !isCancelledOrDoneStatus(b.status))
    .sort((a, b) => {
      const aArrived = isArrivedWaitingStatus(a.status) ? 0 : 1;
      const bArrived = isArrivedWaitingStatus(b.status) ? 0 : 1;
      if (aArrived !== bArrived) return aArrived - bArrived;

      const aIn = isActiveOccupancyStatus(a.status) ? 0 : 1;
      const bIn = isActiveOccupancyStatus(b.status) ? 0 : 1;
      if (aIn !== bIn) return aIn - bIn;

      // Scarce constraints first: step_free & family
      if (a.step_free !== b.step_free) return a.step_free ? -1 : 1;
      const aMins = parseHotelMinutes(a.arrival_time) ?? 9999;
      const bMins = parseHotelMinutes(b.arrival_time) ?? 9999;
      if (aMins !== bMins) return aMins - bMins;
      return roomSizeRank(b.room_type) - roomSizeRank(a.room_type);
    });

  for (const booking of needingCheck) {
    const arrivedNow = isArrivedWaitingStatus(booking.status);
    const checkedIn = isActiveOccupancyStatus(booking.status);

    // Do not move checked-in guests unless their room is blocked or affected by an active notice/override!
    if (checkedIn) {
      const currentRoom = rooms.find((r) => r.room === booking.room);
      const childAboveLimit =
        overrides.maxFloorForChildren != null &&
        bookingHasChild(booking) &&
        currentRoom != null &&
        currentRoom.floor > overrides.maxFloorForChildren;
      const mustEvacuate =
        !currentRoom ||
        overrides.blockedRooms.includes(currentRoom.room) ||
        overrides.blockedFloors.includes(currentRoom.floor) ||
        childAboveLimit;

      if (!mustEvacuate) {
        continue;
      }
    }

    const validity = isCurrentAssignmentValid(
      booking,
      rooms,
      virtualBookings,
      overrides,
      brokenRooms,
      { requireCleanNow: true }
    );

    const constraints = booking._parsedConstraints || parseBookingConstraints(booking);

    // If current assignment is valid AND (either not arrived yet or already clean), check if a much better comment match exists BEFORE arrival
    if (validity.valid && booking.room !== null) {
      if (arrivedNow) continue;
      // For upcoming bookings, if current room already satisfies mustFloor and preferRooms, keep it!
      const currentRoomObj = rooms.find((r) => r.room === booking.room);
      if (currentRoomObj) {
        const currentScore = evaluateRoomForBooking(
          currentRoomObj,
          booking,
          constraints,
          virtualBookings,
          overrides,
          brokenRooms,
          { requireCleanNow: true }
        );
        // Only swap pre-assignment if current room is dirty and a clean exact match exists, or comment constraint is much better
        const candidates = rooms
          .map((r) =>
            evaluateRoomForBooking(
              r,
              booking,
              constraints,
              virtualBookings,
              overrides,
              brokenRooms,
              { requireCleanNow: true }
            )
          )
          .filter((c) => c.eligible)
          .sort((a, b) => b.score - a.score);

        if (candidates.length > 0 && candidates[0].room !== booking.room && candidates[0].score - currentScore.score >= 180) {
          const best = candidates[0];
          virtualBookings[booking.booking_id].room = best.room;
          recommendations.push({
            booking_id: booking.booking_id,
            current_room: booking.room,
            recommended_room: best.room,
            reason: `Better fit before arrival (${best.reasons.slice(0, 2).join(', ')})`,
            urgent: false,
            candidates,
          });
        }
        continue;
      }
    }

    // Needs a new assignment! Always require clean & ready so arriving guests are never sent to a dirty room.
    const candidates = rooms
      .map((r) =>
        evaluateRoomForBooking(
          r,
          booking,
          constraints,
          virtualBookings,
          overrides,
          brokenRooms,
          { requireCleanNow: true }
        )
      )
      .filter((c) => c.eligible)
      .sort((a, b) => b.score - a.score);

    // Fallback: if arrived guest has NO clean room, check if we shouldn't assign a dirty one (wait for cleaner, OR keep null)
    const best = candidates[0] ?? null;
    if (best && best.room !== booking.room) {
      virtualBookings[booking.booking_id].room = best.room;
      recommendations.push({
        booking_id: booking.booking_id,
        current_room: booking.room,
        recommended_room: best.room,
        reason: arrivedNow
          ? `Guest arrived (${validity.reason}) -> assign Room ${best.room}`
          : checkedIn
            ? `Evacuate blocked room ${booking.room} -> move to Room ${best.room}`
            : `Pre-assign Room ${best.room} (${best.reasons.slice(0, 2).join(', ')})`,
        urgent: arrivedNow || checkedIn,
        candidates,
      });
    } else if (!best && (arrivedNow || checkedIn)) {
      recommendations.push({
        booking_id: booking.booking_id,
        current_room: booking.room,
        recommended_room: null,
        reason: `NO ELIGIBLE ROOM AVAILABLE (${validity.reason})`,
        urgent: true,
        candidates: [],
      });
    }
  }

  return recommendations;
}

export function getNeededRoomType(booking: Booking): RoomType {
  const c = booking._parsedConstraints || parseBookingConstraints(booking);
  return roomSizeRank(c.minRoomSize) >= roomSizeRank(booking.room_type)
    ? c.minRoomSize
    : booking.room_type;
}
