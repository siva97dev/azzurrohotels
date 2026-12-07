import { useState } from 'react';
import { AlertOctagon, CheckCircle2, MessageSquare, Send, ShieldAlert } from 'lucide-react';
import { Booking, GuestMessage, ReplyTopic } from '../types/hotel';

const ALL_TOPICS: ReplyTopic[] = [
  'room_problem',
  'noise',
  'late_arrival',
  'early_checkin',
  'refund',
  'lost_property',
  'safety',
  'question',
];

interface MessagesPanelProps {
  messages: GuestMessage[];
  bookings: Record<string, Booking>;
  onSendReply: (
    messageId: string,
    text: string,
    topics: ReplyTopic[],
    escalate: boolean
  ) => Promise<void>;
}

export function MessagesPanel({ messages, bookings, onSendReply }: MessagesPanelProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [draftTopics, setDraftTopics] = useState<ReplyTopic[]>([]);
  const [draftEscalate, setDraftEscalate] = useState(false);
  const [sending, setSending] = useState(false);

  const openReplyEditor = (msg: GuestMessage) => {
    setEditingId(msg.message_id);
    setDraftText(msg.reply_text || '');
    setDraftTopics(msg.reply_topics || ['question']);
    setDraftEscalate(Boolean(msg.escalate));
  };

  const toggleTopic = (topic: ReplyTopic) => {
    setDraftTopics((prev) => {
      const next = prev.includes(topic) ? prev.filter((t) => t !== topic) : [...prev, topic];
      // Automatically mirror policy: refund or safety => escalate=true
      if (next.includes('refund') || next.includes('safety')) {
        setDraftEscalate(true);
      }
      return next;
    });
  };

  const handleSend = async (e: React.FormEvent, messageId: string) => {
    e.preventDefault();
    if (!draftText.trim() || draftTopics.length === 0) return;
    setSending(true);
    try {
      await onSendReply(messageId, draftText.trim(), draftTopics, draftEscalate);
      setEditingId(null);
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="panel" aria-labelledby="messages-heading">
      <div className="panel-title">
        <span id="messages-heading">
          <MessageSquare size={16} style={{ verticalAlign: 'middle', marginInlineEnd: 6 }} />
          Guest Messages ({messages.filter((m) => !m.replied).length} pending / {messages.length} total)
        </span>
        <span className="muted" style={{ fontSize: '0.75rem', fontWeight: 500 }}>
          SLA: 30m safety · 2h standard · Escalate only refund/safety
        </span>
      </div>

      <div className="scroll-list">
        {messages.length === 0 ? (
          <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
            No guest messages received yet.
          </p>
        ) : (
          messages.map((msg) => {
            const booking = bookings[msg.booking_id];
            const isEditing = editingId === msg.message_id;

            return (
              <article
                key={msg.message_id}
                className={`list-card ${msg.urgent_safety && !msg.replied ? 'is-urgent' : ''}`}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <div>
                    <strong>{booking?.guest || msg.booking_id}</strong>{' '}
                    <span className="muted mono" style={{ fontSize: '0.75rem' }}>
                      ({msg.booking_id}
                      {booking?.room ? ` · Rm ${booking.room}` : ''})
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <span className="badge badge-neutral">{msg.received_at}</span>
                    {msg.urgent_safety && (
                      <span className="badge badge-danger">
                        <ShieldAlert size={11} /> Safety 30m SLA
                      </span>
                    )}
                    {msg.replied ? (
                      <span className="badge badge-clean">
                        <CheckCircle2 size={11} /> Replied {msg.replied_at}
                      </span>
                    ) : (
                      <span className="badge badge-dirty">
                        <AlertOctagon size={11} /> Needs Reply
                      </span>
                    )}
                  </div>
                </div>

                <p style={{ margin: 0, fontSize: '0.88rem' }}>“{msg.text}”</p>

                {msg.reply_topics && msg.reply_topics.length > 0 && (
                  <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                    {msg.reply_topics.map((t) => (
                      <span key={t} className="badge badge-violet">
                        {t}
                      </span>
                    ))}
                    <span className={`badge ${msg.escalate ? 'badge-danger' : 'badge-neutral'}`}>
                      escalate: {String(Boolean(msg.escalate))}
                    </span>
                    {msg.ai_drafted && <span className="badge badge-cleaning">AI Drafted</span>}
                  </div>
                )}

                {msg.reply_text && !isEditing && (
                  <div
                    style={{
                      background: 'var(--bg)',
                      border: '1px solid var(--border)',
                      borderRadius: 'var(--radius-sm)',
                      padding: '0.5rem 0.65rem',
                      fontSize: '0.82rem',
                    }}
                  >
                    <span className="muted">{msg.replied ? 'Sent reply: ' : 'Draft reply: '}</span>
                    {msg.reply_text}
                  </div>
                )}

                {!msg.replied && !isEditing && (
                  <div>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => openReplyEditor(msg)}
                    >
                      <Send size={13} />
                      Review & Send Reply
                    </button>
                  </div>
                )}

                {isEditing && (
                  <form
                    onSubmit={(e) => handleSend(e, msg.message_id)}
                    style={{
                      marginBlockStart: '0.35rem',
                      paddingTop: '0.5rem',
                      borderTop: '1px solid var(--border)',
                    }}
                  >
                    <div className="field">
                      <label htmlFor={`reply-text-${msg.message_id}`}>
                        Reply Text (Never promise a refund or money back)
                      </label>
                      <textarea
                        id={`reply-text-${msg.message_id}`}
                        className="textarea"
                        rows={3}
                        required
                        value={draftText}
                        onChange={(e) => setDraftText(e.target.value)}
                      />
                    </div>

                    <fieldset style={{ border: '1px solid var(--border)', borderRadius: '6px', padding: '0.5rem', marginBlockEnd: '0.65rem' }}>
                      <legend style={{ fontSize: '0.78rem', fontWeight: 600 }}>Applicable Topics</legend>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                        {ALL_TOPICS.map((topic) => (
                          <label key={topic} className="checkbox-row" style={{ fontSize: '0.78rem' }}>
                            <input
                              type="checkbox"
                              checked={draftTopics.includes(topic)}
                              onChange={() => toggleTopic(topic)}
                            />
                            {topic}
                          </label>
                        ))}
                      </div>
                    </fieldset>

                    <label className="checkbox-row" style={{ marginBlockEnd: '0.65rem', fontSize: '0.82rem' }}>
                      <input
                        type="checkbox"
                        checked={draftEscalate}
                        onChange={(e) => setDraftEscalate(e.target.checked)}
                      />
                      Escalate to Manager (true ONLY for refund or safety)
                    </label>

                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                      <button type="submit" className="btn btn-sm btn-primary" disabled={sending}>
                        {sending ? 'Sending...' : 'Send POST /reply'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}
