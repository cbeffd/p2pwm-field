#version 300 es

// Fullscreen-triangle trick (matches the desktop bin/data/shaders/*.vert): one
// oversized triangle covers the viewport with no vertex buffer. gl_VertexID picks
// the corner. vUV is delivered in PIXEL coordinates (0..resolution), the same
// convention the desktop sim uses, so the ported fragment shaders read identically.
uniform vec2 resolution;
out vec2 vUV;

void main() {
    vec2 pos[3] = vec2[3](
        vec2(-1.0, -1.0),
        vec2( 3.0, -1.0),
        vec2(-1.0,  3.0)
    );
    gl_Position = vec4(pos[gl_VertexID], 0.0, 1.0);
    vUV = 0.5 * (pos[gl_VertexID] + 1.0) * resolution;
}
