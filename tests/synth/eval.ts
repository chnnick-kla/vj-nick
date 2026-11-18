// Scoring helpers for beat-tracker output vs ground truth.

export interface BeatMatch {
  truthCount: number;
  matched: number;
  matchedFraction: number;
  /** Detected beats in the window farther than `tol` from every ground-truth beat. */
  extra: number;
  /** Smallest gap between consecutive detected beats in the window (Infinity if < 2). */
  minGap: number;
}

export function matchBeats(detected: number[], truth: number[], from: number, to: number, tol = 0.02): BeatMatch {
  const inWin = (t: number) => t >= from && t <= to;
  const det = detected.filter(inWin).sort((a, b) => a - b);
  const tru = truth.filter(inWin);
  const near = (t: number, list: number[]) => list.some((x) => Math.abs(x - t) <= tol);
  const matched = tru.filter((t) => near(t, detected)).length;
  const extra = det.filter((t) => !near(t, truth)).length;
  let minGap = Infinity;
  for (let i = 1; i < det.length; i++) minGap = Math.min(minGap, det[i] - det[i - 1]);
  return { truthCount: tru.length, matched, matchedFraction: tru.length ? matched / tru.length : 0, extra, minGap };
}

/** Fraction of timeline entries in [from, to] whose bpm is within tol of expected(time). */
export function bpmFractionWithin(
  timeline: { time: number; bpm: number }[],
  from: number,
  to: number,
  expected: (t: number) => number,
  tol = 1,
): number {
  const win = timeline.filter((p) => p.time >= from && p.time <= to);
  if (win.length === 0) return 0;
  return win.filter((p) => Math.abs(p.bpm - expected(p.time)) <= tol).length / win.length;
}
