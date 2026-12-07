import {
  Bot,
  Building2,
  Clock,
  Pause,
  Play,
  RefreshCw,
  Settings,
  Unplug,
} from 'lucide-react';
import { parseHotelMinutes } from '../engine/timeUtils';
import { AiConfig, ConnectionMode, PolicyOverrides } from '../types/hotel';

interface TopBarProps {
  connected: boolean;
  mode: ConnectionMode;
  hotelTime: string;
  dayFinished: boolean;
  requestCount: number;
  overrides: PolicyOverrides;
  aiConfig: AiConfig;
  simSpeed: number;
  simPaused: boolean;
  onToggleAutoPilot: () => void;
  onQuickStartSim: () => void;
  onDisconnect: () => void;
  onManualPoll: () => void;
  onOpenSettings: () => void;
  onChangeSimSpeed: (speed: number) => void;
  onToggleSimPause: () => void;
}

export function TopBar({
  connected,
  mode,
  hotelTime,
  dayFinished,
  requestCount,
  overrides,
  aiConfig,
  simSpeed,
  simPaused,
  onToggleAutoPilot,
  onQuickStartSim,
  onDisconnect,
  onManualPoll,
  onOpenSettings,
  onChangeSimSpeed,
  onToggleSimPause,
}: TopBarProps) {
  const currentMins = parseHotelMinutes(hotelTime) ?? 360;
  const pct = Math.max(0, Math.min(100, ((currentMins - 360) / (22 * 60 - 360)) * 100));

  return (
    <header className="top-bar">
      <div className="brand-group">
        <div className="brand-icon" aria-hidden="true">
          <Building2 size={22} />
        </div>
        <div>
          <h1 className="brand-title">Azzurro Hotel Autopilot</h1>
          <p className="brand-sub">
            20-Room Autonomous Operations Console ·{' '}
            {connected
              ? mode === 'simulator'
                ? 'Local Simulator'
                : 'Live Hotel API'
              : 'Disconnected'}{' '}
            · AI: {aiConfig.provider === 'none' ? 'Deterministic Rules' : `${aiConfig.provider.toUpperCase()} + Rules`}
          </p>
        </div>
      </div>

      <div className="clock-cluster">
        <div className="clock-pill" aria-label={`Hotel time ${hotelTime}`}>
          <Clock size={16} aria-hidden="true" />
          <span className="clock-time">{hotelTime}</span>
          <div className="day-progress" title={`Hotel day 06:00–22:00 (${Math.round(pct)}%)`}>
            <div className="day-progress-fill" style={{ inlineSize: `${pct}%` }} />
          </div>
          <span className="badge badge-neutral">
            {dayFinished ? 'Day Finished' : connected ? `${requestCount} reqs` : 'Standby'}
          </span>
        </div>

        {connected && mode === 'simulator' && (
          <div className="controls-cluster">
            <button
              type="button"
              className="btn btn-sm"
              onClick={onToggleSimPause}
              title={simPaused ? 'Resume Simulator' : 'Pause Simulator'}
            >
              {simPaused ? <Play size={14} /> : <Pause size={14} />}
              {simPaused ? 'Resume' : 'Pause'}
            </button>
            <label htmlFor="sim-speed" className="muted" style={{ fontSize: '0.78rem' }}>
              Speed
            </label>
            <select
              id="sim-speed"
              className="select"
              style={{ minBlockSize: '30px', paddingBlock: '0.15rem', fontSize: '0.78rem' }}
              value={simSpeed}
              onChange={(e) => onChangeSimSpeed(Number(e.target.value))}
            >
              <option value={1}>1m/s (Real-ish)</option>
              <option value={4}>4m/s (Practice)</option>
              <option value={10}>10m/s (Fast)</option>
              <option value={25}>25m/s (Turbo)</option>
            </select>
          </div>
        )}
      </div>

      <div className="controls-cluster">
        <button
          type="button"
          className={`btn ${overrides.autoPilot ? 'btn-emerald' : 'btn-rose'}`}
          onClick={onToggleAutoPilot}
          aria-pressed={overrides.autoPilot}
        >
          <Bot size={16} />
          AutoPilot: {overrides.autoPilot ? 'ON' : 'PAUSED'}
        </button>

        {!connected ? (
          <>
            <button type="button" className="btn btn-primary" onClick={onQuickStartSim}>
              <Play size={16} />
              Run Simulator
            </button>
            <button type="button" className="btn" onClick={onOpenSettings}>
              <Settings size={16} />
              Connect Live API / AI
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn" onClick={onManualPoll} title="Sync now">
              <RefreshCw size={15} />
              Sync
            </button>
            <button type="button" className="btn" onClick={onOpenSettings}>
              <Settings size={15} />
              Config & Overrides
            </button>
            <button type="button" className="btn btn-rose" onClick={onDisconnect}>
              <Unplug size={15} />
              Disconnect
            </button>
          </>
        )}
      </div>
    </header>
  );
}
