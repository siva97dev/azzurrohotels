import { useEffect, useId, useRef, useState } from 'react';
import { Accessibility, ArrowRightLeft, Search, X } from 'lucide-react';
import { parseBookingConstraints } from '../engine/commentParser';
import { evaluateRoomForBooking, isCancelledOrDoneStatus } from '../engine/roomAllocator';
import { Booking, PolicyOverrides, RepairTicket, RoomState } from '../types/hotel';

interface BookingsTableProps {
  bookings: Record<string, Booking>;
  rooms: RoomState[];
  overrides: PolicyOverrides;
  repairs: RepairTicket[];
  onManualAssign: (bookingId: string, room: number) => Promise<void>;
}

export function BookingsTable({
  bookings,
  rooms,
  overrides,
  repairs,
  onManualAssign,
}: BookingsTableProps) {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'active' | 'all'>('active');
  const [editingBooking, setEditingBooking] = useState<Booking | null>(null);
  const [selectedRoom, setSelectedRoom] = useState<string>('');
  const [assignError, setAssignError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const captionId = useId();
  const dialogTitleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (editingBooking && !dialog.open) {
      dialog.showModal();
    } else if (!editingBooking && dialog.open) {
      dialog.close();
    }
  }, [editingBooking]);

  const brokenRooms = new Set(repairs.filter((r) => r.status !== 'done').map((r) => r.room));

  const list = Object.values(bookings)
    .filter((b) => {
      if (statusFilter === 'active' && isCancelledOrDoneStatus(b.status)) return false;
      if (!query.trim()) return true;
      const q = query.toLowerCase();
      return (
        b.guest.toLowerCase().includes(q) ||
        b.booking_id.toLowerCase().includes(q) ||
        (b.comment || '').toLowerCase().includes(q) ||
        String(b.room || '').includes(q)
      );
    })
    .sort((a, b) => {
      if (a.status === 'arrived' && b.status !== 'arrived') return -1;
      if (b.status === 'arrived' && a.status !== 'arrived') return 1;
      return (a.arrival_time || '99:99').localeCompare(b.arrival_time || '99:99');
    });

  const openAssignModal = (b: Booking) => {
    setEditingBooking(b);
    setSelectedRoom(b.room ? String(b.room) : '');
    setAssignError(null);
  };

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBooking || !selectedRoom) return;
    setSubmitting(true);
    setAssignError(null);
    try {
      await onManualAssign(editingBooking.booking_id, Number(selectedRoom));
      setEditingBooking(null);
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="panel" aria-labelledby={captionId}>
      <div className="panel-title">
        <span id={captionId}>Bookings & Constraint Ledger ({list.length})</span>
        <search>
          <form
            onSubmit={(e) => e.preventDefault()}
            style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}
          >
            <label htmlFor="booking-search" className="muted" style={{ fontSize: '0.8rem' }}>
              <Search size={14} style={{ verticalAlign: 'middle' }} />
            </label>
            <input
              id="booking-search"
              type="search"
              className="input"
              style={{ minBlockSize: '32px', inlineSize: '200px', fontSize: '0.82rem' }}
              placeholder="Search guest, ID, comment..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <select
              aria-label="Filter bookings"
              className="select"
              style={{ minBlockSize: '32px', fontSize: '0.82rem' }}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'active' | 'all')}
            >
              <option value="active">Active & Upcoming</option>
              <option value="all">All Bookings</option>
            </select>
          </form>
        </search>
      </div>

      <div tabIndex={0} role="region" aria-labelledby={captionId} className="table-wrapper">
        <table className="data-table">
          <thead>
            <tr>
              <th>Guest</th>
              <th>Type / Needs</th>
              <th>Status & Time</th>
              <th>Room</th>
              <th>Comment & Parsed Rules</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {list.length === 0 ? (
              <tr>
                <td colSpan={6} className="muted">
                  No bookings match the current filter.
                </td>
              </tr>
            ) : (
              list.map((b) => {
                const constraints = b._parsedConstraints || parseBookingConstraints(b);
                const isWaiting = b.status === 'arrived' && !b.room;

                return (
                  <tr key={b.booking_id}>
                    <th>
                      <div>{b.guest}</div>
                      <div className="muted mono" style={{ fontSize: '0.73rem', fontWeight: 400 }}>
                        {b.booking_id}
                      </div>
                    </th>
                    <td data-label="Type / Needs">
                      <div style={{ display: 'flex', gap: '0.25rem', flexWrap: 'wrap' }}>
                        <span className="badge badge-neutral">{b.room_type}</span>
                        {b.children > 0 && (
                          <span className="badge badge-violet">{b.children} child</span>
                        )}
                        {(b.step_free || constraints.stepFree) && (
                          <span className="badge badge-cleaning">
                            <Accessibility size={11} /> Floor 1
                          </span>
                        )}
                      </div>
                    </td>
                    <td data-label="Status & Time">
                      <span
                        className={`badge ${
                          isWaiting
                            ? 'badge-danger'
                            : b.status === 'checked_in'
                              ? 'badge-clean'
                              : b.status === 'cancelled'
                                ? 'badge-neutral'
                                : 'badge-dirty'
                        }`}
                      >
                        {b.status}
                      </span>
                      <div className="muted" style={{ fontSize: '0.74rem', marginBlockStart: 2 }}>
                        {b.arrival_time ? `Arr ${b.arrival_time}` : b.checkout_due ? `Out ${b.checkout_due}` : `${b.nights}n`}
                      </div>
                    </td>
                    <td data-label="Room">
                      {b.room ? (
                        <strong className="mono" style={{ fontSize: '0.95rem' }}>
                          {b.room}
                        </strong>
                      ) : (
                        <span className="muted">Unassigned</span>
                      )}
                    </td>
                    <td data-label="Comment & Rules">
                      {b.comment ? (
                        <div style={{ fontSize: '0.8rem' }}>{b.comment}</div>
                      ) : (
                        <span className="muted">—</span>
                      )}
                      {constraints.notes.length > 0 && (
                        <div style={{ display: 'flex', gap: '0.25rem', flexWrap: 'wrap', marginBlockStart: 4 }}>
                          {constraints.notes.map((n, i) => (
                            <span key={i} className="badge badge-violet" style={{ fontSize: '0.68rem' }}>
                              {n}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td data-label="Action">
                      {!isCancelledOrDoneStatus(b.status) && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => openAssignModal(b)}
                        >
                          <ArrowRightLeft size={13} />
                          {b.room ? 'Move' : 'Assign'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <dialog
        ref={dialogRef}
        className="app-dialog"
        aria-labelledby={dialogTitleId}
        onClose={() => {
          if (dialogRef.current) dialogRef.current.returnValue = '';
          setEditingBooking(null);
        }}
      >
        {editingBooking && (
          <>
            <div className="dialog-header">
              <h1 id={dialogTitleId} className="dialog-title">
                Assign / Move {editingBooking.guest}
              </h1>
              <button
                type="button"
                className="btn btn-sm"
                aria-label="Close dialog"
                onClick={() => setEditingBooking(null)}
              >
                <X size={15} />
              </button>
            </div>

            <p className="muted" style={{ marginBlockStart: 0, fontSize: '0.84rem' }}>
              Booked: <strong>{editingBooking.room_type}</strong> · Children: {editingBooking.children} ·{' '}
              Step-free: {editingBooking.step_free ? 'Yes (Floor 1)' : 'No'}
              {editingBooking.comment ? ` · Comment: "${editingBooking.comment}"` : ''}
            </p>

            {assignError && <div className="error-banner">{assignError}</div>}

            <form onSubmit={handleAssignSubmit}>
              <div className="field">
                <label htmlFor="manual-room-select">Select Room (ranked by suitability)</label>
                <select
                  id="manual-room-select"
                  className="select"
                  required
                  autoFocus
                  value={selectedRoom}
                  onChange={(e) => setSelectedRoom(e.target.value)}
                >
                  <option value="">Choose a room...</option>
                  {rooms
                    .map((r) => {
                      const constraints =
                        editingBooking._parsedConstraints || parseBookingConstraints(editingBooking);
                      const ev = evaluateRoomForBooking(
                        r,
                        editingBooking,
                        constraints,
                        bookings,
                        overrides,
                        brokenRooms
                      );
                      return { room: r, ev };
                    })
                    .sort((a, b) => b.ev.score - a.ev.score)
                    .map(({ room, ev }) => (
                      <option key={room.room} value={room.room}>
                        Room {room.room} ({room.type}, Fl {room.floor}) —{' '}
                        {ev.eligible ? `Recommended (${ev.score})` : `Blocked: ${ev.reasons[0]}`}
                        {!room.clean ? ' [DIRTY]' : ''}
                      </option>
                    ))}
                </select>
              </div>

              <div className="dialog-footer">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setEditingBooking(null)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  {submitting ? 'Assigning...' : 'Confirm Assignment'}
                </button>
              </div>
            </form>
          </>
        )}
      </dialog>
    </section>
  );
}
