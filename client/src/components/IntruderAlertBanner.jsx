import { ShieldAlert, Volume2, VolumeX, X, Camera } from 'lucide-react';
import { useSecurity } from '../context/useSecurity';

export const IntruderAlertBanner = () => {
  const { activeAlert, dismissAlert, isMutedState, toggleMute, alertCountdown } = useSecurity();

  if (!activeAlert) return null;

  return (
    <div
      className="snapshot-notification-toast"
      role="status"
      aria-live="polite"
      aria-label="Security Notification"
    >
      <div className="toast-inner-card">
        {/* Left: Thumbnail or Alert Icon */}
        <div className="toast-media-box">
          {activeAlert.imageUrl ? (
            <img
              src={activeAlert.imageUrl}
              alt="Intruder Snapshot"
              className="toast-snapshot-thumb"
            />
          ) : (
            <div className="toast-icon-placeholder">
              <ShieldAlert size={20} className="toast-shield-icon" />
            </div>
          )}
        </div>

        {/* Center: Notification Content */}
        <div className="toast-content">
          <div className="toast-header-line">
            <span className="toast-title">Intrusion Snapshot Captured</span>
            <span className="toast-time">{activeAlert.timestamp}</span>
          </div>

          <p className="toast-message">
            Unauthorized individual detected via <strong>{activeAlert.cameraName || 'Attached Camera'}</strong>.
          </p>

          <div className="toast-meta-pills">
            <span className="toast-pill conf">
              {activeAlert.confidence ? `${activeAlert.confidence}% Conf` : 'High Alert'}
            </span>
            <span className="toast-pill zone">
              {activeAlert.location || 'Perimeter'}
            </span>
          </div>
        </div>

        {/* Right: Sound toggle and Close X Button */}
        <div className="toast-actions">
          <button
            type="button"
            className="toast-btn-action"
            onClick={toggleMute}
            title={isMutedState ? 'Unmute alert audio' : 'Mute alert audio'}
          >
            {isMutedState ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </button>
          <button
            type="button"
            className="toast-btn-action close"
            onClick={() => dismissAlert(false)}
            title="Dismiss notification"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Subtle auto-dismiss timeline */}
      <div className="toast-timeline-track">
        <div
          className="toast-timeline-progress"
          style={{ width: `${Math.max(0, (alertCountdown / 5) * 100)}%` }}
        />
      </div>
    </div>
  );
};
