import { useRef, useState, useMemo } from 'react';
import {
  LayoutGrid,
  Video,
  Images,
  ChevronLeft,
  ChevronRight,
  UploadCloud,
  FileVideo,
  Play,
  Pause,
  RotateCcw,
  Camera,
  Film,
  Sparkles,
  SlidersHorizontal,
  Check,
} from 'lucide-react';
import { useSecurity } from '../context/useSecurity';
import { ALERT_CATEGORIES } from '../context/SecurityContext';

export const Sidebar = ({ activeTab = 'dashboard', onSelectTab, isExpanded, onToggleExpand }) => {
  const {
    protectionMode,
    dlTelemetry,
    activeStream,
    uploadedVideo,
    loadVideoFile,
    loadDemoVideo,
    clearUploadedVideo,
    isVideoPlaying,
    toggleVideoPlayback,
    restartVideoPlayback,
    videoSnapshotsCount,
    enabledAlertCategories,
    toggleAlertCategory,
    setAllAlertCategories,
  } = useSecurity();

  const fileInputRef = useRef(null);
  const [isDragging, setIsDragging] = useState(false);

  const activeCategoriesCount = useMemo(() => {
    if (!enabledAlertCategories) return ALERT_CATEGORIES.length;
    return ALERT_CATEGORIES.filter((c) => enabledAlertCategories[c.key] !== false).length;
  }, [enabledAlertCategories]);

  const allActive = activeCategoriesCount === ALERT_CATEGORIES.length;
  const allInactive = activeCategoriesCount === 0;

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      loadVideoFile(file);
      if (onSelectTab) onSelectTab('dashboard');
    }
    e.target.value = '';
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file && file.type.startsWith('video/')) {
      loadVideoFile(file);
      if (onSelectTab) onSelectTab('dashboard');
    }
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleLoadDemo = () => {
    loadDemoVideo();
    if (onSelectTab) onSelectTab('dashboard');
  };

  const navItems = [
    { id: 'dashboard', icon: LayoutGrid, label: 'Dashboard' },
    { id: 'stream', icon: Video, label: 'Watch Stream' },
    { id: 'snapshots', icon: Images, label: 'Snapshots' },
  ];

  return (
    <aside
      className={`app-sidebar ${isExpanded ? 'is-expanded' : 'is-collapsed'}`}
      aria-label="Main Navigation"
    >
      {/* Top: Brand Logo + Collapse / Expand Toggle */}
      <div className="sidebar-top-header">
        <div
          className="sidebar-brand-box"
          onClick={() => onSelectTab && onSelectTab('dashboard')}
          role="button"
          tabIndex={0}
          title="ImmunoAI Dashboard"
        >
          <div className={`logo-ring ${protectionMode ? 'armed' : ''}`}>
            <img
              src="/logo/cropped_logo.png"
              alt="ImmunoAI"
              className="brand-logo-img"
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = '/favicon-96x96.png';
              }}
            />
          </div>
          {isExpanded && (
            <div className="sidebar-brand-text">
              <span className="sidebar-brand-title">ImmunoAI</span>
              <span className="sidebar-brand-sub">Intruder Defense</span>
            </div>
          )}
        </div>

        {/* Toggle Collapse Button */}
        <button
          className="sidebar-collapse-btn"
          onClick={onToggleExpand}
          title={isExpanded ? 'Collapse Sidebar' : 'Expand Sidebar'}
          type="button"
          aria-label={isExpanded ? 'Collapse Sidebar' : 'Expand Sidebar'}
        >
          {isExpanded ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
        </button>
      </div>

      {/* Main Navigation Items (Dashboard, Watch Stream, Snapshots) */}
      <nav className="sidebar-nav">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              className={`nav-btn ${isActive ? 'active' : ''} ${isExpanded ? 'expanded-btn' : ''}`}
              onClick={() => onSelectTab && onSelectTab(item.id)}
              title={!isExpanded ? item.label : undefined}
              type="button"
            >
              <Icon size={20} strokeWidth={isActive ? 2.4 : 1.8} className="nav-icon" />
              {isExpanded && <span className="nav-label">{item.label}</span>}
            </button>
          );
        })}
      </nav>

      {/* Only visible when sidebar is expanded */}
      {isExpanded && (
        <>
          {/* Monitored Alert Activity Categories Filter Card (Directly above Video Analyzer) */}
          <div className="sidebar-category-filter-card" title="Filter Monitored Alert Categories">
            <div className="category-filter-header">
              <div className="category-header-left">
                <SlidersHorizontal size={14} className="text-orange" />
                <span className="category-header-title">Alert Categories</span>
              </div>
              <span className="category-count-badge">
                {activeCategoriesCount}/{ALERT_CATEGORIES.length} Active
              </span>
            </div>

            <div className="category-quick-actions">
              <button
                type="button"
                className={`category-quick-btn ${allActive ? 'active' : ''}`}
                onClick={() => setAllAlertCategories(true)}
                title="Enable all alert categories"
              >
                Select All
              </button>
              <span className="category-quick-sep">•</span>
              <button
                type="button"
                className={`category-quick-btn ${allInactive ? 'active' : ''}`}
                onClick={() => setAllAlertCategories(false)}
                title="Mute all alert categories"
              >
                Clear All
              </button>
            </div>

            <div className="category-list-scroll">
              {ALERT_CATEGORIES.map((cat) => {
                const isChecked = enabledAlertCategories?.[cat.key] !== false;
                return (
                  <div
                    key={cat.key}
                    className={`category-item-row ${isChecked ? 'is-checked' : 'is-unchecked'} ${cat.threat === 'EMERGENCY' ? 'is-emergency' : ''}`}
                    onClick={() => toggleAlertCategory(cat.key)}
                    role="checkbox"
                    aria-checked={isChecked}
                    tabIndex={0}
                    title={`${cat.label} - ${cat.desc} (Click to ${isChecked ? 'mute alerts' : 'enable alerts'})`}
                  >
                    <div className="category-row-left">
                      <span className={`category-custom-checkbox ${isChecked ? 'checked' : ''}`}>
                        {isChecked && <Check size={11} strokeWidth={3} />}
                      </span>
                      <span className="category-emoji">{cat.emoji}</span>
                      <span className="category-name">{cat.label}</span>
                    </div>
                    <span className={`category-threat-pill ${cat.threat.toLowerCase()}`}>
                      {cat.threat === 'EMERGENCY' ? 'EMG' : 'ALERT'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Video File Analyzer Panel */}
          <div className="sidebar-video-analyzer-card" title="Video File Surveillance & AI Analysis">
            <input
              type="file"
              ref={fileInputRef}
              accept="video/*"
              style={{ display: 'none' }}
              onChange={handleFileChange}
            />

            <div className="video-analyzer-header">
              <div className="analyzer-header-left">
                <Film size={15} className="text-orange" />
                <span className="analyzer-header-title">Video Analyzer</span>
              </div>
              {activeStream?.type === 'video_file' ? (
                <span className={`analyzer-status-pill ${isVideoPlaying ? 'scanning' : 'paused'}`}>
                  {isVideoPlaying ? '● Scanning' : 'Paused'}
                </span>
              ) : (
                <span className="analyzer-status-pill idle">Standby</span>
              )}
            </div>

            {activeStream?.type === 'video_file' && uploadedVideo ? (
              /* Active Loaded Video File Control Card */
              <div className="analyzer-active-file-box">
                <div className="analyzer-file-info-row">
                  <FileVideo size={18} className="analyzer-file-icon text-orange" />
                  <div className="analyzer-file-text">
                    <span className="analyzer-filename" title={uploadedVideo.name}>
                      {uploadedVideo.name}
                    </span>
                    <span className="analyzer-file-meta">
                      {uploadedVideo.isDemo ? 'Demo 720p Clip' : `${(uploadedVideo.size / (1024 * 1024)).toFixed(1)} MB`}
                    </span>
                  </div>
                </div>

                {/* Playback & Action Controls (2x2 Grid) */}
                <div className="analyzer-controls-grid">
                  <button
                    type="button"
                    className={`analyzer-ctrl-btn ${isVideoPlaying ? 'pause-btn' : 'play-btn'}`}
                    onClick={toggleVideoPlayback}
                    title={isVideoPlaying ? 'Pause video analysis' : 'Play and analyze video'}
                  >
                    {isVideoPlaying ? <Pause size={12} /> : <Play size={12} fill="currentColor" />}
                    <span>{isVideoPlaying ? 'Pause' : 'Play'}</span>
                  </button>

                  <button
                    type="button"
                    className="analyzer-ctrl-btn replay-btn"
                    onClick={restartVideoPlayback}
                    title="Replay video from start"
                  >
                    <RotateCcw size={12} />
                    <span>Replay</span>
                  </button>

                  <button
                    type="button"
                    className="analyzer-ctrl-btn change-btn"
                    onClick={() => fileInputRef.current?.click()}
                    title="Upload another video"
                  >
                    <UploadCloud size={12} />
                    <span>New File</span>
                  </button>

                  <button
                    type="button"
                    className="analyzer-ctrl-btn cam-btn"
                    onClick={clearUploadedVideo}
                    title="Switch back to system camera"
                  >
                    <Camera size={12} />
                    <span>Live Cam</span>
                  </button>
                </div>

                {/* Live Detection Summary in Video */}
                <div className="analyzer-metrics-banner">
                  <div className="analyzer-metric-item">
                    <span className="metric-k">Snaps</span>
                    <span className="metric-v highlight">📸 {videoSnapshotsCount}</span>
                  </div>
                  <div className="analyzer-metric-item">
                    <span className="metric-k">YOLO11</span>
                    <span className={`metric-v ${dlTelemetry?.is_intruder ? 'threat' : 'ok'}`}>
                      {dlTelemetry?.is_intruder ? '🚨 Alert' : '⚡ Active'}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              /* Upload / Select Video Dropzone */
              <div className="analyzer-empty-zone">
                <div
                  className={`analyzer-dropzone ${isDragging ? 'is-dragging' : ''}`}
                  onClick={() => fileInputRef.current?.click()}
                  onDrop={handleDrop}
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  role="button"
                  tabIndex={0}
                  title="Click or drag video file here"
                >
                  <UploadCloud size={24} className="analyzer-upload-icon text-orange" />
                  <span className="analyzer-upload-prompt">Upload Video File</span>
                  <span className="analyzer-upload-hint">MP4, WebM, MOV, MKV</span>
                </div>

                {/* Instant 1-Click Demo Video Button */}
                <button
                  type="button"
                  className="analyzer-demo-btn"
                  onClick={handleLoadDemo}
                  title="Instant 1-click test with pre-recorded surveillance clip"
                >
                  <Sparkles size={12} className="text-yellow" />
                  <span>Try Demo Video</span>
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </aside>
  );
};
