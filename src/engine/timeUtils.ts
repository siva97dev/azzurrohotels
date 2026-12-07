/**
 * Utilities for parsing and comparing hotel timestamps.
 * The API may return "HH:MM" (e.g. "06:15") or full ISO timestamps (e.g. "2026-12-07T06:15:00Z").
 */

export function parseHotelMinutes(timeStr: string | null | undefined): number | null {
  if (!timeStr || typeof timeStr !== 'string') return null;
  const trimmed = timeStr.trim();

  // Match HH:MM or HH:MM:SS with optional am/pm (handles "14:30", "1:20pm", "2026-05-01T14:30:00")
  const match = trimmed.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (!match) return null;

  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const meridiem = match[4]?.toLowerCase();
  if (Number.isNaN(hours) || Number.isNaN(minutes)) return null;

  if (meridiem === 'pm' && hours < 12) {
    hours += 12;
  } else if (meridiem === 'am' && hours === 12) {
    hours = 0;
  }

  return hours * 60 + minutes;
}

export function formatHotelMinutes(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatTimeShort(timeStr: string | null | undefined): string {
  if (!timeStr) return '--:--';
  const mins = parseHotelMinutes(timeStr);
  if (mins === null) return timeStr;
  return formatHotelMinutes(mins);
}

/**
 * Computes elapsed hotel minutes from `start` to `end`.
 * Returns 0 if either is invalid or end <= start.
 */
export function hotelMinutesBetween(
  start: string | null | undefined,
  end: string | null | undefined
): number {
  const s = parseHotelMinutes(start);
  const e = parseHotelMinutes(end);
  if (s === null || e === null) return 0;
  return e - s;
}

export function extractDeadlineFromText(text: string): string | null {
  // Look for patterns like "by 15:00", "before 16:30", "until 14:00", or bare "15:00"
  const match =
    text.match(/(?:by|before|until|deadline(?:\s+is)?|at)\s+(\d{1,2}:\d{2})/i) ||
    text.match(/\b(\d{1,2}:\d{2})\b/);
  if (!match) return null;
  const mins = parseHotelMinutes(match[1]);
  return mins !== null ? formatHotelMinutes(mins) : null;
}
