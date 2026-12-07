import {
  Booking,
  GuestMessage,
  NoticeSuggestedAction,
  ReplyTopic,
  RoomState,
} from '../types/hotel';
import { extractDeadlineFromText } from './timeUtils';

export interface MessageClassification {
  topics: ReplyTopic[];
  escalate: boolean;
  urgentSafety: boolean;
  needsRepair: boolean;
  mentionedRoom: number | null;
  draftReply: string;
}

const VALID_TOPICS: ReplyTopic[] = [
  'room_problem',
  'noise',
  'late_arrival',
  'early_checkin',
  'refund',
  'lost_property',
  'safety',
  'question',
];

export function sanitizeReplyTopics(topics: string[]): ReplyTopic[] {
  const set = new Set<ReplyTopic>();
  for (const t of topics) {
    if (VALID_TOPICS.includes(t as ReplyTopic)) {
      set.add(t as ReplyTopic);
    }
  }
  if (set.size === 0) set.add('question');
  return Array.from(set);
}

/**
 * Safety guard: NEVER promise money back, refunds, discounts, or compensation.
 * Strips or rewrites accidental promises (especially from LLM drafts).
 */
export function enforceNoRefundPromise(text: string, hasRefundTopic: boolean): string {
  const promisePattern =
    /\b(will|can|happy to|glad to|we'?ll|we are going to|approved|already approved|confirm(?:ed|ing)?|guaranteed)\s+(?:to\s+)?(?:issue|give|provide|offer|grant|process|send|approve|confirm)?\s*(?:a\s+|your\s+)?(?:full\s+|partial\s+)?(refund|money back|compensation|discount|reimbursement)\b/i;

  if (promisePattern.test(text) || /\byou will (?:receive|get) (?:a )?(?:refund|money back)\b/i.test(text)) {
    return 'Thank you for your message. I have escalated your refund inquiry to our hotel manager, as only a manager can authorize or confirm any refund or financial adjustment.';
  }

  if (hasRefundTopic && !/manager/i.test(text)) {
    return `${text.trim()} I have escalated your refund request to our hotel manager, who is the only person authorized to review and approve any reimbursement and will follow up with you directly.`;
  }

  return text;
}

/**
 * Deterministic classifier and response generator for guest messages.
 */
export function classifyAndDraftReply(
  message: GuestMessage,
  booking: Booking | undefined,
  rooms: RoomState[]
): MessageClassification {
  const text = message.text || '';
  const lower = text.toLowerCase();
  const topics: ReplyTopic[] = [];

  // Extract explicit room number if mentioned
  const roomMatch = lower.match(/\b(?:room\s+#?|in\s+#?)([1-4]0[1-5])\b/);
  const mentionedRoom = roomMatch ? Number(roomMatch[1]) : booking?.room ?? null;

  // 1. Safety hazards (30-min SLA + escalate = true!) - multilingual
  const safetyPattern =
    /\b(fire|smoke|burn(?:ing)?|spark(?:ing|s)?|electric(?:al)?\s*(?:shock|hazard|smoke|wire)|gas\s*(?:leak|smell)|carbon monoxide|flood(?:ing)?|broken\s*glass|shattered|bleeding|injur(?:y|ed)|hurt|unsafe|intruder|break[\s-]*in|lock\s*(?:broken|won't lock|doesn't lock|jammed|nahi)|darwaza.*lock|door\s*(?:won't|cannot|doesn't)\s*(?:lock|close)|stuck\s*in|trapped|medical|ambulance|emergency|fell|slip(?:ped|pery)|mold|mould|scald(?:ing)?|exposed\s*wire|fuego|humo|chispas|quemando|fuga\s*de\s*gas|inundaci[oó]n|vidrio\s*roto|herido|peligro|emergencia|incendie|fum[eé]e|fuite\s*de\s*gaz|bless[eé]|feuer|rauch|gasleck|notfall)\b/i;
  const urgentSafety = safetyPattern.test(lower);
  if (urgentSafety) {
    topics.push('safety');
  }

  // 2. Refund / compensation requests (escalate = true, NEVER promise!) - multilingual
  const refundPattern =
    /\b(refund|money\s*back|reimburse|reimbursement|compensat(?:e|ion)|discount|waive|charge\s*back|overcharged|billing\s*error|credit|partial\s*refund|full\s*refund|cancel\s*with\s*refund|reembolso|devoluci[oó]n|devolver(?:me|nos)?\s*(?:el\s*)?dinero|compensaci[oó]n|descuento|remboursement|rembourser|r[uü]ckerstattung|erstattung|rimborso)\b/i;
  if (refundPattern.test(lower)) {
    topics.push('refund');
  }

  // 3. Room problems / maintenance (triggers POST /repair!) - multilingual
  const roomProblemPattern =
    /\b(broken|not working|doesn't work|does not work|won't work|malfunction|leak(?:ing|s)?|drip(?:ping)?|clogged|blocked|no hot water|cold water|heating|heater|radiator|air\s*con(?:ditioning)?|\bac\b|thermostat|wifi.*(?:down|broken|not working)|no\s*(?:wifi|wi-fi|internet|hot water|water|power|electricity)|tv\s*(?:broken|not working)|light(?:bulb)?\s*(?:out|broken|flicker|not working)|lamp\s*(?:broken|not working)|outlet|socket|plug|shower\s*(?:broken|cold|clogged|leak|no water|not working)|toilet\s*(?:broken|clogged|blocked|won't flush|overflow|leak)|drain\s*(?:clogged|blocked)|sink\s*(?:clogged|blocked|leak|broken)|tap\s*(?:broken|leak|dripping)|faucet|window\s*(?:stuck|won't|broken)|curtain\s*(?:broken|fell)|blind\s*(?:broken|stuck)|bed\s*(?:broken|frame)|keycard\s*(?:not working|broken)|lock\s*(?:broken|jammed|won't|nahi)|(?<!next\s)door\s*(?:broken|stuck|jammed|won't|doesn't|handle)|dirty|stain(?:ed)?|smell(?:s|y)?|odor|odour|bugs|cockroach|ant|mice|no funciona|roto|rota|averiado|ducha|grifo|inodoro|retrete|lavabo|calefacci[oó]n|aire\s*acondicionado|arreglar(?:la|lo)?|reparar|poca agua|agua fr[ií]a|gotera|fuga|enchufe|cerradura|ventana|sucio|sucia|ne fonctionne pas|cass[eé]|douche|robinet|chauffage|climatisation|r[eé]parer|funktioniert nicht|kaputt|dusche|heizung|doccia|rotto|non funziona)\b/i;
  const needsRepair =
    roomProblemPattern.test(lower) &&
    !/\b(dirty\s*towels? only|extra\s*towels?)\b/i.test(lower);
  if (roomProblemPattern.test(lower)) {
    topics.push('room_problem');
  }

  // 4. Noise complaints - multilingual
  if (
    /\b(noise|noisy|loud|music|party|barking|shouting|construction|drilling|siren|bang(?:ing)?|thump(?:ing)?|can't sleep|cannot sleep|kept awake|disturb(?:ing|ance)|ruido|ruidoso|m[uú]sica|fiesta|gritando|no puedo dormir|bruit|bruyant|l[aä]rm|laut|rumore)\b/i.test(
      lower
    )
  ) {
    topics.push('noise');
  }

  // 5. Late arrival - multilingual
  if (
    /\b(late\s*arrival|arriving\s*late|arrive\s*late|running\s*late|delayed|flight\s*delay|train\s*delay|traffic|stuck\s*(?:in|behind)\s*(?:traffic|an?\s*accident)|motorway|highway|hold\s*(?:our|my)\s*room|don'?t\s*give\s*(?:our|my)\s*room\s*away|won't\s*(?:make|arrive)|after\s*(?:18|19|20|21|22|midnight|\d{1,2}\s*pm)|check[\s-]*in\s*late|llegar(?:e|emos)?\s*tarde|retraso|vuelo retrasado|arriver\s*tard|retard|sp[aä]t\s*ankommen|versp[aä]tung|in\s*ritardo)\b/i.test(
      lower
    )
  ) {
    topics.push('late_arrival');
  }

  // 6. Early check-in - multilingual
  if (
    /\b(early\s*check[\s-]*in|check[\s-]*in\s*early|arrive\s*early|arriving\s*early|get\s*(?:in|into)\s*(?:the\s*)?room\s*(?:sooner|early|earlier)|check[\s-]*in\s*sooner|before\s*(?:check[\s-]*in|\d{1,2}\s*am)|drop\s*(?:off\s*)?(?:bags|luggage)\s*early|room\s*ready\s*early|llegar\s*temprano|antes de tiempo|entrar antes|maletas\s*antes|arriver\s*t[oô]t|fr[uü]her\s*einchecken|check-in\s*anticipato)\b/i.test(
      lower
    )
  ) {
    topics.push('early_checkin');
  }

  // 7. Lost property - multilingual
  if (
    /\b(lost|left\s*(?:my|our|behind)|forgot|forgotten|missing\s*(?:item|bag|phone|charger|wallet|passport|keys|jacket|watch|glasses|ring)|misplaced|found\s*(?:item|property|a|my|our)|(?:did|has)\s*(?:housekeeping|anyone|staff)\s*find|took\s*(?:it|my)\s*off|perdido|perd[ií]|olvid[eé]|dej[eé]|objetos perdidos|perdu|oubli[eé]|verloren|vergessen|perso|dimenticato)\b/i.test(
      lower
    )
  ) {
    topics.push('lost_property');
  }

  // 8. Question (explicit info inquiry or fallback when no specific topic matched)
  if (
    topics.length === 0 ||
    /\b(what time|where is|how do i|how much|what is|is there|do you have|breakfast|parking|checkout|check-out|wifi password|password|towels?|pillows?|iron|hairdryer|reception|hours|a qu[eé] hora|desayuno|aparcamiento|contrase[nñ]a|d[oó]nde est[aá]|petit[\s-]*d[eé]jeuner|fr[uü]hst[uü]ck)\b/i.test(
      lower
    )
  ) {
    if (!topics.includes('question')) {
      topics.push('question');
    }
  }

  const finalTopics = sanitizeReplyTopics(topics);
  const escalate = finalTopics.includes('refund') || finalTopics.includes('safety');

  const guestName = booking?.guest ? booking.guest.split(' ')[0] : 'Guest';
  const parts: string[] = [`Hello ${guestName}, thank you for contacting the front desk.`];

  if (finalTopics.includes('safety')) {
    parts.push(
      'Your safety is our immediate priority. I have escalated this urgently to our hotel manager and duty team right away.'
    );
    if (mentionedRoom) {
      parts.push(`Please exit Room ${mentionedRoom} or stay in a safe area if there is any immediate hazard while our team responds.`);
    }
  }

  if (finalTopics.includes('room_problem')) {
    if (mentionedRoom && rooms.some((r) => r.room === mentionedRoom)) {
      parts.push(
        `We have dispatched our maintenance technician to Room ${mentionedRoom} right away (repairs take approximately 45 minutes).`
      );
    } else {
      parts.push(
        'We have logged this room issue and are dispatching our maintenance technician right away.'
      );
    }
  }

  if (finalTopics.includes('noise')) {
    parts.push(
      'We sincerely apologize for the noise disturbance. Our team is addressing the source immediately so you can rest comfortably.'
    );
  }

  if (finalTopics.includes('late_arrival')) {
    parts.push(
      'Thank you for letting us know about your late arrival. We have noted this on your booking and will keep your room ready for you.'
    );
  }

  if (finalTopics.includes('early_checkin')) {
    parts.push(
      'We have noted your early check-in request and will prioritize preparing your room as soon as it is clean and available.'
    );
  }

  if (finalTopics.includes('lost_property')) {
    parts.push(
      'We have logged your lost property report with housekeeping and front desk so we can check the room and lost-and-found right away.'
    );
  }

  if (finalTopics.includes('refund')) {
    parts.push(
      'Regarding your request for a refund or billing adjustment, I have escalated your message to our hotel manager, who is the only person authorized to approve refunds and will review this with you directly.'
    );
  }

  if (finalTopics.includes('question') && finalTopics.length === 1) {
    if (/\bbreakfast\b/i.test(lower)) {
      parts.push('Breakfast is served daily in the main dining room, and our front desk team can assist with any dietary needs.');
    } else if (/\bcheck[\s-]*out\b/i.test(lower)) {
      parts.push('Standard check-out details are on your booking; please let us know at reception if you need assistance with luggage.');
    } else if (/\bwi-?fi|internet|password\b/i.test(lower)) {
      parts.push('Complimentary Wi-Fi is available throughout the hotel; please check your welcome card or ask reception for the current network code.');
    } else if (/\bparking\b/i.test(lower)) {
      parts.push('Guest parking information is available at reception upon arrival—please share your vehicle registration if needed.');
    } else {
      parts.push('Our reception team has received your inquiry and is happy to assist—please let us know if you need anything else.');
    }
  }

  const draftReply = enforceNoRefundPromise(parts.join(' '), finalTopics.includes('refund'));

  return {
    topics: finalTopics,
    escalate,
    urgentSafety,
    needsRepair: needsRepair || (urgentSafety && mentionedRoom !== null),
    mentionedRoom,
    draftReply,
  };
}

/**
 * Rule-based parser for plain-English mid-day notices.
 * Extracts deadline + structured suggested actions so the operator can act within seconds.
 */
export function parseNoticeHeuristics(text: string): {
  deadline: string | null;
  summary: string;
  actions: NoticeSuggestedAction[];
} {
  const deadline = extractDeadlineFromText(text);
  const lower = text.toLowerCase();
  const actions: NoticeSuggestedAction[] = [];
  const summaryParts: string[] = [];

  // Check for floor closure / evacuation / outage / noise
  const floorMatches = Array.from(lower.matchAll(/\bfloor\s*([1-4])\b/g)).map((m) => Number(m[1]));
  const isClosureOrEvac = /\b(evacuate|close|closed|out of service|outage|shut off|shut down|leak|burst|no power|no water|unusable|clear|empty|vacate|unavailable)\b/i.test(
    lower
  );
  if (floorMatches.length > 0 && isClosureOrEvac) {
    for (const f of Array.from(new Set(floorMatches))) {
      actions.push({
        id: `block-floor-${f}`,
        label: `Block Floor ${f} & relocate affected guests`,
        description: `Marks Floor ${f} out of service and moves any active/assigned bookings off Floor ${f}.`,
        kind: 'block_floor',
        payload: { floor: f },
        applied: false,
      });
      summaryParts.push(`Close/evacuate Floor ${f}`);
    }
  }

  // Check for specific rooms out of order / inspection / evacuation / repair
  const roomMatches = Array.from(lower.matchAll(/\b([1-4]0[1-5])\b/g)).map((m) => Number(m[1]));
  const needsRoomBlock =
    isClosureOrEvac || /\b(moved|move|relocate|inspector|inspection|keep empty|stay empty)\b/i.test(lower);
  const needsRoomRepair =
    /\b(broken|repair|maintenance|issue|problem|heater|ac|plumbing|flood|leak|burst)\b/i.test(lower);

  if (roomMatches.length > 0 && (needsRoomBlock || needsRoomRepair)) {
    for (const r of Array.from(new Set(roomMatches))) {
      actions.push({
        id: `block-room-${r}`,
        label: `Block Room ${r} & relocate if occupied`,
        description: `Blocks Room ${r} from new assignments and moves current guest if needed.`,
        kind: 'block_room',
        payload: { room: r },
        applied: false,
      });
      if (needsRoomRepair) {
        actions.push({
          id: `repair-room-${r}`,
          label: `Dispatch repair to Room ${r}`,
          description: `Queues or sends the repair technician to Room ${r}.`,
          kind: 'repair_room',
          payload: { room: r },
          applied: false,
        });
      }
      summaryParts.push(
        needsRoomRepair ? `Room ${r} maintenance/block` : `Block & clear Room ${r}`
      );
    }
  }

  // Check for cleaner capacity change (e.g., "one cleaner sick", "only 1 cleaner")
  if (/\b(cleaner|housekeep(?:ing|er))\b/i.test(lower)) {
    if (/\b(sick|home|ill|unavailable|absent|only 1|one cleaner|down to 1)\b/i.test(lower)) {
      actions.push({
        id: 'set-cleaners-1',
        label: 'Set max concurrent cleaners = 1',
        description: 'Reduces automatic cleaning dispatches to 1 active cleaner.',
        kind: 'set_cleaners',
        payload: { maxCleaners: 1 },
        applied: false,
      });
      summaryParts.push('Cleaner capacity reduced to 1');
    } else if (/\b(extra cleaner|3 cleaners|three cleaners)\b/i.test(lower)) {
      actions.push({
        id: 'set-cleaners-3',
        label: 'Set max concurrent cleaners = 3',
        description: 'Allows 3 concurrent cleaning jobs.',
        kind: 'set_cleaners',
        payload: { maxCleaners: 3 },
        applied: false,
      });
      summaryParts.push('Cleaner capacity increased to 3');
    }
  }

  // Check for elevator / lift outage (forces mobility / children / heavy luggage to lower floors)
  if (/\b(lift|elevator)\b/i.test(lower) && /\b(out|broken|down|maintenance|service|stopped|stops at|no higher|not working)\b/i.test(lower)) {
    const stopFloorMatch = lower.match(/(?:stops?\s*at|up\s*to|only\s*(?:reaches?|serves?|to))\s*floor\s*([1-3])/i);
    const maxFloor = stopFloorMatch ? Number(stopFloorMatch[1]) : 1;
    if (/\b(child|children|kid|kids|family|families|stroller|pram)\b/i.test(lower) || stopFloorMatch) {
      actions.push({
        id: `set-child-max-floor-${maxFloor}`,
        label: `Restrict guests with children to Floor <= ${maxFloor} & relocate`,
        description: `Moves any guests with children above Floor ${maxFloor} down to Floor 1–${maxFloor} and enforces this for future arrivals.`,
        kind: 'set_child_max_floor',
        payload: { maxFloor },
        applied: false,
      });
      summaryParts.push(`Lift stops at Floor ${maxFloor} — children/families restricted to Floor <= ${maxFloor}`);
    } else {
      summaryParts.push('Elevator out of service — check mobility/floor requests');
    }
  }

  const summary =
    summaryParts.length > 0
      ? summaryParts.join(' · ')
      : 'Manual review recommended — inspect notice details and apply overrides below.';

  return { deadline, summary, actions };
}
