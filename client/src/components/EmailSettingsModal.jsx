import { useState, useEffect } from 'react';
import {
  X,
  Mail,
  Key,
  Send,
  CheckCircle2,
  AlertCircle,
  HelpCircle,
  Eye,
  EyeOff,
  ShieldAlert,
  Sparkles,
  Loader2
} from 'lucide-react';
import { apiGetEmailSettings, apiSaveEmailSettings, apiTestEmailSettings } from '../services/api';

const STORAGE_KEY = 'immunoai_email_config';

export const EmailSettingsModal = ({ isOpen, onClose }) => {
  const [senderEmail, setSenderEmail] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [recipientEmail, setRecipientEmail] = useState('');
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [feedback, setFeedback] = useState(null); // { type: 'success' | 'error', message: string }

  // Load configuration on open from localStorage and backend
  useEffect(() => {
    if (!isOpen) return;
    setFeedback(null);

    // 1. Try local storage first
    try {
      const cached = localStorage.getItem(STORAGE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed.senderEmail) setSenderEmail(parsed.senderEmail);
        if (parsed.recipientEmail) setRecipientEmail(parsed.recipientEmail);
        if (parsed.appPassword) setAppPassword(parsed.appPassword);
        if (typeof parsed.alertsEnabled === 'boolean') setAlertsEnabled(parsed.alertsEnabled);
      }
    } catch {
      // ignore storage cache error
    }

    // 2. Sync from backend
    apiGetEmailSettings().then((data) => {
      if (data && data.success) {
        if (data.senderEmail) setSenderEmail(data.senderEmail);
        if (data.recipientEmail) setRecipientEmail(data.recipientEmail);
        if (typeof data.alertsEnabled === 'boolean') setAlertsEnabled(data.alertsEnabled);
        if (data.hasAppPassword && !appPassword) {
          setAppPassword('••••••••••••••••');
        }
      }
    });
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSave = async (e) => {
    if (e) e.preventDefault();
    setIsSaving(true);
    setFeedback(null);

    const cleanPass = appPassword === '••••••••••••••••' ? '' : appPassword.replace(/\s+/g, '').trim();

    const payload = {
      senderEmail: senderEmail.trim(),
      appPassword: cleanPass,
      recipientEmail: recipientEmail.trim(),
      alertsEnabled,
    };

    try {
      // Save to localStorage
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          senderEmail: payload.senderEmail,
          recipientEmail: payload.recipientEmail,
          appPassword: cleanPass || appPassword,
          alertsEnabled,
        })
      );

      // Save to backend
      const res = await apiSaveEmailSettings(payload);
      if (res && res.success) {
        setFeedback({ type: 'success', message: 'Email alert settings saved successfully!' });
        setTimeout(() => {
          onClose();
        }, 1200);
      } else {
        setFeedback({ type: 'error', message: res?.error || 'Failed to sync settings with server.' });
      }
    } catch (err) {
      setFeedback({ type: 'error', message: err.message || 'Error saving settings.' });
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestEmail = async () => {
    if (!senderEmail || !recipientEmail) {
      setFeedback({ type: 'error', message: 'Please specify Sender Gmail and Recipient Email first.' });
      return;
    }

    setIsTesting(true);
    setFeedback(null);

    const cleanPass = appPassword === '••••••••••••••••' ? '' : appPassword.replace(/\s+/g, '').trim();

    try {
      const res = await apiTestEmailSettings({
        senderEmail: senderEmail.trim(),
        appPassword: cleanPass,
        recipientEmail: recipientEmail.trim(),
      });

      if (res && res.success) {
        setFeedback({ type: 'success', message: res.message || 'Test email dispatched! Check your inbox.' });
      } else {
        setFeedback({
          type: 'error',
          message: res?.error || 'Gmail authentication failed. Verify your App Password.',
        });
      }
    } catch (err) {
      setFeedback({ type: 'error', message: err.message || 'Connection to mail server failed.' });
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-content email-settings-modal" onClick={(e) => e.stopPropagation()}>
        {/* Modal Header */}
        <div className="modal-header">
          <div className="email-modal-title">
            <Mail size={20} className="text-orange" />
            <div>
              <h3>Email Alert Dispatcher</h3>
              <span className="email-modal-subtitle">Instant intruder snapshots & medical emergency alerts via Google SMTP</span>
            </div>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={16} />
          </button>
        </div>

        {/* Modal Body */}
        <form onSubmit={handleSave} className="email-modal-body">
          {/* Master Enable Alerts Toggle */}
          <div className="email-toggle-card">
            <div className="toggle-info">
              <span className="toggle-title">Emergency & Intruder Email Alerts</span>
              <span className="toggle-desc">
                Automatically emails photo evidence when suspicious posture (crouching, loitering, climbing) or medical emergencies (fall) occur.
              </span>
            </div>
            <label className="switch-toggle" title="Toggle email alerts">
              <input
                type="checkbox"
                checked={alertsEnabled}
                onChange={(e) => setAlertsEnabled(e.target.checked)}
              />
              <span className="slider"></span>
            </label>
          </div>

          {/* Feedback Banner */}
          {feedback && (
            <div className={`email-feedback-banner ${feedback.type}`}>
              {feedback.type === 'success' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
              <span>{feedback.message}</span>
            </div>
          )}

          {/* Sender Gmail Field */}
          <div className="form-group">
            <label className="form-label" htmlFor="senderEmail">
              Sender Gmail Address
              <span className="required-tag">*</span>
            </label>
            <div className="input-with-icon">
              <Mail size={16} className="field-icon" />
              <input
                id="senderEmail"
                type="email"
                className="modal-input"
                placeholder="your.security.bot@gmail.com"
                value={senderEmail}
                onChange={(e) => setSenderEmail(e.target.value)}
                required
              />
            </div>
          </div>

          {/* Google App Password Field */}
          <div className="form-group">
            <div className="label-with-hint">
              <label className="form-label" htmlFor="appPassword">
                Google App Password
                <span className="required-tag">*</span>
              </label>
              <button
                type="button"
                className="hint-btn"
                onClick={() => setShowHelp(!showHelp)}
                title="How to get Google App Password"
              >
                <HelpCircle size={13} />
                <span>What is this?</span>
              </button>
            </div>
            <div className="input-with-icon">
              <Key size={16} className="field-icon" />
              <input
                id="appPassword"
                type={showPassword ? 'text' : 'password'}
                className="modal-input password-input"
                placeholder="16-character code (e.g. abcd efgh ijkl mnop)"
                value={appPassword}
                onChange={(e) => setAppPassword(e.target.value)}
                required
                autoComplete="off"
              />
              <button
                type="button"
                className="password-toggle-btn"
                onClick={() => setShowPassword(!showPassword)}
                title={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>

          {/* Expandable Step-by-Step App Password Guide */}
          {showHelp && (
            <div className="app-password-guide-box">
              <div className="guide-header">
                <Sparkles size={14} className="text-yellow" />
                <strong>How to generate a Google App Password (2 minutes):</strong>
              </div>
              <ol className="guide-steps">
                <li>Go to your Google Account at <code>myaccount.google.com</code>.</li>
                <li>Open the <strong>Security</strong> tab and ensure <strong>2-Step Verification</strong> is ON.</li>
                <li>Search for <strong>"App Passwords"</strong> in the search bar.</li>
                <li>Enter an app name (e.g. <code>ImmunoAI Security</code>) and click <strong>Create</strong>.</li>
                <li>Copy the <strong>16-letter password</strong> and paste it directly into this box.</li>
              </ol>
            </div>
          )}

          {/* Recipient Email Field */}
          <div className="form-group">
            <label className="form-label" htmlFor="recipientEmail">
              Alert Recipient Email
              <span className="required-tag">*</span>
            </label>
            <div className="input-with-icon">
              <Send size={16} className="field-icon" />
              <input
                id="recipientEmail"
                type="email"
                className="modal-input"
                placeholder="homeowner@gmail.com"
                value={recipientEmail}
                onChange={(e) => setRecipientEmail(e.target.value)}
                required
              />
            </div>
          </div>

          {/* Modal Actions */}
          <div className="email-modal-footer">
            <button
              type="button"
              className="test-email-btn"
              onClick={handleTestEmail}
              disabled={isTesting || isSaving}
              title="Send a sample email alert to test configuration"
            >
              {isTesting ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
              <span>{isTesting ? 'Sending Test...' : 'Send Test Email'}</span>
            </button>

            <div className="footer-right-btns">
              <button
                type="button"
                className="btn-modal-cancel"
                onClick={onClose}
                disabled={isSaving}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn-modal-save"
                disabled={isSaving}
              >
                {isSaving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                <span>{isSaving ? 'Saving...' : 'Save Settings'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
