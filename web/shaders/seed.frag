#version 300 es
precision highp float;
precision highp int;   // integer hash needs full 32-bit uint wraparound (mediump would truncate)

// Seed pass. Writes the initial field so the sim has structure to flow:
// R = phi (a few noise octaves), G = phiVel = 0, B,A = C = 0 (no memory yet) —
// mirroring ofApp::seedFractal's layout. uSeedOff shifts the noise so reseeds
// differ.

uniform vec2  resolution;
uniform vec2  uSeedOff;
in  vec2 vUV;                 // pixel coords
out vec4 fragColor;

// Precision-safe integer hash (see p2pwm.frag) — the old fract(sin(...)) version
// broke on mobile GPUs for large inputs, producing garbage seed fields.
float hash(vec2 p){
    uvec2 q = uvec2(ivec2(floor(p)) + 0x8000);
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

void main() {
    // Frequencies scale by 800/res so structure is the same physical size at any
    // grid (matches the desktop seed's res-independence).
    float k = 800.0 / max(resolution.x, resolution.y);
    vec2 p = vUV * k + uSeedOff;
    float phi = 0.0;
    phi += 1.00 * (vnoise(p*0.006) - 0.5);
    phi += 0.50 * (vnoise(p*0.020) - 0.5);
    phi += 0.25 * (vnoise(p*0.050) - 0.5);
    fragColor = vec4(phi * 2.0, 0.0, 0.0, 0.0);
}
