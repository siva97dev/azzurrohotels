export type RoomType = 'single' | 'double' | 'family';

export type ReplyTopic =
  | 'room_problem'
  | 'noise'
  | 'late_arrival'
  | 'early_checkin'
  | 'refund'
  | 'lost_property'
  | 'safety'
  | 'question';

export interface RoomState {
  room: number;
  floor: number;
  type: RoomType;
  occupied_by: string | null;
  clean: boolean;
  cleaner_inside: boolean;
}

export type BookingStatus =
  | 'confirmed'
  | 'upcoming'
  | 'pending'
  | 'arrived'
  | 'checked_in'
  | 'staying'
  | 'checked_out'
  | 'cancelled'
  | 'no_show'
  | string;

export interface Booking {
  booking_id: string;
  guest: string;
  room_type: RoomType;
  children: number;
  step_free: boolean;
  nights: number;
  status: BookingStatus;
  room: number | null;
  comment: string | null;
  arrival_time?: string | null;
  checkout_due?: string | null;
  // Local tracking metadata (not sent to API)
  _arrivedAt?: string | null;
  _lastEventId?: number;
  _parsedConstraints?: RoomConstraints;
}

export interface RoomConstraints {
  stepFree: boolean;
  mustFloor?: number;
  preferredFloors: number[];
  avoidFloors: number[];
  minRoomSize: RoomType;
  preferQuiet: boolean;
  preferRooms: number[];
  avoidRooms: number[];
  sameFloorAsGuest?: string;
  notes: string[];
  source: 'rules' | 'ai' | 'manual';
}

export type HotelEventType =
  | 'booking.created'
  | 'booking.changed'
  | 'booking.cancelled'
  | 'guest.arrived'
  | 'guest.checked_out'
  | 'message.received'
  | 'cleaning.finished'
  | 'repair.finished'
  | 'notice'
  | string;

export interface HotelEvent {
  event_id: string | number;
  seq?: number;
  type: HotelEventType;
  occurred_at: string;
  data: Record<string, unknown>;
}

export interface GuestMessage {
  message_id: string;
  booking_id: string;
  text: string;
  received_at: string;
  replied: boolean;
  reply_text?: string;
  reply_topics?: ReplyTopic[];
  escalate?: boolean;
  replied_at?: string;
  urgent_safety?: boolean;
  ai_drafted?: boolean;
}

export interface NoticeItem {
  event_id: string | number;
  text: string;
  received_at: string;
  deadline_time?: string | null;
  parsed_summary?: string;
  suggested_actions: NoticeSuggestedAction[];
  resolved: boolean;
}

export interface NoticeSuggestedAction {
  id: string;
  label: string;
  description: string;
  kind: 'block_floor' | 'block_room' | 'set_cleaners' | 'set_child_max_floor' | 'move_guest' | 'repair_room' | 'custom';
  payload: Record<string, unknown>;
  applied: boolean;
}

export interface RepairTicket {
  room: number;
  booking_id?: string;
  reason: string;
  urgent: boolean;
  reported_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  status: 'queued' | 'in_progress' | 'done';
}

export interface DirtyRoomTracker {
  room: number;
  dirty_since: string;
  clean_started_at?: string | null;
}

export interface DecisionLogEntry {
  id: string;
  real_time: string;
  hotel_time: string;
  category: 'assign' | 'clean' | 'repair' | 'reply' | 'notice' | 'event' | 'error' | 'system';
  message: string;
  details?: string;
}

export interface PolicyOverrides {
  autoPilot: boolean;
  autoAssign: boolean;
  autoClean: boolean;
  autoRepair: boolean;
  autoReply: boolean;
  maxCleaners: number;
  maxRepairWorkers: number;
  blockedRooms: number[];
  blockedFloors: number[];
  avoidFloor1ForNonStepFree: boolean;
  maxFloorForChildren?: number | null;
}

export type AiProvider = 'none' | 'gemini' | 'openai';

export interface AiConfig {
  provider: AiProvider;
  apiKey: string;
  model: string;
}

export type ConnectionMode = 'live' | 'simulator';

export interface HotelRuntimeState {
  connected: boolean;
  mode: ConnectionMode;
  dayFinished: boolean;
  hotelTime: string;
  eventCursor: number;
  rooms: RoomState[];
  bookings: Record<string, Booking>;
  events: HotelEvent[];
  messages: GuestMessage[];
  notices: NoticeItem[];
  repairs: RepairTicket[];
  dirtyRooms: Record<number, DirtyRoomTracker>;
  logs: DecisionLogEntry[];
  lastBookingsSyncReal: number;
  lastError: string | null;
  requestCount: number;
}
