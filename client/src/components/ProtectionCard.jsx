import { Shield, ShieldAlert, Bell, Eye } from 'lucide-react';
import { useSecurity } from '../context/useSecurity';

export const ProtectionCard = () => {
  const {
    protectionMode,
    toggleProtectionMode,
    activeAlert,
    alertsEnabled,
    toggleAlertsEnabled,
  } = useSecurity();

  return (
    <div
      className={`smart-card protection-card ${protectionMode ? 'is-active armed-glow' : ''} ${
        activeAlert ? 'alert-danger-pulse' : ''
      }`}
      onClick={toggleProtectionMode}
      role="button"
      tabIndex={0}
      title="Toggle ImmunoAI Protection Mode (Intruder Detection ARMED / Standby)"
    >
      <div className="card-top-row">
        <div className="card-icon-title">
          {protectionMode ? (
            <ShieldAlert size={20} className="card-icon armed-icon" />
          ) : (
            <Shield size={20} className="card-icon" />
          )}
        </div>
        <span className={`status-tag ${protectionMode ? 'armed-tag' : ''}`}>
          {protectionMode ? 'ARMED' : 'Standby'}
        </span>
      </div>

      <div className="card-main-info">
        <div className="card-device-name">Protection Mode</div>
        <div className="card-subtext">
          {!protectionMode
            ? 'Standby • Protection Off'
            : alertsEnabled
            ? 'Active Defense • Alerts & Snapshots ON'
            : 'Monitoring Mode • Detection Only'}
        </div>
      </div>

      {/* Embedded Alert Mode Toggle Button (No extra outer UI, purely inside the card) */}
      <div className="card-alert-toggle-row" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className={`card-alert-mode-btn ${alertsEnabled ? 'btn-alerts-on' : 'btn-monitor-only'}`}
          onClick={toggleAlertsEnabled}
          title={
            alertsEnabled
              ? 'Mode 2: Active Alerts & Capture Active (Click to switch to Monitoring Only)'
              : 'Mode 1: Monitoring Only (Click to switch to Alerts & Snapshots)'
          }
        >
          {alertsEnabled ? (
            <>
              <Bell size={12} className="alert-btn-icon" />
              <span>Alerts & Capture: ON</span>
            </>
          ) : (
            <>
              <Eye size={12} className="alert-btn-icon" />
              <span>Monitoring Only (Silent)</span>
            </>
          )}
        </button>
      </div>

      {/* Pill Toggle Switch */}
      <div className="card-bottom-toggle">
        <div className={`switch-pill ${protectionMode ? 'checked' : ''}`}>
          <div className="switch-thumb"></div>
        </div>
      </div>
    </div>
  );
};
