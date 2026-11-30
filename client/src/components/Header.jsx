import { useState } from 'react';
import {
  Sun,
  Moon,
  Settings,
  X,
  Search,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  Shield,
  Sliders,
  Info,
  Users,
  ChevronDown
} from 'lucide-react';
import { useSecurity } from '../context/useSecurity';

// Vector Cartoon Avatars for Anam, Maliha, and Mohsin (Offline SVG, 0 network lag)
const CartoonAvatar = ({ type }) => {
  if (type === 'anam') {
    return (
      <svg className="team-cartoon-svg" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
        <circle cx="18" cy="18" r="18" fill="#EDE9FE" />
        {/* Cute Cartoon Face */}
        <circle cx="18" cy="18" r="11" fill="#FDE68A" />
        {/* Hair / Headband */}
        <path d="M7 18C7 11.9249 11.9249 7 18 7C24.0751 7 29 11.9249 29 18C29 19.5 28 20 27 18C25.5 15 22 13 18 13C14 13 10.5 15 9 18C8 20 7 19.5 7 18Z" fill="#7C3AED" />
        {/* Cute Eyes */}
        <circle cx="14.5" cy="17.5" r="1.5" fill="#1F2937" />
        <circle cx="21.5" cy="17.5" r="1.5" fill="#1F2937" />
        {/* Smile */}
        <path d="M15.5 21C16.3 22 19.7 22 20.5 21" stroke="#1F2937" strokeWidth="1.2" strokeLinecap="round" />
        {/* Cheeks */}
        <circle cx="12.5" cy="19.5" r="1.2" fill="#F472B6" opacity="0.6" />
        <circle cx="23.5" cy="19.5" r="1.2" fill="#F472B6" opacity="0.6" />
      </svg>
    );
  }

  if (type === 'maliha') {
    return (
      <svg className="team-cartoon-svg" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
        <circle cx="18" cy="18" r="18" fill="#CCFBF1" />
        {/* Cute Cartoon Face */}
        <circle cx="18" cy="18" r="11" fill="#FED7AA" />
        {/* Scarf / Headwear */}
        <path d="M7 18C7 11.9249 11.9249 7 18 7C24.0751 7 29 11.9249 29 18C29 20 28 21 27 19C25 15.5 21.5 13.5 18 13.5C14.5 13.5 11 15.5 9 19C8 21 7 20 7 18Z" fill="#0D9488" />
        {/* Cute Round Glasses */}
        <circle cx="14.5" cy="17.5" r="2.6" stroke="#0F766E" strokeWidth="1" fill="none" />
        <circle cx="21.5" cy="17.5" r="2.6" stroke="#0F766E" strokeWidth="1" fill="none" />
        <line x1="17.1" y1="17.5" x2="18.9" y2="17.5" stroke="#0F766E" strokeWidth="1" />
        {/* Eyes inside glasses */}
        <circle cx="14.5" cy="17.5" r="1.2" fill="#115E59" />
        <circle cx="21.5" cy="17.5" r="1.2" fill="#115E59" />
        {/* Cheerful Smile */}
        <path d="M15.5 21.5C16.5 22.5 19.5 22.5 20.5 21.5" stroke="#115E59" strokeWidth="1.2" strokeLinecap="round" />
      </svg>
    );
  }

  // Mohsin
  return (
    <svg className="team-cartoon-svg" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="18" cy="18" r="18" fill="#FEF3C7" />
      {/* Cartoon Face */}
      <circle cx="18" cy="18" r="11" fill="#FED7AA" />
      {/* Short Hair */}
      <path d="M8 16C8 10.5 12.5 7 18 7C23.5 7 28 10.5 28 16C28 17 26 14.5 24 13C22 11.5 14 11.5 12 13C10 14.5 8 17 8 16Z" fill="#374151" />
      {/* Cute Eyes */}
      <circle cx="14.5" cy="17.5" r="1.5" fill="#1F2937" />
      <circle cx="21.5" cy="17.5" r="1.5" fill="#1F2937" />
      {/* Smile */}
      <path d="M15.5 21C16.5 22.4 19.5 22.4 20.5 21" stroke="#1F2937" strokeWidth="1.2" strokeLinecap="round" />
      {/* Cheeks */}
      <circle cx="12.5" cy="19.5" r="1.2" fill="#FB923C" opacity="0.6" />
      <circle cx="23.5" cy="19.5" r="1.2" fill="#FB923C" opacity="0.6" />
    </svg>
  );
};

export const Header = ({ isDarkMode, onToggleTheme, activeTab = 'dashboard' }) => {
  const {
    protectionMode,
    snapshotSearchQuery,
    setSnapshotSearchQuery,
    refreshSnapshots,
    capturedIntruders,
  } = useSecurity();

  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showTeamMenu, setShowTeamMenu] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const handleRefreshSnapshots = async () => {
    setIsRefreshing(true);
    if (refreshSnapshots) {
      await refreshSnapshots();
    }
    setTimeout(() => {
      setIsRefreshing(false);
    }, 600);
  };

  const getPageTitle = () => {
    switch (activeTab) {
      case 'stream':
        return 'Live Surveillance Feed';
      case 'snapshots':
        return 'Intrusion Snapshots';
      case 'settings':
        return 'System Configuration';
      default:
        return 'Overview & Control Center';
    }
  };

  return (
    <header className="app-header">
      {/* Left: Expanded ImmunoAI Brand & Page Title */}
      <div className="header-brand-expanded">
        <div className="header-logo-container">
          <img
            src="/logo/cropped_logo.png"
            alt="ImmunoAI"
            className="header-main-logo"
            onError={(e) => {
              e.currentTarget.onerror = null;
              e.currentTarget.src = '/favicon-96x96.png';
            }}
          />
        </div>
        <div className="header-titles">
          <div className="header-app-name-row">
            <h1 className="header-app-name">ImmunoAI</h1>
            <span className="header-version-pill">DL Term Project</span>
          </div>
          <span className="header-section-subtitle">{getPageTitle()}</span>
        </div>
      </div>

      {/* Center: Search & Refresh controls when on Snapshots Tab */}
      {activeTab === 'snapshots' ? (
        <div className="header-snapshots-controls">
          <div className="header-snapshots-search-box">
            <Search size={15} className="header-search-icon" />
            <input
              type="text"
              placeholder="Search snapshots (location, camera, time)..."
              value={snapshotSearchQuery || ''}
              onChange={(e) => setSnapshotSearchQuery(e.target.value)}
              className="header-snapshots-search-input"
            />
            {snapshotSearchQuery && (
              <button
                type="button"
                className="header-clear-search-btn"
                onClick={() => setSnapshotSearchQuery('')}
                title="Clear search"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <button
            type="button"
            className={`header-snapshots-refresh-btn ${isRefreshing ? 'spinning' : ''}`}
            onClick={handleRefreshSnapshots}
            title="Fetch snapshots from folder"
          >
            <RefreshCw size={14} />
            <span>Refresh</span>
          </button>

          <span className="header-snapshots-count-badge">
            {capturedIntruders?.length || 0} Saved
          </span>
        </div>
      ) : (
        /* Center: Minimal Surveillance Status Pill for other tabs */
        <div className="header-center-status">
          {protectionMode ? (
            <div className="status-badge armed">
              <span className="status-dot pulsing red"></span>
              <ShieldAlert size={14} />
              <span className="status-text">Armed</span>
            </div>
          ) : (
            <div className="status-badge standby">
              <span className="status-dot gray"></span>
              <ShieldCheck size={14} />
              <span className="status-text">Standby</span>
            </div>
          )}
        </div>
      )}

      {/* Right: Actions, Controls & 3 Team Members */}
      <div className="header-right-actions">

        {/* Theme Toggle Pill (Sun / Moon) */}
        <div className="theme-toggle-pill" onClick={onToggleTheme} role="button" tabIndex={0}>
          <button className={`theme-btn ${!isDarkMode ? 'active' : ''}`} title="Light Mode">
            <Sun size={15} />
          </button>
          <button className={`theme-btn ${isDarkMode ? 'active' : ''}`} title="Dark Mode">
            <Moon size={15} />
          </button>
        </div>

        {/* Settings Button (Replaces Notification Button) */}
        <button
          className="icon-btn header-settings-btn"
          onClick={() => setShowSettingsModal(true)}
          title="System Settings"
          type="button"
        >
          <Settings size={18} />
        </button>

        <div className="header-divider-v"></div>

        {/* Project Team Members: Anam, Maliha, Mohsin with Cartoon Avatars */}
        <div
          className="team-members-header-box"
          onClick={() => setShowTeamMenu(!showTeamMenu)}
          role="button"
          tabIndex={0}
          title="Team Members: Anam, Maliha, Mohsin"
        >
          {/* Overlapping 3 Cartoon Avatars */}
          <div className="team-stacked-avatars">
            <div className="cartoon-avatar-wrapper z-3" title="Anam">
              <CartoonAvatar type="anam" />
            </div>
            <div className="cartoon-avatar-wrapper z-2" title="Maliha">
              <CartoonAvatar type="maliha" />
            </div>
            <div className="cartoon-avatar-wrapper z-1" title="Mohsin (me)">
              <CartoonAvatar type="mohsin" />
            </div>
          </div>

          {/* Names & Project Role */}
          <div className="team-header-names-block">
            <span className="team-header-names">Anam, Maliha, Mohsin</span>
            <span className="team-header-subtitle">Term Project Team</span>
          </div>

          <ChevronDown size={14} className="user-arrow" />

          {/* Team Dropdown */}
          {showTeamMenu && (
            <div className="dropdown-menu team-dropdown" onClick={(e) => e.stopPropagation()}>
              <div className="team-dropdown-header">
                <Users size={16} className="text-orange" />
                <span>Deep Learning Project Team</span>
              </div>
              <div className="team-dropdown-list">
                <div className="team-dropdown-item">
                  <div className="mini-cartoon-box"><CartoonAvatar type="anam" /></div>
                  <div className="team-member-info">
                    <strong>Anam</strong>
                    <small>DL Architecture & Model Design</small>
                  </div>
                </div>
                <div className="team-dropdown-item">
                  <div className="mini-cartoon-box"><CartoonAvatar type="maliha" /></div>
                  <div className="team-member-info">
                    <strong>Maliha</strong>
                    <small>Dataset Preparation & Preprocessing</small>
                  </div>
                </div>
                <div className="team-dropdown-item">
                  <div className="mini-cartoon-box"><CartoonAvatar type="mohsin" /></div>
                  <div className="team-member-info">
                    <strong>Mohsin (me)</strong>
                    <small>System Implementation & Integration</small>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Settings Dialog Modal (Opens from Header Settings Button) */}
      {showSettingsModal && (
        <div
          className="settings-modal-backdrop"
          onClick={() => setShowSettingsModal(false)}
        >
          <div
            className="settings-modal-dialog"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="settings-dialog-header">
              <div className="settings-dialog-title">
                <Settings size={20} className="text-orange" />
                <h3>System Configuration</h3>
              </div>
              <button
                type="button"
                className="settings-dialog-close"
                onClick={() => setShowSettingsModal(false)}
                title="Close settings"
              >
                <X size={18} />
              </button>
            </div>

            <div className="settings-dialog-body">
              <div className="settings-section">
                <div className="settings-section-header">
                  <Shield size={16} className="text-orange" />
                  <h4>Vision & Detection Model</h4>
                </div>
                <div className="settings-row">
                  <div>
                    <strong>Active Neural Network</strong>
                    <p>Current deep learning engine running inference</p>
                  </div>
                  <span className="settings-tag-pill">ImmunoAICNN (PyTorch)</span>
                </div>
                <div className="settings-row">
                  <div>
                    <strong>Confirmation Threshold</strong>
                    <p>Consecutive frames required before triggering intrusion alert</p>
                  </div>
                  <span className="settings-value-pill">3 Frames</span>
                </div>
              </div>

              <div className="settings-section">
                <div className="settings-section-header">
                  <Sliders size={16} className="text-orange" />
                  <h4>Detection & Alert Preferences</h4>
                </div>
                <div className="settings-row">
                  <div>
                    <strong>Snapshot Capture</strong>
                    <p>Automatically save intruder frame to historical snapshot library</p>
                  </div>
                  <span className="settings-toggle-badge enabled">Active</span>
                </div>
                <div className="settings-row">
                  <div>
                    <strong>Audio Siren Alerts</strong>
                    <p>Sound alarm tone when unauthorized subject is identified</p>
                  </div>
                  <span className="settings-toggle-badge enabled">Enabled</span>
                </div>
              </div>

              <div className="settings-section">
                <div className="settings-section-header">
                  <Info size={16} className="text-orange" />
                  <h4>Project & Team Information</h4>
                </div>
                <div className="settings-row">
                  <div>
                    <strong>Project</strong>
                    <p>Deep Learning Term Project - Autonomous Intruder Defense</p>
                  </div>
                  <span className="settings-value-pill">v2.0 Custom CNN</span>
                </div>
                <div className="settings-row">
                  <div>
                    <strong>Contributors</strong>
                    <p>Term Project Research & Development Team</p>
                  </div>
                  <span className="settings-value-pill">Anam, Maliha, Mohsin</span>
                </div>
              </div>
            </div>

            <div className="settings-dialog-footer">
              <button
                type="button"
                className="settings-dialog-done-btn"
                onClick={() => setShowSettingsModal(false)}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
};
