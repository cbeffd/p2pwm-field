// Adaptive-quality governor.
//
// The field runs on hardware we don't control — a phone, an old laptop, a fast
// desktop. Same law everywhere; only the GRID SIZE flexes to fit. This governor
// watches a smoothed frame time and steps the sim `quality` along a discrete
// ladder: down eagerly when frames run long (protect smoothness), up cautiously
// when there's real, sustained headroom (and never above the device ceiling).
//
// It governs the SIM resolution only — the display always fills the window. It
// is deliberately conservative: single slow frames (GC, tab refocus) must not
// trigger a resize, so decisions are made on an EMA over a cooldown window.

// Discrete quality ladder (cells on the long edge). Stepping a ladder is
// predictable and avoids reallocating on every wobble. Values are multiples that
// keep the field looking consistent (the sim is resolution-invariant).
const LADDER = [512, 768, 1024, 1536, 2048, 3072, 4096];

/** Snap an arbitrary quality to the nearest ladder rung. */
function nearestRung(q) {
  let best = 0, bestD = Infinity;
  for (let i = 0; i < LADDER.length; i++) {
    const d = Math.abs(LADDER[i] - q);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

export function createGovernor({
  initialQuality,
  maxQuality,                 // device ceiling (from MAX_TEXTURE_SIZE / probe)
  targetFps = 50,             // aim a little under 60 so we don't thrash at the edge
  onChange,                   // (newQuality) => void  — reallocate the field
  // Tunables (sane defaults):
  emaAlpha = 0.1,             // frame-time smoothing (lower = steadier)
  breachFrames = 45,          // ~0.75s of sustained breach before acting
  cooldownFrames = 90,        // ~1.5s lockout after any change (let it settle)
  upHeadroom = 0.7,           // only step UP if EMA frame time < 70% of budget
} = {}) {
  const budgetMs = 1000 / targetFps;
  // Clamp the ladder to the device ceiling so we never step above what the GPU
  // can allocate.
  const maxRung = nearestRung(Math.min(maxQuality, LADDER[LADDER.length - 1]));

  let rung = Math.min(nearestRung(initialQuality), maxRung);
  let emaMs = budgetMs;       // seed at budget so we don't over-react at startup
  let overRun = 0;            // consecutive frames above budget
  let underRun = 0;           // consecutive frames comfortably under budget
  let cooldown = cooldownFrames; // start locked so the first ~1.5s just measures
  let warmup = 30;            // ignore the very first frames (shader compile, etc.)

  return {
    get quality() { return LADDER[rung]; },
    get emaMs() { return emaMs; },
    get targetMs() { return budgetMs; },

    /**
     * Feed one frame's wall-clock duration (ms). Returns the new quality if a
     * step was taken this frame, else null.
     */
    sample(dtMs) {
      if (warmup > 0) { warmup--; return null; }
      // Ignore absurd spikes (tab was backgrounded, debugger paused): they'd
      // poison the EMA. RAF already pauses in background, but be defensive.
      if (dtMs > 1000) return null;

      emaMs += emaAlpha * (dtMs - emaMs);

      if (cooldown > 0) { cooldown--; return null; }

      // --- Downshift: eager. Sustained frames over budget → smaller field. ---
      if (emaMs > budgetMs) {
        overRun++; underRun = 0;
        if (overRun >= breachFrames && rung > 0) {
          rung--;
          overRun = 0;
          cooldown = cooldownFrames;
          const q = LADDER[rung];
          onChange && onChange(q);
          return q;
        }
      }
      // --- Upshift: cautious. Sustained, comfortable headroom → larger field. ---
      else if (emaMs < budgetMs * upHeadroom) {
        underRun++; overRun = 0;
        if (underRun >= breachFrames && rung < maxRung) {
          rung++;
          underRun = 0;
          cooldown = cooldownFrames;
          const q = LADDER[rung];
          onChange && onChange(q);
          return q;
        }
      } else {
        // In the comfortable band: bleed both counters toward zero.
        overRun = Math.max(0, overRun - 1);
        underRun = Math.max(0, underRun - 1);
      }
      return null;
    },
  };
}
