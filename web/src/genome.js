// Genome <-> URL. A "look" is the full parameter set + the seed: the whole field
// reduces to a short string, and a link unfolds it back into the same field.
//
// Format (URL hash), versioned so today's throwaway-seed links and tomorrow's
// curated-seed links coexist. v1:
//
//   #1|<f0>,<f1>,...,<fN>|<seedX>,<seedY>
//
// A leading version int, then the tunables in a FIXED order (below), then the
// seed. Values are compact base-36-ish decimals. Unknown/extra fields are
// ignored on parse so older links keep working as the schema grows.

const VERSION = 1;

// Fixed field order for v1. Adding a field: append it here and bump nothing —
// parse tolerates missing trailing fields (older links) by keeping the default.
const FIELDS = [
  'ambAmp', 'ambSpeed', 'ambBias', 'gLim',
  'uWave', 'uDamp', 'uFlow', 'pulse',
  'mouseStr', 'uFractal', 'uMemAniso',
  'hueShift', 'phiBright', 'exposure', 'whitePoint',
];

// Round a float to a short, stable decimal (avoids 130.80000000000001 in URLs).
function short(n) {
  return (Math.round(n * 1e4) / 1e4).toString();
}

/**
 * Serialize the current params P and seed offset into a hash string
 * (including the leading '#'). Reproduces the ENTIRE look, not just tuners.
 */
export function encodeGenome(P, seedOff) {
  const vals = FIELDS.map((k) => short(P[k])).join(',');
  const seed = `${short(seedOff[0])},${short(seedOff[1])}`;
  return `#${VERSION}|${vals}|${seed}`;
}

/**
 * Parse a hash string. Returns { params: {...}, seedOff: [x,y] } with only the
 * fields present, or null if the hash isn't a recognisable genome. Callers merge
 * params onto their defaults (so missing/newer fields keep their default value).
 */
export function decodeGenome(hash) {
  if (!hash) return null;
  const s = hash.replace(/^#/, '');
  const parts = s.split('|');
  if (parts.length < 2) return null;
  const version = parseInt(parts[0], 10);
  if (!Number.isFinite(version) || version < 1) return null;

  const out = { params: {}, seedOff: null, version };

  const vals = (parts[1] || '').split(',');
  for (let i = 0; i < FIELDS.length && i < vals.length; i++) {
    const v = parseFloat(vals[i]);
    if (Number.isFinite(v)) out.params[FIELDS[i]] = v;
  }

  if (parts[2]) {
    const sv = parts[2].split(',').map(parseFloat);
    if (sv.length === 2 && sv.every(Number.isFinite)) out.seedOff = [sv[0], sv[1]];
  }
  return out;
}

/** Write the genome to the URL hash without adding a history entry. */
export function writeHash(P, seedOff) {
  const h = encodeGenome(P, seedOff);
  // replaceState so reseeding/tuning doesn't spam the back button.
  history.replaceState(null, '', h);
}

/** Read + parse the current location hash (or null). */
export function readHash() {
  return decodeGenome(location.hash);
}
