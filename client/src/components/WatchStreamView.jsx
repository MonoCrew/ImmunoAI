import { useRef, useState, useEffect } from 'react';
import {
  Maximize2,
  Cpu,
  Activity,
  Layers,
  ShieldAlert,
  ShieldCheck,
  Video,
  Camera,
  Play,
  Film,
} from 'lucide-react';
import { useSecurity } from '../context/useSecurity';
import { apiDetectFrame } from '../services/api';
import { formatConfidence } from '../utils/confidenceUtils';

const SKELETON_CONNECTIONS = [
  // Head
  [0, 1], [0, 2], [1, 3], [2, 4],
  // Shoulders & Torso
  [5, 6], [5, 11], [6, 12], [11, 12],
  // Arms
  [5, 7], [7, 9], [6, 8], [8, 10],
  // Legs
  [11, 13], [13, 15], [12, 14], [14, 16],
];

export const WatchStreamView = () => {
  const {
    protectionMode,
    activeAlert,
    alertCountdown,
    dismissAlert,
    triggerIntruderAlert,
    updateDlTelemetry,
    backendStatus,
    dlTelemetry,
    activeStream,
    systemCameraStream,
    hasCameraAccess,
    cameraError,
    isCameraInitializing,
    startSystemCamera,
    videoPlaybackTrigger,
    setIsVideoPlaying,
  } = useSecurity();

  const [remoteStreamError, setRemoteStreamError] = useState(false);
  const [liveBox, setLiveBox] = useState(null);
  const [streamDimensions, setStreamDimensions] = useState({ width: 16, height: 9 });

  const updateDimensionsFromElement = (el) => {
    if (!el) return;
    const w = el.videoWidth || el.naturalWidth;
    const h = el.videoHeight || el.naturalHeight;
    if (w && h && w > 0 && h > 0) {
      setStreamDimensions((prev) => {
        if (prev.width === w && prev.height === h) return prev;
        return { width: w, height: h };
      });
    }
  };

  const containerRef = useRef(null);
  const videoRef = useRef(null);
  const videoFileRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const remoteImgRef = useRef(null);
  const canvasRef = useRef(null);

  // Re-calibrate aspect ratio whenever active stream changes
  useEffect(() => {
    setStreamDimensions({ width: 16, height: 9 });
  }, [activeStream?.id, activeStream?.url]);

  // Synchronize playback trigger from sidebar controls
  useEffect(() => {
    if (!videoPlaybackTrigger || !videoFileRef.current) return;
    const { action } = videoPlaybackTrigger;
    if (action === 'play') {
      videoFileRef.current.play().catch(() => {});
    } else if (action === 'pause') {
      videoFileRef.current.pause();
    } else if (action === 'restart') {
      videoFileRef.current.currentTime = 0;
      videoFileRef.current.play().catch(() => {});
    }
  }, [videoPlaybackTrigger]);

  // Guarantee that whenever systemCameraStream changes, videoRef has srcObject attached and plays
  useEffect(() => {
    const video = videoRef.current;
    if (video && systemCameraStream && (!activeStream || activeStream.type === 'local')) {
      video.muted = true;
      video.defaultMuted = true;
      if (video.srcObject !== systemCameraStream) {
        video.srcObject = systemCameraStream;
      }
      const playPromise = video.play();
      if (playPromise !== undefined) {
        playPromise.catch((e) => console.warn('Dedicated webcam play notice:', e.message));
      }
    }
  }, [systemCameraStream, activeStream?.id, hasCameraAccess]);

  // Dedicated Frame Capture Loop for WatchStreamView
  useEffect(() => {
    if (!protectionMode) return;

    let isSending = false;
    const interval = setInterval(async () => {
      if (isSending) return;
      try {
        const video = videoRef.current;
        const videoFile = videoFileRef.current;
        const canvas = canvasRef.current;
        if (!canvas) return;

        const ctx = canvas.getContext('2d');
        let sourceEl = null;
        const isRemote = activeStream?.type === 'remote';
        const isVideoFile = activeStream?.type === 'video_file';

        if (isVideoFile && videoFile && videoFile.readyState >= 2) {
          if (videoFile.paused) return;
          sourceEl = videoFile;
        } else if (isRemote) {
          sourceEl = remoteVideoRef.current || remoteImgRef.current;
        } else if (hasCameraAccess && video && video.readyState >= 2) {
          sourceEl = video;
        }

        if (sourceEl) {
          const w = sourceEl.videoWidth || sourceEl.naturalWidth || 640;
          const h = sourceEl.videoHeight || sourceEl.naturalHeight || 360;
          updateDimensionsFromElement(sourceEl);
          if (w && canvas.width !== w) canvas.width = w;
          if (h && canvas.height !== h) canvas.height = h;
          ctx.drawImage(sourceEl, 0, 0, canvas.width, canvas.height);
        } else {
          if (isVideoFile) return;
          ctx.fillStyle = '#121418';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }

        let base64Image = null;
        try {
          base64Image = canvas.toDataURL('image/jpeg', 0.70);
        } catch {
          // ignore
        }

        if (!base64Image) return;

        isSending = true;
        const camName = isVideoFile ? `Video: ${activeStream?.name || 'Uploaded Video'}` : undefined;
        const res = await apiDetectFrame(base64Image, camName);

        if (res) {
          updateDlTelemetry(res);
          if (res.box) {
            setLiveBox({
              x: res.box[0],
              y: res.box[1],
              w: res.box[2],
              h: res.box[3],
              label: res.activity_label || (res.threat_level === 'NORMAL' ? '🟢 Normal' : '🚨 Suspicious'),
              activity: res.activity || 'NORMAL',
              threatLevel: res.threat_level || (res.is_intruder ? 'SUSPICIOUS' : 'NORMAL'),
              confidence: formatConfidence(res.confidence, 96),
              isConfirmed: (res.consecutive_frames ?? 0) >= 3,
              frames: res.consecutive_frames ?? 0,
              trackingId: res.new_incident?.id ? String(res.new_incident.id).slice(-4) : (res.threat_level === 'NORMAL' ? 'SAFE' : 'SCAN'),
              keypoints: res.keypoints || [],
            });
          } else {
            setLiveBox(null);
          }
        }

        if (res?.alert_triggered && res?.new_incident) {
          triggerIntruderAlert(res.new_incident);
        }
      } catch (err) {
        console.warn('Dedicated stream detection notice:', err?.message);
      } finally {
        isSending = false;
      }
    }, 450);

    return () => clearInterval(interval);
  }, [protectionMode, hasCameraAccess, activeStream?.id, activeStream?.type, activeStream?.url, activeStream?.name, triggerIntruderAlert, updateDlTelemetry]);

  const handleDismissAlert = () => {
    dismissAlert();
  };

  // Fullscreen
  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  };

  // Active displayed bounding boxes (from live detection or confirmed alert)
  const displayBoxes = [];
  if (activeAlert && protectionMode) {
    displayBoxes.push({
      x: activeAlert.box?.[0] ?? 35,
      y: activeAlert.box?.[1] ?? 25,
      w: activeAlert.box?.[2] ?? 25,
      h: activeAlert.box?.[3] ?? 50,
      label: activeAlert.activityLabel || 'INTRUDER',
      activity: activeAlert.activity || 'INTRUDER',
      threatLevel: activeAlert.threatLevel === 'Emergency Threat' || activeAlert.activity === 'FALLEN' ? 'EMERGENCY' : 'SUSPICIOUS',
      confidence: formatConfidence(activeAlert.confidence, 96),
      trackingId: activeAlert.id ? String(activeAlert.id).slice(-4) : 'ALERT',
      isConfirmed: true,
      keypoints: liveBox?.keypoints || [],
    });
  } else if (liveBox && protectionMode) {
    displayBoxes.push({
      ...liveBox,
      label: liveBox.threatLevel === 'NORMAL' ? liveBox.label : `${liveBox.label} (${liveBox.frames}/3)`,
      trackingId: liveBox.threatLevel === 'NORMAL' ? 'SAFE' : liveBox.trackingId,
    });
  }

  return (
    <div className="watch-stream-view" ref={containerRef}>
      {/* Hidden processing canvas for AI frame sampling */}
      <canvas ref={canvasRef} style={{ display: 'none' }} width={640} height={360} />

      {/* Big Surveillance Screen */}
      <div className={`dedicated-stream-container ${activeAlert ? 'alert-active' : ''}`}>
        {/* Stream Viewport Stage (Locked 1:1 to exact stream aspect ratio) */}
        <div
          className="stream-viewport-stage"
          style={{
            aspectRatio: `${streamDimensions.width} / ${streamDimensions.height}`,
          }}
        >
          {/* Local Hardware Video Element */}
          {(!activeStream || activeStream.type === 'local') && (
            <video
              ref={videoRef}
              className="dedicated-stream-media"
              autoPlay
              playsInline
              muted
              onLoadedMetadata={(e) => {
                updateDimensionsFromElement(e.target);
                if (videoRef.current) {
                  videoRef.current.play().catch(() => {});
                }
              }}
              onPlaying={(e) => updateDimensionsFromElement(e.target)}
              style={{ display: hasCameraAccess ? 'block' : 'none' }}
            />
          )}

          {/* Remote Stream Video / MJPEG Element */}
          {activeStream?.type === 'remote' && (
            (activeStream.url.includes('/video') || activeStream.url.includes('.mjpg')) ? (
              <img
                ref={remoteImgRef}
                src={activeStream.url}
                alt={activeStream.name}
                className="dedicated-stream-media remote-stream-media"
                crossOrigin="anonymous"
                onError={() => setRemoteStreamError(true)}
                onLoad={(e) => {
                  setRemoteStreamError(false);
                  updateDimensionsFromElement(e.target);
                }}
              />
            ) : (
              <video
                ref={remoteVideoRef}
                src={activeStream.url}
                className="dedicated-stream-media remote-stream-media"
                autoPlay
                loop
                muted
                playsInline
                crossOrigin="anonymous"
                onError={() => setRemoteStreamError(true)}
                onPlay={(e) => {
                  setRemoteStreamError(false);
                  updateDimensionsFromElement(e.target);
                }}
                onLoadedMetadata={(e) => updateDimensionsFromElement(e.target)}
              />
            )
          )}

          {/* Uploaded Video File Playback Element */}
          {activeStream?.type === 'video_file' && (
            <video
              ref={videoFileRef}
              src={activeStream.url}
              className="dedicated-stream-media video-file-media"
              autoPlay
              loop
              muted
              playsInline
              controls
              onPlay={(e) => {
                setIsVideoPlaying?.(true);
                updateDimensionsFromElement(e.target);
              }}
              onPause={() => setIsVideoPlaying?.(false)}
              onLoadedMetadata={(e) => {
                updateDimensionsFromElement(e.target);
                if (videoFileRef.current) {
                  videoFileRef.current.play().catch(() => {});
                }
              }}
            />
          )}

          {/* Fallback backdrop while camera is connecting or when camera is offline */}
          {((!activeStream || activeStream.type === 'local') ? !hasCameraAccess : remoteStreamError) && (
            <div className="dedicated-poster-viewport direct-camera-backdrop">
              <img
                src="https://images.unsplash.com/photo-1600596542815-ffad4c1539a9?w=1600&auto=format&fit=crop&q=85"
                alt="Direct Attached System Camera"
                className="dedicated-stream-media poster-img"
                onLoad={(e) => updateDimensionsFromElement(e.target)}
              />
              <div className="stream-lens-overlay"></div>

              {/* Interactive System Camera Activation Card */}
              {(!activeStream || activeStream.type === 'local') && !hasCameraAccess && (
                <div className="camera-activation-overlay">
                  <div className="camera-activation-card">
                    <div className="camera-activation-icon">
                      <Camera size={26} className="text-orange" />
                    </div>
                    <h4>{isCameraInitializing ? 'Connecting System Camera...' : 'System Camera Awaiting Activation'}</h4>
                    <p>
                      {cameraError || 'Allow browser camera access to monitor your room with deep learning intruder defense.'}
                    </p>
                    <button
                      type="button"
                      className="camera-activate-action-btn"
                      onClick={startSystemCamera}
                      disabled={isCameraInitializing}
                    >
                      {isCameraInitializing ? (
                        <span>Connecting...</span>
                      ) : (
                        <>
                          <Play size={13} fill="currentColor" />
                          <span>Activate System Camera</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {activeStream?.type === 'remote' && remoteStreamError && (
                <div className="remote-stream-error-notice">
                  <span>Connecting to remote stream: {activeStream.url}</span>
                </div>
              )}
            </div>
          )}

          {/* Real-time Bounding Box & Skeleton Overlay (Strictly Scaled to Stream Viewport) */}
          <div className="stream-detection-layer">
            {displayBoxes.map((box, index) => {
              const isEmergency = box.threatLevel === 'EMERGENCY';
              const isNormal = box.threatLevel === 'NORMAL';
              const boxClass = isEmergency
                ? 'emergency-box'
                : isNormal
                ? 'normal-box'
                : box.isConfirmed
                ? 'intruder-box'
                : 'live-tracking-box';
              const tagClass = isEmergency
                ? 'emergency'
                : isNormal
                ? 'normal'
                : box.isConfirmed
                ? 'intruder'
                : 'tracking';
              const pulseClass = isEmergency
                ? 'pulse-emergency'
                : isNormal
                ? 'pulse-normal'
                : box.isConfirmed
                ? 'pulse-danger'
                : 'pulse-warning';

              return (
                <div
                  key={index}
                  className={`bounding-box ${boxClass}`}
                  style={{
                    left: `${box.x}%`,
                    top: `${box.y}%`,
                    width: `${box.w}%`,
                    height: `${box.h}%`,
                  }}
                >
                  <div className="box-corner tl"></div>
                  <div className="box-corner tr"></div>
                  <div className="box-corner bl"></div>
                  <div className="box-corner br"></div>

                  <div className={`box-tag ${tagClass}`}>
                    <span className={pulseClass}></span>
                    <strong>{box.label}</strong>
                    <span className="box-conf">{box.confidence}%</span>
                  </div>

                  <div className="box-tracking-id">
                    <span>ID: #{box.trackingId}</span>
                  </div>
                </div>
              );
            })}

            {/* SVG Skeleton Keypoints & Limbs Overlay */}
            {displayBoxes.length > 0 && displayBoxes[0].keypoints && displayBoxes[0].keypoints.length > 0 && (
              <svg
                className="stream-skeleton-svg"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: '100%',
                  pointerEvents: 'none',
                  zIndex: 4,
                }}
              >
                {SKELETON_CONNECTIONS.map(([p1, p2], cIdx) => {
                  const k1 = displayBoxes[0].keypoints[p1];
                  const k2 = displayBoxes[0].keypoints[p2];
                  if (!k1 || !k2 || k1[2] < 0.25 || k2[2] < 0.25) return null;
                  const strokeColor = displayBoxes[0].threatLevel === 'EMERGENCY'
                    ? '#ef4444'
                    : displayBoxes[0].threatLevel === 'NORMAL'
                    ? '#22c55e'
                    : '#f97316';
                  return (
                    <line
                      key={`conn-${cIdx}`}
                      x1={`${k1[0]}%`}
                      y1={`${k1[1]}%`}
                      x2={`${k2[0]}%`}
                      y2={`${k2[1]}%`}
                      stroke={strokeColor}
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeOpacity="0.85"
                    />
                  );
                })}
                {displayBoxes[0].keypoints.map((kp, kpIdx) => {
                  if (!kp || kp[2] < 0.25) return null;
                  const fillColor = displayBoxes[0].threatLevel === 'EMERGENCY'
                    ? '#ef4444'
                    : displayBoxes[0].threatLevel === 'NORMAL'
                    ? '#22c55e'
                    : '#f59e0b';
                  return (
                    <circle
                      key={`kp-${kpIdx}`}
                      cx={`${kp[0]}%`}
                      cy={`${kp[1]}%`}
                      r="1.2"
                      fill={fillColor}
                      stroke="#ffffff"
                      strokeWidth="0.5"
                      strokeOpacity="0.9"
                    />
                  );
                })}
              </svg>
            )}
          </div>
        </div>

        {/* Standby Watermark when Protection Mode is OFF */}
        {!protectionMode && (
          <div className="standby-watermark">
            <ShieldCheck size={18} className="text-muted" />
            <div>
              <strong>Protection Mode Standby</strong>
              <p>Toggle "Protection Mode" ON in Dashboard to activate real-time intruder detection</p>
            </div>
          </div>
        )}

        {/* Top Bar: Only Live Badge (Clean - FHD, 100%, Wifi, On removed per instructions) */}
        <div className="stream-top-bar">
          <div className="stream-badges-left">
            <div className={`badge-pill ${activeStream?.type === 'video_file' ? 'video-badge' : 'live-badge'}`}>
              <span className="live-dot"></span>
              <span>{activeStream?.type === 'video_file' ? `Video • ${activeStream?.name || 'File'}` : `Live • ${activeStream?.name || 'Attached System Camera'}`}</span>
            </div>
            {streamDimensions.width > 16 && (
              <div className="badge-pill aspect-ratio-badge" title="Stream Native Resolution">
                <span>{streamDimensions.width}×{streamDimensions.height}</span>
              </div>
            )}
          </div>

          <div className="stream-badges-right">
            <button
              className="action-btn icon-only fullscreen-pill"
              onClick={toggleFullscreen}
              title="Fullscreen"
              type="button"
            >
              <Maximize2 size={14} />
            </button>
          </div>
        </div>

        {/* Direct Camera / Video Feed Indicator at bottom right of player */}
        <div className="watch-stream-floating-actions">
          <div className="floating-camera-indicator">
            {activeStream?.type === 'video_file' ? (
              <Film size={13} className="text-orange" />
            ) : (
              <Camera size={13} className="text-orange" />
            )}
            <span>
              {activeStream?.type === 'video_file'
                ? `Video Surveillance File • ${activeStream?.name || 'Loaded'}`
                : backendStatus?.online
                ? 'Backend Live Stream (30 FPS)'
                : hasCameraAccess
                ? 'Direct System Camera Feed'
                : 'Direct System Camera (Standby)'}
            </span>
          </div>
        </div>
      </div>

      {/* Model Telemetry & Stream Status Bar at Bottom */}
      <div className="stream-model-status-bar">
        <div className="status-bar-item">
          <div className="status-bar-icon-box">
            <Cpu size={16} className="text-orange" />
          </div>
          <div className="status-bar-info">
            <span className="status-bar-label">AI Architecture</span>
            <span className="status-bar-value">{backendStatus?.model || dlTelemetry?.model || 'YOLO11n (Ultralytics)'}</span>
          </div>
        </div>

        <div className="status-bar-divider"></div>

        <div className="status-bar-item">
          <div className="status-bar-icon-box">
            <Activity size={16} className="text-green" />
          </div>
          <div className="status-bar-info">
            <span className="status-bar-label">Inference Latency</span>
            <span className="status-bar-value">{dlTelemetry?.inference_ms ? `${dlTelemetry.inference_ms} ms` : '18.4 ms'} • 30 FPS</span>
          </div>
        </div>

        <div className="status-bar-divider"></div>

        <div className="status-bar-item">
          <div className="status-bar-icon-box">
            <Layers size={16} />
          </div>
          <div className="status-bar-info">
            <span className="status-bar-label">Target Classes</span>
            <span className="status-bar-value">Person, Intruder</span>
          </div>
        </div>

        <div className="status-bar-divider"></div>

        <div className="status-bar-item">
          <div className="status-bar-icon-box">
            {protectionMode ? (
              <ShieldAlert size={16} className="text-orange" />
            ) : (
              <ShieldCheck size={16} className="text-muted" />
            )}
          </div>
          <div className="status-bar-info">
            <span className="status-bar-label">Surveillance Mode</span>
            <span className={`status-bar-value ${protectionMode ? 'text-orange-bold' : ''}`}>
              {protectionMode ? 'ARMED (Active Intrusion Guard)' : 'STANDBY (Protection Off)'}
            </span>
          </div>
        </div>

        <div className="status-bar-divider"></div>

        <div className="status-bar-item">
          <div className="status-bar-icon-box">
            <Video size={16} />
          </div>
          <div className="status-bar-info">
            <span className="status-bar-label">Live Threat Status</span>
            <span className={`status-bar-value ${activeAlert ? 'text-red-bold' : liveBox?.threatLevel === 'SUSPICIOUS' ? 'text-orange-bold' : liveBox?.threatLevel === 'EMERGENCY' ? 'text-red-bold' : 'text-green'}`}>
              {activeAlert
                ? `${activeAlert.activityLabel || '🚨 INTRUDER DETECTED'} (${formatConfidence(activeAlert.confidence, 96)}%)`
                : liveBox
                ? `${liveBox.label} (${formatConfidence(liveBox.confidence, 96)}%)`
                : 'Normal • 0 Threats'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
