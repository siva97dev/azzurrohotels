import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BedDouble,
  CalendarCheck,
  MessageSquare,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { BookingsTable } from './components/BookingsTable';
import { HotelFloorGrid } from './components/HotelFloorGrid';
import { MessagesPanel } from './components/MessagesPanel';
import { NoticeBanner } from './components/NoticeBanner';
import { OperationsLog } from './components/OperationsLog';
import { SettingsDialog } from './components/SettingsDialog';
import { TopBar } from './components/TopBar';
import { isCancelledOrDoneStatus } from './engine/roomAllocator';
import { useHotelAutopilot } from './hooks/useHotelAutopilot';
import { ConnectionMode } from './types/hotel';

type MainTab = 'rooms' | 'bookings' | 'messages';

export function App() {
  const {
    state,
    overrides,
    setOverrides,
    aiConfig,
    setAiConfig,
    simSpeed,
    setSimSpeed,
    simPaused,
    setSimPaused,
    simScore,
    connect,
    disconnect,
    pollOnce,
    manualAssign,
    manualClean,
    manualRepair,
    manualReply,
    applyNoticeAction,
    resolveNotice,
  } = useHotelAutopilot();

  const envKey = (import.meta.env.VITE_HOTEL_API_KEY as string | undefined)?.trim() || '';
  const [activeTab, setActiveTab] = useState<MainTab>('rooms');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [savedApiKey, setSavedApiKey] = useState(envKey);
  const [savedBaseUrl, setSavedBaseUrl] = useState('/hotel-api');
  const autoConnectedRef = useRef(false);

  useEffect(() => {
    if (envKey && !autoConnectedRef.current && !state.connected) {
      autoConnectedRef.current = true;
      void connect('live', envKey, '/hotel-api');
    }
  }, [envKey, state.connected, connect]);

  const handleConnect = async (mode: ConnectionMode, apiKey: string, baseUrl: string) => {
    setSavedApiKey(apiKey);
    setSavedBaseUrl(baseUrl);
    await connect(mode, apiKey, baseUrl);
  };

  const toggleBlockRoom = (room: number) => {
    setOverrides((prev) => ({
      ...prev,
      blockedRooms: prev.blockedRooms.includes(room)
        ? prev.blockedRooms.filter((r) => r !== room)
        : [...prev.blockedRooms, room],
    }));
  };

  const toggleBlockFloor = (floor: number) => {
    setOverrides((prev) => ({
      ...prev,
      blockedFloors: prev.blockedFloors.includes(floor)
        ? prev.blockedFloors.filter((f) => f !== floor)
        : [...prev.blockedFloors, floor],
    }));
  };

  const occupiedCount = state.rooms.filter((r) => r.occupied_by !== null).length;
  const cleanReadyCount = state.rooms.filter(
    (r) => r.clean && !r.cleaner_inside && r.occupied_by === null
  ).length;
  const dirtyCount = state.rooms.filter((r) => !r.clean).length;
  const activeBookingsCount = Object.values(state.bookings).filter(
    (b) => !isCancelledOrDoneStatus(b.status)
  ).length;
  const waitingArrivalsCount = Object.values(state.bookings).filter(
    (b) => b.status === 'arrived' && !b.room
  ).length;
  const pendingMsgsCount = state.messages.filter((m) => !m.replied).length;
  const openRepairsCount = state.repairs.filter((r) => r.status !== 'done').length;

  return (
    <div className="app-shell">
      <TopBar
        connected={state.connected}
        mode={state.mode}
        hotelTime={state.hotelTime}
        dayFinished={state.dayFinished}
        requestCount={state.requestCount}
        overrides={overrides}
        aiConfig={aiConfig}
        simSpeed={simSpeed}
        simPaused={simPaused}
        onToggleAutoPilot={() =>
          setOverrides((prev) => ({ ...prev, autoPilot: !prev.autoPilot }))
        }
        onQuickStartSim={() => void handleConnect('simulator', '', '/hotel-api')}
        onDisconnect={disconnect}
        onManualPoll={() => void pollOnce()}
        onOpenSettings={() => setSettingsOpen(true)}
        onChangeSimSpeed={setSimSpeed}
        onToggleSimPause={() => setSimPaused((p) => !p)}
      />

      {state.lastError && (
        <div role="alert" className="error-banner">
          <AlertCircle size={16} />
          <span>API Error: {state.lastError}</span>
        </div>
      )}

      <NoticeBanner
        notices={state.notices}
        hotelTime={state.hotelTime}
        onApplyAction={(evId, actId) => void applyNoticeAction(evId, actId)}
        onResolveNotice={resolveNotice}
      />

      <section aria-label="Hotel operational summary" className="kpi-strip">
        <div className="kpi-card">
          <div className="kpi-label">
            <span>Occupancy</span>
            <BedDouble size={15} />
          </div>
          <div className="kpi-value">{occupiedCount} / 20</div>
          <div className="kpi-sub">{cleanReadyCount} clean vacant ready</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Active Bookings</span>
            <CalendarCheck size={15} />
          </div>
          <div className="kpi-value">{activeBookingsCount}</div>
          <div className="kpi-sub" style={{ color: waitingArrivalsCount ? '#fb7185' : undefined }}>
            {waitingArrivalsCount > 0
              ? `${waitingArrivalsCount} waiting for room!`
              : 'All arrivals covered'}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Housekeeping</span>
            <Sparkles size={15} />
          </div>
          <div className="kpi-value">{dirtyCount} dirty</div>
          <div className="kpi-sub">
            {state.rooms.filter((r) => r.cleaner_inside).length}/{overrides.maxCleaners} cleaners active
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Guest Messages</span>
            <MessageSquare size={15} />
          </div>
          <div className="kpi-value">{pendingMsgsCount} pending</div>
          <div className="kpi-sub">{state.messages.length} total received</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Repairs</span>
            <Wrench size={15} />
          </div>
          <div className="kpi-value">{openRepairsCount} open</div>
          <div className="kpi-sub">
            {state.repairs.filter((r) => r.status === 'done').length} completed
          </div>
        </div>
      </section>

      <div className="tabs-header">
        <div role="tablist" aria-label="Hotel views" className="tablist">
          <button
            type="button"
            role="tab"
            id="tab-rooms"
            aria-selected={activeTab === 'rooms'}
            className="tab-btn"
            onClick={() => setActiveTab('rooms')}
          >
            Rooms & Floor Map (20)
          </button>
          <button
            type="button"
            role="tab"
            id="tab-bookings"
            aria-selected={activeTab === 'bookings'}
            className="tab-btn"
            onClick={() => setActiveTab('bookings')}
          >
            Bookings & Comments ({activeBookingsCount})
          </button>
          <button
            type="button"
            role="tab"
            id="tab-messages"
            aria-selected={activeTab === 'messages'}
            className="tab-btn"
            onClick={() => setActiveTab('messages')}
          >
            Guest Messages ({pendingMsgsCount > 0 ? `${pendingMsgsCount} pending` : state.messages.length})
          </button>
        </div>

        {(overrides.blockedFloors.length > 0 || overrides.blockedRooms.length > 0) && (
          <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', paddingBlockEnd: '0.35rem' }}>
            {overrides.blockedFloors.map((f) => (
              <span key={f} className="badge badge-danger">
                Floor {f} Blocked
              </span>
            ))}
            {overrides.blockedRooms.map((r) => (
              <span key={r} className="badge badge-danger">
                Room {r} Blocked
              </span>
            ))}
          </div>
        )}
      </div>

      <main className="main-grid">
        <div>
          <div
            role="tabpanel"
            aria-labelledby="tab-rooms"
            hidden={activeTab !== 'rooms'}
          >
            {activeTab === 'rooms' && (
              <HotelFloorGrid
                rooms={state.rooms}
                bookings={state.bookings}
                dirtyRooms={state.dirtyRooms}
                repairs={state.repairs}
                overrides={overrides}
                hotelTime={state.hotelTime}
                onManualClean={(room) => void manualClean(room)}
                onManualRepair={(room) => void manualRepair(room)}
                onToggleBlockRoom={toggleBlockRoom}
                onToggleBlockFloor={toggleBlockFloor}
              />
            )}
          </div>

          <div
            role="tabpanel"
            aria-labelledby="tab-bookings"
            hidden={activeTab !== 'bookings'}
          >
            {activeTab === 'bookings' && (
              <BookingsTable
                bookings={state.bookings}
                rooms={state.rooms}
                overrides={overrides}
                repairs={state.repairs}
                onManualAssign={manualAssign}
              />
            )}
          </div>

          <div
            role="tabpanel"
            aria-labelledby="tab-messages"
            hidden={activeTab !== 'messages'}
          >
            {activeTab === 'messages' && (
              <MessagesPanel
                messages={state.messages}
                bookings={state.bookings}
                onSendReply={manualReply}
              />
            )}
          </div>
        </div>

        <aside aria-label="Live telemetry and queues">
          <OperationsLog
            rooms={state.rooms}
            dirtyRooms={state.dirtyRooms}
            repairs={state.repairs}
            logs={state.logs}
            events={state.events}
            overrides={overrides}
            hotelTime={state.hotelTime}
            simScore={simScore}
          />
        </aside>
      </main>

      <SettingsDialog
        open={settingsOpen}
        connected={state.connected}
        mode={state.mode}
        apiKey={savedApiKey}
        baseUrl={savedBaseUrl}
        aiConfig={aiConfig}
        overrides={overrides}
        onClose={() => setSettingsOpen(false)}
        onConnect={handleConnect}
        onSaveAiConfig={setAiConfig}
        onUpdateOverrides={setOverrides}
      />
    </div>
  );
}

export default App;
