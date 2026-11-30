import { useState, useEffect } from 'react';
import {
  ShieldAlert,
  Clock,
  Maximize2,
  Download,
  X,
  Camera,
  RefreshCw,
  Cpu,
  CheckCircle2,
  AlertTriangle,
  MapPin,
} from 'lucide-react';
import { useSecurity } from '../context/useSecurity';
import { API_BASE_URL } from '../services/api';

export const CapturedIntruders = () => {
  const { capturedIntruders, refreshSnapshots, alertsEnabled } = useSecurity();
  const [selectedSnapshot, setSelectedSnapshot] = useState(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Close modal on Escape key press
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setSelectedSnapshot(null);
      }
    };
    if (selectedSnapshot) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedSnapshot]);

  const resolveImageUrl = (img) => {
    if (!img) return 'https://images.unsplash.com/photo-1509114397022-ed747cca3f65?w=600&auto=format&fit=crop&q=80';
    if (img.includes('/snapshots/')) {
      const sub = img.slice(img.indexOf('/snapshots/'));
      return `${API_BASE_URL}${sub}`;
    }
    if (img.startsWith('http://') || img.startsWith('https://') || img.startsWith('data:')) {
      return img;
    }
    return `${API_BASE_URL}${img.startsWith('/') ? '' : '/'}${img}`;
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    if (refreshSnapshots) {
      await refreshSnapshots();
    }
    setTimeout(() => {
      setIsRefreshing(false);
    }, 600);
  };

  // Strictly show only one single row of the most recent snapshots (up to 4 items)
  const recentSnapshots = capturedIntruders.slice(0, 4);

  // Parse bounding box coordinates safely
  const getBoxCoords = (snap) => {
    if (!snap || !snap.box) return [30, 20, 35, 60];
    if (Array.isArray(snap.box) && snap.box.length === 4) {
      return snap.box;
    }
    return [30, 20, 35, 60];
  };

  return (
    <div className="captured-intruders-card single-row-pinned">
      {/* Header Bar */}
      <div className="intruders-header">
        <div className="intruders-title-group">
          <div className="intruders-icon-badge">
            <ShieldAlert size={16} className="text-orange" />
          </div>
          <div className="intruders-title-row">
            <h3 className="intruders-title">Recent Captured Snapshots</h3>
            <span className="intruders-count-pill">{capturedIntruders.length} Captured</span>
            {!alertsEnabled && (
              <span className="intruders-mode-indicator" title="Snapshots are currently paused in Monitoring Mode">
                Monitor Mode (Alerts Off)
              </span>
            )}
          </div>
        </div>

        <div className="intruders-header-actions">
          <button
            className={`sync-btn ${isRefreshing ? 'spinning' : ''}`}
            onClick={handleRefresh}
            title="Sync snapshots from server/snapshots folder"
            type="button"
          >
            <RefreshCw size={13} />
            <span>Sync</span>
          </button>
        </div>
      </div>

      {/* Single Row of Snapshot Cards - Clean & Pinned */}
      <div className="intruders-single-row-strip">
        {recentSnapshots.length === 0 ? (
          <div className="empty-intruders-single-row">
            <Camera size={20} className="text-muted" />
            <div className="empty-intruders-text">
              <span className="empty-title">No Intrusion Snapshots Captured Yet</span>
              <span className="empty-sub">
                Confirmed intrusions will automatically be captured to disk and displayed here.
              </span>
            </div>
          </div>
        ) : (
          recentSnapshots.map((item) => (
            <div
              key={item.id}
              className="intruder-snapshot-strip-item"
              onClick={() => setSelectedSnapshot(item)}
              role="button"
              tabIndex={0}
              title="Click to view full high-res snapshot & telemetry evidence"
            >
              <div className="strip-media-box">
                <img
                  src={resolveImageUrl(item.image || item.imageUrl)}
                  alt={`Intruder detected at ${item.timestamp}`}
                  className="strip-snapshot-img"
                  onError={(e) => {
                    e.currentTarget.onerror = null;
                    e.currentTarget.src =
                      'https://images.unsplash.com/photo-1509114397022-ed747cca3f65?w=600&auto=format&fit=crop&q=80';
                  }}
                />
                <div className="strip-ai-badge">
                  <span className="ai-dot-pulse"></span>
                  <span>{item.confidence || '96%'}</span>
                </div>
                <div className="strip-inspect-overlay">
                  <Maximize2 size={14} />
                  <span>Inspect</span>
                </div>
              </div>

              <div className="strip-meta-box">
                <span className="strip-time">
                  <Clock size={10} />
                  {item.timestamp}
                </span>
                <span className="strip-cam" title={item.camera || 'Main Camera'}>
                  {item.camera || 'Main Camera'}
                </span>
              </div>
            </div>
          ))
        )}
      </div>

      {/* High-Resolution Inspection Pop-up Modal */}
      {selectedSnapshot && (
        <div className="intruder-modal-backdrop" onClick={() => setSelectedSnapshot(null)}>
          <div className="intruder-inspect-modal" onClick={(e) => e.stopPropagation()}>
            {/* Modal Header */}
            <div className="inspect-header-bar">
              <div className="inspect-modal-title">
                <div className="inspect-title-icon-ring">
                  <ShieldAlert size={20} className="text-red" />
                </div>
                <div className="inspect-title-texts">
                  <div className="inspect-title-row">
                    <h3>Forensic Snapshot Evidence</h3>
                    <span className="inspect-threat-pill">
                      {selectedSnapshot.threatLevel || 'High Alert Intrusion'}
                    </span>
                  </div>
                  <div className="inspect-sub-row">
                    <span className="inspect-id-badge">ID: #{String(selectedSnapshot.id)}</span>
                    <span className="inspect-dot-separator">•</span>
                    <span className="inspect-time-badge">
                      <Clock size={11} />
                      {selectedSnapshot.timestamp || 'Live Capture'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="inspect-header-actions">
                <button
                  type="button"
                  className="modal-close-btn"
                  onClick={() => setSelectedSnapshot(null)}
                  aria-label="Close modal"
                  title="Close Inspection (Esc)"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* Modal Body: Two balanced, spacious columns */}
            <div className="inspect-modal-body">
              {/* Left Column: Generous Media Frame with Bounding Box */}
              <div className="inspect-image-wrapper">
                <div className="inspect-media-header-pill">
                  <span className="live-dot-pulse"></span>
                  <span>IMMUNOAI SURVEILLANCE EVIDENCE</span>
                </div>

                <img
                  src={resolveImageUrl(selectedSnapshot.image || selectedSnapshot.imageUrl)}
                  alt="Captured Intruder Evidence"
                  className="inspect-big-img"
                />

                {/* Dynamically positioned Bounding Box based on actual model prediction */}
                {(() => {
                  const [bx, by, bw, bh] = getBoxCoords(selectedSnapshot);
                  return (
                    <div
                      className="inspect-bounding-box-dynamic"
                      style={{
                        left: `${bx}%`,
                        top: `${by}%`,
                        width: `${bw}%`,
                        height: `${bh}%`,
                      }}
                    >
                      <div className="inspect-box-corner tl"></div>
                      <div className="inspect-box-corner tr"></div>
                      <div className="inspect-box-corner bl"></div>
                      <div className="inspect-box-corner br"></div>
                      <span className="inspect-box-tag-dynamic">
                        TARGET CONFIRMED ({selectedSnapshot.confidence})
                      </span>
                    </div>
                  );
                })()}

                <div className="inspect-image-watermark">
                  <MapPin size={12} />
                  <span>{selectedSnapshot.location || 'Perimeter Feed'}</span>
                </div>
              </div>

              {/* Right Column: Structured Evidence Dossier */}
              <div className="inspect-meta-panel">
                <div className="inspect-threat-status-banner">
                  <div className="threat-status-indicator">
                    <span className="threat-pulse-dot"></span>
                    <strong>{selectedSnapshot.threatLevel || 'CRITICAL INTRUSION BREACH'}</strong>
                  </div>
                  <span className="threat-rule-tag">{selectedSnapshot.activity || 'INTRUSION'}</span>
                </div>

                <div className="inspect-meta-grid">
                  <div className="inspect-meta-item">
                    <span className="meta-label">Capture Timestamp</span>
                    <span className="meta-value" title={selectedSnapshot.timestamp}>{selectedSnapshot.timestamp}</span>
                  </div>
                  <div className="inspect-meta-item">
                    <span className="meta-label">Model Confidence</span>
                    <span className="meta-value text-red-bold">{selectedSnapshot.confidence}</span>
                  </div>
                  <div className="inspect-meta-item">
                    <span className="meta-label">Source Camera</span>
                    <span className="meta-value" title={selectedSnapshot.camera || selectedSnapshot.cameraName || 'Attached System Camera'}>
                      {selectedSnapshot.camera || selectedSnapshot.cameraName || 'Attached Camera'}
                    </span>
                  </div>
                  <div className="inspect-meta-item">
                    <span className="meta-label">Classification Engine</span>
                    <span className="meta-value" title="ImmunoAICNN (PyTorch)">ImmunoAICNN (PyTorch)</span>
                  </div>
                </div>

                <div className="inspect-incident-desc">
                  <div className="desc-header">
                    <Cpu size={14} className="text-orange" />
                    <strong>Forensic Model Analysis:</strong>
                  </div>
                  <p>
                    {selectedSnapshot.details ||
                      'Unauthorized subject confirmed with high neural network activation across continuous temporal frames.'}
                  </p>
                </div>

                <div className="inspect-zone-badge-bar">
                  <div className="inspect-zone-item">
                    <span className="zone-label">Monitored Zone:</span>
                    <span className="zone-value">{selectedSnapshot.location || 'Perimeter Feed'}</span>
                  </div>
                  <div className="inspect-zone-item">
                    <span className="zone-label">Temporal Rule:</span>
                    <span className="zone-value">3/3 Continuous Positive</span>
                  </div>
                </div>

                <div className="inspect-modal-actions">
                  <a
                    href={resolveImageUrl(selectedSnapshot.image || selectedSnapshot.imageUrl)}
                    download={`intruder_${selectedSnapshot.id}.jpg`}
                    className="inspect-download-action-btn"
                  >
                    <Download size={15} />
                    <span>Download Snapshot JPG</span>
                  </a>
                  <button
                    type="button"
                    className="inspect-secondary-close-btn"
                    onClick={() => setSelectedSnapshot(null)}
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

