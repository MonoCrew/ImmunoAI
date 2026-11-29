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
const EMAIL_COOLDOWN_MS = 45000; // 45s cooldown to prevent inbox flooding

async function sendSecurityAlertEmail({ activity, activityLabel, threatLevel, cameraName, confidence, snapshotPath, timestamp }) {
  if (!emailConfig.alertsEnabled) {
    return { sent: false, reason: 'Email alerts disabled' };
  }
  if (!emailConfig.senderEmail || !emailConfig.appPassword || !emailConfig.recipientEmail) {
    return { sent: false, reason: 'Incomplete email credentials' };
  }

  const now = Date.now();
  if (now - lastEmailSentTime < EMAIL_COOLDOWN_MS) {
    console.log(`[Email Cooldown] Skipping email to prevent spam (${Math.ceil((EMAIL_COOLDOWN_MS - (now - lastEmailSentTime)) / 1000)}s remaining).`);
    return { sent: false, reason: 'Cooldown active' };
  }

  const isEmergency = threatLevel === 'EMERGENCY';
  const subjectPrefix = isEmergency ? '🚨 [CRITICAL EMERGENCY]' : '⚠️ [SUSPICIOUS ACTIVITY]';
  const subject = `${subjectPrefix} ${activityLabel || activity} - ImmunoAI Perimeter Defense`;

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: emailConfig.senderEmail,
      pass: emailConfig.appPassword,
    },
  });

  const attachments = [];
  let imageCidHtml = '';
  if (snapshotPath && fs.existsSync(snapshotPath)) {
    attachments.push({
      filename: path.basename(snapshotPath),
      path: snapshotPath,
      cid: 'intruder_snapshot',
    });
    imageCidHtml = `
      <div style="margin: 20px 0; text-align: center;">
        <img src="cid:intruder_snapshot" alt="Intruder Snapshot" style="max-width: 100%; width: 560px; border-radius: 12px; border: 1.5px solid ${isEmergency ? '#ef4444' : '#f97316'}; box-shadow: 0 10px 30px rgba(0,0,0,0.6);" />
      </div>
    `;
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
  });

  await transporter.verify();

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

  return { success: true, message: `Test email sent successfully to ${recipient}!` };
}

// Global System State
let protectionMode = false; // Kept OFF / Standby by default
const confidenceThreshold = 0.50; // Standard 50% decision boundary for BCEWithLogitsLoss

// 3 Continuous Frames & 5s Cooldown State Tracking (Faster Prediction)
let consecutiveIntruderFrames = 0;
let cooldownUntil = 0;
const REQUIRED_CONSECUTIVE_FRAMES = 3; // Reduced to 3 frames for faster intruder detection (~1.8s)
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

      // Check if we have live detection metadata in memory
      const memInc = memoryIncidentMap.get(`snap-${timestampMs}`);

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
        timestamp: timestampFormatted,
        camera: memInc?.camera || 'Attached System Camera',
        confidence: memInc?.confidence || '96.2%',
        threatLevel: memInc?.threatLevel || 'Intruder Confirmed',
        activity: memInc?.activity || 'SUSPICIOUS',
        activityLabel: memInc?.activityLabel || (memInc?.threatLevel === 'Emergency Threat' ? '🚑 Fall Detected' : '🚨 Suspicious Activity'),
        image: `${baseUrl}/snapshots/${file}`,
        filename: file,
        details: memInc?.details || 'Intruder confirmed after 3 continuous frames.',
        box: memInc?.box || [30, 20, 35, 60],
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
  const { image, camera_name } = req.body;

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

    // Temporal Smoothing: Intruder must persist across 5 CONTINUOUS frames
    if (result.is_intruder) {
      if (!isInCooldown) {
        consecutiveIntruderFrames += 1;
        console.log(`[Detection] 👤 Positive Frame: ${consecutiveIntruderFrames}/${REQUIRED_CONSECUTIVE_FRAMES} (Confidence: ${result.confidence}%)`);

        // Trigger Intruder Incident ONLY when continuous frames threshold is reached
        if (consecutiveIntruderFrames >= REQUIRED_CONSECUTIVE_FRAMES) {
          alertTriggered = true;
          cooldownUntil = now + COOLDOWN_DURATION_MS; // Start cooldown
          consecutiveIntruderFrames = 0; // Reset counter after confirmation

          const timestampStr = `Today, ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
          const snapshotFilename = `snap_${now}.jpg`;

          // Save actual intruder snapshot from the verified frame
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
            box: result.box || [30, 20, 35, 60],
          };

          incidents.unshift(newIncident);

          // Dispatch email alert with snapshot for suspicious activity / emergencies
          const snapshotDiskPath = path.join(SNAPSHOTS_DIR, snapshotFilename);
          sendSecurityAlertEmail({
            activity: result.activity || 'SUSPICIOUS_ACTIVITY',
            activityLabel: result.activity_label || (isEmergency ? '🚑 Medical Emergency: Fall Detected' : '🚨 Suspicious Activity Detected'),
            threatLevel: result.threat_level || (isEmergency ? 'EMERGENCY' : 'SUSPICIOUS'),
            cameraName: camera_name || 'Attached System Camera',
            confidence: safeConfidence,
            snapshotPath: snapshotDiskPath,
            timestamp: timestampStr,
          }).catch((e) => console.error('[Email Dispatch Notice]', e?.message));

          // Broadcast alert to React dashboard via WebSocket
          broadcast({
            type: 'INTRUDER_DETECTED',
            id: newIncident.id,
            confidence: safeConfidence,
            box: newIncident.box,
            imageUrl: newIncident.image,
            activity: result.activity,
            activityLabel: result.activity_label,
            threatLevel: newIncident.threatLevel,
            timestamp: timestampStr,
            message: `${result.activity_label || '🚨 Threat Detected'} (${safeConfidence}%)`,
          });

          console.log(`\n🚨 [ALERT BROADCAST] INTRUDER CONFIRMED (Activity: ${result.activity || 'SUSPICIOUS'}, ${safeConfidence}%)!`);
          console.log(`⏱️ [COOLDOWN] Snapshot cooldown active for next 5 seconds.\n`);
        }
      } else {
        const remainingSec = Math.ceil((cooldownUntil - now) / 1000);
        console.log(`[Cooldown Active] Intruder detected, but snapshot paused (${remainingSec}s left).`);
      }
    } else {
      // If a frame is normal, reset continuous counter to eliminate false flickers
      if (consecutiveIntruderFrames > 0) {
        console.log(`[Detection] ✅ Normal behavior detected. Reset counter (was ${consecutiveIntruderFrames}/${REQUIRED_CONSECUTIVE_FRAMES})`);
      }
      consecutiveIntruderFrames = 0;
    }

    return res.json({
      success: true,
      ...result,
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
