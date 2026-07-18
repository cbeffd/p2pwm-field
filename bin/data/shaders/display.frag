#version 150

// Visualise the coupled field.
//   R = phi (the flowing wave) | G = phiVel | B,A = C (directional memory 2-vector)
// phi shows as the bright flowing signal (cool->hot by magnitude); the memory
// grooves glow warm underneath where the field has carved lasting channels.

uniform sampler2DRect fieldTex;
uniform vec2  resolution;
uniform float zoom;       // >1 magnifies a central crop of the field
uniform float hueShift;   // rotate the palette (0..1)
uniform float phiBright;  // brightness of the flowing phi layer
uniform float exposure;   // master brightness applied BEFORE tone-map (1 = neutral)
uniform float whitePoint; // highlight rolloff: value that maps to white (higher = more headroom)
in vec2 vUV;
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
    // Top stop pulled off near-white to a saturated warm gold, so the brightest
    // channels keep their colour and have headroom instead of clipping to white.
    vec3 c0=vec3(0.02,0.01,0.05), c1=vec3(0.35,0.05,0.45),
         c2=vec3(0.90,0.42,0.10), c3=vec3(1.0,0.82,0.42);
    vec3 col=mix(c0,c1,smoothstep(0.0,0.35,t));
    col=mix(col,c2,smoothstep(0.35,0.75,t));
    col=mix(col,c3,smoothstep(0.75,1.0,t));
    return col;
}

void main(){
    // Display zoom: sample a magnified central crop of the field (same sim res,
    // just shown closer — the fine sawtooth threads fall below visible).
    vec2 ctr = 0.5 * resolution;
    vec2 uv  = ctr + (vUV - ctr) / zoom;

    vec4 c = texture(fieldTex, uv);
    float phi = c.r;         // the wave field
    vec2  C   = c.ba;        // directional conductance memory (a 2-vector)

    // memory strength = |C|; warm underglow where the field has carved channels.
    float mem = clamp(length(C) / 1.2, 0.0, 1.0);
    vec3 memCol = warm(pow(mem,1.8)) * 0.9;

    // phi: signed wave. positive = cyan, negative = blue. brightness = |phi|.
    float a = clamp(abs(phi)*0.9, 0.0, 1.0);
    vec3 phiCol = (phi >= 0.0) ? vec3(0.3,0.9,1.0) : vec3(0.6,0.3,1.0);
    phiCol *= a * phiBright;

    // SCREEN-blend the flow over the memory glow (1-(1-x)(1-y)) so bright-on-bright
    // stays coloured instead of summing past white — phiBright can rise without
    // washing the channels out.
    vec3 col = 1.0 - (1.0 - clamp(memCol,0.0,1.0)) * (1.0 - clamp(phiCol,0.0,1.0));
    col = hueRotate(col, hueShift);          // palette tuning

    // Exposure BEFORE tone-map = a real master brightness dial. Extended Reinhard
    // with a white point rolls highlights off toward `whitePoint` instead of the
    // hard shoulder of x/(1+x), so raising exposure brightens without blowing out.
    col = max(col, vec3(0.0)) * exposure;
    float wp = max(whitePoint, 1.0);
    col = col * (1.0 + col/(wp*wp)) / (1.0 + col);
    col = pow(col, vec3(0.85));
    fragColor = vec4(clamp(col,0.0,1.0), 1.0);
}
