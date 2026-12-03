import { useRef, useEffect } from 'react';
import {
  Terminal,
  Activity,
  Trash2,
  Cpu,
  ShieldCheck,
  ShieldAlert,
  Clock,
  Sparkles,
} from 'lucide-react';
import { useSecurity } from '../context/useSecurity';

export const ModelPredictionLogsCard = () => {
  const {
    protectionMode,
    dlTelemetry,
    clearDlLogs,
    activeEngine,
  } = useSecurity();

  const terminalEndRef = useRef(null);
  const logs = dlTelemetry.recentLogs || [];

  return (
    <div className="model-prediction-logs-card stream-manager-card-wide">
      {/* Header Bar */}
      <div className="model-logs-header">
        <div className="model-logs-title-group">
          <div className="model-logs-icon-badge">
            <Terminal size={18} className="text-orange" />
          </div>
          <div>
            <div className="model-logs-title-row">
              <h3 className="model-logs-title">Model Prediction Logs</h3>
              <span className={`model-logs-status-pill ${protectionMode ? 'live' : 'standby'}`}>
                <span className={`status-dot ${protectionMode ? 'pulsing-green' : 'gray'}`}></span>
                {protectionMode ? 'Live Inference' : 'Standby'}
              </span>
            </div>
            <p className="model-logs-subtitle">
              Real-time classification telemetry &bull; {dlTelemetry.model || 'ImmunoAICNN (PyTorch)'}
            </p>
          </div>
        </div>

        <div className="model-logs-actions">
          {logs.length > 0 && (
            <button
              type="button"
              className="model-logs-clear-btn"
              onClick={clearDlLogs}
              title="Clear terminal logs"
            >
              <Trash2 size={13} />
              <span>Clear</span>
            </button>
          )}
        </div>
      </div>

      {/* Telemetry Metrics Ribbon */}
      <div className="model-telemetry-ribbon">
        <div className="telemetry-metric-item">
          <span className="telemetry-metric-k">Confidence</span>
          <span className={`telemetry-metric-v ${protectionMode && dlTelemetry.is_intruder ? 'text-red' : ''}`}>
            {protectionMode ? `${dlTelemetry.confidence}%` : '0.0%'}
          </span>
        </div>
        <div className="telemetry-metric-divider"></div>

        <div className="telemetry-metric-item">
          <span className="telemetry-metric-k">Logit</span>
          <span className="telemetry-metric-v">
            {protectionMode ? (dlTelemetry.logit > 0 ? `+${dlTelemetry.logit}` : dlTelemetry.logit) : '0'}
          </span>
        </div>
        <div className="telemetry-metric-divider"></div>

        <div className="telemetry-metric-item">
          <span className="telemetry-metric-k">Frames</span>
          <span className={`telemetry-metric-v ${dlTelemetry.consecutive_frames > 0 ? 'text-orange' : ''}`}>
            {dlTelemetry.consecutive_frames}/{dlTelemetry.required_frames || 3}
          </span>
        </div>
        <div className="telemetry-metric-divider"></div>

        <div className="telemetry-metric-item">
          <span className="telemetry-metric-k">Latency</span>
          <span className="telemetry-metric-v text-muted">
            {dlTelemetry.inference_ms || 18}ms
          </span>
        </div>
      </div>

      {/* Terminal Prediction Log Stream */}
      <div className="model-logs-terminal-viewport">
        {logs.length === 0 ? (
          <div className="model-logs-empty-state">
            {protectionMode ? (
              <>
                <Activity size={22} className="text-orange spinning" />
                <p>Analyzing video frames...</p>
                <span>Inference events will stream in this console in real time.</span>
              </>
            ) : (
              <>
                <ShieldCheck size={22} className="text-muted" />
                <p>Protection Mode Standby</p>
                <span>Arm Protection Mode above to stream live CNN classifications.</span>
              </>
            )}
          </div>
        ) : (
          <div className="model-logs-terminal-feed">
            {logs.map((log) => (
              <div
                key={log.id}
                className={`terminal-log-line ${log.isAlert ? 'threat' : (log.isPerson || log.frames > 0 ? 'suspicious' : 'normal')}`}
              >
                <span className="log-time">{log.time}</span>
                <span className="log-tag">[{log.engine || 'CNN'}]</span>
                <span className="log-prob">P:{log.prob}%</span>
                <span className="log-logit">L:{log.logit > 0 ? `+${log.logit}` : log.logit}</span>
                <span className="log-count">
                  C:{log.frames}/{log.requiredFrames || 3}
                </span>
                <span className={`log-badge ${log.isAlert ? 'badge-threat' : (log.isPerson || log.frames > 0 ? 'badge-warn' : 'badge-norm')}`}>
                  {log.hasActivityModel && log.isPerson
                    ? log.isAlert
                      ? `🚨 ${String(log.activity || 'ALERT').toUpperCase()}`
                      : `🚶 ${String(log.activity || 'WALKING').toUpperCase()}`
                    : log.isAlert
                    ? '🚨 INTRUDER'
                    : log.frames > 0
                    ? '⚠️ SUSPICIOUS'
                    : '✅ NORMAL'}
                </span>
              </div>
            ))}
            <div ref={terminalEndRef} />
          </div>
        )}
      </div>
    </div>
  );
};
