import { Booking, RoomConstraints, RoomType } from '../types/hotel';

const SIZE_RANK: Record<RoomType, number> = {
  single: 1,
  double: 2,
  family: 3,
};

export function maxRoomSize(a: RoomType, b: RoomType): RoomType {
  return SIZE_RANK[a] >= SIZE_RANK[b] ? a : b;
}

export function roomSizeRank(type: RoomType): number {
  return SIZE_RANK[type];
}

export function getRoomTypeFromNumber(roomNum: number): RoomType {
  const lastDigit = roomNum % 10;
  if (lastDigit === 1 || lastDigit === 2) return 'single';
  if (lastDigit === 3 || lastDigit === 4) return 'double';
  return 'family';
}

export function getFloorFromNumber(roomNum: number): number {
  return Math.floor(roomNum / 100);
}

/**
 * Deterministic rule-based parser for booking fields + free-text comment.
 * Extracts structured room constraints that the allocator enforces or scores.
 */
export function parseBookingConstraints(booking: Booking): RoomConstraints {
  const comment = (booking.comment || '').trim();
  const lower = comment.toLowerCase();

  let stepFree = Boolean(booking.step_free);
  let mustFloor: number | undefined;
  const preferredFloors: number[] = [];
  const avoidFloors: number[] = [];
  let minRoomSize: RoomType = booking.room_type;
  let preferQuiet = false;
  const preferRooms: number[] = [];
  const avoidRooms: number[] = [];
  let sameFloorAsGuest: string | undefined;
  const notes: string[] = [];

  if (booking.step_free) {
    notes.push('step_free flag -> Floor 1 required');
  }

  // Children check: a single room cannot comfortably hold children
  if (booking.children >= 2 && SIZE_RANK[minRoomSize] < SIZE_RANK.family) {
    minRoomSize = 'family';
    notes.push(`${booking.children} children -> family room`);
  } else if (booking.children === 1 && SIZE_RANK[minRoomSize] < SIZE_RANK.double) {
    minRoomSize = 'double';
    notes.push('1 child -> at least double room');
  }

  if (comment) {
    // 1. Mobility / step-free indicators
    if (
      /\b(step[\s-]*free|wheelchair|mobility|crutch|crutches|no stairs|cannot (?:use|climb) stairs|avoid stairs|bad knee|bad knees|walker|scooter|stroller|pram|accessible)\b/i.test(
        lower
      )
    ) {
      stepFree = true;
      mustFloor = 1;
      notes.push('Mobility/stairs comment -> Floor 1 required');
    }

    // 2. Explicit & range floor requests (e.g., "floor 3 or higher", "above floor 2", "floor 3+")
    const rangeHigherMatch = lower.match(
      /\b(?:floor\s*([1-4])\s*(?:or\s*(?:higher|above|up)|and\s*(?:above|higher)|\+)|(?:above|higher\s*than)\s*floor\s*([1-3]))\b/i
    );
    if (rangeHigherMatch && !stepFree) {
      const baseFloor = rangeHigherMatch[1]
        ? Number(rangeHigherMatch[1])
        : Number(rangeHigherMatch[2]) + 1;
      for (let f = baseFloor; f <= 4; f++) preferredFloors.push(f);
      for (let f = 1; f < baseFloor; f++) avoidFloors.push(f);
      notes.push(`Floor ${baseFloor} or higher preferred`);
    }

    const rangeLowerMatch = lower.match(
      /\b(?:floor\s*([1-4])\s*(?:or\s*(?:lower|below))|(?:below|lower\s*than|nothing\s*above(?:\s*the)?)\s*(?:floor\s*([2-4])|(first|1st|second|2nd|third|3rd)\s*floor))\b/i
    );
    if (rangeLowerMatch) {
      const wordToNum: Record<string, number> = {
        first: 1,
        '1st': 1,
        second: 2,
        '2nd': 2,
        third: 3,
        '3rd': 3,
      };
      const maxFloor = rangeLowerMatch[1]
        ? Number(rangeLowerMatch[1])
        : rangeLowerMatch[2]
          ? Number(rangeLowerMatch[2]) - 1
          : /nothing\s*above/i.test(rangeLowerMatch[0])
            ? wordToNum[rangeLowerMatch[3]]
            : wordToNum[rangeLowerMatch[3]] - 1;
      for (let f = 1; f <= maxFloor; f++) preferredFloors.push(f);
      for (let f = maxFloor + 1; f <= 4; f++) avoidFloors.push(f);
      notes.push(`Floor ${maxFloor} or lower preferred`);
    }

    if (!rangeHigherMatch && !rangeLowerMatch) {
      if (/\b(ground floor|first floor|1st floor|floor 1)\b/i.test(lower)) {
        if (!/\b(not|no|avoid)\s+(?:on\s+)?(?:the\s+)?(ground floor|first floor|1st floor|floor 1)\b/i.test(lower)) {
          mustFloor = 1;
          notes.push('Requested Floor 1');
        } else {
          avoidFloors.push(1);
          notes.push('Avoid Floor 1');
        }
      }
      if (/\b(second floor|2nd floor|floor 2)\b/i.test(lower)) {
        if (!/\b(not|no|avoid)\s+(?:on\s+)?(?:the\s+)?(second floor|2nd floor|floor 2)\b/i.test(lower)) {
          if (!stepFree) mustFloor = 2;
          notes.push('Requested Floor 2');
        } else {
          avoidFloors.push(2);
          notes.push('Avoid Floor 2');
        }
      }
      if (/\b(third floor|3rd floor|floor 3)\b/i.test(lower)) {
        if (!/\b(not|no|avoid)\s+(?:on\s+)?(?:the\s+)?(third floor|3rd floor|floor 3)\b/i.test(lower)) {
          if (!stepFree) mustFloor = 3;
          notes.push('Requested Floor 3');
        } else {
          avoidFloors.push(3);
          notes.push('Avoid Floor 3');
        }
      }
      if (/\b(fourth floor|4th floor|floor 4|top floor|highest floor)\b/i.test(lower)) {
        if (!/\b(not|no|avoid)\s+(?:on\s+)?(?:the\s+)?(fourth floor|4th floor|floor 4|top floor)\b/i.test(lower)) {
          if (!stepFree) {
            mustFloor = 4;
          }
          notes.push('Requested Floor 4 / top floor');
        } else {
          avoidFloors.push(4);
          notes.push('Avoid Floor 4');
        }
      }
    }

    // General high/low floor preferences
    if (/\b(high floor|upper floor|higher floor)\b/i.test(lower) && !stepFree) {
      preferredFloors.push(4, 3);
      if (!avoidFloors.includes(1)) avoidFloors.push(1);
      notes.push('Prefers high floor (3-4)');
    }
    if (/\b(low floor|lower floor)\b/i.test(lower)) {
      preferredFloors.push(1, 2);
      notes.push('Prefers low floor (1-2)');
    }

    // 3. Quiet / Noise sensitivity
    if (
      /\b(quiet|peaceful|light sleeper|no noise|away from (?:noise|street|lobby|reception|lift|elevator|stairs)|silence|sleep early|working|study)\b/i.test(
        lower
      )
    ) {
      preferQuiet = true;
      if (!stepFree && mustFloor === undefined) {
        preferredFloors.push(4, 3);
        if (!avoidFloors.includes(1)) avoidFloors.push(1);
      }
      notes.push('Quiet room preferred (higher floor / away from lobby)');
    }

    // 4. Room size / extra beds / crib / upgrade / second guest joining requests
    if (/\b(family room|need (?:a )?family|two extra beds|2 extra beds|bunk)\b/i.test(lower)) {
      minRoomSize = maxRoomSize(minRoomSize, 'family');
      notes.push('Comment requires family room');
    } else if (
      /\b(double room|double bed|king bed|queen bed|crib|cot|baby bed|extra bed|two beds|twin|bigger room|larger room|bigger bed|larger bed|upgrade|partner|spouse|husband|wife|girlfriend|boyfriend|fianc[eé]e?|joining me|coming with me|two of us|2 of us|both of us|two guests|2 guests|extra guest|extra person|booked for one)\b/i.test(
        lower
      )
    ) {
      if (booking.room_type === 'single') {
        minRoomSize = maxRoomSize(minRoomSize, 'double');
        notes.push('Comment needs at least double room');
      } else if (/\b(extra bed|crib|cot|bigger room|larger room)\b/i.test(lower) && booking.room_type === 'double') {
        minRoomSize = maxRoomSize(minRoomSize, 'family');
        notes.push('Extra bed/space comment on double -> family room');
      }
    }

    // 5. Explicit room numbers (101-405)
    const avoidMatches = lower.matchAll(/\b(?:not|avoid|except|never|bad experience in)\s+(?:room\s+)?([1-4]0[1-5])\b/g);
    for (const m of avoidMatches) {
      const r = Number(m[1]);
      if (!avoidRooms.includes(r)) {
        avoidRooms.push(r);
        notes.push(`Avoid room ${r}`);
      }
    }
    const roomMatches = lower.matchAll(/\b(?:room\s+#?|in\s+#?)([1-4]0[1-5])\b/g);
    for (const m of roomMatches) {
      const r = Number(m[1]);
      if (!avoidRooms.includes(r) && !preferRooms.includes(r)) {
        preferRooms.push(r);
        notes.push(`Requested room ${r}`);
      }
    }

    // 6. Proximity / same floor as another guest
    const companionMatch = comment.match(
      /(?:[Ss]ame floor as|[Nn]ear|[Nn]ext to|[Cc]lose to|[Bb]eside|[Aa]djacent to|[Ww]ith)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/
    );
    if (companionMatch && companionMatch[1]) {
      const candidate = companionMatch[1].trim();
      if (!/^(?:Room|Floor|Lift|Elevator|Lobby|Stairs|Reception)$/i.test(candidate)) {
        sameFloorAsGuest = candidate;
        notes.push(`Same floor / near guest: ${candidate}`);
      }
    }
  }

  // Step-free always forces Floor 1
  if (stepFree) {
    mustFloor = 1;
  }

  return {
    stepFree,
    mustFloor,
    preferredFloors: Array.from(new Set(preferredFloors)),
    avoidFloors: Array.from(new Set(avoidFloors)),
    minRoomSize,
    preferQuiet,
    preferRooms,
    avoidRooms,
    sameFloorAsGuest,
    notes,
    source: 'rules',
  };
}
