// Classification metrics for the track record. A call is "flagged" when the agent said watch or drop;
// a labeled call is "positive" when it collapsed. Values that are undefined (division by zero) are null,
// shown as NA, never as 0.
const ratio = (a, b) => (b > 0 ? a / b : null);

export function classMetrics({ tp, fp, fn, tn, missing = 0, pending = 0 }) {
  const labeled = tp + fp + fn + tn;
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);
  const f1 = precision != null && recall != null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : null;
  return {
    tp, fp, fn, tn, labeled, missing, pending,
    due: labeled + missing, // PENDING calls are not due yet and stay out of the denominator
    coverage: ratio(labeled, labeled + missing),
    precision, recall, f1,
    fpr: ratio(fp, fp + tn),
    baseRate: ratio(tp + fn, labeled),
  };
}
