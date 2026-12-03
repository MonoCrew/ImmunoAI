import { normalizeSnapshotBoxes } from '../services/api';

/**
 * Renders all detected bounding boxes aligned over a snapshot image inside .inspect-media-frame.
 */
export const SnapshotBoxesOverlay = ({ snapshot }) => {
  const boxes = normalizeSnapshotBoxes(snapshot);
  const fallbackAct = snapshot?.activity && snapshot.activity !== 'INTRUSION' ? snapshot.activity.toUpperCase() : null;
  return (
    <>
      {boxes.map((item, idx) => {
        const [bx, by, bw, bh] = item.box;
        const boxAct = item.activity ? item.activity.toUpperCase() : fallbackAct;
        const tagTitle = boxAct
          ? boxes.length > 1
            ? `#${idx + 1} ${boxAct} (${item.confidence})`
            : `${boxAct} (${item.confidence})`
          : boxes.length > 1
          ? `TARGET #${idx + 1} (${item.confidence})`
          : `TARGET CONFIRMED (${item.confidence})`;
        return (
          <div
            key={idx}
            className="inspect-bounding-box-dynamic"
            style={{
              left: `${bx}%`,
              top: `${by}%`,
              width: `${bw}%`,
              height: `${bh}%`,
            }}
          >
            <div className="inspect-box-corner tl"></div>
            <div className="inspect-box-corner tr"></div>
            <div className="inspect-box-corner bl"></div>
            <div className="inspect-box-corner br"></div>
            <span
              className="inspect-box-tag-dynamic"
              style={by < 8 ? { top: '2px' } : undefined}
            >
              {tagTitle}
            </span>
          </div>
        );
      })}
    </>
  );
};
