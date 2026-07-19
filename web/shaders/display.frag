#version 300 es
precision highp float;

// WebGL2 port of the desktop display shader (bin/data/shaders/display.frag).
// Identical visualisation — only sampler2DRect -> sampler2D (normalized sample)
// and precision added. Zoom-crop math stays in PIXEL space, normalized only at
// the texture() call.
//
//   R = phi (flowing wave) | G = phiVel | B,A = C (directional memory 2-vector)
// phi = bright flowing signal; memory grooves glow warm where channels carved.

uniform sampler2D fieldTex;
uniform vec2  resolution;
uniform float zoom;       // >1 magnifies a central crop of the field
uniform float hueShift;   // rotate the palette (0..1)
uniform float phiBright;  // brightness of the flowing phi layer
uniform float exposure;   // master brightness applied BEFORE tone-map (1 = neutral)
uniform float whitePoint; // highlight rolloff: value that maps to white
in  vec2 vUV;             // pixel coords
out vec4 fragColor;

// rotate an rgb colour's hue by h turns (0..1)
vec3 hueRotate(vec3 c, float h){
    const mat3 toYIQ = mat3(0.299,0.596,0.211, 0.587,-0.274,-0.523, 0.114,-0.322,0.312);
    const mat3 toRGB = mat3(1.0,1.0,1.0, 0.956,-0.272,-1.106, 0.621,-0.647,1.703);
    vec3 yiq = toYIQ * c;
    float a = h * 6.28318;
    float cs = cos(a), sn = sin(a);
    yiq.yz = mat2(cs,-sn,sn,cs) * yiq.yz;
    return toRGB * yiq;
}

vec3 warm(float t){
    t = clamp(t,0.0,1.0);
    vec3 c0=vec3(0.02,0.01,0.05), c1=vec3(0.35,0.05,0.45),
         c2=vec3(0.90,0.42,0.10), c3=vec3(1.0,0.82,0.42);
    vec3 col=mix(c0,c1,smoothstep(0.0,0.35,t));
    col=mix(col,c2,smoothstep(0.35,0.75,t));
    col=mix(col,c3,smoothstep(0.75,1.0,t));
    return col;
}

void main(){
    // Display zoom: magnified central crop (pixel space), normalized to sample.
    vec2 ctr = 0.5 * resolution;
    vec2 uvPix = ctr + (vUV - ctr) / zoom;
    vec4 c = texture(fieldTex, uvPix / resolution);
    float phi = c.r;
    vec2  C   = c.ba;

    // memory strength = |C|; warm underglow where channels carved.
    float mem = clamp(length(C) / 1.2, 0.0, 1.0);
    vec3 memCol = warm(pow(mem,1.8)) * 0.9;

    // phi: signed wave. positive = cyan, negative = blue. brightness = |phi|.
    float a = clamp(abs(phi)*0.9, 0.0, 1.0);
    vec3 phiCol = (phi >= 0.0) ? vec3(0.3,0.9,1.0) : vec3(0.6,0.3,1.0);
    phiCol *= a * phiBright;

    // SCREEN-blend the flow over the memory glow.
    vec3 col = 1.0 - (1.0 - clamp(memCol,0.0,1.0)) * (1.0 - clamp(phiCol,0.0,1.0));
    col = hueRotate(col, hueShift);

    // Exposure before extended-Reinhard tone-map with a white point.
    col = max(col, vec3(0.0)) * exposure;
    float wp = max(whitePoint, 1.0);
    col = col * (1.0 + col/(wp*wp)) / (1.0 + col);
    col = pow(col, vec3(0.85));
    fragColor = vec4(clamp(col,0.0,1.0), 1.0);
}
