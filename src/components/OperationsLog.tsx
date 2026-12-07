import { Activity, Award, Sparkles, Terminal, Wrench } from 'lucide-react';
import { SimulatorScoreSummary } from '../engine/simulator';
import { hotelMinutesBetween } from '../engine/timeUtils';
import {
  DecisionLogEntry,
  DirtyRoomTracker,
  HotelEvent,
  PolicyOverrides,
  RepairTicket,
  RoomState,
} from '../types/hotel';

interface OperationsLogProps {
  rooms: RoomState[];
  dirtyRooms: Record<number, DirtyRoomTracker>;
  repairs: RepairTicket[];
  logs: DecisionLogEntry[];
  events: HotelEvent[];
  overrides: PolicyOverrides;
  hotelTime: string;
  simScore: SimulatorScoreSummary | null;
}

export function OperationsLog({
  rooms,
  dirtyRooms,
  repairs,
  logs,
  events,
  overrides,
  hotelTime,
  simScore,
}: OperationsLogProps) {
  const cleaningNow = rooms.filter((r) => r.cleaner_inside);
  const dirtyQueue = rooms
    .filter((r) => !r.clean && !r.cleaner_inside && r.occupied_by === null)
    .map((r) => ({
      room: r.room,
      dirtyMins: dirtyRooms[r.room]
        ? hotelMinutesBetween(dirtyRooms[r.room].dirty_since, hotelTime)
        : 0,
    }))
    .sort((a, b) => b.dirtyMins - a.dirtyMins);

  const openRepairs = repairs.filter((r) => r.status !== 'done');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      {simScore && (
        <section className="panel" aria-labelledby="sim-score-heading">
          <h2 id="sim-score-heading" className="panel-title">
            <span>
              <Award size={16} style={{ verticalAlign: 'middle', marginInlineEnd: 6 }} />
              Simulator Score Telemetry
            </span>
          </h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.45rem', fontSize: '0.8rem' }}>
            <div>Arrivals handled: <strong>{simScore.arrivalsHandled}</strong></div>
            <div>Arrivals missed: <strong style={{ color: simScore.arrivalsMissed ? '#fb7185' : '#6ee7b7' }}>{simScore.arrivalsMissed}</strong></div>
            <div>Cleaned on time: <strong>{simScore.dirtyCleanedOnTime}</strong></div>
            <div>Cleaning SLA miss: <strong style={{ color: simScore.dirtyMissedSla ? '#fb7185' : '#6ee7b7' }}>{simScore.dirtyMissedSla}</strong></div>
            <div>Replies on time: <strong>{simScore.messagesRepliedOnTime}</strong></div>
            <div>Wrong escalation: <strong style={{ color: simScore.wrongEscalation ? '#fb7185' : '#6ee7b7' }}>{simScore.wrongEscalation}</strong></div>
            <div>Cleaner in occupied: <strong style={{ color: simScore.cleanerEnteredOccupied ? '#fb7185' : '#6ee7b7' }}>{simScore.cleanerEnteredOccupied}</strong></div>
            <div>Unnecessary moves: <strong style={{ color: simScore.unnecessaryMoves ? '#fb7185' : '#6ee7b7' }}>{simScore.unnecessaryMoves}</strong></div>
          </div>
        </section>
      )}

      <section className="panel" aria-labelledby="staff-status-heading">
        <h2 id="staff-status-heading" className="panel-title">
          <span>Housekeeping & Maintenance Dispatch</span>
        </h2>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', fontSize: '0.83rem' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 600, marginBlockEnd: '0.25rem' }}>
              <Sparkles size={14} color="#38bdf8" />
              Cleaners ({cleaningNow.length}/{overrides.maxCleaners} active · 30m/room · 4h SLA)
            </div>
            {cleaningNow.length === 0 && dirtyQueue.length === 0 ? (
              <span className="muted">All rooms clean!</span>
            ) : (
              <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                {cleaningNow.map((r) => (
                  <span key={r.room} className="badge badge-cleaning">
                    Cleaning {r.room}
                  </span>
                ))}
                {dirtyQueue.map((d) => (
                  <span
                    key={d.room}
                    className={`badge ${d.dirtyMins >= 180 ? 'badge-danger' : 'badge-dirty'}`}
                  >
                    Queue {d.room} ({d.dirtyMins}m)
                  </span>
                ))}
              </div>
            )}
          </div>

          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontWeight: 600, marginBlockEnd: '0.25rem' }}>
              <Wrench size={14} color="#f59e0b" />
              Repair Person ({openRepairs.filter((r) => r.status === 'in_progress').length}/{overrides.maxRepairWorkers} active · 45m/job · 2h SLA)
            </div>
            {openRepairs.length === 0 ? (
              <span className="muted">No pending repair tickets.</span>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                {openRepairs.map((r, i) => (
                  <div
                    key={`${r.room}-${i}`}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: '0.5rem',
                      background: 'var(--bg)',
                      padding: '0.4rem 0.6rem',
                      borderRadius: '6px',
                      border: '1px solid var(--border)',
                    }}
                  >
                    <span>
                      <strong>Room {r.room}</strong> · {r.reason}
                    </span>
                    <span className={`badge ${r.status === 'in_progress' ? 'badge-cleaning' : 'badge-dirty'}`}>
                      {r.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="panel" aria-labelledby="decision-log-heading">
        <h2 id="decision-log-heading" className="panel-title">
          <span>
            <Terminal size={15} style={{ verticalAlign: 'middle', marginInlineEnd: 6 }} />
            Autopilot Decision Log ({logs.length})
          </span>
        </h2>

        <div className="scroll-list" style={{ maxBlockSize: '270px' }}>
          {logs.length === 0 ? (
            <span className="muted" style={{ fontSize: '0.82rem' }}>
              Waiting for events...
            </span>
          ) : (
            logs.map((log) => (
              <div
                key={log.id}
                style={{
                  fontSize: '0.8rem',
                  padding: '0.45rem 0.6rem',
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                  borderRadius: '6px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.4rem' }}>
                  <span>
                    <span className="mono muted" style={{ marginInlineEnd: 6 }}>
                      [{log.hotel_time}]
                    </span>
                    <strong
                      style={{
                        color:
                          log.category === 'error'
                            ? '#fb7185'
                            : log.category === 'notice'
                              ? '#fda4af'
                              : log.category === 'assign'
                                ? '#6ee7b7'
                                : log.category === 'reply'
                                  ? '#ddd6fe'
                                  : '#7dd3fc',
                      }}
                    >
                      {log.category.toUpperCase()}
                    </strong>{' '}
                    {log.message}
                  </span>
                </div>
                {log.details && (
                  <div className="muted" style={{ fontSize: '0.74rem', marginBlockStart: 2 }}>
                    {log.details}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </section>

      <section className="panel" aria-labelledby="raw-events-heading">
        <h2 id="raw-events-heading" className="panel-title">
          <span>
            <Activity size={15} style={{ verticalAlign: 'middle', marginInlineEnd: 6 }} />
            Recent API Events ({events.length})
          </span>
        </h2>
        <div className="scroll-list" style={{ maxBlockSize: '190px' }}>
          {events.length === 0 ? (
            <span className="muted" style={{ fontSize: '0.82rem' }}>
              No events received yet.
            </span>
          ) : (
            events.slice(0, 40).map((ev) => (
              <div
                key={ev.event_id}
                className="mono"
                style={{
                  fontSize: '0.75rem',
                  padding: '0.35rem 0.55rem',
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                  borderRadius: '6px',
                }}
              >
                #{ev.event_id} [{ev.occurred_at}] <strong>{ev.type}</strong> {JSON.stringify(ev.data)}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
