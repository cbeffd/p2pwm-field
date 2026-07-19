// Minimal WebGL2 helpers for the field port. No framework — just enough to
// compile programs, allocate float ping-pong FBOs, and draw the fullscreen
// triangle. Kept deliberately small; the physics lives in the shaders.

/** Compile one shader stage; throws with the GL info log on failure. */
function compileStage(gl, type, source, label) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`${label} compile failed:\n${log}`);
  }
  return sh;
}

/**
 * Link a program from vertex + fragment source. Returns { program, uniforms }
 * where uniforms is a lazy cache-backed getter for uniform locations.
 */
export function makeProgram(gl, vertSrc, fragSrc, label = 'program') {
  const vs = compileStage(gl, gl.VERTEX_SHADER, vertSrc, `${label} vert`);
  const fs = compileStage(gl, gl.FRAGMENT_SHADER, fragSrc, `${label} frag`);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`${label} link failed:\n${log}`);
  }
  const locs = new Map();
  const uniform = (name) => {
    if (!locs.has(name)) locs.set(name, gl.getUniformLocation(program, name));
    return locs.get(name);
  };
  return { program, uniform };
}

/**
 * Allocate an RGBA32F texture wrapped in a framebuffer — one half of a
 * ping-pong pair. `linear` requests linear filtering (needs
 * OES_texture_float_linear; caller decides based on the extension probe).
 * Returns { tex, fbo, w, h }.
 */
export function makeFloatTarget(gl, w, h, linear) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
  const filter = linear ? gl.LINEAR : gl.NEAREST;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error(`float framebuffer incomplete (0x${status.toString(16)}) — ` +
      `EXT_color_buffer_float likely unsupported`);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return { tex, fbo, w, h };
}

/**
 * Draw the fullscreen triangle. Assumes the caller has already useProgram'd and
 * set uniforms. A VAO must be bound (an empty one is fine — gl_VertexID drives
 * the geometry), which is what bindEmptyVAO provides.
 */
export function drawFullscreen(gl) {
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

/** Create and bind a single empty VAO to satisfy the draw call. */
export function bindEmptyVAO(gl) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  return vao;
}

/** Fetch a shader source file as text (served alongside the module). */
export async function loadText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`failed to load ${url}: ${res.status}`);
  return res.text();
}
