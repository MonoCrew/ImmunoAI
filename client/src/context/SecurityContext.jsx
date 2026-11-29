import { useState, useEffect, useCallback, useRef } from 'react';
import {
  apiSetProtectionMode,
  checkBackendHealth,
  createAlertWebSocket,
  apiGetSnapshots,
  apiGetEngine,
  apiSetEngine,
  API_BASE_URL
} from '../services/api';
import {
  playArmSound,
  playDisarmSound,
  playClickSound,
  playIntruderAlarm,
  stopIntruderSiren,
  setMuted
} from '../services/audioAlert';
import { SecurityContext } from './SecurityContextInstance';
import { formatConfidence } from '../utils/confidenceUtils';

export const ALERT_CATEGORIES = [
  { key: 'FALLEN', label: 'Fall / Emergency', emoji: '🚑', threat: 'EMERGENCY', desc: 'Medical collapse / lying prone' },
  { key: 'CROUCHING', label: 'Crouching / Sneak', emoji: '🚨', threat: 'SUSPICIOUS', desc: 'Low crouching / sneak crawl' },
  { key: 'MASKED', label: 'Face Masked', emoji: '🎭', threat: 'SUSPICIOUS', desc: 'Concealed face / mask / balaclava' },
  { key: 'HIDING', label: 'Hiding Behind Object', emoji: '🪑', threat: 'SUSPICIOUS', desc: 'Ducking behind furniture / obstacle' },
  { key: 'CLIMBING', label: 'Climbing / Scaling', emoji: '🧗', threat: 'SUSPICIOUS', desc: 'Hands elevated / wall scaling' },
  { key: 'LOITERING', label: 'Loitering (>6s)', emoji: '⏱️', threat: 'SUSPICIOUS', desc: 'Lingering in monitored perimeter' },
  { key: 'RUNNING', label: 'Running / Fleeing', emoji: '🏃', threat: 'SUSPICIOUS', desc: 'High-speed sprint movement' },
];

export const DEFAULT_ALERT_CATEGORIES = {
  FALLEN: true,
  CROUCHING: true,
  MASKED: true,
  HIDING: true,
  CLIMBING: true,
  LOITERING: true,
  RUNNING: true,
};

export const SecurityProvider = ({ children }) => {
  // Core: Protection Mode (Armed by default so detection and email alerting are immediately active)
  const [protectionMode, setProtectionModeState] = useState(true);

  // Monitored Alert Activity Categories Filter
  const [enabledAlertCategories, setEnabledAlertCategories] = useState(() => {
    try {
      const saved = localStorage.getItem('immunoai_alert_categories');
      if (saved) {
        const parsed = JSON.parse(saved);
        return { ...DEFAULT_ALERT_CATEGORIES, ...parsed };
      }
    } catch {
      // ignore
    }
    return DEFAULT_ALERT_CATEGORIES;
  });

  const enabledAlertCategoriesRef = useRef(enabledAlertCategories);
  useEffect(() => {
    enabledAlertCategoriesRef.current = enabledAlertCategories;
  }, [enabledAlertCategories]);

  const toggleAlertCategory = useCallback((categoryKey) => {
    playClickSound();
    setEnabledAlertCategories((prev) => {
      const updated = { ...prev, [categoryKey]: !prev[categoryKey] };
      try {
        localStorage.setItem('immunoai_alert_categories', JSON.stringify(updated));
      } catch {
        // ignore
      }
      return updated;
    });
  }, []);

  const setAllAlertCategories = useCallback((enableAll = true) => {
    playClickSound();
    const updated = {};
    Object.keys(DEFAULT_ALERT_CATEGORIES).forEach((k) => {
      updated[k] = enableAll;
    });
    setEnabledAlertCategories(updated);
    try {
      localStorage.setItem('immunoai_alert_categories', JSON.stringify(updated));
    } catch {
      // ignore
    }
  }, []);

  // Active Camera selection
  const [activeCameraId, setActiveCameraId] = useState('cam1');

  // Single Camera Stream for now as requested
  const [cameras] = useState([
    {
      id: 'cam1',
      name: 'Main Camera',
      location: 'Perimeter Surveillance Feed',
      resolution: 'FHD',
      battery: 100,
      wifi: 'Wi-Fi',
      isLive: true,
      audioOn: true,
    },
  ]);

  // Smart Control Cards from screenshot
  const [smartDevices, setSmartDevices] = useState({
    frontDoorLock: { name: 'Front Door Lock', status: true, subtext: 'Next unlock 06:00 AM', labelActive: 'Lock', labelInactive: 'Unlocked' },
    backyardSprinklers: { name: 'Backyard Sprinklers', status: false, subtext: 'Next watering 06:00 AM', labelActive: 'On', labelInactive: 'Off' },
    garageDoor: { name: 'Garage Door', status: true, subtext: 'Next open 08:00 AM', labelActive: 'Closed', labelInactive: 'Open' },
    outdoorLights: { name: 'Outdoor lights', status: true, subtext: 'Next unlock 06:00 AM', labelActive: 'On', labelInactive: 'Off' },
    sleepMode: { name: 'Sleep Mode', status: false, subtext: 'Scheduled 11:00 PM', labelActive: 'On', labelInactive: 'Off' },
    internet: { name: 'Internet', status: true, subtext: '120 Mbps Low Latency', labelActive: 'On', labelInactive: 'Off' },
    climate: { name: 'Climate Control', status: true, temp: 24, mode: 'Cold', autoTurnOn: '20:00 PM', autoTurnOff: '18:00 PM' },
  });

  // Whitelisted Authorized Project Members (Cartoon Avatars)
  const [members, setMembers] = useState([
    { id: 1, name: 'Anam', role: 'Team Member', avatar: 'https://api.dicebear.com/7.x/bottts/svg?seed=Anam' },
    { id: 2, name: 'Maliha', role: 'Team Member', avatar: 'https://api.dicebear.com/7.x/bottts/svg?seed=Maliha' },
    { id: 3, name: 'Mohsin (me)', role: 'Team Member', avatar: 'https://api.dicebear.com/7.x/bottts/svg?seed=Mohsin' },
  ]);

  // Activity Schedule & Intruder Logs
  const [activityLog, setActivityLog] = useState([
    { id: 101, title: 'Outdoor lights ON', time: '07:30 PM', type: 'schedule', category: 'light' },
    { id: 102, title: 'Garden watering', time: '07:40 PM', type: 'schedule', category: 'water' },
    { id: 103, title: 'Robot Vacuum Start', time: '08:25 PM', type: 'schedule', category: 'vacuum' },
    { id: 104, title: 'Auto-lock all door', time: '09:50 PM', type: 'schedule', category: 'lock' },
  ]);

  // Real-time Intruder Alert state with 5-Second Auto-Acknowledgement
  const [activeAlert, setActiveAlert] = useState(null);
  const [alertCountdown, setAlertCountdown] = useState(5);
  const autoDismissTimerRef = useRef(null);
  const countdownIntervalRef = useRef(null);

  const [notifications, setNotifications] = useState([]);
  const [isMutedState, setIsMutedState] = useState(false);

  // Centralized Hardware System Camera Management (Integrated / USB Webcam)
  const [systemCameraStream, setSystemCameraStream] = useState(null);
  const [hasCameraAccess, setHasCameraAccess] = useState(false);
  const [cameraError, setCameraError] = useState(null);
  const [isCameraInitializing, setIsCameraInitializing] = useState(false);

  const startSystemCamera = useCallback(async () => {
    if (typeof window === 'undefined') return null;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Camera API (getUserMedia) not supported in this browser context.');
      setHasCameraAccess(false);
      return null;
    }

    setIsCameraInitializing(true);
    setCameraError(null);
    let stream = null;

    // Strategy 1: Ideal 720p HD resolution (Standard modern webcams)
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
    } catch (err1) {
      console.info('[ImmunoAI Camera] 720p constraints failed, attempting basic video...', err1?.message);
      // Strategy 2: Basic unconstrained video (High-compatibility for Linux V4L2 USB cameras)
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      } catch (err2) {
        console.warn('[ImmunoAI Camera] Hardware camera access error:', err2?.name, err2?.message);
        const errMsg =
          err2?.name === 'NotAllowedError'
            ? 'Camera permission denied. Click below to grant camera access.'
            : err2?.name === 'NotFoundError'
            ? 'No hardware camera detected on your system.'
            : err2?.name === 'NotReadableError'
            ? 'Camera device is busy (in use by another app or browser tab).'
            : `Camera access notice: ${err2?.message || 'Unable to connect'}`;
        setCameraError(errMsg);
        setHasCameraAccess(false);
        setIsCameraInitializing(false);
        return null;
      }
    }

    if (stream) {
      setSystemCameraStream(stream);
      setHasCameraAccess(true);
      setCameraError(null);
      setIsCameraInitializing(false);
      console.log('[ImmunoAI Camera] ✅ Hardware system camera feed connected successfully.');
      return stream;
    }

    setIsCameraInitializing(false);
    return null;
  }, []);

  const stopSystemCamera = useCallback(() => {
    if (systemCameraStream) {
      systemCameraStream.getTracks().forEach((t) => t.stop());
      setSystemCameraStream(null);
    }
    setHasCameraAccess(false);
  }, [systemCameraStream]);

  // Automatically start system camera feed when App initializes
  useEffect(() => {
    let active = true;
    startSystemCamera().then((stream) => {
      if (!active && stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
    });

    return () => {
      active = false;
    };
  }, [startSystemCamera]);

  // Video feed source: direct camera vs remote streams
  const [streamSource, setStreamSource] = useState('direct');

  // Video feed stream management: Local device camera vs Remote IP/network streams
  const DEFAULT_STREAMS = [
    {
      id: 'local_device',
      name: 'Attached System Camera',
      type: 'local',
      url: '',
      location: 'Integrated / USB Webcam',
      isDefault: true,
    },
  ];

  const [streamList, setStreamList] = useState(() => {
    try {
      const saved = localStorage.getItem('immunoai_stream_list');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore
    }
    return DEFAULT_STREAMS;
  });

  const [activeStreamId, setActiveStreamIdState] = useState(() => {
    try {
      return localStorage.getItem('immunoai_active_stream_id') || 'local_device';
    } catch {
      return 'local_device';
    }
  });

  const setActiveStreamId = (id) => {
    playClickSound();
    setActiveStreamIdState(id);
    try {
      localStorage.setItem('immunoai_active_stream_id', id);
    } catch {
      // ignore
    }
  };

  const addRemoteStream = (newStream) => {
    playClickSound();
    const streamObj = {
      id: `stream_${Date.now()}`,
      name: (newStream.name || 'Remote Network Stream').trim(),
      type: 'remote',
      url: newStream.url.trim(),
      location: (newStream.location || 'Local Network (IP Camera)').trim(),
      format: newStream.url.includes('/video') ? 'mjpeg' : 'video',
      addedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setStreamList((prev) => {
      const updated = [...prev, streamObj];
      try {
        localStorage.setItem('immunoai_stream_list', JSON.stringify(updated));
      } catch {
        // ignore
      }
      return updated;
    });

    setActiveStreamId(streamObj.id);
    return streamObj;
  };

  const removeStream = (id) => {
    playClickSound();
    setStreamList((prev) => {
      const updated = prev.filter((s) => s.id !== id);
      try {
        localStorage.setItem('immunoai_stream_list', JSON.stringify(updated));
      } catch {
        // ignore
      }
      return updated;
    });

    if (activeStreamId === id) {
      setActiveStreamId('local_device');
    }
  };

  const activeStream = streamList.find((s) => s.id === activeStreamId) || streamList[0] || DEFAULT_STREAMS[0];

  // Uploaded Video File Surveillance & Analysis State
  const [uploadedVideo, setUploadedVideo] = useState(null);
  const [isVideoPlaying, setIsVideoPlaying] = useState(true);
  const [videoSnapshotsCount, setVideoSnapshotsCount] = useState(0);
  const [videoPlaybackTrigger, setVideoPlaybackTrigger] = useState(null);

  const loadVideoFile = useCallback((file) => {
    if (!file) return null;
    playClickSound();

    if (uploadedVideo?.url && !uploadedVideo?.isDemo) {
      try {
        URL.revokeObjectURL(uploadedVideo.url);
      } catch {
        // ignore
      }
    }

    const objectUrl = URL.createObjectURL(file);
    const videoStreamObj = {
      id: 'uploaded_video_stream',
      name: file.name,
      type: 'video_file',
      url: objectUrl,
      size: file.size,
      location: 'Uploaded Local Video',
      isUploaded: true,
      isDemo: false,
    };

    setUploadedVideo({
      file,
      url: objectUrl,
      name: file.name,
      size: file.size,
      isDemo: false,
    });

    setStreamList((prev) => {
      const filtered = prev.filter((s) => s.id !== 'uploaded_video_stream');
      return [videoStreamObj, ...filtered];
    });

    setActiveStreamIdState('uploaded_video_stream');
    setIsVideoPlaying(true);
    setVideoSnapshotsCount(0);
    setVideoPlaybackTrigger({ action: 'play', timestamp: Date.now() });

    // Arm Protection Mode automatically so inference starts running immediately
    setProtectionModeState(true);
    apiSetProtectionMode(true).catch(() => {});

    return videoStreamObj;
  }, [uploadedVideo]);

  const loadDemoVideo = useCallback(() => {
    playClickSound();
    if (uploadedVideo?.url && !uploadedVideo?.isDemo) {
      try {
        URL.revokeObjectURL(uploadedVideo.url);
      } catch {
        // ignore
      }
    }

    const demoUrl = '/videos/demo_surveillance.mp4';
    const videoStreamObj = {
      id: 'uploaded_video_stream',
      name: 'demo_surveillance.mp4',
      type: 'video_file',
      url: demoUrl,
      size: 471132,
      location: 'Demo Surveillance Clip (720p)',
      isUploaded: true,
      isDemo: true,
    };

    setUploadedVideo({
      file: null,
      url: demoUrl,
      name: 'demo_surveillance.mp4',
      size: 471132,
      isDemo: true,
    });

    setStreamList((prev) => {
      const filtered = prev.filter((s) => s.id !== 'uploaded_video_stream');
      return [videoStreamObj, ...filtered];
    });

    setActiveStreamIdState('uploaded_video_stream');
    setIsVideoPlaying(true);
    setVideoSnapshotsCount(0);
    setVideoPlaybackTrigger({ action: 'play', timestamp: Date.now() });

    setProtectionModeState(true);
    apiSetProtectionMode(true).catch(() => {});

    return videoStreamObj;
  }, [uploadedVideo]);

  const clearUploadedVideo = useCallback(() => {
    playClickSound();
    if (uploadedVideo?.url && !uploadedVideo?.isDemo) {
      try {
        URL.revokeObjectURL(uploadedVideo.url);
      } catch {
        // ignore
      }
    }
    setUploadedVideo(null);
    setStreamList((prev) => prev.filter((s) => s.id !== 'uploaded_video_stream'));
    setActiveStreamIdState('local_device');
    setVideoPlaybackTrigger(null);
  }, [uploadedVideo]);

  const toggleVideoPlayback = useCallback(() => {
    playClickSound();
    setIsVideoPlaying((prev) => {
      const next = !prev;
      setVideoPlaybackTrigger({ action: next ? 'play' : 'pause', timestamp: Date.now() });
      return next;
    });
  }, []);

  const restartVideoPlayback = useCallback(() => {
    playClickSound();
    setIsVideoPlaying(true);
    setVideoPlaybackTrigger({ action: 'restart', timestamp: Date.now() });
  }, []);

  const incrementVideoSnapshots = useCallback(() => {
    setVideoSnapshotsCount((prev) => prev + 1);
  }, []);

  // Real Captured Intruders Snapshot Gallery (Starts 100% empty, populated only by real camera captures)
  const [capturedIntruders, setCapturedIntruders] = useState([]);

  // AI Engine State ('yolo11' = YOLO11n Ultralytics SOTA)
  const [activeEngine, setActiveEngine] = useState('yolo11');

  const switchEngine = async (targetEngine) => {
    // Pure single-engine YOLO11 architecture
    playClickSound();
    setActiveEngine('yolo11');
    try {
      const res = await apiSetEngine('yolo11');
      if (res?.active_engine) {
        setActiveEngine(res.active_engine);
      }
    } catch (e) {
      console.error('Failed to ping AI engine', e);
    }
  };

  // Live Deep Learning Telemetry & Mini Logs for Sidebar Monitor
  const [dlTelemetry, setDlTelemetry] = useState({
    prob: 0,
    confidence: 0,
    logit: 0,
    is_intruder: false,
    activity: 'NORMAL',
    activity_label: 'Standby',
    threat_level: 'NORMAL',
    consecutive_frames: 0,
    required_frames: 3,
    in_cooldown: false,
    cooldown_remaining_seconds: 0,
    inference_ms: 0,
    engine: 'yolo11',
    model: 'YOLO11n (Ultralytics)',
    recentLogs: [],
    lastUpdated: 0,
  });

  const updateDlTelemetry = (data) => {
    if (!data) return;
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const safeConf = formatConfidence(data.confidence, 0);
    const probVal = data.prob !== undefined && !isNaN(data.prob) ? data.prob : (safeConf / 100);
    const confPercent = safeConf;
    const count = data.consecutive_frames || 0;
    const isAlert = data.is_intruder;
    const engTag = (data.engine || activeEngine || 'yolo11').toUpperCase();
    const actLabel = data.activity_label || (isAlert ? '🚨POS' : '✅NORM');

    const logLine = `${nowTime} [${engTag}] P:${confPercent}% | C:${count}/3 | ${actLabel}`;

    if (data.engine && data.engine !== activeEngine) {
      setActiveEngine(data.engine);
    }

    setDlTelemetry((prev) => ({
      prob: probVal,
      confidence: confPercent,
      logit: data.logit || 0,
      is_intruder: Boolean(isAlert),
      activity: data.activity || prev.activity || 'NORMAL',
      activity_label: data.activity_label || prev.activity_label || 'Standby',
      threat_level: data.threat_level || prev.threat_level || 'NORMAL',
      consecutive_frames: count,
      required_frames: data.required_frames || 3,
      in_cooldown: Boolean(data.in_cooldown),
      cooldown_remaining_seconds: data.cooldown_remaining_seconds || 0,
      inference_ms: data.inference_ms || 18,
      engine: data.engine || prev.engine || 'yolo11',
      model: data.model || prev.model || 'YOLO11n (Ultralytics)',
      ai_service_online: data.ai_service_online !== undefined ? data.ai_service_online : true,
      lastUpdated: Date.now(),
    }));
  };

  // Backend connection status
  const [backendStatus, setBackendStatus] = useState({
    online: false,
    checking: true,
    url: API_BASE_URL,
    fps: 0,
    model: 'YOLO11n (Ultralytics)',
  });

  // Detection parameters
  const [confidenceThreshold, setConfidenceThreshold] = useState(0.70);

  // Mute toggle
  const toggleMute = () => {
    const next = !isMutedState;
    setIsMutedState(next);
    setMuted(next);
  };

  // Toggle Protection Mode
  const toggleProtectionMode = async () => {
    playClickSound();
    const nextState = !protectionMode;
    setProtectionModeState(nextState);

    if (nextState) {
      playArmSound();
      const armLog = {
        id: Date.now(),
        title: 'Security System ARMED (Intruder Detection Active)',
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        type: 'system',
        category: 'shield',
      };
      setActivityLog((prev) => [armLog, ...prev]);
    } else {
      playDisarmSound();
      stopIntruderSiren();
      setActiveAlert(null);
      const disarmLog = {
        id: Date.now(),
        title: 'Security System DISARMED (Standby Mode)',
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        type: 'system',
        category: 'shield',
      };
      setActivityLog((prev) => [disarmLog, ...prev]);
    }

    // Call backend API (if available)
    await apiSetProtectionMode(nextState);
  };

  // Toggle individual smart device
  const toggleDevice = (deviceId) => {
    playClickSound();
    setSmartDevices((prev) => {
      const dev = prev[deviceId];
      if (!dev) return prev;
      return {
        ...prev,
        [deviceId]: { ...dev, status: !dev.status },
      };
    });
  };

  // Update Climate Temperature
  const setClimateTemp = (delta) => {
    playClickSound();
    setSmartDevices((prev) => ({
      ...prev,
      climate: {
        ...prev.climate,
        temp: Math.min(32, Math.max(16, prev.climate.temp + delta)),
      },
    }));
  };

  // Dismiss current alert (manual click or automatic 5s expiration)
  const dismissAlert = useCallback((isAuto = false) => {
    if (autoDismissTimerRef.current) {
      clearTimeout(autoDismissTimerRef.current);
      autoDismissTimerRef.current = null;
    }
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    if (!isAuto) {
      playClickSound();
    }
    stopIntruderSiren();
    setActiveAlert(null);
    setAlertCountdown(5);
  }, []);

  const refreshSnapshots = useCallback(async () => {
    try {
      const snaps = await apiGetSnapshots();
      if (Array.isArray(snaps)) {
        setCapturedIntruders(snaps);
      }
    } catch (e) {
      console.warn('Failed to refresh snapshots', e);
    }
  }, []);

  // Trigger Intruder Alert Handler with 5s Auto-Acknowledgement
  const triggerIntruderAlert = useCallback((detection) => {
    if (!protectionMode) {
      return;
    }

    // Filter out alerts if the activity category is disabled by user settings
    const actKey = detection?.activity || 'SUSPICIOUS';
    if (enabledAlertCategoriesRef.current && enabledAlertCategoriesRef.current[actKey] === false) {
      console.log(`[Alert Filtered] Activity ${actKey} is disabled by user category settings.`);
      return;
    }

    // Reset any ongoing timers
    if (autoDismissTimerRef.current) {
      clearTimeout(autoDismissTimerRef.current);
      autoDismissTimerRef.current = null;
    }
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }

    const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const activeCam = cameras.find((c) => c.id === activeCameraId) || cameras[0];
    const safeConf = formatConfidence(detection?.confidence, 96);
    const isEmergency = detection?.threatLevel === 'Emergency Threat' || detection?.threat_level === 'EMERGENCY' || detection?.activity === 'FALLEN';
    const actLabel = detection?.activityLabel || (isEmergency ? '🚑 Fall Detected' : '🚨 Suspicious Activity');
    const threatTag = isEmergency ? 'Emergency Threat' : (detection?.threatLevel || 'Suspicious Intruder');

    const alertEvent = {
      id: Date.now(),
      cameraId: activeCam.id,
      cameraName: activeCam.name,
      location: activeCam.location,
      confidence: safeConf,
      activity: detection?.activity || (isEmergency ? 'FALLEN' : 'SUSPICIOUS'),
      activityLabel: actLabel,
      threatLevel: threatTag,
      timestamp,
      box: detection?.box || [150, 100, 220, 340],
      imageUrl: detection?.imageUrl || detection?.image || null,
      message: `${actLabel} in ${activeCam.location}!`,
    };

    setActiveAlert(alertEvent);
    playIntruderAlarm(1000);

    // Auto-dismiss notification after 1 second as requested
    autoDismissTimerRef.current = setTimeout(() => {
      dismissAlert(true);
    }, 1000);

    const camName =
      activeStream?.type === 'video_file'
        ? (activeStream.name ? `Video: ${activeStream.name}` : 'Uploaded Video')
        : activeCam.name;

    if (activeStream?.type === 'video_file') {
      setVideoSnapshotsCount((c) => c + 1);
    }

    // Add to activity log
    setActivityLog((prev) => [
      {
        id: alertEvent.id,
        title: `${actLabel} (${safeConf}% confidence)`,
        time: timestamp,
        type: isEmergency ? 'emergency' : 'intruder',
        category: 'alert',
        camera: camName,
      },
      ...prev,
    ]);

    // Add to notifications
    setNotifications((prev) => [alertEvent, ...prev]);

    // Automatically record snapshot to Captured Intruders Gallery
    const newSnapshot = {
      id: `snap-${Date.now()}`,
      timestamp: `Today, ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
      camera: camName,
      confidence: `${safeConf}%`,
      threatLevel: threatTag,
      activity: detection?.activity || (isEmergency ? 'FALLEN' : 'SUSPICIOUS'),
      activityLabel: actLabel,
      image: detection?.imageUrl || detection?.image || 'https://images.unsplash.com/photo-1509114397022-ed747cca3f65?w=600&auto=format&fit=crop&q=80',
      details:
        activeStream?.type === 'video_file'
          ? `${actLabel} confirmed in uploaded video: ${activeStream.name}`
          : `${actLabel} confirmed by direct system camera feed.`,
      box: detection?.box || [0, 0, 0, 0],
    };
    setCapturedIntruders((prev) => [newSnapshot, ...prev]);
    refreshSnapshots();
  }, [protectionMode, activeCameraId, cameras, dismissAlert, activeStream, refreshSnapshots]);

  // Add Enrolled Member
  const addMember = (memberData) => {
    playClickSound();
    const newMember = {
      id: Date.now(),
      name: memberData.name || 'New Member',
      role: memberData.role || 'Authorized',
      avatar: memberData.avatar || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=100&auto=format&fit=crop&q=80',
    };
    setMembers((prev) => [...prev, newMember]);
  };

  // Check backend health periodically and sync snapshots
  useEffect(() => {
    let mounted = true;

    const check = async () => {
      const res = await checkBackendHealth();
      if (!mounted) return;
      if (res.online) {
        setBackendStatus({
          online: true,
          checking: false,
          url: API_BASE_URL,
          fps: res.data?.fps || 30,
          model: res.data?.model || 'YOLO11n (Ultralytics)',
        });
        await refreshSnapshots();
        const engData = await apiGetEngine();
        if (mounted && engData?.active_engine) {
          setActiveEngine(engData.active_engine);
        }
      } else {
        setBackendStatus((prev) => ({
          ...prev,
          online: false,
          checking: false,
        }));
      }
    };

    check();
    const timer = setInterval(check, 10000);

    // Also establish WebSocket if backend supports it
    const ws = createAlertWebSocket(
      (data) => {
        if (data.type === 'INTRUDER_DETECTED') {
          const actKey = data.activity || 'SUSPICIOUS';
          if (enabledAlertCategoriesRef.current && enabledAlertCategoriesRef.current[actKey] === false) {
            console.log(`[WebSocket Filtered] Activity ${actKey} is disabled in Alert Categories.`);
            return;
          }
          triggerIntruderAlert(data);
        } else if (data.type === 'SNAPSHOT_CAPTURED') {
          // Live-update Captured Intruders gallery from single-frame capture without triggering siren
          if (data.snapshot) {
            setCapturedIntruders((prev) => {
              if (prev.some((s) => s.id === data.snapshot.id)) return prev;
              return [data.snapshot, ...prev];
            });
          }
        } else if (data.type === 'ENGINE_CHANGED' && data.active_engine) {
          setActiveEngine(data.active_engine);
        }
      },
      (status) => {
        if (mounted && status.connected) {
          setBackendStatus((prev) => ({ ...prev, online: true }));
        }
      }
    );

    return () => {
      mounted = false;
      clearInterval(timer);
      ws.close();
      stopIntruderSiren();
    };
  }, [triggerIntruderAlert]);

  const activeCamera = cameras.find((c) => c.id === activeCameraId) || cameras[0];

  return (
    <SecurityContext.Provider
      value={{
        protectionMode,
        toggleProtectionMode,
        activeCameraId,
        setActiveCameraId,
        activeCamera,
        cameras,
        smartDevices,
        toggleDevice,
        setClimateTemp,
        members,
        addMember,
        activityLog,
        activeAlert,
        alertCountdown,
        triggerIntruderAlert,
        dismissAlert,
        notifications,
        isMutedState,
        toggleMute,
        systemCameraStream,
        hasCameraAccess,
        cameraError,
        isCameraInitializing,
        startSystemCamera,
        stopSystemCamera,
        streamSource,
        setStreamSource,
        streamList,
        activeStreamId,
        setActiveStreamId,
        activeStream,
        addRemoteStream,
        removeStream,
        capturedIntruders,
        setCapturedIntruders,
        refreshSnapshots,
        backendStatus,
        confidenceThreshold,
        setConfidenceThreshold,
        dlTelemetry,
        updateDlTelemetry,
        activeEngine,
        switchEngine,
        uploadedVideo,
        loadVideoFile,
        loadDemoVideo,
        clearUploadedVideo,
        isVideoPlaying,
        setIsVideoPlaying,
        toggleVideoPlayback,
        restartVideoPlayback,
        videoSnapshotsCount,
        videoPlaybackTrigger,
        enabledAlertCategories,
        toggleAlertCategory,
        setAllAlertCategories,
      }}
    >
      {children}
    </SecurityContext.Provider>
  );
};
