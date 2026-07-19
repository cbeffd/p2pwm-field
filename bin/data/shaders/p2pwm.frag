#version 150

// Adaptive-diffusion-with-memory where the field carries INERTIA — phi obeys a
// damped WAVE equation (2nd order in time), not pure diffusion. Disturbances
// PROPAGATE and OVERSHOOT rather than only relaxing, and the conductance memory
// reinforces along the direction of the (now wave-like) gradient. Every purely
// dissipative reinforced-transport model relaxes monotonically; the inertia term
// changes the equation class, so this genuinely diverges from them.
//
//   phi:  d2(phi)/dt2 = c^2 div(D grad phi) - damp*d(phi)/dt - (u.grad)phi + source
//   C:    dC/dt       = -gamma*C + kappa * (grad phi)            (direction memory,
//                       a 2-vector aligned with grad phi; strength = |C|)
//   u,D:  flow / conductance derived from C — the memory made kinetic, plus an
//         anisotropic diffusivity TENSOR D = D0*I + DANI*|C|*(Ĉ Ĉ^T) that conducts
//         more strongly along the remembered direction Ĉ (grid-orientation-free)
//
// FBO channels: R = phi, G = phiVel, B = Cx, A = Cy.

uniform sampler2DRect fieldTex;
uniform vec2 resolution;
uniform float time;
uniform float ambAmp;
uniform float ambSpeed;
uniform float ambBias;
uniform float uWave;   // wave stiffness (liveliness / ripple speed)
uniform float uDamp;   // wave damping (lower = rings longer, more energetic)
uniform float uFlow;   // advection flow speed from memory
uniform float gLim;
uniform float pulse;   // global time-scale: <1 slows the whole pulse/breathing down
uniform vec2  mouse;
uniform float mouseDown;
uniform float mouseR;
uniform float mouseStr;   // injection strength
uniform float uFractal;   // extra fine-scale forcing octaves (0 = single-scale)
uniform float uMemAniso;  // bias memory smoothing along the groove (0 = isotropic)
uniform vec2  uSeedOff;   // per-seed spatial offset for the ambient source, so the
                          // PERSISTENT large-scale attractor (voids/veins) moves with
                          // the seed — not just the initial phi. Without this the
                          // ambient forcing pulls every run back to the same shape.
uniform float uSimScale;  // res invariance: quality/2048 (1 = tuned res, a no-op).
                          // Cell-unit dynamics constants are measured per-cell, so
                          // raising the grid silently changes the physics. Scaling
                          // by this keeps the LOOK identical at higher resolution:
                          // advection, memory decay and the gradient clamp are all
                          // corrected to physical (not cell) units. See ofApp.cpp.

// value noise for the ambient forcing
// Precision-safe integer hash — mirrors the WebGL build (web/shaders/p2pwm.frag).
// The old `fract(sin(dot(p,...))*43758.5)` is machine-dependent (sin() loses
// precision for large args and differs across GPU vendors); it detonated the WebGL
// build on mobile (Adreno/ANGLE). sin() is accurate on desktop GL so this wasn't a
// live bug here, but matching hashes keeps the two builds honest twins — same seed
// -> same field on both. uint/bit-ops are core in GLSL 1.50. Input is the integer
// cell coord (vnoise passes floor(p)); we hash its bits.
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

in vec2 vUV;
out vec4 fragColor;

const float DT     = 0.30;   // timestep
const float D0     = 0.30;   // baseline diffusivity (isotropic part of conductance)
const float DANI   = 1.60;   // extra diffusivity ALONG the remembered direction
const float GAMMA  = 0.010;  // memory decay
const float KAPPA  = 0.60;   // memory reinforcement gain
const float CMAX   = 1.20;   // cap on memory strength
const float ADVECT = 0.6;    // advection displacement (pixels; <=1 stable)

vec4 F(vec2 p){ return texture(fieldTex, p); }
float phiAt(vec2 p){ return F(p).r; }
vec2  memAt(vec2 p){ return F(p).ba; }

void main() {
    vec2 uv = vUV;
    vec4 c   = F(uv);
    float phi    = c.r;
    float phiVel = c.g;
    vec2  C      = c.ba;          // directional conductance memory (a 2-vector)

    // neighbours (axis + diagonal — diagonals feed the tensor cross term)
    float pE=phiAt(uv+vec2(1,0)),  pW=phiAt(uv-vec2(1,0));
    float pN=phiAt(uv+vec2(0,1)),  pS=phiAt(uv-vec2(0,1));
    float pNE=phiAt(uv+vec2(1,1)), pNW=phiAt(uv+vec2(-1,1));
    float pSE=phiAt(uv+vec2(1,-1)),pSW=phiAt(uv+vec2(-1,-1));

    // --- Anisotropic conductance TENSOR from the memory: D = D0*I + DANI*|C|*(ĉĉ^T),
    //     so conduction is boosted ALONG the remembered direction ĉ regardless of
    //     grid orientation (a diagonal groove conducts like an axis-aligned one). ---
    float cmag = length(C);
    vec2  cdir = (cmag > 1e-4) ? C / cmag : vec2(0.0);
    float aniso = DANI * cmag;
    float Dxx = D0 + aniso * cdir.x * cdir.x;
    float Dyy = D0 + aniso * cdir.y * cdir.y;
    float Dxy =      aniso * cdir.x * cdir.y;   // off-diagonal (the grain of the tensor)

    // --- Restoring force = div(D grad phi), full tensor form. Diagonal 2nd-derivative
    //     terms give Dxx, Dyy; the mixed term (Dxy * ∂²/∂x∂y) uses the 4 corners. ---
    float restore = Dxx*(pE + pW - 2.0*phi)
                  + Dyy*(pN + pS - 2.0*phi)
                  + Dxy*0.5*((pNE + pSW) - (pNW + pSE));

    // --- Advect phi along the memory flow (semi-Lagrangian). Displacement is in
    //     pixels, so at higher res the same step covers less PHYSICAL distance;
    //     uSimScale restores the physical flow length. ---
    vec2 u = cdir * (cmag * uFlow);
    float phiAdv = phiAt(uv - u * ADVECT * uSimScale);

    // --- AMBIENT SOURCE (self-running): faint biased noise so it never dies. ---
    float rs = 800.0 / max(resolution.x, resolution.y);
    float t2 = time * ambSpeed;
    float amb = vnoise(uv*0.010*rs + uSeedOff + vec2(t2*0.03,-t2*0.021)) - 0.5;
    amb += 0.5*(vnoise(uv*0.024*rs + uSeedOff + vec2(-t2*0.017,t2*0.013)) - 0.5);
    // Continuous MULTI-SCALE forcing — inject energy at finer scales every frame
    // (each drifting on its own) so turbulence keeps cascading and the field reads
    // as fractal the whole time it runs, not just at seed. uFractal=0 reproduces
    // the single-scale behaviour exactly.
    if (uFractal > 1e-4) {
        float f  = 0.25*(vnoise(uv*0.055*rs + uSeedOff + vec2( t2*0.041,  t2*0.037)) - 0.5);
        f       += 0.13*(vnoise(uv*0.120*rs + uSeedOff + vec2(-t2*0.061,  t2*0.053)) - 0.5);
        f       += 0.07*(vnoise(uv*0.260*rs + uSeedOff + vec2( t2*0.089, -t2*0.077)) - 0.5);
        amb += uFractal * f;
    }
    amb += ambBias;

    // --- Mouse injection (in-shader): a dab of phi under the cursor. No CPU
    //     readback, so holding the mouse doesn't stall the GPU. Strength tunable. ---
    float src = ambAmp*amb;
    if (mouseDown > 0.5) {
        vec2 dm = uv - mouse;
        src += mouseStr * exp(-dot(dm,dm) / (mouseR*mouseR*0.5));
    }

    // --- WAVE INTEGRATION: phi has INERTIA. Acceleration = stiffness*restore -
    //     damping*velocity + source. `pulse` scales the timestep so the whole
    //     breathing/pulse can be slowed without changing the wave character. ---
    float dt = DT * pulse;
    float accel = uWave*restore - uDamp*phiVel + src;
    float nextVel = phiVel + dt*accel;
    float nextPhi = phi + dt*nextVel;
    nextPhi = mix(nextPhi, phiAdv, 0.10*pulse);   // advection blend scales too
    nextPhi = clamp(nextPhi, -4.0, 4.0);
    nextVel = clamp(nextVel, -4.0, 4.0);

    // --- MEMORY: reinforce C toward the gradient direction (grad phi), with decay.
    //     Gradient limited so steep fronts can't carve runaway artifacts. ---
    // Per-cell gradient shrinks ~1/uSimScale at higher res (same physical slope
    // spread over more cells), so scale it back up before the clamp — a fixed gLim
    // then clips the same PHYSICAL steepness, keeping sharpness/threadiness stable.
    float gx = 0.5*(pE-pW)*uSimScale, gy = 0.5*(pN-pS)*uSimScale;
    float g2 = gx*gx + gy*gy;
    if (g2 > gLim*gLim) { float k = gLim/sqrt(g2); gx*=k; gy*=k; }
    // Reinforcement gain divided back out so the gLim scaling above doesn't also
    // amplify how fast memory is written; only decay is retimed (GAMMA/uSimScale)
    // so groove LIFETIME stays constant in physical time despite more substeps.
    vec2 nextC = C + dt*(-(GAMMA/uSimScale)*C + KAPPA*vec2(gx,gy)/uSimScale);
    // Smooth the memory. Baseline = isotropic 9-point (no axis grain).
    vec2 mE=memAt(uv+vec2(1,0)), mW=memAt(uv-vec2(1,0));
    vec2 mN=memAt(uv+vec2(0,1)), mS=memAt(uv-vec2(0,1));
    vec2 mNE=memAt(uv+vec2(1,1)), mNW=memAt(uv+vec2(-1,1));
    vec2 mSE=memAt(uv+vec2(1,-1)), mSW=memAt(uv+vec2(-1,-1));
    vec2 avgIso = 0.20*(mE+mW+mN+mS) + 0.05*(mNE+mNW+mSE+mSW);
    // Bias the smoothing ALONG the groove (sample forward/back on cdir) and less
    // across it, so channels stay sinuous instead of being rounded off.
    // uMemAniso=0 -> pure isotropic; higher -> more directional.
    vec2 avg = avgIso;
    if (uMemAniso > 1e-4 && cmag > 1e-4) {
        vec2 along = 0.5*(memAt(uv + cdir) + memAt(uv - cdir));
        avg = mix(avgIso, along, clamp(uMemAniso, 0.0, 1.0));
    }
    vec2 lapC = avg - nextC;
    nextC += 0.08 * lapC;
    if (length(nextC) > CMAX) nextC *= CMAX/length(nextC);

    fragColor = vec4(nextPhi, nextVel, nextC);
}
