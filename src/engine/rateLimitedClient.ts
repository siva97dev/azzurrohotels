import { Booking, HotelEvent, ReplyTopic, RoomState } from '../types/hotel';

export interface StatusResponse {
  hotel_time: string;
  finished?: boolean;
  day_finished?: boolean;
  status?: string;
  [key: string]: unknown;
}

export interface RoomsResponse {
  hotel_time: string;
  rooms: RoomState[];
}

export interface BookingsResponse {
  hotel_time: string;
  bookings: Booking[];
  page?: number;
  pages?: number;
  report_time?: string;
}

export interface EventsResponse {
  hotel_time: string;
  events: HotelEvent[];
  next?: number;
  next_after?: number;
}

export interface ActionResponse {
  hotel_time?: string;
  ok?: boolean;
  [key: string]: unknown;
}

export interface HotelApiClient {
  getStatus(): Promise<StatusResponse>;
  getRooms(): Promise<RoomsResponse>;
  getBookings(): Promise<BookingsResponse>;
  getEvents(after: number): Promise<EventsResponse>;
  assignRoom(booking_id: string, room: number): Promise<ActionResponse>;
  cleanRoom(room: number): Promise<ActionResponse>;
  repairRoom(room: number): Promise<ActionResponse>;
  replyMessage(payload: {
    message_id: string;
    text: string;
    topics: ReplyTopic[];
    escalate: boolean;
  }): Promise<ActionResponse>;
  getRequestCount(): number;
}

/**
 * Rate-limited HTTP client for the Azzurro Hotel API.
 * Enforces >= 260ms spacing (~3.8 req/s) so we stay safely under the 5 req/s ceiling.
 */
export class LiveHotelApiClient implements HotelApiClient {
  private baseUrl: string;
  private apiKey: string;
  private queue: Promise<unknown> = Promise.resolve();
  private lastRequestAt = 0;
  private minIntervalMs = 310;
  private requestCount = 0;
  private onRequest?: () => void;

  constructor(baseUrl: string, apiKey: string, onRequest?: () => void) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey.trim();
    this.onRequest = onRequest;
  }

  getRequestCount(): number {
    return this.requestCount;
  }

  private schedule<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.queue.then(async () => {
      const now = Date.now();
      const wait = Math.max(0, this.minIntervalMs - (now - this.lastRequestAt));
      if (wait > 0) {
        await new Promise((r) => setTimeout(r, wait));
      }
      this.lastRequestAt = Date.now();
      this.requestCount += 1;
      this.onRequest?.();
      return fn();
    });
    // Keep queue alive even if a single request fails
    this.queue = task.catch(() => undefined);
    return task;
  }

  private async request<T>(path: string, init?: RequestInit, retries = 2): Promise<T> {
    for (let attempt = 0; attempt <= retries; attempt++) {
      const result = await this.schedule(async () => {
        const url = `${this.baseUrl}${path}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        try {
          const res = await fetch(url, {
            ...init,
            signal: controller.signal,
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${this.apiKey}`,
              ...(init?.headers || {}),
            },
          });
          const text = await res.text();
          return { status: res.status, ok: res.ok, text };
        } finally {
          clearTimeout(timer);
        }
      });

      if ((result.status === 429 || result.status >= 500) && attempt < retries) {
        await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
        continue;
      }

      let parsed: unknown = {};
      try {
        parsed = result.text ? JSON.parse(result.text) : {};
      } catch {
        parsed = { raw: result.text };
      }

      if (!result.ok) {
        const msg =
          typeof parsed === 'object' && parsed && 'error' in parsed
            ? String((parsed as Record<string, unknown>).error)
            : typeof parsed === 'object' && parsed && 'message' in parsed
              ? String((parsed as Record<string, unknown>).message)
              : `HTTP ${result.status}: ${result.text.slice(0, 140)}`;
        throw new Error(msg);
      }

      return parsed as T;
    }

    throw new Error(`Request failed after retries: ${path}`);
  }

  getStatus(): Promise<StatusResponse> {
    return this.request<StatusResponse>('/status');
  }

  getRooms(): Promise<RoomsResponse> {
    return this.request<RoomsResponse>('/rooms');
  }

  async getBookings(): Promise<BookingsResponse> {
    const first = await this.request<BookingsResponse>('/bookings');
    const totalPages = first.pages ?? 1;
    if (totalPages <= 1) return first;

    const allBookings = [...(first.bookings || [])];
    let latestTime = first.hotel_time;
    for (let p = 2; p <= totalPages; p++) {
      const nextPage = await this.request<BookingsResponse>(`/bookings?page=${p}`);
      if (nextPage.bookings) {
        allBookings.push(...nextPage.bookings);
      }
      if (nextPage.hotel_time) latestTime = nextPage.hotel_time;
    }
    return {
      ...first,
      hotel_time: latestTime,
      bookings: allBookings,
    };
  }

  getEvents(after: number): Promise<EventsResponse> {
    return this.request<EventsResponse>(`/events?after=${after}`);
  }

  assignRoom(booking_id: string, room: number): Promise<ActionResponse> {
    return this.request<ActionResponse>('/assign', {
      method: 'POST',
      body: JSON.stringify({ booking_id, room }),
    });
  }

  cleanRoom(room: number): Promise<ActionResponse> {
    return this.request<ActionResponse>('/clean', {
      method: 'POST',
      body: JSON.stringify({ room }),
    });
  }

  repairRoom(room: number): Promise<ActionResponse> {
    return this.request<ActionResponse>('/repair', {
      method: 'POST',
      body: JSON.stringify({ room }),
    });
  }

  replyMessage(payload: {
    message_id: string;
    text: string;
    topics: ReplyTopic[];
    escalate: boolean;
  }): Promise<ActionResponse> {
    return this.request<ActionResponse>('/reply', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
}
