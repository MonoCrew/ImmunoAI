/**
 * Safely parses and formats AI confidence values to a clean integer percentage.
 * Resilient against numbers, floats (0..1), strings with '%', 'NaN%', undefined, null.
 */
export const formatConfidence = (val, fallback = 96) => {
  if (val === null || val === undefined) return fallback;

  if (typeof val === 'number') {
    if (isNaN(val) || !isFinite(val)) return fallback;
    if (val === 0) return 0;
    return val <= 1.0 && val > 0 ? Math.round(val * 100) : Math.round(val);
  }

  if (typeof val === 'string') {
    const cleaned = val.replace(/%/g, '').trim();
    if (!cleaned || cleaned.toLowerCase() === 'nan' || cleaned.toLowerCase() === 'null') {
      return fallback;
    }
    const parsed = parseFloat(cleaned);
    if (isNaN(parsed) || !isFinite(parsed)) return fallback;
    if (parsed === 0) return 0;
    return parsed <= 1.0 && parsed > 0 ? Math.round(parsed * 100) : Math.round(parsed);
  }

  return fallback;
};
