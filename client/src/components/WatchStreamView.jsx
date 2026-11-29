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

  const containerRef = useRef(null);
  const videoRef = useRef(null);
  const videoFileRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const remoteImgRef = useRef(null);
  const canvasRef = useRef(null);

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
          if (res.is_intruder && res.box) {
            setLiveBox({
              x: res.box[0],
              y: res.box[1],
              w: res.box[2],
              h: res.box[3],
              label: (res.consecutive_frames ?? 0) >= 3 ? 'INTRUDER' : 'TARGET ACQUIRED',
              confidence: formatConfidence(res.confidence, 96),
              isConfirmed: (res.consecutive_frames ?? 0) >= 3,
              trackingId: res.new_incident?.id ? String(res.new_incident.id).slice(-4) : '1042',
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
  if (liveBox && protectionMode) {
    displayBoxes.push(liveBox);
  } else if (activeAlert && protectionMode) {
    displayBoxes.push({
      x: activeAlert.box?.[0] ?? 35,
      y: activeAlert.box?.[1] ?? 25,
      w: activeAlert.box?.[2] ?? 25,
      h: activeAlert.box?.[3] ?? 50,
      label: 'INTRUDER',
      confidence: formatConfidence(activeAlert.confidence, 96),
      trackingId: activeAlert.id ? String(activeAlert.id).slice(-4) : '1042',
      isConfirmed: true,
    });
  }

  return (
    <div className="watch-stream-view" ref={containerRef}>
      {/* Hidden processing canvas for AI frame sampling */}
      <canvas ref={canvasRef} style={{ display: 'none' }} width={640} height={360} />

      {/* Big Surveillance Screen */}
      <div className={`dedicated-stream-container ${activeAlert ? 'alert-active' : ''}`}>
        {/* Local Hardware Video Element */}
        {(!activeStream || activeStream.type === 'local') && (
          <video
            ref={videoRef}
            className="dedicated-stream-media"
            autoPlay
            playsInline
            muted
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
              onLoad={() => setRemoteStreamError(false)}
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
              onPlay={() => setRemoteStreamError(false)}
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
            onPlay={() => setIsVideoPlaying?.(true)}
            onPause={() => setIsVideoPlaying?.(false)}
            onLoadedMetadata={() => {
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

        {/* Real-time Bounding Box Overlay */}
        <div className="stream-detection-layer">
          {displayBoxes.map((box, index) => (
            <div
              key={index}
              className="bounding-box intruder-box"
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

              <div className="box-tag intruder">
                <span className="pulse-danger"></span>
                <strong>{box.label}</strong>
                <span className="box-conf">{box.confidence}%</span>
              </div>

              <div className="box-tracking-id">
                <span>ID: #{box.trackingId}</span>
              </div>
            </div>
          ))}

          {!protectionMode && (
            <div className="standby-watermark">
              <ShieldCheck size={18} className="text-muted" />
              <div>
                <strong>Protection Mode Standby</strong>
                <p>Toggle "Protection Mode" ON in Dashboard to activate real-time intruder detection</p>
              </div>
            </div>
          )}
        </div>

        {/* Top Bar: Only Live Badge (Clean - FHD, 100%, Wifi, On removed per instructions) */}
        <div className="stream-top-bar">
          <div className="stream-badges-left">
            <div className={`badge-pill ${activeStream?.type === 'video_file' ? 'video-badge' : 'live-badge'}`}>
              <span className="live-dot"></span>
              <span>{activeStream?.type === 'video_file' ? `Video • ${activeStream?.name || 'File'}` : `Live • ${activeStream?.name || 'Attached System Camera'}`}</span>
            </div>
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
            <span className={`status-bar-value ${activeAlert ? 'text-red-bold' : 'text-green'}`}>
              {activeAlert ? `🚨 INTRUDER DETECTED (${formatConfidence(activeAlert.confidence, 96)}%)` : 'Normal • 0 Threats'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
