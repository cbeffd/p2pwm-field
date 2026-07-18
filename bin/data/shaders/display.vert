#version 150
out vec2 vUV;
uniform vec2 resolution;

void main() {
    const vec2 pos[3] = vec2[3](
        vec2(-1.0, -1.0),
        vec2( 3.0, -1.0),
        vec2(-1.0,  3.0)
    );
    gl_Position = vec4(pos[gl_VertexID], 0.0, 1.0);
    vUV = 0.5 * (pos[gl_VertexID] + 1.0) * resolution;
}
