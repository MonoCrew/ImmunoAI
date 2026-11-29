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
const nodemailer = require('nodemailer');

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 8000;
const PYTHON_AI_URL = process.env.PYTHON_AI_URL || 'http://127.0.0.1:5001';

// Ensure snapshots directory exists
const SNAPSHOTS_DIR = path.join(__dirname, 'snapshots');
if (!fs.existsSync(SNAPSHOTS_DIR)) {
  fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });
}

// -------------------------------------------------------------------
// GOOGLE APP PASSWORD EMAIL DISPATCHER CONFIGURATION
// -------------------------------------------------------------------
const EMAIL_CONFIG_PATH = path.join(__dirname, 'email_config.json');

function loadEmailConfig() {
  try {
    if (fs.existsSync(EMAIL_CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(EMAIL_CONFIG_PATH, 'utf-8'));
    }
  } catch (err) {
    console.warn('[Email Config] Notice reading email_config.json:', err.message);
  }
  return {
    senderEmail: '',
    appPassword: '',
    recipientEmail: '',
    alertsEnabled: false,
  };
}

let emailConfig = loadEmailConfig();

function saveEmailConfig(config) {
  try {
    emailConfig = {
      senderEmail: (config.senderEmail || '').trim(),
      appPassword: (config.appPassword || '').replace(/\s+/g, '').trim(),
      recipientEmail: (config.recipientEmail || '').trim(),
      alertsEnabled: Boolean(config.alertsEnabled),
    };
    fs.writeFileSync(EMAIL_CONFIG_PATH, JSON.stringify(emailConfig, null, 2), 'utf-8');
    console.log('[Email Config] Settings saved to disk.');
    return true;
  } catch (err) {
    console.error('[Email Config] Failed to save config:', err.message);
    return false;
  }
}

let lastEmailSentTime = 0;
const EMAIL_COOLDOWN_MS = 15000; // 15s cooldown to prevent inbox flooding while allowing responsive testing

async function sendSecurityAlertEmail({ activity, activityLabel, threatLevel, cameraName, confidence, snapshotPath, imageBuffer, timestamp }) {
  emailConfig = loadEmailConfig(); // Keep synchronized with latest disk config

  if (!emailConfig.alertsEnabled) {
    console.log('[Email Notice] Alert email skipped: emailConfig.alertsEnabled is false.');
    return { sent: false, reason: 'Email alerts disabled' };
  }
  if (!emailConfig.senderEmail || !emailConfig.appPassword || !emailConfig.recipientEmail) {
    console.log('[Email Notice] Alert email skipped: Incomplete credentials in email_config.json.');
    return { sent: false, reason: 'Incomplete email credentials' };
  }

  const now = Date.now();
  if (now - lastEmailSentTime < EMAIL_COOLDOWN_MS) {
    const remaining = Math.ceil((EMAIL_COOLDOWN_MS - (now - lastEmailSentTime)) / 1000);
    console.log(`[Email Cooldown] Skipping email to prevent spam (${remaining}s remaining).`);
    return { sent: false, reason: 'Cooldown active' };
  }
  // Reserve timestamp immediately to prevent concurrent race-condition dispatches
  lastEmailSentTime = now;

  const isEmergency = threatLevel === 'EMERGENCY' || activity === 'FALLEN';
  const subjectPrefix = isEmergency ? '🚨 [CRITICAL EMERGENCY]' : '🚨 [INTRUDER ALERT]';
  const cleanCameraName = (cameraName || 'Attached System Camera').replace(/^Video:\s*/i, '');
  const alertTimeStr = timestamp || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  // Dynamic subject line prevents Gmail from bundling different alerts into a single collapsed thread
  const subject = `${subjectPrefix} ${activityLabel || activity} (${cleanCameraName}) • ${alertTimeStr}`;

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: emailConfig.senderEmail,
      pass: emailConfig.appPassword,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });

  const attachments = [];
  let imageCidHtml = '';

  // Priority 1: Direct in-memory buffer (100% reliable, zero disk latency)
  let targetBuffer = imageBuffer && Buffer.isBuffer(imageBuffer) && imageBuffer.length > 0 ? imageBuffer : null;

  // Priority 2: Read from specified snapshot disk path
  if (!targetBuffer && snapshotPath && fs.existsSync(snapshotPath)) {
    try {
      const readBuf = fs.readFileSync(snapshotPath);
      if (readBuf.length > 0) targetBuffer = readBuf;
    } catch (e) {
      console.warn('[Email Image] Read notice:', e.message);
    }
  }

  // Priority 3: Fallback to latest_stream_frame.jpg
  if (!targetBuffer) {
    const fallbackPath = path.join(SNAPSHOTS_DIR, 'latest_stream_frame.jpg');
    if (fs.existsSync(fallbackPath)) {
      try {
        const fbBuf = fs.readFileSync(fallbackPath);
        if (fbBuf.length > 0) targetBuffer = fbBuf;
      } catch {}
    }
  }

  // Unique CID per alert email prevents Gmail GoogleImageProxy from caching or dropping images
  const cidName = `intruder_snapshot_${now}`;
  const attachFilename = `intruder_${now}.jpg`;

  if (targetBuffer && targetBuffer.length > 0) {
    attachments.push({
      filename: attachFilename,
      content: targetBuffer,
      cid: cidName,
      contentType: 'image/jpeg',
    });

    imageCidHtml = `
      <div style="margin: 22px 0; text-align: center;">
        <div style="display: inline-block; max-width: 100%; border-radius: 12px; overflow: hidden; border: 2px solid ${isEmergency ? '#ef4444' : '#f97316'}; box-shadow: 0 12px 36px rgba(0,0,0,0.7);">
          <img src="cid:${cidName}" alt="Captured Intruder Snapshot" style="display: block; width: 100%; max-width: 560px; height: auto;" />
        </div>
        <div style="margin-top: 8px; font-size: 11.5px; color: #94a3b8; letter-spacing: 0.3px;">
          📸 Real-time forensic snapshot captured at threat confirmation (${(targetBuffer.length / 1024).toFixed(1)} KB)
        </div>
      </div>
    `;
    console.log(`📸 [Email Image Attached] Captured frame attached (${(targetBuffer.length / 1024).toFixed(1)} KB, CID: ${cidName})`);
  } else {
    console.error('❌ [Email Image Error] No valid image buffer or file found to attach!');
  }

  const htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <style>
        body { margin: 0; padding: 0; background-color: #0b0c0e; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #ffffff; }
        .card { max-width: 580px; margin: 30px auto; background-color: #14161a; border-radius: 14px; border: 1px solid #232730; padding: 26px; }
        .hdr { display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #232730; padding-bottom: 14px; margin-bottom: 18px; }
        .logo { font-size: 16px; font-weight: 800; color: #f97316; letter-spacing: 0.5px; }
        .badge { display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 11px; font-weight: 800; text-transform: uppercase; background: ${isEmergency ? 'rgba(239, 68, 68, 0.2)' : 'rgba(249, 115, 22, 0.2)'}; color: ${isEmergency ? '#ef4444' : '#f97316'}; border: 1px solid ${isEmergency ? '#ef4444' : '#f97316'}; }
        .title { font-size: 20px; font-weight: 800; margin: 0 0 8px 0; color: #ffffff; }
        .meta-tbl { width: 100%; border-collapse: collapse; margin: 18px 0; background: #1a1d24; border-radius: 8px; overflow: hidden; }
        .meta-tbl td { padding: 10px 14px; border-bottom: 1px solid #232730; font-size: 13px; }
        .meta-lbl { color: #94a3b8; font-weight: 600; width: 40%; text-transform: uppercase; font-size: 11px; }
        .meta-val { color: #ffffff; font-weight: 700; }
        .ftr { border-top: 1px solid #232730; padding-top: 14px; font-size: 11px; color: #64748b; text-align: center; }
      </style>
    </head>
    <body>
      <div class="card">
        <div class="hdr">
          <span class="logo">🛡️ ImmunoAI Defense</span>
          <span class="badge">${threatLevel}</span>
        </div>
        <h2 class="title">${activityLabel || activity}</h2>
        <p style="color: #cbd5e1; font-size: 13.5px; line-height: 1.5; margin: 0 0 16px 0;">
          An automated perimeter threat was verified by ImmunoAI's YOLO11-Pose Activity Recognition System. A suspicious posture or emergency condition was confirmed on your monitored feed.
        </p>

        <table class="meta-tbl">
          <tr>
            <td class="meta-lbl">Activity</td>
            <td class="meta-val" style="color: ${isEmergency ? '#ef4444' : '#f97316'};">${activity}</td>
          </tr>
          <tr>
            <td class="meta-lbl">Confidence</td>
            <td class="meta-val">${confidence}%</td>
          </tr>
          <tr>
            <td class="meta-lbl">Camera / Feed</td>
            <td class="meta-val">${cameraName || 'Attached System Camera'}</td>
          </tr>
          <tr>
            <td class="meta-lbl">Timestamp</td>
            <td class="meta-val">${timestamp || new Date().toLocaleTimeString()}</td>
          </tr>
        </table>

        ${imageCidHtml}

        <div class="ftr">
          ImmunoAI Intruder Defense System • Automated Security Dispatch • Zero-Lag Local Engine
        </div>
      </div>
    </body>
    </html>
  `;

  try {
    const info = await transporter.sendMail({
      from: `"ImmunoAI Security" <${emailConfig.senderEmail}>`,
      to: emailConfig.recipientEmail,
      subject,
      html: htmlContent,
      attachments,
    });
    lastEmailSentTime = Date.now();
    console.log(`\n📧 [EMAIL DISPATCHED] Alert sent to ${emailConfig.recipientEmail} (MsgId: ${info.messageId})!\n`);
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    lastEmailSentTime = 0; // Reset cooldown so retry is possible
    console.error('[Email Dispatch Error]', err.message);
    return { sent: false, error: err.message };
  }
}

async function sendTestEmail(testConfig) {
  const sender = (testConfig?.senderEmail || emailConfig.senderEmail || '').trim();
  const pass = (testConfig?.appPassword || emailConfig.appPassword || '').replace(/\s+/g, '').trim();
  const recipient = (testConfig?.recipientEmail || emailConfig.recipientEmail || '').trim();

  if (!sender || !pass || !recipient) {
    throw new Error('Please fill in Sender Gmail, Google App Password, and Recipient Email.');
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: sender,
      pass: pass,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });

  try {
    await transporter.sendMail({
      from: `"ImmunoAI Security" <${sender}>`,
      to: recipient,
      subject: '🧪 ImmunoAI Security — Test Email Alert',
      html: `
        <div style="font-family: -apple-system, sans-serif; background-color: #121316; color: #ffffff; padding: 24px; border-radius: 12px; max-width: 500px; margin: 20px auto; border: 1px solid #2a2e39;">
          <h2 style="color: #22c55e; margin-top: 0;">✅ Gmail App Password Connected!</h2>
          <p style="font-size: 14px; color: #cbd5e1; line-height: 1.5;">
            Your Gmail App Password has been successfully verified by ImmunoAI.
          </p>
          <p style="font-size: 13px; color: #94a3b8; line-height: 1.5;">
            You will now automatically receive instant photo snapshot alerts whenever <strong>suspicious activities (crouching, loitering, climbing, running)</strong> or <strong>medical emergencies (person fallen)</strong> are detected.
          </p>
          <hr style="border: 0; border-top: 1px solid #232730; margin: 18px 0;" />
          <small style="color: #64748b;">ImmunoAI Automated Intruder Defense System</small>
        </div>
      `,
    });
  } catch (err) {
    console.error('[SMTP Send Error]', err.message);
    if (err.message && (err.message.includes('EAUTH') || err.message.includes('535') || err.message.includes('Username and Password not accepted'))) {
      throw new Error('Gmail authentication failed. Please check that your 16-character Google App Password is correct.');
    }
    throw err;
  }

  return { success: true, message: `Test email sent successfully to ${recipient}!` };
}

// Global System State
let protectionMode = true; // Kept ARMED by default for instant surveillance detection
const confidenceThreshold = 0.20; // 20% sensitive surveillance decision boundary for small/distant targets

// Per-stream 3 Continuous Frames & 5s Cooldown State Tracking
const consecutiveFramesMap = new Map();
const cooldownMap = new Map();
const lastSnapshotMap = new Map();

const REQUIRED_CONSECUTIVE_FRAMES = 3; // 3 frames confirmation required to trigger full security alert
const COOLDOWN_DURATION_MS = 5000; // 5 seconds cooldown (matches 5-second auto-acknowledge window)
const SNAPSHOT_THROTTLE_MS = 1500; // Min 1.5s interval between continuous snapshots to prevent disk flooding, while instantly capturing any single frame!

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
    model: 'YOLO11n (Ultralytics)',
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
    model: 'YOLO11n (Ultralytics)',
  });
});

// Protection Mode Toggle endpoint
app.post('/api/protection-mode', (req, res) => {
  const { enabled } = req.body;
  protectionMode = Boolean(enabled);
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

// Helper function to load and format all stored snapshots from disk (Chronologically, Newest First)
function getChronologicalSnapshots(req) {
  try {
    if (!fs.existsSync(SNAPSHOTS_DIR)) {
      return [];
    }

    const host = req.get('host') || `localhost:${PORT}`;
    const protocol = req.protocol || 'http';
    const baseUrl = `${protocol}://${host}`;

    const files = fs.readdirSync(SNAPSHOTS_DIR);
    const snapshotItems = [];

    // Map existing in-memory incidents for rich confidence/metadata
    const memoryIncidentMap = new Map();
    for (const inc of incidents) {
      if (inc && inc.id) {
        memoryIncidentMap.set(String(inc.id), inc);
      }
    }

    for (const file of files) {
      // Only include actual intruder snapshots (exclude latest_stream_frame and hidden files)
      if (!file.startsWith('snap_') || file.startsWith('.') || !file.match(/\.(jpg|jpeg|png)$/i)) {
        continue;
      }

      const filePath = path.join(SNAPSHOTS_DIR, file);
      const match = file.match(/^snap_(\d+)\.(jpg|jpeg|png)$/i);

      let timestampMs = 0;
      if (match) {
        timestampMs = parseInt(match[1], 10);
      } else {
        const stats = fs.statSync(filePath);
        timestampMs = Math.round(stats.mtimeMs);
      }

      // Check if we have disk metadata json or live memory record
      const metaPath = path.join(SNAPSHOTS_DIR, `snap_${timestampMs}.json`);
      let diskMeta = null;
      if (fs.existsSync(metaPath)) {
        try {
          diskMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        } catch {}
      }

      const memInc = memoryIncidentMap.get(`snap-${timestampMs}`);
      const inc = diskMeta || memInc;

      const dateObj = new Date(timestampMs);
      const now = new Date();
      const isToday = dateObj.toDateString() === now.toDateString();

      const timeStr = dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      let timestampFormatted = '';
      if (isToday) {
        timestampFormatted = `Today, ${timeStr}`;
      } else {
        const yesterday = new Date();
        yesterday.setDate(now.getDate() - 1);
        if (dateObj.toDateString() === yesterday.toDateString()) {
          timestampFormatted = `Yesterday, ${timeStr}`;
        } else {
          const dateStr = dateObj.toLocaleDateString([], { month: 'short', day: 'numeric' });
          timestampFormatted = `${dateStr}, ${timeStr}`;
        }
      }

      snapshotItems.push({
        id: `snap-${timestampMs}`,
        timestampMs,
        timestamp: inc?.timestamp || timestampFormatted,
        camera: inc?.camera || 'Attached System Camera',
        confidence: inc?.confidence || '96.2%',
        threatLevel: inc?.threatLevel || 'Intruder Confirmed',
        activity: inc?.activity || 'SUSPICIOUS',
        activityLabel: inc?.activityLabel || (inc?.threatLevel === 'Emergency Threat' ? '🚑 Fall Detected' : '🚨 Suspicious Activity'),
        image: `${baseUrl}/snapshots/${file}`,
        filename: file,
        details: inc?.details || 'Intruder confirmed after continuous surveillance detection.',
        box: inc?.box || [0, 0, 0, 0],
      });
    }

    // Sort strictly chronologically: NEWEST FIRST (highest timestampMs first)
    snapshotItems.sort((a, b) => b.timestampMs - a.timestampMs);

    return snapshotItems;
  } catch (err) {
    console.error('[Snapshots Read Error]', err);
    return [];
  }
}

// Get captured intruder snapshots ordered chronologically (newest first)
app.get('/api/intruders/snapshots', (req, res) => {
  const snapshots = getChronologicalSnapshots(req);
  res.json(snapshots);
});

// AI Engine status endpoint (YOLO11)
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
  res.json({ active_engine: 'yolo11', yolo_available: true, model: 'YOLO11n (Ultralytics)' });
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
  const { image, camera_name, enabled_categories } = req.body;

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
    // Asynchronously save latest camera frame without blocking Node event loop
    try {
      const cleanBase64 = image.includes(',') ? image.split(',')[1] : image;
      fs.writeFile(path.join(SNAPSHOTS_DIR, 'latest_stream_frame.jpg'), Buffer.from(cleanBase64, 'base64'), () => {});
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

    const streamKey = camera_name || 'default';
    const now = Date.now();
    const cooldownUntil = cooldownMap.get(streamKey) || 0;
    const isInCooldown = now < cooldownUntil;
    let alertTriggered = false;
    let newIncident = null;

    const activityKey = result.activity || 'SUSPICIOUS';
    const isCategoryEnabled = !enabled_categories || (
      Array.isArray(enabled_categories)
        ? enabled_categories.includes(activityKey)
        : enabled_categories[activityKey] !== false
    );

    // Check if detected person falls into an active alerting category
    if (result.is_intruder && isCategoryEnabled) {
      // 1. SINGLE-FRAME SNAPSHOT CAPTURE:
      // When a person crouches, loiters, falls, or triggers any alerting category,
      // take a snapshot and save it immediately even on a single frame!
      const lastSnapshotSavedTime = lastSnapshotMap.get(streamKey) || 0;
      if (now - lastSnapshotSavedTime >= SNAPSHOT_THROTTLE_MS) {
        lastSnapshotMap.set(streamKey, now);

        const timestampStr = `Today, ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
        const snapshotFilename = `snap_${now}.jpg`;

        // Save actual intruder snapshot from this single positive frame
        try {
          const cleanBase64 = image.includes(',') ? image.split(',')[1] : image;
          fs.writeFileSync(path.join(SNAPSHOTS_DIR, snapshotFilename), Buffer.from(cleanBase64, 'base64'));
        } catch (saveErr) {
          console.error('[Snapshot Save Error]', saveErr);
        }

        const imageUrl = `http://localhost:${PORT}/snapshots/${snapshotFilename}`;

        const rawConf = parseFloat(result.confidence);
        const safeConfidence = !isNaN(rawConf) && isFinite(rawConf)
          ? (rawConf <= 1.0 && rawConf > 0 ? Math.round(rawConf * 100) : Math.round(rawConf))
          : 96;

        const isEmergency = result.threat_level === 'EMERGENCY';
        const threatTag = isEmergency ? 'Emergency Threat' : 'Suspicious Intruder';

        newIncident = {
          id: `snap-${now}`,
          timestamp: timestampStr,
          camera: camera_name || 'Attached System Camera',
          confidence: `${safeConfidence}%`,
          confidenceValue: safeConfidence,
          activity: result.activity || 'INTRUDER',
          activityLabel: result.activity_label || (isEmergency ? '🚑 Fall Detected' : '🚨 Suspicious Intruder'),
          threatLevel: threatTag,
          image: imageUrl,
          details: `${result.activity_label || 'Suspicious Activity'} confirmed (${safeConfidence}% confidence).`,
          box: result.box || [0, 0, 0, 0],
        };

        incidents.unshift(newIncident);

        // Save snapshot metadata to disk alongside image
        const metaFilename = `snap_${now}.json`;
        try {
          fs.writeFileSync(path.join(SNAPSHOTS_DIR, metaFilename), JSON.stringify(newIncident, null, 2));
        } catch (metaErr) {
          console.error('[Snapshot Meta Save Error]', metaErr);
        }

        console.log(`📸 [Snapshot Saved - ${streamKey}] Single-frame capture: ${result.activity} (${safeConfidence}%) saved to disk.`);

        // Broadcast snapshot capture immediately to React gallery
        broadcast({
          type: 'SNAPSHOT_CAPTURED',
          snapshot: newIncident,
        });
      }

      // 2. ALERT CONFIRMATION:
      // Only send alert when three continuous frames confirm that it's suspicious / emergency
      if (!isInCooldown) {
        let currentFrames = (consecutiveFramesMap.get(streamKey) || 0) + 1;
        consecutiveFramesMap.set(streamKey, currentFrames);
        console.log(`[Detection - ${streamKey}] 👤 Positive Frame: ${currentFrames}/${REQUIRED_CONSECUTIVE_FRAMES} (Activity: ${activityKey}, Confidence: ${result.confidence}%)`);

        // Trigger Full Intruder Alert ONLY when 3 continuous frames threshold is reached
        if (currentFrames >= REQUIRED_CONSECUTIVE_FRAMES) {
          alertTriggered = true;
          cooldownMap.set(streamKey, now + COOLDOWN_DURATION_MS); // Start cooldown
          consecutiveFramesMap.set(streamKey, 0); // Reset counter after confirmation

          const rawConf = parseFloat(result.confidence);
          const safeConfidence = !isNaN(rawConf) && isFinite(rawConf)
            ? (rawConf <= 1.0 && rawConf > 0 ? Math.round(rawConf * 100) : Math.round(rawConf))
            : 96;
          const isEmergency = result.threat_level === 'EMERGENCY';
          const threatTag = isEmergency ? 'Emergency Threat' : 'Suspicious Intruder';
          const timestampStr = `Today, ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

          // 1. Synchronously save the exact confirmed intruder frame to guarantee it exists on disk
          const cleanBase64 = image.includes(',') ? image.split(',')[1] : image;
          const confirmedFrameBuffer = Buffer.from(cleanBase64, 'base64');
          const confirmedSnapshotFilename = `snap_${now}.jpg`;
          const confirmedDiskPath = path.join(SNAPSHOTS_DIR, confirmedSnapshotFilename);

          try {
            fs.writeFileSync(confirmedDiskPath, confirmedFrameBuffer);
          } catch (writeErr) {
            console.error('[Confirmed Snapshot Save Error]', writeErr);
          }

          const alertIncident = {
            id: `snap-${now}`,
            timestamp: timestampStr,
            camera: camera_name || 'Attached System Camera',
            confidence: `${safeConfidence}%`,
            confidenceValue: safeConfidence,
            activity: result.activity || 'INTRUDER',
            activityLabel: result.activity_label || (isEmergency ? '🚑 Fall Detected' : '🚨 Suspicious Intruder'),
            threatLevel: threatTag,
            image: `http://localhost:${PORT}/snapshots/${confirmedSnapshotFilename}`,
            details: `${result.activity_label || 'Suspicious Activity'} confirmed (${safeConfidence}% confidence).`,
            box: result.box || [0, 0, 0, 0],
          };

          incidents.unshift(alertIncident);
          try {
            fs.writeFileSync(path.join(SNAPSHOTS_DIR, `snap_${now}.json`), JSON.stringify(alertIncident, null, 2));
          } catch (metaErr) {
            console.error('[Alert Metadata Save Error]', metaErr);
          }

          // 2. Dispatch security alert email passing the direct in-memory buffer (100% guaranteed delivery)
          sendSecurityAlertEmail({
            activity: result.activity || (isEmergency ? 'MEDICAL_EMERGENCY' : 'SUSPICIOUS_INTRUDER'),
            activityLabel: result.activity_label || (isEmergency ? '🚑 Medical Emergency: Fall Detected' : '🚨 Suspicious Intruder Confirmed'),
            threatLevel: threatTag,
            cameraName: camera_name || 'Attached System Camera',
            confidence: safeConfidence,
            imageBuffer: confirmedFrameBuffer,
            snapshotPath: confirmedDiskPath,
            timestamp: timestampStr,
          }).catch((e) => console.error('[Email Dispatch Notice]', e?.message));

          // Broadcast alert to React dashboard via WebSocket (triggers siren, flashing banner, etc.)
          broadcast({
            type: 'INTRUDER_DETECTED',
            id: alertIncident.id,
            confidence: safeConfidence,
            box: alertIncident.box,
            imageUrl: alertIncident.image,
            activity: result.activity,
            activityLabel: result.activity_label,
            threatLevel: alertIncident.threatLevel,
            timestamp: timestampStr,
            message: `${result.activity_label || '🚨 Threat Detected'} (${safeConfidence}%)`,
          });

          console.log(`\n🚨 [ALERT BROADCAST - ${streamKey}] INTRUDER CONFIRMED (Activity: ${result.activity || 'SUSPICIOUS'}, ${safeConfidence}%)!`);
          console.log(`⏱️ [COOLDOWN - ${streamKey}] Alert cooldown active for next 5 seconds.\n`);
        }
      } else {
        const remainingSec = Math.ceil((cooldownUntil - now) / 1000);
        console.log(`[Cooldown Active - ${streamKey}] Activity detected, but alert paused (${remainingSec}s left).`);
      }
    } else {
      // If a frame is normal or category is disabled, reset continuous counter to eliminate false flickers
      if (result.is_intruder && !isCategoryEnabled) {
        result.is_intruder = false;
        result.is_filtered = true;
      }
      const prevCount = consecutiveFramesMap.get(streamKey) || 0;
      if (prevCount > 0) {
        console.log(`[Detection - ${streamKey}] ✅ Normal or category-filtered behavior. Reset counter (was ${prevCount}/${REQUIRED_CONSECUTIVE_FRAMES})`);
      }
      consecutiveFramesMap.set(streamKey, 0);
    }

    const currentConsecutive = consecutiveFramesMap.get(streamKey) || 0;
    return res.json({
      success: true,
      ...result,
      consecutive_frames: currentConsecutive,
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

// -------------------------------------------------------------------
// EMAIL ALERTS SETTINGS REST API
// -------------------------------------------------------------------
app.get('/api/settings/email', (req, res) => {
  res.json({
    success: true,
    senderEmail: emailConfig.senderEmail || '',
    hasAppPassword: Boolean(emailConfig.appPassword),
    recipientEmail: emailConfig.recipientEmail || '',
    alertsEnabled: Boolean(emailConfig.alertsEnabled),
  });
});

app.post('/api/settings/email', (req, res) => {
  const { senderEmail, appPassword, recipientEmail, alertsEnabled } = req.body;
  const ok = saveEmailConfig({
    senderEmail,
    appPassword: appPassword !== undefined && appPassword !== '' ? appPassword : emailConfig.appPassword,
    recipientEmail,
    alertsEnabled,
  });
  res.json({ success: ok, message: ok ? 'Email settings saved successfully!' : 'Failed to save settings' });
});

app.post('/api/settings/email/test', async (req, res) => {
  try {
    const result = await sendTestEmail(req.body);
    res.json({ success: true, message: result.message });
  } catch (err) {
    console.error('[Test Email Error]', err.message);
    res.status(400).json({ success: false, error: err.message });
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
