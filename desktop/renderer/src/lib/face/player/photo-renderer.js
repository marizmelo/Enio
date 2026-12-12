// Draws a posed face: the eyeballs, the inside of the mouth, then the photo
// stretched over the mesh, whose eye and mouth openings show the first two.
//
// Raw WebGL2 and no scene graph: it is three flat meshes and one painted
// rectangle. Positions arrive in the picture's pixels from engine/face.js and
// are the only thing that changes between frames.

const TEX_VS = `#version 300 es
in vec2 a_pos;
in vec2 a_uv;
in float a_depth;
in float a_soft;
uniform vec2 u_size;
uniform vec3 u_view;
out vec2 v_uv;
out float v_soft;
void main() {
  v_uv = a_uv;
  v_soft = a_soft;
  vec2 p = a_pos * u_view.x + u_view.yz;
  // Nearer is larger in the face's own measure and smaller in the buffer's.
  gl_Position = vec4(p.x / u_size.x * 2.0 - 1.0, 1.0 - p.y / u_size.y * 2.0, clamp(-a_depth * 0.2, -0.99, 0.99), 1.0);
}`;

// The picture's own edge is faded into the background colour, so a picture
// drawn smaller than the stage does not show as a rectangle on it.
const TEX_FS = `#version 300 es
precision mediump float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec3 u_bg;
uniform float u_feather;
uniform float u_soft;
in float v_soft;
out vec4 o;
void main() {
  vec3 c = texture(u_tex, v_uv).rgb;
  vec2 d = min(v_uv, 1.0 - v_uv);
  float a = u_feather > 0.0 ? smoothstep(0.0, u_feather, d.x) * smoothstep(0.0, u_feather, d.y) : 1.0;
  // The lips' inner edge lets a little of the mouth through once the mouth
  // is open, so the lip ends in a soft line and not in the mesh's cut.
  o = vec4(mix(u_bg, c, a), 1.0 - u_soft * v_soft * v_soft);
}`;

// The inside of a mouth, painted: nothing in a photo of closed lips can be
// stretched into teeth. x runs -1..1 across the mouth; y is how far below
// the upper lip, in eye distances; u_gap is how far the lips are apart.
//
// What makes painted teeth read as teeth is shape and shadow, not white.
// Each tooth is round across and ends in rounded corners; the gap between
// two is a notch at the biting edge and a hairline above it; they are
// yellower by the gum and glassy at the edge. They sit under the upper lip
// and inside the cheeks, so they are dark at the top and at the sides, and
// darker still in a mouth that is barely open. A flat white bar is what a
// cartoon has.
const MOUTH_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform float u_gap;
uniform float u_apart;
uniform vec3 u_teeth;
uniform vec3 u_flesh;
out vec4 o;

float grain(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

void main() {
  float x = v_uv.x;
  float y = v_uv.y;
  // Where the upper teeth are looked up: moved up by what this face asks.
  // The lower teeth go down by the same amount, so one number sets how much
  // of both shows. The landmark they hang from is the lip's edge, and how
  // far behind that edge the teeth sit differs from one face to the next.
  float yu = y + u_apart;
  float ax = abs(x);
  // As sharp as a photograph is, and no sharper: a crisp edge in a soft
  // picture is what gives a painted thing away.
  float soft = 0.011;
  // How much light gets in.
  float lit = mix(0.80, 1.0, smoothstep(0.03, 0.24, u_gap));
  // Round the arch: 0 at the front, 1 at the corner of the mouth.
  float u = asin(clamp(x * 0.96, -1.0, 1.0)) / 1.5708;
  float turn = smoothstep(0.12, 1.0, ax);
  float side = 1.0 - 0.62 * turn;

  vec3 col = u_flesh * vec3(0.95, 0.55, 0.60) * mix(0.20, 0.035, smoothstep(0.0, 0.22, y));

  // The tongue lies behind the lower teeth and fills more of a mouth that
  // is barely open. It is wet: a soft light along its top.
  float tongueTop = max(u_gap - 0.085, u_gap * 0.58) - 0.03 * (1.0 - x * x);
  float tongue = smoothstep(tongueTop - 0.02, tongueTop + 0.035, y) * (1.0 - smoothstep(0.5, 0.9, ax));
  vec3 tongueCol = mix(u_flesh, vec3(0.78, 0.33, 0.37), 0.55);
  float tongueLight = 0.26 + 0.34 * (1.0 - ax) * smoothstep(tongueTop - 0.01, tongueTop + 0.10, y);
  tongueLight *= 1.0 - 0.14 * exp(-pow(x / 0.06, 2.0));
  tongueLight += 0.10 * exp(-pow(x / 0.42, 2.0)) * exp(-pow((y - tongueTop - 0.05) / 0.035, 2.0));
  col = mix(col, tongueCol * tongueLight * lit, tongue * 0.94);

  // The lower teeth: smaller, in the jaw's shadow, and they move with it.
  float tl = abs(u) * 6.0;
  float cl = fract(tl) - 0.5;
  float lowerTop = u_gap - 0.036 + u_apart + 0.022 * x * x + 0.012 * pow(abs(cl) * 2.0, 3.5);
  float lower = smoothstep(lowerTop - soft, lowerTop + soft * 0.5, y) * (1.0 - smoothstep(0.46, 0.74, ax)) * smoothstep(0.10, 0.19, u_gap);
  float lowerSeam = smoothstep(0.0, mix(0.10, 0.035, smoothstep(lowerTop, lowerTop + 0.03, y)), 0.5 - abs(cl));
  float lowerRound = 0.80 + 0.20 * sqrt(max(0.0, 1.0 - cl * cl * 3.4));
  vec3 lowerCol = u_teeth * vec3(0.98, 0.95, 0.88) * lowerRound * mix(0.58, 1.0, lowerSeam) * 0.68 * side * lit;
  col = mix(col, lowerCol, lower);

  // The upper teeth: two big ones in the middle, a shorter one each side,
  // a pointed one, then the short ones that go back into the cheek.
  float t = abs(u) * 5.0;
  float idx = floor(t);
  float c = fract(t) - 0.5;
  float nx = c * 2.0;
  float shorter = idx < 0.5 ? 0.0 : idx < 1.5 ? 0.013 : idx < 2.5 ? 0.006 : 0.018;
  float tip = idx > 1.5 && idx < 2.5 ? 0.010 * (1.0 - abs(nx)) : 0.0;
  // The biting edge sits a little under the lip's own edge at rest, two
  // millimetres or so on a face. It was more than twice that, and since the
  // lip lifts off the teeth for most sounds while the teeth stay with the
  // skull, a talking mouth showed long teeth hanging half way down it.
  float edge = 0.034 - 0.030 * x * x - shorter + tip - 0.022 * pow(abs(nx), 3.5);
  float upper = (1.0 - smoothstep(edge - soft, edge + soft * 0.4, yu)) * (1.0 - smoothstep(0.80, 0.97, ax));
  // 0 at the gum, 1 at the biting edge.
  float down = clamp((yu - (edge - 0.165)) / 0.165, 0.0, 1.0);
  float seam = smoothstep(0.0, mix(0.03, 0.12, smoothstep(0.78, 1.0, down)), 0.5 - abs(c));
  float roundShade = 0.84 + 0.16 * sqrt(max(0.0, 1.0 - nx * nx * 0.86));
  vec3 enamel = mix(u_teeth * vec3(1.0, 0.95, 0.85), u_teeth, smoothstep(0.1, 0.6, down));
  enamel = mix(enamel, enamel * vec3(0.90, 0.93, 0.97), smoothstep(0.86, 1.0, down));
  float shine = 0.13 * exp(-pow((nx + 0.22) / 0.30, 2.0)) * exp(-pow((down - 0.6) / 0.2, 2.0));
  // The lip's shadow stays under the lip, wherever the teeth were put.
  float lipShade = mix(0.52, 1.0, smoothstep(-0.02, 0.045, y));
  vec3 toothCol = (enamel * roundShade * mix(0.58, 1.0, seam) + shine * u_teeth) * side * lipShade * lit;
  // Above the teeth, the gum, which shows only when the lip lifts high.
  float gumLine = edge - 0.165 - 0.014 * (1.0 - nx * nx);
  vec3 gumCol = mix(u_flesh, vec3(0.80, 0.38, 0.42), 0.5) * 0.62 * side * lipShade * lit;
  toothCol = mix(gumCol, toothCol, smoothstep(gumLine - soft, gumLine + soft, yu));
  col = mix(col, toothCol, upper);

  col *= 1.0 + (grain(gl_FragCoord.xy) - 0.5) * 0.04;
  o = vec4(col, 1.0);
}`;

// A key image's own picture, laid over the first photograph: as much of it
// as the vertex says (a_soft carries that here) times how near the face is
// to the key's shape. u_gain brings its light to the first photograph's.
const KEY_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
in float v_soft;
uniform sampler2D u_tex;
uniform vec3 u_gain;
uniform float u_alpha;
out vec4 o;
void main() {
  o = vec4(texture(u_tex, v_uv).rgb * u_gain, u_alpha * v_soft);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`The face's shader did not compile: ${log}`);
  }
  return shader;
}

function link(gl, vs, fs) {
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fs));
  // Both programs take their attributes at the same two places, so one
  // vertex array serves either.
  gl.bindAttribLocation(program, 0, "a_pos");
  gl.bindAttribLocation(program, 1, "a_uv");
  gl.bindAttribLocation(program, 2, "a_depth");
  gl.bindAttribLocation(program, 3, "a_soft");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`The face's shader did not link: ${gl.getProgramInfoLog(program)}`);
  }
  return program;
}

export function createPhotoRenderer(canvas) {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: true, depth: true, preserveDrawingBuffer: false });
  if (!gl) throw new Error("This window cannot draw the face: WebGL2 is not available.");
  const tex = link(gl, TEX_VS, TEX_FS);
  const mouth = link(gl, TEX_VS, MOUTH_FS);
  const keyed = link(gl, TEX_VS, KEY_FS);
  const uniforms = {
    texSize: gl.getUniformLocation(tex, "u_size"),
    texView: gl.getUniformLocation(tex, "u_view"),
    texSampler: gl.getUniformLocation(tex, "u_tex"),
    texBackground: gl.getUniformLocation(tex, "u_bg"),
    texFeather: gl.getUniformLocation(tex, "u_feather"),
    texSoft: gl.getUniformLocation(tex, "u_soft"),
    keySize: gl.getUniformLocation(keyed, "u_size"),
    keyView: gl.getUniformLocation(keyed, "u_view"),
    keySampler: gl.getUniformLocation(keyed, "u_tex"),
    keyGain: gl.getUniformLocation(keyed, "u_gain"),
    keyAlpha: gl.getUniformLocation(keyed, "u_alpha"),
    mouthSize: gl.getUniformLocation(mouth, "u_size"),
    mouthView: gl.getUniformLocation(mouth, "u_view"),
    mouthGap: gl.getUniformLocation(mouth, "u_gap"),
    mouthApart: gl.getUniformLocation(mouth, "u_apart"),
    mouthTeeth: gl.getUniformLocation(mouth, "u_teeth"),
    mouthFlesh: gl.getUniformLocation(mouth, "u_flesh"),
  };
  let texture = null;
  let meshes = null;
  let restGap = 0;
  // One entry for each of the face's key images, or null where its picture
  // was not given.
  let keyed_ = [];
  const made = [];

  const picture = (image) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    made.push(() => gl.deleteTexture(t));
    return t;
  };

  const still = (data, at, size) => {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, size, gl.FLOAT, false, 0, 0);
    made.push(() => gl.deleteBuffer(b));
  };

  // A key's picture on the skin's own vertices: it is drawn where the skin
  // is, so it takes the skin's positions and depths and brings only where in
  // its own picture each vertex is, and how much of it shows there.
  const over = (skin, uv, alpha, triangles) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, skin.pos);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, skin.depth);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 0, 0);
    still(uv, 1, 2);
    if (alpha) still(alpha, 3, 1);
    const index = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, triangles, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    made.push(() => {
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(index);
    });
    return { vao, count: triangles.length };
  };

  const mesh = (uv, triangles, vertices, deep = false, softness = null) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const pos = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pos);
    gl.bufferData(gl.ARRAY_BUFFER, vertices * 2 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const uvs = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, uvs);
    gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    // Only the skin has a depth of its own; what lies under it is drawn
    // first and takes the attribute's one standing value.
    const depth = deep ? gl.createBuffer() : null;
    if (depth) {
      gl.bindBuffer(gl.ARRAY_BUFFER, depth);
      gl.bufferData(gl.ARRAY_BUFFER, vertices * 4, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 0, 0);
    }
    const soft = softness ? gl.createBuffer() : null;
    if (soft) {
      gl.bindBuffer(gl.ARRAY_BUFFER, soft);
      gl.bufferData(gl.ARRAY_BUFFER, softness, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 0, 0);
    }
    const index = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, triangles, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    made.push(() => {
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(pos);
      gl.deleteBuffer(uvs);
      gl.deleteBuffer(index);
      if (depth) gl.deleteBuffer(depth);
      if (soft) gl.deleteBuffer(soft);
    });
    return { vao, pos, depth, count: triangles.length };
  };

  const release = () => {
    while (made.length) made.pop()();
    texture = null;
    meshes = null;
    keyed_ = [];
  };

  const put = (m, positions, depths) => {
    gl.bindVertexArray(m.vao);
    if (m.depth && depths) {
      gl.bindBuffer(gl.ARRAY_BUFFER, m.depth);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, depths);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, m.pos);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, positions);
    gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_SHORT, 0);
  };

  return {
    /**
     * `image` is anything texImage2D takes: an image element, a bitmap, a canvas.
     * @param keyImages one picture for each of `face.keys`, in their order
     */
    setFace(face, image, keyImages = []) {
      release();
      texture = picture(image);
      restGap = face.mouth.restGap;
      meshes = {
        skin: mesh(face.uv, face.triangles, face.count, true, face.soft),
        eyeR: mesh(face.eyes.R.uv, face.eyes.R.triangles, face.eyes.R.count),
        eyeL: mesh(face.eyes.L.uv, face.eyes.L.triangles, face.eyes.L.count),
        mouth: mesh(face.mouth.q, face.mouth.triangles, 4),
      };
      keyed_ = (face.keys ?? []).map((key, k) => {
        if (!keyImages[k]) return null;
        return {
          part: key.part,
          gain: key.gain ?? [1, 1, 1],
          texture: picture(keyImages[k]),
          layers: key.layers.map((layer) => over(meshes.skin, key.uv, layer.alpha, face.triangles)),
          fill: key.fill ? over(meshes.skin, key.uv, null, key.fill) : null,
          inside: key.inside ? mesh(key.inside.uv, key.inside.triangles, 12, false, key.inside.alpha) : null,
        };
      });
    },

    /**
     * @param view where the picture sits on the canvas, from engine/stage.js
     * @param feather how much of the picture's edge fades into the background, 0..0.5
     * @param teeth, flesh what the inside of the mouth is painted in, read off the photo
     */
    draw(pose, { background = [0, 0, 0], view = { scale: 1, x: 0, y: 0 }, feather = 0, teeth = [0.8, 0.78, 0.73], flesh = [0.6, 0.3, 0.3], photo = true } = {}) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(background[0], background[1], background[2], 1);
      gl.depthMask(true);
      gl.clearDepth(1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (!meshes || !photo) return;
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.vertexAttrib1f(2, 0);
      gl.vertexAttrib1f(3, 0);

      gl.useProgram(tex);
      gl.uniform2f(uniforms.texSize, canvas.width, canvas.height);
      gl.uniform3f(uniforms.texView, view.scale, view.x, view.y);
      gl.uniform3f(uniforms.texBackground, background[0], background[1], background[2]);
      gl.uniform1f(uniforms.texFeather, feather);
      gl.uniform1f(uniforms.texSoft, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(uniforms.texSampler, 0);
      put(meshes.eyeR, pose.eyeR);
      put(meshes.eyeL, pose.eyeL);

      gl.useProgram(mouth);
      gl.uniform2f(uniforms.mouthSize, canvas.width, canvas.height);
      gl.uniform3f(uniforms.mouthView, view.scale, view.x, view.y);
      gl.uniform1f(uniforms.mouthGap, pose.gap);
      gl.uniform1f(uniforms.mouthApart, pose.teethApart ?? 0);
      gl.uniform3f(uniforms.mouthTeeth, teeth[0], teeth[1], teeth[2]);
      gl.uniform3f(uniforms.mouthFlesh, flesh[0], flesh[1], flesh[2]);
      put(meshes.mouth, pose.mouth);

      // The inside of the mouth as the key images have it, over the painted
      // one. Each is given its share by being drawn over the ones before it
      // at that share of the total so far.
      const useKey = (key) => {
        gl.bindTexture(gl.TEXTURE_2D, key.texture);
        gl.uniform3f(uniforms.keyGain, key.gain[0], key.gain[1], key.gain[2]);
      };
      const some = keyed_.some(Boolean);
      if (some) {
        gl.useProgram(keyed);
        gl.uniform2f(uniforms.keySize, canvas.width, canvas.height);
        gl.uniform3f(uniforms.keyView, view.scale, view.x, view.y);
        gl.uniform1i(uniforms.keySampler, 0);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        let shown = 0;
        keyed_.forEach((key, k) => {
          const share = pose.shares[k] ?? 0;
          if (!key?.inside || !(share > 0)) return;
          shown += share;
          useKey(key);
          gl.uniform1f(uniforms.keyAlpha, share / shown);
          put(key.inside, pose.keys[k].inside);
        });
        gl.disable(gl.BLEND);
        gl.bindTexture(gl.TEXTURE_2D, texture);
      }

      // The skin is the one layer with depth. A turn of the head carries the
      // far side of the nose and the far cheek behind nearer skin: drawn
      // flat, in the order the triangles come, that is a smear. With depth
      // the nearer skin covers it, and a triangle that has turned its back
      // is not drawn at all, which leaves the silhouette to the skin in
      // front of it.
      gl.useProgram(tex);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.frontFace(gl.CCW);
      // Only once the lips have parted further than the photograph had
      // them: at rest every pixel is the photograph's own.
      gl.uniform1f(uniforms.texSoft, 0.8 * Math.min(1, Math.max(0, (pose.gap - restGap) / 0.05)));
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      put(meshes.skin, pose.skin, pose.depth);

      // The key images' own pictures of the skin, over the first photograph
      // on the same vertices. Mouth shapes share the mouth between them, so
      // each is drawn at its weight out of what the later ones leave.
      if (some) {
        gl.useProgram(keyed);
        const draw = (m, alpha, from = 0, count = m.count) => {
          if (!(alpha > 0.002)) return;
          gl.uniform1f(uniforms.keyAlpha, Math.min(1, alpha));
          gl.bindVertexArray(m.vao);
          gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, from * 2);
        };
        let later = 0;
        for (let k = keyed_.length - 1; k >= 0; k--) {
          if (keyed_[k]?.part === "mouth") later += pose.keys[k].weights[0];
        }
        keyed_.forEach((key, k) => {
          if (!key) return;
          const weights = pose.keys[k].weights;
          useKey(key);
          if (key.part === "mouth") {
            later -= weights[0];
            draw(key.layers[0], weights[0] / Math.max(1e-4, 1 - later));
            return;
          }
          key.layers.forEach((layer, l) => draw(layer, weights[l]));
          if (key.fill) {
            // The sliver between the lids, which only a nearly shut eye has.
            gl.disable(gl.CULL_FACE);
            gl.vertexAttrib1f(3, 1);
            const per = key.fill.count / key.layers.length;
            key.layers.forEach((_, l) => draw(key.fill, weights[l] ** 3, l * per, per));
            gl.vertexAttrib1f(3, 0);
            gl.enable(gl.CULL_FACE);
          }
        });
      }
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(null);
    },

    dispose() {
      release();
      gl.deleteProgram(tex);
      gl.deleteProgram(mouth);
      gl.deleteProgram(keyed);
    },
  };
}
