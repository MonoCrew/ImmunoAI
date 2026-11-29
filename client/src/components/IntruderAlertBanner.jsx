import { ShieldAlert } from 'lucide-react';
import { useSecurity } from '../context/useSecurity';
import { formatConfidence } from '../utils/confidenceUtils';

export const IntruderAlertBanner = () => {
  const { activeAlert } = useSecurity();

  if (!activeAlert) return null;

  const conf = formatConfidence(activeAlert.confidence, 96);

  return (
    <aside className="minimal-intruder-toast" role="alert" aria-live="assertive">
      <div className="toast-icon-pulse">
        <ShieldAlert size={16} />
      </div>
      <div className="toast-content">
        <span className="toast-title">🚨 Intruder Detected</span>
        <span className="toast-desc">
          Snapshot captured • {activeAlert.cameraName || 'Surveillance Feed'}
        </span>
      </div>
      <div className="toast-confidence-tag">
        {conf}%
      </div>
    </aside>
  );
};
