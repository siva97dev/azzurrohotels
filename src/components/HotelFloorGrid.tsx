import {
  Ban,
  CheckCircle,
  Sparkles,
  User,
  Wrench,
} from 'lucide-react';
import { hotelMinutesBetween } from '../engine/timeUtils';
import {
  Booking,
  DirtyRoomTracker,
  PolicyOverrides,
  RepairTicket,
  RoomState,
} from '../types/hotel';

interface HotelFloorGridProps {
  rooms: RoomState[];
  bookings: Record<string, Booking>;
  dirtyRooms: Record<number, DirtyRoomTracker>;
  repairs: RepairTicket[];
  overrides: PolicyOverrides;
  hotelTime: string;
  onManualClean: (room: number) => void;
  onManualRepair: (room: number) => void;
  onToggleBlockRoom: (room: number) => void;
  onToggleBlockFloor: (floor: number) => void;
}

export function HotelFloorGrid({
  rooms,
  bookings,
  dirtyRooms,
  repairs,
  overrides,
  hotelTime,
  onManualClean,
  onManualRepair,
  onToggleBlockRoom,
  onToggleBlockFloor,
}: HotelFloorGridProps) {
  const floors = [4, 3, 2, 1];

  return (
    <section className="panel" aria-labelledby="floor-matrix-heading">
      <div className="panel-title">
        <span id="floor-matrix-heading">20-Room Live Floor Matrix</span>
        <span className="muted" style={{ fontSize: '0.78rem', fontWeight: 500 }}>
          X01–X02 Single · X03–X04 Double · X05 Family · Floor 1 = Step-free
        </span>
      </div>

      <div className="floors-stack">
        {floors.map((floor) => {
          const floorRooms = rooms
            .filter((r) => r.floor === floor)
            .sort((a, b) => a.room - b.room);
          const floorBlocked = overrides.blockedFloors.includes(floor);

          return (
            <div key={floor} className="floor-row">
              <div className="floor-label">
                <span>Floor {floor}</span>
                <span className="muted" style={{ fontSize: '0.7rem', fontWeight: 400 }}>
                  {floor === 1 ? 'Step-Free' : `Level ${floor}`}
                </span>
                <button
                  type="button"
                  className={`btn btn-sm ${floorBlocked ? 'btn-rose' : ''}`}
                  style={{ marginBlockStart: '0.35rem', minBlockSize: '24px', fontSize: '0.7rem' }}
                  onClick={() => onToggleBlockFloor(floor)}
                >
                  {floorBlocked ? 'Unblock' : 'Block Fl'}
                </button>
              </div>

              {floorRooms.map((room) => {
                const occupant = room.occupied_by ? bookings[room.occupied_by] : undefined;
                const preAssigned = !occupant
                  ? Object.values(bookings).find(
                      (b) =>
                        b.room === room.room &&
                        b.status !== 'cancelled' &&
                        b.status !== 'checked_out' &&
                        b.status !== 'no_show'
                    )
                  : undefined;

                const activeRepair = repairs.find(
                  (rp) => rp.room === room.room && rp.status !== 'done'
                );
                const dirtyInfo = dirtyRooms[room.room];
                const dirtyMins =
                  !room.clean && dirtyInfo
                    ? hotelMinutesBetween(dirtyInfo.dirty_since, hotelTime)
                    : 0;
                const isBlocked =
                  floorBlocked || overrides.blockedRooms.includes(room.room);

                const cardClasses = [
                  'room-card',
                  room.occupied_by ? 'is-occupied' : '',
                  !room.clean ? 'is-dirty' : '',
                  isBlocked ? 'is-blocked' : '',
                ]
                  .filter(Boolean)
                  .join(' ');

                return (
                  <article key={room.room} className={cardClasses} aria-label={`Room ${room.room}`}>
                    <div className="room-card-top">
                      <span className="room-number">{room.room}</span>
                      <span className="room-type-tag">{room.type}</span>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem' }}>
                      {isBlocked && (
                        <span className="badge badge-danger">
                          <Ban size={11} /> Blocked
                        </span>
                      )}
                      {room.cleaner_inside ? (
                        <span className="badge badge-cleaning">
                          <Sparkles size={11} /> Cleaning
                        </span>
                      ) : room.clean ? (
                        <span className="badge badge-clean">
                          <CheckCircle size={11} /> Clean
                        </span>
                      ) : (
                        <span className="badge badge-dirty">
                          Dirty {dirtyMins > 0 ? `${dirtyMins}m` : ''}
                        </span>
                      )}

                      {activeRepair && (
                        <span className="badge badge-danger">
                          <Wrench size={11} />{' '}
                          {activeRepair.status === 'in_progress' ? 'Repairing' : 'Repair Q'}
                        </span>
                      )}
                    </div>

                    <div className="room-guest" title={occupant?.guest || preAssigned?.guest || 'Vacant'}>
                      {occupant ? (
                        <>
                          <User size={11} style={{ verticalAlign: 'middle', marginInlineEnd: 3 }} />
                          {occupant.guest}
                        </>
                      ) : preAssigned ? (
                        <span className="muted">Held: {preAssigned.guest}</span>
                      ) : (
                        <span className="muted">Vacant</span>
                      )}
                    </div>

                    <div className="room-actions">
                      {!room.clean && !room.cleaner_inside && !room.occupied_by && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => onManualClean(room.room)}
                          title="Send cleaner"
                        >
                          Clean
                        </button>
                      )}
                      {!activeRepair && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => onManualRepair(room.room)}
                          title="Send repair person"
                        >
                          Repair
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onToggleBlockRoom(room.room)}
                        title={isBlocked ? 'Unblock room' : 'Block room from allocation'}
                      >
                        {overrides.blockedRooms.includes(room.room) ? 'Open' : 'Block'}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
}
