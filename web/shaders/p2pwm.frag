#version 300 es
precision highp float;
precision highp int;   // integer hash needs full 32-bit uint wraparound (mediump would truncate)

// WebGL2 port of the desktop sim shader (bin/data/shaders/p2pwm.frag). The
// PHYSICS IS IDENTICAL — only the GLSL dialect and texture addressing change:
//   #version 150 -> 300 es (+ precision highp)
//   sampler2DRect (pixel coords) -> sampler2D; integer neighbour reads via
//     texelFetch (exact, filter-independent); the two FRACTIONAL reads
//     (advection phiAdv, along-grain memAt(uv±cdir)) via texture() in normalized
//     coords so hardware linear filtering applies (OES_texture_float_linear; a
//     manual-bilinear fallback can replace these where the ext is missing).
// Internally we keep the desktop's PIXEL-space convention for uv/neighbours.
//
// Adaptive-diffusion-with-memory where phi carries INERTIA — a damped WAVE
// (2nd order in time). Disturbances propagate and overshoot; the conductance
// memory C reinforces along the gradient direction. FBO: R=phi, G=phiVel, B=Cx, A=Cy.

uniform sampler2D fieldTex;
uniform vec2 resolution;
uniform float time;
uniform float ambAmp;
uniform float ambSpeed;
uniform float ambBias;
uniform float uWave;   // wave stiffness (liveliness / ripple speed)
uniform float uDamp;   // wave damping (lower = rings longer, more energetic)
uniform float uFlow;   // advection flow speed from memory
uniform float gLim;
uniform float pulse;   // global time-scale
uniform vec2  mouse;
uniform float mouseDown;
uniform float mouseR;
uniform float mouseStr;
uniform float uFractal;   // extra fine-scale forcing octaves (0 = single-scale)
uniform float uMemAniso;  // bias memory smoothing along the groove (0 = isotropic)
uniform vec2  uSeedOff;   // per-seed spatial offset for the ambient source
uniform float uSimScale;  // res invariance: quality/2048 (1 = tuned res, a no-op)

// value noise for the ambient forcing (unchanged from desktop)
// Precision-safe integer hash. The old `fract(sin(dot(p,...))*43758.5)` is machine-
// dependent: sin() loses precision for large args and differs across GPU vendors, so
// on mobile (Adreno/ANGLE) it returned garbage once dot(p,..)+uSeedOff grew large —
// producing random spikes/NaN in the source that saturated the field to ±4 (the
// phone-only, seed-dependent detonation; BUG #0's real mobile cause). This integer
// bit-mixing hash gives IDENTICAL results on every GPU and never blows up. Input is
// the integer cell coord (vnoise passes floor(p)); we hash its bits.
float hash(vec2 p){
    uvec2 q = uvec2(ivec2(floor(p)) + 0x8000);        // bias so negatives map cleanly
    uint n = (q.x * 1597334677u) ^ (q.y * 3812015801u);
    n = (n ^ (n >> 16)) * 2246822519u;
    n = (n ^ (n >> 13)) * 3266489917u;
    n ^= n >> 16;
    return float(n) * (1.0 / 4294967296.0);
}
float vnoise(vec2 p){
    vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.0-2.0*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),
               mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x),u.y);
}

in vec2 vUV;         // PIXEL coordinates (0..resolution), from fullscreen.vert
out vec4 fragColor;

const float DT     = 0.30;   // matches desktop; identical wave feel
const float D0     = 0.30;
const float DANI   = 1.60;
const float GAMMA  = 0.010;
const float KAPPA  = 0.60;
const float CMAX   = 1.20;
const float ADVECT = 0.6;

// Fractional (filtered) sample at a pixel-space position — normalized for texture().
vec4  Ff(vec2 pPix){ return texture(fieldTex, pPix / resolution); }
float phiAtF(vec2 pPix){ return Ff(pPix).r; }
vec2  memAtF(vec2 pPix){ return Ff(pPix).ba; }
// Exact integer neighbour fetch, CLAMPED to the field bounds. This is the fix
// for the "all energy piles on the edges / black centre" bug: texelFetch with
// out-of-range coords returns (0,0,0,0) (it does NOT honour CLAMP_TO_EDGE — that
// only applies to texture()). At every boundary the sim was reading phantom ZERO
// neighbours, creating a huge artificial gradient that made the restoring force
// and memory reinforcement explode along the edges. The desktop's sampler2DRect
// + texture() clamped instead, so it never showed there. Clamping the coord here
// replicates CLAMP_TO_EDGE and gives a stable reflecting boundary.
vec4  Fi(ivec2 cell){
    ivec2 m = textureSize(fieldTex, 0) - 1;
    return texelFetch(fieldTex, clamp(cell, ivec2(0), m), 0);
}

void main() {
    vec2 uv = vUV;
    ivec2 cell = ivec2(uv);          // this fragment's texel
    vec4 c   = Fi(cell);
    float phi    = c.r;
    float phiVel = c.g;
    vec2  C      = c.ba;

    // neighbours (axis + diagonal) via exact texelFetch — matches sampler2DRect
    // pixel reads on the desktop, but filter-independent.
    float pE=Fi(cell+ivec2(1,0)).r,  pW=Fi(cell+ivec2(-1,0)).r;
    float pN=Fi(cell+ivec2(0,1)).r,  pS=Fi(cell+ivec2(0,-1)).r;
    float pNE=Fi(cell+ivec2(1,1)).r, pNW=Fi(cell+ivec2(-1,1)).r;
    float pSE=Fi(cell+ivec2(1,-1)).r,pSW=Fi(cell+ivec2(-1,-1)).r;

    // --- Anisotropic conductance TENSOR D = D0*I + DANI*|C|*(ĉĉ^T) ---
    float cmag = length(C);
    vec2  cdir = (cmag > 1e-4) ? C / cmag : vec2(0.0);
    float aniso = DANI * cmag;
    float Dxx = D0 + aniso * cdir.x * cdir.x;
    float Dyy = D0 + aniso * cdir.y * cdir.y;
    float Dxy =      aniso * cdir.x * cdir.y;

    // --- Restoring force = div(D grad phi), full tensor form ---
    float restore = Dxx*(pE + pW - 2.0*phi)
                  + Dyy*(pN + pS - 2.0*phi)
                  + Dxy*0.5*((pNE + pSW) - (pNW + pSE));

    // --- Advect phi along memory flow (semi-Lagrangian, fractional -> filtered) ---
    vec2 u = cdir * (cmag * uFlow);
    float phiAdv = phiAtF(uv - u * ADVECT * uSimScale);

    // --- AMBIENT SOURCE (self-running) ---
    float rs = 800.0 / max(resolution.x, resolution.y);
    float t2 = time * ambSpeed;
    float amb = vnoise(uv*0.010*rs + uSeedOff + vec2(t2*0.03,-t2*0.021)) - 0.5;
    amb += 0.5*(vnoise(uv*0.024*rs + uSeedOff + vec2(-t2*0.017,t2*0.013)) - 0.5);
    if (uFractal > 1e-4) {
        float f  = 0.25*(vnoise(uv*0.055*rs + uSeedOff + vec2( t2*0.041,  t2*0.037)) - 0.5);
        f       += 0.13*(vnoise(uv*0.120*rs + uSeedOff + vec2(-t2*0.061,  t2*0.053)) - 0.5);
        f       += 0.07*(vnoise(uv*0.260*rs + uSeedOff + vec2( t2*0.089, -t2*0.077)) - 0.5);
        amb += uFractal * f;
    }
    amb += ambBias;

    // --- Mouse injection (in-shader) ---
    float src = ambAmp*amb;
    if (mouseDown > 0.5) {
        vec2 dm = uv - mouse;
        src += mouseStr * exp(-dot(dm,dm) / (mouseR*mouseR*0.5));
    }

    // --- WAVE INTEGRATION ---
    float dt = DT * pulse;
    float accel = uWave*restore - uDamp*phiVel + src;
    float nextVel = phiVel + dt*accel;
    float nextPhi = phi + dt*nextVel;
    nextPhi = mix(nextPhi, phiAdv, 0.10*pulse);
    nextPhi = clamp(nextPhi, -4.0, 4.0);
    nextVel = clamp(nextVel, -4.0, 4.0);

    // --- MEMORY: reinforce C toward gradient direction (grad phi), with decay ---
    float gx = 0.5*(pE-pW)*uSimScale, gy = 0.5*(pN-pS)*uSimScale;
    float g2 = gx*gx + gy*gy;
    if (g2 > gLim*gLim) { float k = gLim/sqrt(g2); gx*=k; gy*=k; }
    vec2 nextC = C + dt*(-(GAMMA/uSimScale)*C + KAPPA*vec2(gx,gy)/uSimScale);
    // Smooth the memory (isotropic 9-point baseline) — exact neighbour fetches.
    vec2 mE=Fi(cell+ivec2(1,0)).ba,  mW=Fi(cell+ivec2(-1,0)).ba;
    vec2 mN=Fi(cell+ivec2(0,1)).ba,  mS=Fi(cell+ivec2(0,-1)).ba;
    vec2 mNE=Fi(cell+ivec2(1,1)).ba, mNW=Fi(cell+ivec2(-1,1)).ba;
    vec2 mSE=Fi(cell+ivec2(1,-1)).ba,mSW=Fi(cell+ivec2(-1,-1)).ba;
    vec2 avgIso = 0.20*(mE+mW+mN+mS) + 0.05*(mNE+mNW+mSE+mSW);
    // Bias smoothing ALONG the groove (fractional -> filtered).
    vec2 avg = avgIso;
    if (uMemAniso > 1e-4 && cmag > 1e-4) {
        vec2 along = 0.5*(memAtF(uv + cdir) + memAtF(uv - cdir));
        avg = mix(avgIso, along, clamp(uMemAniso, 0.0, 1.0));
    }
    vec2 lapC = avg - nextC;
    nextC += 0.08 * lapC;
    if (length(nextC) > CMAX) nextC *= CMAX/length(nextC);

    fragColor = vec4(nextPhi, nextVel, nextC);
}
