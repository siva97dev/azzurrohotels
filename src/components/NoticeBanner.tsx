import { AlertTriangle, CheckCircle2, Clock } from 'lucide-react';
import { hotelMinutesBetween } from '../engine/timeUtils';
import { NoticeItem } from '../types/hotel';

interface NoticeBannerProps {
  notices: NoticeItem[];
  hotelTime: string;
  onApplyAction: (eventId: string | number, actionId: string) => void;
  onResolveNotice: (eventId: string | number) => void;
}

export function NoticeBanner({
  notices,
  hotelTime,
  onApplyAction,
  onResolveNotice,
}: NoticeBannerProps) {
  const active = notices.filter((n) => !n.resolved);
  if (active.length === 0) return null;

  return (
    <section aria-label="Urgent operational notices" className="notice-banner">
      {active.map((notice) => {
        const minsLeft = notice.deadline_time
          ? hotelMinutesBetween(hotelTime, notice.deadline_time)
          : null;

        return (
          <div key={notice.event_id} style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
            <div className="notice-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 700 }}>
                <AlertTriangle size={18} color="#fb7185" />
                <span>MID-DAY OPERATIONAL NOTICE (Event #{notice.event_id})</span>
                <span className="badge badge-neutral">Received {notice.received_at}</span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                {notice.deadline_time && (
                  <span className="badge badge-danger">
                    <Clock size={12} />
                    Deadline: {notice.deadline_time}
                    {minsLeft !== null && ` (${minsLeft >= 0 ? `${minsLeft}m left` : 'PAST DEADLINE'})`}
                  </span>
                )}
                <button
                  type="button"
                  className="btn btn-sm btn-emerald"
                  onClick={() => onResolveNotice(notice.event_id)}
                >
                  <CheckCircle2 size={14} />
                  Mark Handled
                </button>
              </div>
            </div>

            <p style={{ margin: 0, fontSize: '0.95rem', fontWeight: 600 }}>{notice.text}</p>
            {notice.parsed_summary && (
              <p className="muted" style={{ margin: 0, fontSize: '0.82rem' }}>
                Analysis: {notice.parsed_summary}
              </p>
            )}

            {notice.suggested_actions.length > 0 && (
              <div className="notice-actions">
                {notice.suggested_actions.map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    disabled={action.applied}
                    className={`btn btn-sm ${action.applied ? 'btn-emerald' : 'btn-primary'}`}
                    onClick={() => onApplyAction(notice.event_id, action.id)}
                    title={action.description}
                  >
                    {action.applied ? `Applied: ${action.label}` : action.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
