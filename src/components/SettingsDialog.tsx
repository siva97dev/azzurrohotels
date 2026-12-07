import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { AiConfig, AiProvider, ConnectionMode, PolicyOverrides } from '../types/hotel';

interface SettingsDialogProps {
  open: boolean;
  connected: boolean;
  mode: ConnectionMode;
  apiKey: string;
  baseUrl: string;
  aiConfig: AiConfig;
  overrides: PolicyOverrides;
  onClose: () => void;
  onConnect: (mode: ConnectionMode, apiKey: string, baseUrl: string) => Promise<void>;
  onSaveAiConfig: (cfg: AiConfig) => void;
  onUpdateOverrides: (next: PolicyOverrides) => void;
}

export function SettingsDialog({
  open,
  connected,
  mode,
  apiKey,
  baseUrl,
  aiConfig,
  overrides,
  onClose,
  onConnect,
  onSaveAiConfig,
  onUpdateOverrides,
}: SettingsDialogProps) {
  const [formMode, setFormMode] = useState<ConnectionMode>(mode);
  const [formKey, setFormKey] = useState(apiKey);
  const [useProxy, setUseProxy] = useState(baseUrl === '/hotel-api');
  const [customUrl, setCustomUrl] = useState(
    baseUrl === '/hotel-api' ? 'https://ai-interview.azzurrohotels.com:3007/api/hotel/v1' : baseUrl
  );
  const [aiProvider, setAiProvider] = useState<AiProvider>(aiConfig.provider);
  const [aiKey, setAiKey] = useState(aiConfig.apiKey);
  const [aiModel, setAiModel] = useState(aiConfig.model);
  const [connecting, setConnecting] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setFormMode(mode);
      setFormKey(apiKey);
      setAiProvider(aiConfig.provider);
      setAiKey(aiConfig.apiKey);
      setAiModel(aiConfig.model);
      setErrMsg(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, mode, apiKey, aiConfig]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrMsg(null);
    onSaveAiConfig({
      provider: aiProvider,
      apiKey: aiKey.trim(),
      model: aiModel.trim(),
    });

    if (connected) {
      onClose();
      return;
    }

    if (formMode === 'live' && !formKey.trim()) {
      setErrMsg('Please enter your Hotel API Bearer Key.');
      return;
    }

    setConnecting(true);
    try {
      const targetUrl = useProxy ? '/hotel-api' : customUrl.trim();
      await onConnect(formMode, formKey.trim(), targetUrl);
      onClose();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setConnecting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog"
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <div className="dialog-header">
        <h1 id={titleId} className="dialog-title">
          Hotel API, AI & Operational Overrides
        </h1>
        <button type="button" className="btn btn-sm" aria-label="Close settings" onClick={onClose}>
          <X size={15} />
        </button>
      </div>

      {errMsg && (
        <div className="error-banner" style={{ marginBlockEnd: '0.85rem' }}>
          {errMsg}
        </div>
      )}

      <form onSubmit={handleSubmit}>
        {!connected && (
          <fieldset style={{ border: '1px solid var(--border)', borderRadius: '8px', padding: '0.85rem', marginBlockEnd: '1rem' }}>
            <legend style={{ fontWeight: 700, fontSize: '0.86rem' }}>Connection Mode</legend>

            <div style={{ display: 'flex', gap: '1rem', marginBlockEnd: '0.75rem' }}>
              <label className="checkbox-row">
                <input
                  type="radio"
                  name="conn-mode"
                  checked={formMode === 'simulator'}
                  onChange={() => setFormMode('simulator')}
                />
                Local Simulator (Dry Run)
              </label>
              <label className="checkbox-row">
                <input
                  type="radio"
                  name="conn-mode"
                  checked={formMode === 'live'}
                  onChange={() => setFormMode('live')}
                />
                Live Azzurro Hotel API
              </label>
            </div>

            {formMode === 'live' && (
              <>
                <div className="field">
                  <label htmlFor="hotel-api-key">Authorization Bearer Key</label>
                  <input
                    id="hotel-api-key"
                    type="password"
                    className="input"
                    autoFocus
                    placeholder="Paste YOUR_KEY from the interview page"
                    value={formKey}
                    onChange={(e) => setFormKey(e.target.value)}
                    required
                  />
                </div>

                <label className="checkbox-row" style={{ marginBlockEnd: '0.6rem', fontSize: '0.84rem' }}>
                  <input
                    type="checkbox"
                    checked={useProxy}
                    onChange={(e) => setUseProxy(e.target.checked)}
                  />
                  Use Vite local proxy (/hotel-api) to avoid browser CORS errors
                </label>

                {!useProxy && (
                  <div className="field">
                    <label htmlFor="hotel-base-url">Direct API Base URL</label>
                    <input
                      id="hotel-base-url"
                      type="url"
                      className="input"
                      value={customUrl}
                      onChange={(e) => setCustomUrl(e.target.value)}
                    />
                  </div>
                )}
              </>
            )}
          </fieldset>
        )}

        <fieldset style={{ border: '1px solid var(--border)', borderRadius: '8px', padding: '0.85rem', marginBlockEnd: '1rem' }}>
          <legend style={{ fontWeight: 700, fontSize: '0.86rem' }}>
            Optional AI Assistant (Falls back to Deterministic Rules)
          </legend>

          <div className="field">
            <label htmlFor="ai-provider">AI Provider</label>
            <select
              id="ai-provider"
              className="select"
              value={aiProvider}
              onChange={(e) => {
                const next = e.target.value as AiProvider;
                setAiProvider(next);
                if (next === 'gemini' && (!aiModel || aiModel.startsWith('gpt'))) {
                  setAiModel('gemini-2.0-flash');
                } else if (next === 'openai' && (!aiModel || aiModel.startsWith('gemini'))) {
                  setAiModel('gpt-4o-mini');
                }
              }}
            >
              <option value="none">None (Deterministic Rule & NLP Engine Only)</option>
              <option value="gemini">Google Gemini API</option>
              <option value="openai">OpenAI Chat Completions API</option>
            </select>
          </div>

          {aiProvider !== 'none' && (
            <>
              <div className="field">
                <label htmlFor="ai-model">Model Name</label>
                <input
                  id="ai-model"
                  type="text"
                  className="input"
                  value={aiModel}
                  onChange={(e) => setAiModel(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="ai-key">AI API Key</label>
                <input
                  id="ai-key"
                  type="password"
                  className="input"
                  placeholder="Optional key (stays in browser memory)"
                  value={aiKey}
                  onChange={(e) => setAiKey(e.target.value)}
                />
              </div>
            </>
          )}
        </fieldset>

        <fieldset style={{ border: '1px solid var(--border)', borderRadius: '8px', padding: '0.85rem' }}>
          <legend style={{ fontWeight: 700, fontSize: '0.86rem' }}>
            Live Autopilot Controls & Mid-Day Overrides
          </legend>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.45rem', marginBlockEnd: '0.75rem', fontSize: '0.84rem' }}>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={overrides.autoAssign}
                onChange={(e) => onUpdateOverrides({ ...overrides, autoAssign: e.target.checked })}
              />
              Auto-Assign Rooms
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={overrides.autoClean}
                onChange={(e) => onUpdateOverrides({ ...overrides, autoClean: e.target.checked })}
              />
              Auto-Dispatch Cleaners
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={overrides.autoRepair}
                onChange={(e) => onUpdateOverrides({ ...overrides, autoRepair: e.target.checked })}
              />
              Auto-Dispatch Repair
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={overrides.autoReply}
                onChange={(e) => onUpdateOverrides({ ...overrides, autoReply: e.target.checked })}
              />
              Auto-Send Replies
            </label>
          </div>

          <label className="checkbox-row" style={{ fontSize: '0.84rem', marginBlockEnd: '0.75rem' }}>
            <input
              type="checkbox"
              checked={overrides.avoidFloor1ForNonStepFree}
              onChange={(e) =>
                onUpdateOverrides({ ...overrides, avoidFloor1ForNonStepFree: e.target.checked })
              }
            />
            Reserve Floor 1 for step_free guests when possible
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.75rem' }}>
            <div className="field" style={{ marginBlockEnd: 0 }}>
              <label htmlFor="max-cleaners">Max Cleaners</label>
              <input
                id="max-cleaners"
                type="number"
                min={0}
                max={4}
                className="input"
                value={overrides.maxCleaners}
                onChange={(e) =>
                  onUpdateOverrides({ ...overrides, maxCleaners: Math.max(0, Number(e.target.value)) })
                }
              />
            </div>
            <div className="field" style={{ marginBlockEnd: 0 }}>
              <label htmlFor="max-repairs">Max Repair Staff</label>
              <input
                id="max-repairs"
                type="number"
                min={0}
                max={2}
                className="input"
                value={overrides.maxRepairWorkers}
                onChange={(e) =>
                  onUpdateOverrides({
                    ...overrides,
                    maxRepairWorkers: Math.max(0, Number(e.target.value)),
                  })
                }
              />
            </div>
          </div>
        </fieldset>

        <div className="dialog-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={connecting}>
            {connecting ? 'Connecting...' : connected ? 'Save Settings' : 'Connect & Start'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
