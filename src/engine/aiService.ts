import {
  AiConfig,
  Booking,
  GuestMessage,
  NoticeSuggestedAction,
  RoomConstraints,
  RoomState,
} from '../types/hotel';
import {
  classifyAndDraftReply,
  enforceNoRefundPromise,
  MessageClassification,
  parseNoticeHeuristics,
  sanitizeReplyTopics,
} from './messageResponder';
import { parseBookingConstraints } from './commentParser';

async function callLlmJson<T>(
  aiConfig: AiConfig,
  systemPrompt: string,
  userPrompt: string,
  timeoutMs = 7000
): Promise<T | null> {
  if (aiConfig.provider === 'none' || !aiConfig.apiKey.trim()) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (aiConfig.provider === 'gemini') {
      const model = aiConfig.model.trim() || 'gemini-2.0-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(aiConfig.apiKey.trim())}`;

      const res = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.1,
          },
        }),
      });
      if (!res.ok) return null;
      const json = await res.json();
      const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) return null;
      return JSON.parse(rawText) as T;
    }

    if (aiConfig.provider === 'openai') {
      const model = aiConfig.model.trim() || 'gpt-4o-mini';
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${aiConfig.apiKey.trim()}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!res.ok) return null;
      const json = await res.json();
      const rawText = json?.choices?.[0]?.message?.content;
      if (!rawText) return null;
      return JSON.parse(rawText) as T;
    }

    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Enhances booking comment parsing with AI if configured, falling back to deterministic rules.
 */
export async function analyzeBookingWithAi(
  booking: Booking,
  aiConfig: AiConfig
): Promise<RoomConstraints> {
  const baseline = parseBookingConstraints(booking);
  if (!booking.comment || aiConfig.provider === 'none' || !aiConfig.apiKey.trim()) {
    return baseline;
  }

  interface AiCommentResult {
    stepFree?: boolean;
    mustFloor?: number | null;
    preferredFloors?: number[];
    avoidFloors?: number[];
    minRoomSize?: 'single' | 'double' | 'family';
    preferQuiet?: boolean;
    preferRooms?: number[];
    avoidRooms?: number[];
    sameFloorAsGuest?: string | null;
    notes?: string[];
  }

  const system = `You parse hotel guest booking comments into structured room constraints.
Hotel layout: 4 floors (1-4). Rooms X01, X02 are single; X03, X04 are double; X05 is family.
Step-free guests MUST be on floor 1. Guests can get a bigger room than booked, never smaller.
Return ONLY valid JSON with keys:
stepFree (boolean), mustFloor (1|2|3|4|null), preferredFloors (number[]), avoidFloors (number[]),
minRoomSize ("single"|"double"|"family"), preferQuiet (boolean), preferRooms (number[]), avoidRooms (number[]),
sameFloorAsGuest (string|null), notes (string[]).`;

  const user = `Booking: ${JSON.stringify({
    guest: booking.guest,
    room_type: booking.room_type,
    children: booking.children,
    step_free: booking.step_free,
    comment: booking.comment,
  })}`;

  const aiResult = await callLlmJson<AiCommentResult>(aiConfig, system, user);
  if (!aiResult) return baseline;

  const stepFree = Boolean(baseline.stepFree || aiResult.stepFree);
  const mergedNotes = Array.from(
    new Set([...baseline.notes, ...(Array.isArray(aiResult.notes) ? aiResult.notes : [])])
  );

  return {
    stepFree,
    mustFloor: stepFree
      ? 1
      : aiResult.mustFloor && [1, 2, 3, 4].includes(aiResult.mustFloor)
        ? aiResult.mustFloor
        : baseline.mustFloor,
    preferredFloors: Array.from(
      new Set([...baseline.preferredFloors, ...(aiResult.preferredFloors || [])])
    ).filter((f) => [1, 2, 3, 4].includes(f)),
    avoidFloors: Array.from(
      new Set([...baseline.avoidFloors, ...(aiResult.avoidFloors || [])])
    ).filter((f) => [1, 2, 3, 4].includes(f)),
    minRoomSize:
      aiResult.minRoomSize &&
      ['single', 'double', 'family'].includes(aiResult.minRoomSize) &&
      (aiResult.minRoomSize === 'family' ||
        (aiResult.minRoomSize === 'double' && baseline.minRoomSize === 'single'))
        ? aiResult.minRoomSize
        : baseline.minRoomSize,
    preferQuiet: Boolean(baseline.preferQuiet || aiResult.preferQuiet),
    preferRooms: Array.from(
      new Set([...baseline.preferRooms, ...(aiResult.preferRooms || [])])
    ),
    avoidRooms: Array.from(
      new Set([...baseline.avoidRooms, ...(aiResult.avoidRooms || [])])
    ),
    sameFloorAsGuest: aiResult.sameFloorAsGuest || baseline.sameFloorAsGuest,
    notes: mergedNotes,
    source: 'ai',
  };
}

/**
 * Classifies and drafts a guest message reply using AI (if enabled) with strict policy guards.
 */
export async function analyzeMessageWithAi(
  message: GuestMessage,
  booking: Booking | undefined,
  rooms: RoomState[],
  aiConfig: AiConfig
): Promise<MessageClassification & { aiDrafted: boolean }> {
  const fallback = classifyAndDraftReply(message, booking, rooms);
  if (aiConfig.provider === 'none' || !aiConfig.apiKey.trim()) {
    return { ...fallback, aiDrafted: false };
  }

  interface AiReplyResult {
    topics?: string[];
    escalate?: boolean;
    needsRepair?: boolean;
    mentionedRoom?: number | null;
    replyText?: string;
  }

  const system = `You are the AI duty receptionist for a 20-room hotel (floors 1-4, rooms X01-X05).
Classify the guest message and write a concise, polite, helpful reply (2-4 sentences).
STRICT POLICIES:
1. Allowed topics ONLY: room_problem, noise, late_arrival, early_checkin, refund, lost_property, safety, question. Include EVERY topic that applies.
2. Set escalate=true ONLY when the guest wants money back/refund/compensation OR when someone could get hurt (safety). Otherwise escalate=false.
3. NEVER promise, approve, or imply a refund, discount, or money back. Only the hotel manager can agree to give money back; state clearly that you escalated it to the manager.
4. If something in a room is broken, set needsRepair=true and mention maintenance has been dispatched (takes ~45 minutes).
Return ONLY valid JSON: { "topics": string[], "escalate": boolean, "needsRepair": boolean, "mentionedRoom": number|null, "replyText": string }`;

  const user = JSON.stringify({
    message: message.text,
    guest: booking?.guest ?? 'Guest',
    assigned_room: booking?.room ?? null,
    booking_status: booking?.status ?? 'unknown',
  });

  const ai = await callLlmJson<AiReplyResult>(aiConfig, system, user);
  if (!ai || !ai.replyText) {
    return { ...fallback, aiDrafted: false };
  }

  // Merge AI topics with safety/refund guardrails from deterministic detector
  const mergedTopics = sanitizeReplyTopics([
    ...(Array.isArray(ai.topics) ? ai.topics : []),
    ...(fallback.topics.includes('safety') ? ['safety'] : []),
    ...(fallback.topics.includes('refund') ? ['refund'] : []),
  ]);

  const escalate =
    mergedTopics.includes('refund') ||
    mergedTopics.includes('safety') ||
    Boolean(ai.escalate && (mergedTopics.includes('refund') || mergedTopics.includes('safety')));

  const safeReply = enforceNoRefundPromise(ai.replyText, mergedTopics.includes('refund'));

  return {
    topics: mergedTopics,
    escalate,
    urgentSafety: mergedTopics.includes('safety'),
    needsRepair: Boolean(ai.needsRepair || fallback.needsRepair),
    mentionedRoom: ai.mentionedRoom ?? fallback.mentionedRoom,
    draftReply: safeReply,
    aiDrafted: true,
  };
}

/**
 * Analyzes an unexpected mid-day notice using AI + heuristics.
 */
export async function analyzeNoticeWithAi(
  text: string,
  rooms: RoomState[],
  bookings: Record<string, Booking>,
  aiConfig: AiConfig
): Promise<{
  deadline: string | null;
  summary: string;
  actions: NoticeSuggestedAction[];
}> {
  const heuristic = parseNoticeHeuristics(text);
  if (aiConfig.provider === 'none' || !aiConfig.apiKey.trim()) {
    return heuristic;
  }

  interface AiNoticeResult {
    deadline?: string | null;
    summary?: string;
    actions?: Array<{
      label: string;
      description: string;
      kind: 'block_floor' | 'block_room' | 'set_cleaners' | 'move_guest' | 'repair_room' | 'custom';
      payload: Record<string, unknown>;
    }>;
  }

  const system = `You analyze urgent operational notices at a 20-room hotel (rooms 101-105, 201-205, 301-305, 401-405).
Extract the deadline (HH:MM if mentioned), a concise 1-sentence operational summary, and actionable steps using these exact kinds:
- block_floor: payload { "floor": number }
- block_room: payload { "room": number }
- set_cleaners: payload { "maxCleaners": number }
- repair_room: payload { "room": number }
- move_guest: payload { "booking_id": string, "room": number }
- custom: payload { "note": string }
Return ONLY valid JSON: { "deadline": string|null, "summary": string, "actions": [...] }`;

  const occupiedSummary = rooms
    .filter((r) => r.occupied_by)
    .map((r) => ({ room: r.room, floor: r.floor, occupied_by: r.occupied_by, guest: bookings[r.occupied_by!]?.guest }));

  const ai = await callLlmJson<AiNoticeResult>(
    aiConfig,
    system,
    JSON.stringify({ notice: text, occupiedRooms: occupiedSummary })
  );

  if (!ai) return heuristic;

  const aiActions: NoticeSuggestedAction[] = Array.isArray(ai.actions)
    ? ai.actions.map((a, idx) => ({
        id: `ai-notice-${idx}-${Date.now()}`,
        label: a.label,
        description: a.description,
        kind: a.kind,
        payload: a.payload || {},
        applied: false,
      }))
    : [];

  // Deduplicate keeping heuristic actions + any additional AI actions
  const combined = [...heuristic.actions];
  for (const act of aiActions) {
    const dup = combined.some(
      (c) => c.kind === act.kind && JSON.stringify(c.payload) === JSON.stringify(act.payload)
    );
    if (!dup) combined.push(act);
  }

  return {
    deadline: ai.deadline || heuristic.deadline,
    summary: ai.summary || heuristic.summary,
    actions: combined,
  };
}
