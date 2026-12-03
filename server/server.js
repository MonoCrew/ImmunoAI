/**
 * ImmunoAI — Node.js Backend Server & WebSocket Alert Hub
 *
 * Responsibilities:
 * 1. Serves REST API for React Frontend (Protection mode toggle, health check, snapshots).
 * 2. Receives video frame base64 strings from the UI (`/api/detect`).
 * 3. Forwards frames to the Python AI service (http://127.0.0.1:5000/predict).
 * 4. Broadcasts real-time intruder alerts to all connected React clients via WebSockets.
 * 5. Statically serves captured intruder snapshots (/snapshots).
 */

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const { WebSocketServer, WebSocket } = require('ws');

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 8000;
const PYTHON_AI_URL = process.env.PYTHON_AI_URL || 'http://127.0.0.1:5001';

// Ensure snapshots directory exists
const SNAPSHOTS_DIR = path.join(__dirname, 'snapshots');
if (!fs.existsSync(SNAPSHOTS_DIR)) {
  fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });
}

// Global System State
let protectionMode = false; // Kept OFF / Standby by default
const confidenceThreshold = 0.45; // Balanced threshold for 93.2% precision / 84.6% recall model

// Temporal Smoothing, Grace Window & 5s Cooldown State Tracking
let consecutiveIntruderFrames = 0;
let consecutiveMisses = 0;
let smoothedProb = 0;
let lastKnownBox = null;
let lastKnownBoxes = [];
let cooldownUntil = 0;
const REQUIRED_CONSECUTIVE_FRAMES = 3; // 3 frames for confirmed alert (~1.5s)
const GRACE_MISS_LIMIT = 2; // Allow up to 2 borderline missed frames without dropping tracking
const COOLDOWN_DURATION_MS = 5000; // 5 seconds cooldown (matches 5-second auto-acknowledge window)

// Real incidents gallery (starts 100% empty; filled ONLY by live camera captures)
const incidents = [];

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Serve saved intruder snapshots statically
app.use('/snapshots', express.static(SNAPSHOTS_DIR));

// -------------------------------------------------------------------
// WEBSOCKET SERVER (Instant alert broadcast to React UI)
// -------------------------------------------------------------------
const wss = new WebSocketServer({ server, path: '/ws/alerts' });

function broadcast(data) {
  const payload = JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

wss.on('connection', (ws) => {
  console.log(`[WebSocket] React UI connected! Active clients: ${wss.clients.size}`);

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      if (data.type === 'PING') {
        ws.send(JSON.stringify({ type: 'PONG' }));
      }
    } catch {
      // Ignore non-JSON messages
    }
  });

  ws.on('close', () => {
    console.log(`[WebSocket] Client disconnected. Active clients: ${wss.clients.size}`);
  });
});

// -------------------------------------------------------------------
// REST API ROUTES
// -------------------------------------------------------------------

// Health check endpoint
app.get('/api/health', async (req, res) => {
  let aiServiceOnline = false;
  try {
    const response = await fetch(`${PYTHON_AI_URL}/health`, { signal: AbortSignal.timeout(1500) });
    if (response.ok) {
      aiServiceOnline = true;
    }
  } catch {
    aiServiceOnline = false;
  }

  res.json({
    status: 'healthy',
    backend: 'Node.js Express Hub',
    model: 'ImmunoAICNN (PyTorch)',
    ai_service_online: aiServiceOnline,
    ai_service_url: PYTHON_AI_URL,
    protection_mode: protectionMode,
  });
});

// System Status endpoint
app.get('/api/status', (req, res) => {
  res.json({
    protection_mode: protectionMode,
    confidence_threshold: confidenceThreshold,
    active_camera: 'cam1',
    fps: 30,
    model: 'ImmunoAICNN (PyTorch)',
  });
});

// Protection Mode Toggle endpoint
app.post('/api/protection-mode', (req, res) => {
  const { enabled } = req.body;
  protectionMode = Boolean(enabled);
  if (!protectionMode) {
    consecutiveIntruderFrames = 0;
    consecutiveMisses = 0;
    smoothedProb = 0;
    lastKnownBox = null;
    lastKnownBoxes = [];
  }
  const statusText = protectionMode ? 'ARMED' : 'STANDBY';
  console.log(`[System] Protection Mode toggled: ${statusText}`);

  broadcast({
    type: 'PROTECTION_MODE_CHANGED',
    enabled: protectionMode,
    status: statusText,
    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  });

  res.json({
    success: true,
    protection_mode: protectionMode,
    message: `Security System is now ${statusText}`,
  });
});

// Smart timestamp formatter for snapshot files
function formatSnapshotTimestamp(timeMs) {
  const d = new Date(timeMs);
  const now = new Date();
  const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) {
    return `Today, ${timeStr}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) {
    return `Yesterday, ${timeStr}`;
  }
  const dateStr = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${dateStr}, ${timeStr}`;
}

// Normalize single/multi bounding boxes from disk or predictor into a consistent array
function normalizeBoxesList(boxes, fallbackBox, fallbackConfidence) {
  if (Array.isArray(boxes) && boxes.length > 0) {
    const valid = boxes
      .map((entry) => {
        if (Array.isArray(entry) && entry.length === 4) {
          return { box: entry, confidence: fallbackConfidence };
        }
        if (entry && Array.isArray(entry.box) && entry.box.length === 4) {
          return {
            box: entry.box,
            confidence: entry.confidence ?? fallbackConfidence,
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
  const single = Array.isArray(fallbackBox) && fallbackBox.length === 4 ? fallbackBox : [30, 20, 35, 60];
  return [{ box: single, confidence: fallbackConfidence }];
}

// Helper to automatically read and parse all snapshots directly from SNAPSHOTS_DIR
function getSnapshotsFromDisk() {
  try {
    if (!fs.existsSync(SNAPSHOTS_DIR)) {
      return [];
    }
    const files = fs.readdirSync(SNAPSHOTS_DIR);
    const jsonFiles = files.filter((f) => f.endsWith('.json'));
    // Match all supported image formats, excluding hidden files and temporary live stream frames
    const imgFiles = files.filter(
      (f) =>
        !f.startsWith('.') &&
        !f.toLowerCase().startsWith('latest_') &&
        /\.(jpg|jpeg|png|webp)$/i.test(f)
    );
    const imgFileSet = new Set(imgFiles);

    const items = [];
    const handledBaseNames = new Set();

    // 1. Process all .json metadata files
    for (const jFile of jsonFiles) {
      try {
        const fullPath = path.join(SNAPSHOTS_DIR, jFile);
        const content = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
        const baseName = jFile.replace(/\.json$/, '');
        
        // Register all variant keys to prevent duplicate entries from orphan image pass
        handledBaseNames.add(baseName);
        handledBaseNames.add(baseName.replace(/_/g, '-'));
        handledBaseNames.add(baseName.replace(/-/g, '_'));
        if (content.id) {
          handledBaseNames.add(String(content.id));
          handledBaseNames.add(String(content.id).replace(/_/g, '-'));
          handledBaseNames.add(String(content.id).replace(/-/g, '_'));
        }

        // Find matching image file on disk
        let matchedImg = null;
        for (const ext of ['.jpg', '.jpeg', '.png', '.webp']) {
          if (imgFileSet.has(baseName + ext)) { matchedImg = baseName + ext; break; }
          if (imgFileSet.has(baseName.replace(/-/g, '_') + ext)) { matchedImg = baseName.replace(/-/g, '_') + ext; break; }
          if (imgFileSet.has(baseName.replace(/_/g, '-') + ext)) { matchedImg = baseName.replace(/_/g, '-') + ext; break; }
        }
        if (!matchedImg && content.image) {
          const imgBase = path.basename(content.image);
          if (imgFileSet.has(imgBase)) matchedImg = imgBase;
        }
        const finalImg = matchedImg || `${baseName}.jpg`;

        const stat = fs.statSync(fullPath);
        let timeMs = stat.mtimeMs;
        const tsMatch = baseName.match(/(\d{10,13})/);
        if (tsMatch) {
          timeMs = parseInt(tsMatch[1], 10);
        }

        const relUrl = `/snapshots/${finalImg}`;
        const confStr = content.confidence ? (String(content.confidence).includes('%') ? content.confidence : `${content.confidence}%`) : '96.8%';
        const primaryBox = content.box || [30, 20, 35, 60];
        items.push({
          id: content.id || baseName,
          timestamp: content.timestamp || formatSnapshotTimestamp(timeMs),
          camera: content.camera || 'Attached System Camera',
          cameraName: content.camera || 'Attached System Camera',
          location: content.location || 'Perimeter Feed',
          confidence: confStr,
          activity: content.activity || 'INTRUSION',
          threatLevel: content.threatLevel || 'High Alert',
          image: relUrl,
          imageUrl: relUrl,
          details: content.details || 'Unauthorized Person Detected',
          box: primaryBox,
          boxes: normalizeBoxesList(content.boxes, primaryBox, confStr),
          createdAt: timeMs,
        });
      } catch (err) {
        // ignore malformed json
      }
    }

    // 2. Process all standalone / orphan images without a matching .json file
    for (const imgFile of imgFiles) {
      const baseName = imgFile.replace(/\.(jpg|jpeg|png|webp)$/i, '');
      if (
        !handledBaseNames.has(baseName) &&
        !handledBaseNames.has(baseName.replace(/_/g, '-')) &&
        !handledBaseNames.has(baseName.replace(/-/g, '_'))
      ) {
        handledBaseNames.add(baseName);
        try {
          const fullPath = path.join(SNAPSHOTS_DIR, imgFile);
          const stat = fs.statSync(fullPath);
          let timeMs = stat.mtimeMs;
          const tsMatch = baseName.match(/(\d{10,13})/);
          if (tsMatch) {
            timeMs = parseInt(tsMatch[1], 10);
          }

          const relUrl = `/snapshots/${imgFile}`;
          items.push({
            id: baseName,
            timestamp: formatSnapshotTimestamp(timeMs),
            camera: 'Attached System Camera',
            cameraName: 'Attached System Camera',
            location: 'Perimeter Feed',
            confidence: '95.0%',
            activity: 'INTRUSION',
            threatLevel: 'High Alert',
            image: relUrl,
            imageUrl: relUrl,
            details: 'Captured snapshot on disk',
            box: [30, 20, 35, 60],
            boxes: [{ box: [30, 20, 35, 60], confidence: '95.0%' }],
            createdAt: timeMs,
          });
        } catch {
          // ignore
        }
      }
    }

    // Sort newest first
    items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return items;
  } catch (err) {
    console.error('[Snapshots Read Error]', err);
    return [];
  }
}

// Get captured intruder snapshots (Automatically fetched from SNAPSHOTS_DIR)
app.get('/api/intruders/snapshots', (req, res) => {
  const diskSnapshots = getSnapshotsFromDisk();
  res.json(diskSnapshots);
});

// AI Engine metadata endpoint (Custom ImmunoAICNN)
app.get('/api/model/engine', async (req, res) => {
  try {
    const response = await fetch(`${PYTHON_AI_URL}/engine`, { signal: AbortSignal.timeout(2000) });
    if (response.ok) {
      const data = await response.json();
      return res.json(data);
    }
  } catch (err) {
    // fallback
  }
  res.json({ active_engine: 'custom', yolo_available: false, model: 'ImmunoAICNN (PyTorch)' });
});

app.post('/api/model/engine', async (req, res) => {
  const { engine } = req.body;
  try {
    const response = await fetch(`${PYTHON_AI_URL}/engine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine }),
      signal: AbortSignal.timeout(2000),
    });
    if (response.ok) {
      const data = await response.json();
      broadcast({
        type: 'ENGINE_CHANGED',
        active_engine: data.active_engine,
        model: data.model,
      });
      console.log(`[AI Engine] Active engine set to: ${data.active_engine.toUpperCase()} (${data.model})`);
      return res.json(data);
    }
  } catch (err) {
    console.error('[AI Engine Switch Error]', err.message);
    return res.status(500).json({ error: 'Failed to switch engine on Python AI server' });
  }
  res.status(500).json({ error: 'Python AI server rejected engine switch' });
});

// Proxy remote stream snapshots/frames to bypass browser canvas CORS restrictions
app.get('/api/stream/proxy-snapshot', async (req, res) => {
  const targetUrl = req.query.url;
  if (!targetUrl) {
    return res.status(400).json({ error: 'Missing target stream url parameter' });
  }

  try {
    const fetchRes = await fetch(targetUrl, { signal: AbortSignal.timeout(3500) });
    if (!fetchRes.ok) {
      return res.status(fetchRes.status).send('Remote stream responded with error');
    }
    const contentType = fetchRes.headers.get('content-type') || 'image/jpeg';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Access-Control-Allow-Origin', '*');
    const arrayBuffer = await fetchRes.arrayBuffer();
    return res.send(Buffer.from(arrayBuffer));
  } catch (err) {
    return res.status(502).json({ error: 'Could not fetch snapshot from remote stream', details: err.message });
  }
});

// Detection endpoint: UI sends base64 frame string here
app.post('/api/detect', async (req, res) => {
  const { image, alerts_enabled = true } = req.body;
  const isAlertsActive = Boolean(alerts_enabled);

  if (!image) {
    return res.status(400).json({ error: 'No image base64 string provided' });
  }

  // If protection mode is OFF, do not run inference to save resources
  if (!protectionMode) {
    return res.json({
      status: 'standby',
      is_intruder: false,
      message: 'Protection Mode is in STANDBY',
    });
  }

  try {
    // Save latest camera frame to disk for instant inspection & verification
    try {
      const cleanBase64 = image.includes(',') ? image.split(',')[1] : image;
      fs.writeFileSync(path.join(SNAPSHOTS_DIR, 'latest_stream_frame.jpg'), Buffer.from(cleanBase64, 'base64'));
    } catch {
      // Ignore disk sync glitch
    }

    // Forward the image string to the Python AI service
    const pyResponse = await fetch(`${PYTHON_AI_URL}/predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image,
        threshold: confidenceThreshold,
      }),
      signal: AbortSignal.timeout(3500),
    });

    if (!pyResponse.ok) {
      throw new Error(`Python server returned status ${pyResponse.status}`);
    }

    const result = await pyResponse.json();

    const now = Date.now();
    const isInCooldown = now < cooldownUntil;
    let alertTriggered = false;
    let newIncident = null;

    // EMA probability smoothing across frames to absorb brief mid-stride / blur dips
    const rawProb = typeof result.prob === 'number' ? result.prob : (result.confidence || 0) / 100;
    smoothedProb = smoothedProb === 0 && !result.is_intruder ? rawProb : (0.65 * rawProb + 0.35 * smoothedProb);
    const hasDirectHit = Boolean(result.is_intruder);
    const effectiveIntruder = hasDirectHit || (smoothedProb >= confidenceThreshold && lastKnownBox !== null);
    const isAlertActivity = result.requires_alert !== false;

    // Temporal Smoothing: Person & Threat Activity tracking across continuous frames
    if (effectiveIntruder) {
      consecutiveMisses = 0;

      if (result.box) {
        lastKnownBox = result.box;
        lastKnownBoxes = normalizeBoxesList(result.boxes, result.box, result.confidence);
      } else if (lastKnownBox) {
        result.box = lastKnownBox;
        result.boxes = lastKnownBoxes;
      }

      if (!hasDirectHit) {
        result.is_intruder = true;
        result.prob = Number(Math.max(rawProb, smoothedProb).toFixed(4));
        result.confidence = Number((result.prob * 100).toFixed(1));
      }

      if (!isAlertActivity) {
        // Normal activity (Walking): keep tracking on live stream, do NOT alert or save snapshots
        consecutiveIntruderFrames = 0;
        console.log(
          `[Detection - Normal Activity] 🚶 ${result.activity || 'Walking'} Tracked (${result.activity_confidence || result.confidence}%) — Alerts & Snapshots Suppressed`
        );
      } else {
        consecutiveIntruderFrames += 1;

        if (isAlertsActive) {
          // Mode 2: Active Defense (Alerts & Snapshots ON for non-Walking threats)
          if (!isInCooldown) {
            const actLabel = result.activity || 'INTRUSION';
            console.log(
              `[Detection - Active] 🚨 ${actLabel} Frame: ${consecutiveIntruderFrames}/${REQUIRED_CONSECUTIVE_FRAMES} (Conf: ${result.confidence}%)`
            );

            // Trigger Incident ONLY when 3 frames are reached on a direct positive hit
            if (consecutiveIntruderFrames >= REQUIRED_CONSECUTIVE_FRAMES && hasDirectHit) {
              alertTriggered = true;
              cooldownUntil = now + COOLDOWN_DURATION_MS; // Start 5 seconds cooldown
              consecutiveIntruderFrames = 0; // Reset counter after confirmation

              const timestampStr = `Today, ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
              const snapshotFilename = `snap_${now}.jpg`;
              const imageUrl = `http://localhost:${PORT}/snapshots/${snapshotFilename}`;

              const primaryBox = result.box || [30, 20, 35, 60];
              const detectedBoxes = normalizeBoxesList(result.boxes, primaryBox, result.confidence);
              const targetSummary = detectedBoxes.length > 1 ? `${detectedBoxes.length} persons` : 'Subject';
              const detectedActivity = result.activity || 'INTRUSION';
              const threatLevel = detectedActivity === 'Fallen' ? 'Critical Alert' : 'High Alert';

              newIncident = {
                id: `snap-${now}`,
                timestamp: timestampStr,
                camera: 'Attached System Camera',
                confidence: `${result.confidence}%`,
                activity: detectedActivity,
                activityConfidence: result.activity_confidence ?? result.confidence,
                threatLevel,
                image: imageUrl,
                details: `${targetSummary} flagged for ${detectedActivity} after 3 continuous frames (${result.confidence}% confidence).`,
                box: primaryBox,
                boxes: detectedBoxes,
              };

              // Save actual intruder snapshot jpg & json metadata to disk
              try {
                const cleanBase64 = image.includes(',') ? image.split(',')[1] : image;
                fs.writeFileSync(path.join(SNAPSHOTS_DIR, snapshotFilename), Buffer.from(cleanBase64, 'base64'));
                fs.writeFileSync(path.join(SNAPSHOTS_DIR, `snap_${now}.json`), JSON.stringify(newIncident, null, 2));
              } catch (saveErr) {
                console.error('[Snapshot Save Error]', saveErr);
              }

              incidents.unshift(newIncident);

              // Broadcast alert to React dashboard via WebSocket
              broadcast({
                type: 'INTRUDER_DETECTED',
                id: newIncident.id,
                confidence: result.confidence,
                activity: newIncident.activity,
                activityConfidence: newIncident.activityConfidence,
                box: newIncident.box,
                boxes: newIncident.boxes,
                imageUrl: newIncident.image,
                threatLevel: newIncident.threatLevel,
                timestamp: timestampStr,
                message: `🚨 ${detectedActivity} Confirmed (${result.confidence}%)`,
              });

              console.log(`\n🚨 [ALERT BROADCAST] ${detectedActivity.toUpperCase()} CONFIRMED (3/3 continuous frames, ${result.confidence}%)!`);
              console.log(`⏱️ [COOLDOWN] Snapshot cooldown active for next 5 seconds.\n`);
            }
          } else {
            const remainingSec = Math.ceil((cooldownUntil - now) / 1000);
            console.log(`[Cooldown Active] ${result.activity || 'Threat'} detected, snapshot paused (${remainingSec}s left).`);
          }
        } else {
          // Mode 1: Monitoring Only (Silent Surveillance - Display bounding box, NO alerts, NO snapshots saved to disk)
          if (consecutiveIntruderFrames > REQUIRED_CONSECUTIVE_FRAMES) {
            consecutiveIntruderFrames = REQUIRED_CONSECUTIVE_FRAMES;
          }
          console.log(`[Detection - Monitor Only] 👁️ ${result.activity || 'Person'} Tracked: ${result.confidence}% (Alerts & Snapshots Suppressed)`);
        }
      }
    } else {
      consecutiveMisses += 1;
      // Grace window: tolerate up to 2 borderline normal frames before wiping active tracking
      if (consecutiveMisses > GRACE_MISS_LIMIT) {
        if (consecutiveIntruderFrames > 0) {
          console.log(`[Detection] ✅ Feed returned to normal. Reset count (was ${consecutiveIntruderFrames}/${REQUIRED_CONSECUTIVE_FRAMES})`);
        }
        consecutiveIntruderFrames = 0;
        lastKnownBox = null;
        lastKnownBoxes = [];
      }
    }

    return res.json({
      success: true,
      ...result,
      alerts_enabled: isAlertsActive,
      consecutive_frames: consecutiveIntruderFrames,
      required_frames: REQUIRED_CONSECUTIVE_FRAMES,
      alert_triggered: alertTriggered,
      in_cooldown: isInCooldown,
      cooldown_remaining_seconds: isInCooldown ? Math.ceil((cooldownUntil - now) / 1000) : 0,
      new_incident: newIncident,
    });
  } catch (err) {
    // Graceful fallback when Python DL mini server hasn't been started yet
    if (!global.lastAiWarnTime || Date.now() - global.lastAiWarnTime > 20000) {
      console.warn(`[Node.js Notice] Python AI server (port 5001) not responding. Run: cd server/ai_service/mini_server && python server.py`);
      global.lastAiWarnTime = Date.now();
    }
    return res.json({
      success: false,
      ai_service_online: false,
      is_intruder: false,
      message: 'Python Deep Learning server is offline on port 5001. Start it with: cd server/ai_service/mini_server && python server.py',
    });
  }
});

// Dedicated low-latency ping endpoint for accurate UI Wi-Fi telemetry
app.get('/api/ping', (req, res) => {
  res.json({ pong: true, time: Date.now() });
});

// Start Server
server.listen(PORT, () => {
  console.log('\n========================================================');
  console.log(` ImmunoAI Node.js Server Online on http://localhost:${PORT}`);
  console.log(` Forwarding AI Predictions to Python on: ${PYTHON_AI_URL}`);
  console.log(` WebSocket Alerts ready at: ws://localhost:${PORT}/ws/alerts`);
  console.log('========================================================\n');
});
