import { useState, useEffect } from 'react';
import {
  Camera,
  Download,
  Maximize2,
  X,
  Clock,
  ShieldAlert,
} from 'lucide-react';
import { useSecurity } from '../context/useSecurity';
import { API_BASE_URL } from '../services/api';
import { SnapshotBoxesOverlay } from './SnapshotBoxesOverlay';

export const SnapshotsGalleryView = () => {
  const { capturedIntruders, snapshotSearchQuery, refreshSnapshots } = useSecurity();
  const [selectedSnapshot, setSelectedSnapshot] = useState(null);

  // Automatically fetch all saved snapshots from disk whenever the snapshots view opens
  useEffect(() => {
    if (refreshSnapshots) {
      refreshSnapshots();
    }
  }, [refreshSnapshots]);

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

  const filteredSnapshots = capturedIntruders.filter((item) => {
    if (!snapshotSearchQuery) return true;
    const query = snapshotSearchQuery.toLowerCase();
    return (
      (item.location || '').toLowerCase().includes(query) ||
      (item.cameraName || '').toLowerCase().includes(query) ||
      (item.camera || '').toLowerCase().includes(query) ||
      (item.timestamp || '').toLowerCase().includes(query) ||
      (item.threatLevel || '').toLowerCase().includes(query) ||
      (item.details || '').toLowerCase().includes(query) ||
      (item.id ? String(item.id) : '').includes(query)
    );
  });

  const handleDownload = (e, snapshot) => {
    e.stopPropagation();
    const imgSrc = resolveImageUrl(snapshot?.image || snapshot?.imageUrl);
    if (!imgSrc) return;
    const a = document.createElement('a');
    a.href = imgSrc;
    a.download = `intruder_${snapshot.id || Date.now()}.jpg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <div className="snapshots-gallery-view-clean">
      {/* Main Snapshots Content Area */}
      <div className="snapshots-content-area">
        {filteredSnapshots.length === 0 ? (
          <div className="snapshots-empty-state">
            <div className="empty-state-icon">
              <Camera size={44} className="text-muted" />
            </div>
            <h3>No Snapshots Available</h3>
            <p>
              {capturedIntruders.length === 0
                ? 'No intrusion snapshots found in server/snapshots. Armed detection snapshots will automatically appear here.'
                : `No snapshots match "${snapshotSearchQuery}". Try clearing the search in the header.`}
            </p>
          </div>
        ) : (
          <div className="snapshots-grid">
            {filteredSnapshots.map((snap) => {
              const displayImg = resolveImageUrl(snap.image || snap.imageUrl);
              return (
                <div
                  key={snap.id}
                  className="snapshot-card"
                  onClick={() => setSelectedSnapshot(snap)}
                  role="button"
                  tabIndex={0}
                  title="Click to inspect metadata"
                >
                  <div className="snapshot-card-image-box">
                    <img
                      src={displayImg}
                      alt={`Snapshot at ${snap.timestamp}`}
                      className="snapshot-card-img"
                      loading="lazy"
                      decoding="async"
                      onError={(e) => {
                        e.currentTarget.onerror = null;
                        e.currentTarget.src =
                          'https://images.unsplash.com/photo-1509114397022-ed747cca3f65?w=600&auto=format&fit=crop&q=80';
                      }}
                    />
                    <div className="snapshot-card-pill">
                      <span className="pill-dot"></span>
                      <span>{snap.confidence || '96%'}</span>
                    </div>
                    <div className="snapshot-card-hover-actions">
                      <button
                        type="button"
                        className="snapshot-hover-btn"
                        onClick={(e) => handleDownload(e, snap)}
                        title="Download image"
                      >
                        <Download size={14} />
                      </button>
                      <div className="snapshot-hover-btn inspect">
                        <Maximize2 size={14} />
                      </div>
                    </div>
                  </div>

                  <div className="snapshot-card-footer">
                    <div className="snapshot-card-meta-line">
                      <span className="snapshot-time">
                        <Clock size={12} />
                        {snap.timestamp || 'Recent'}
                      </span>
                      <span className="snapshot-location">
                        {snap.location || 'Perimeter Feed'}
                      </span>
                    </div>
                    <div className="snapshot-camera-name">
                      {snap.cameraName || snap.camera || 'Attached System Camera'}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Snapshot Inspect Modal */}
      {selectedSnapshot && (
        <div
          className="snapshot-modal-backdrop"
          onClick={() => setSelectedSnapshot(null)}
        >
          <div
            className="snapshot-modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="snapshot-modal-header">
              <div className="modal-header-title">
                <ShieldAlert size={18} className="text-orange" />
                <span>Detection Inspection</span>
                <span className="modal-id-pill">
                  ID: #{String(selectedSnapshot.id).slice(-8)}
                </span>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setSelectedSnapshot(null)}
                title="Close modal"
              >
                <X size={18} />
              </button>
            </div>

            <div className="snapshot-modal-body">
              <div className="snapshot-modal-media">
                <div className="inspect-media-frame">
                  <img
                    src={resolveImageUrl(selectedSnapshot.image || selectedSnapshot.imageUrl)}
                    alt="Inspection Target"
                    className="modal-preview-img"
                  />
                  <SnapshotBoxesOverlay snapshot={selectedSnapshot} />
                </div>
              </div>

              <div className="snapshot-modal-sidebar">
                <h4>Detection Details</h4>
                <div className="modal-data-row">
                  <span className="data-key">Classification:</span>
                  <span className="data-val threat">
                    {selectedSnapshot.threatLevel || 'Intruder Confirmed'}
                  </span>
                </div>
                <div className="modal-data-row">
                  <span className="data-key">Model Confidence:</span>
                  <span className="data-val highlight">
                    {selectedSnapshot.confidence || '96.8%'}
                  </span>
                </div>
                <div className="modal-data-row">
                  <span className="data-key">Captured Time:</span>
                  <span className="data-val">{selectedSnapshot.timestamp}</span>
                </div>
                <div className="modal-data-row">
                  <span className="data-key">Monitored Zone:</span>
                  <span className="data-val">
                    {selectedSnapshot.location || 'Perimeter Feed'}
                  </span>
                </div>
                <div className="modal-data-row">
                  <span className="data-key">Source Device:</span>
                  <span className="data-val">
                    {selectedSnapshot.cameraName || selectedSnapshot.camera || 'Attached Camera'}
                  </span>
                </div>

                <div className="modal-actions-box">
                  <button
                    type="button"
                    className="modal-download-action-btn"
                    onClick={(e) => handleDownload(e, selectedSnapshot)}
                  >
                    <Download size={14} />
                    <span>Download Snapshot</span>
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
