// Centralized API Client for Backend Integration (FastAPI / Django)
// Supports live HTTP/WebSocket endpoints with seamless automatic fallback to Simulated Mode

import axios from 'axios';

export const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000';
export const WS_BASE_URL = API_BASE_URL.replace(/^http/, 'ws');

const client = axios.create({
  baseURL: API_BASE_URL,
  timeout: 3000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Check whether backend is accessible
export const checkBackendHealth = async () => {
  try {
    const res = await client.get('/api/health');
    return { online: true, data: res.data };
  } catch (err) {
    return { online: false, error: err.message };
  }
};

// Protection Mode API
export const apiGetStatus = async () => {
  try {
    const res = await client.get('/api/status');
    return { success: true, data: res.data };
  } catch {
    return { success: false, fallback: true };
  }
};

export const apiSetProtectionMode = async (enabled) => {
  try {
    const res = await client.post('/api/protection-mode', { enabled });
    return { success: true, data: res.data };
  } catch {
    return { success: false, fallback: true, enabled };
  }
};

// Intruder Detection Events API
export const apiGetEvents = async () => {
  try {
    const res = await client.get('/api/events');
    return { success: true, data: res.data };
  } catch {
    return { success: false, fallback: true };
  }
};

// Frame Detection API (Sends base64 frame string from UI to Node.js backend)
export const apiDetectFrame = async (base64Image, options = {}) => {
  try {
    const res = await client.post('/api/detect', { image: base64Image, ...options });
    return res.data;
  } catch (err) {
    return { error: err.message };
  }
};

// AI Engine metadata API
export const apiGetEngine = async () => {
  try {
    const res = await client.get('/api/model/engine');
    return res.data;
  } catch {
    return { active_engine: 'custom', model: 'ImmunoAICNN (PyTorch)' };
  }
};

export const apiSetEngine = async (engine) => {
  try {
    const res = await client.post('/api/model/engine', { engine });
    return res.data;
  } catch (err) {
    return { error: err.message };
  }
};

// Intruder Snapshots API
export const apiGetSnapshots = async () => {
  try {
    const res = await client.get('/api/intruders/snapshots');
    return res.data;
  } catch {
    return [];
  }
};

export const apiLogIntruderEvent = async (eventData) => {
  try {
    const res = await client.post('/api/events', eventData);
    return { success: true, data: res.data };
  } catch {
    return { success: false, fallback: true };
  }
};

// Authorized Members Whitelist API
export const apiGetMembers = async () => {
  try {
    const res = await client.get('/api/members');
    return { success: true, data: res.data };
  } catch {
    return { success: false, fallback: true };
  }
};

export const apiAddMember = async (member) => {
  try {
    const res = await client.post('/api/members', member);
    return { success: true, data: res.data };
  } catch {
    return { success: false, fallback: true };
  }
};

// Smart Device Control API
export const apiSetDeviceState = async (deviceId, state) => {
  try {
    const res = await client.post(`/api/devices/${deviceId}`, state);
    return { success: true, data: res.data };
  } catch {
    return { success: false, fallback: true };
  }
};

// Stream URL helper for <img> / <video> tag
export const getCameraStreamUrl = (cameraId = 'cam1') => {
  return `${API_BASE_URL}/api/stream/${cameraId}`;
};

// Real-time WebSocket connection for zero-latency detection alerts
export const createAlertWebSocket = (onAlertReceived, onStatusChange) => {
  let ws = null;
  let isClosedManually = false;
  let reconnectTimer = null;

  const connect = () => {
    try {
      ws = new WebSocket(`${WS_BASE_URL}/ws/alerts`);

      ws.onopen = () => {
        if (isClosedManually) {
          try {
            ws.close();
          } catch {
            /* ignore close */
          }
          return;
        }
        if (onStatusChange) onStatusChange({ connected: true });
      };

      ws.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          if (onAlertReceived) onAlertReceived(payload);
        } catch {
          // ignore non-json messages
        }
      };

      ws.onerror = () => {
        if (!isClosedManually && onStatusChange) onStatusChange({ connected: false });
      };

      ws.onclose = () => {
        if (!isClosedManually) {
          if (onStatusChange) onStatusChange({ connected: false });
          reconnectTimer = setTimeout(connect, 5000);
        }
      };
    } catch {
      if (!isClosedManually && onStatusChange) onStatusChange({ connected: false });
    }
  };

  connect();

  return {
    close: () => {
      isClosedManually = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.close();
          } catch {
            /* ignore close */
          }
        } else if (ws.readyState === WebSocket.CONNECTING) {
          // In React StrictMode dev, avoid browser error by delaying close until opened
          ws.onopen = () => {
            try {
              ws.close();
            } catch {
              /* ignore close */
            }
          };
        }
      }
    },
    send: (data) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(data));
      }
    },
  };
};

// Normalize single or multi-target bounding boxes from a snapshot/alert payload
export const normalizeSnapshotBoxes = (snap) => {
  if (!snap) return [];
  const defaultConf = snap.confidence ?? '96.8%';
  const fmtConf = (c) => (String(c).includes('%') ? String(c) : `${c}%`);

  if (Array.isArray(snap.boxes) && snap.boxes.length > 0) {
    const valid = snap.boxes
      .map((entry) => {
        if (Array.isArray(entry) && entry.length === 4) {
          return { box: entry, confidence: fmtConf(defaultConf) };
        }
        if (entry && Array.isArray(entry.box) && entry.box.length === 4) {
          return {
            box: entry.box,
            confidence: fmtConf(entry.confidence ?? defaultConf),
            ...(entry.activity ? { activity: entry.activity } : {}),
            ...(entry.activity_confidence !== undefined ? { activity_confidence: entry.activity_confidence } : {}),
            ...(entry.is_alert_activity !== undefined ? { is_alert_activity: entry.is_alert_activity } : {}),
          };
        }
        return null;
      })
      .filter(Boolean);
    if (valid.length > 0) return valid;
  }

  const single = Array.isArray(snap.box) && snap.box.length === 4 ? snap.box : [30, 20, 35, 60];
  return [{ box: single, confidence: fmtConf(defaultConf) }];
};
