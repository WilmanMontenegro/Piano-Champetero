/**
 * GPU WebGL 1 GLSL fragment-shader visualizer engine.
 * Zero external dependencies, single full-screen triangle, 256x2 audio texture.
 * Reuses the existing AnalyserNode without touching pad trigger logic.
 * Code in English; user-facing labels in Spanish (es-419).
 */

const TEX_W = 256;

const VERT_SRC = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const COMMON_GLSL = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 u_res;
uniform float u_time;
uniform float u_bass;
uniform float u_mid;
uniform float u_high;
uniform float u_kick;
uniform float u_hue;
uniform sampler2D u_audio;

const float PI = 3.14159265;
const float TAU = 6.28318530;

mat2 rot2(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i + vec2(0.0, 0.0)), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = m * p * 2.02;
    a *= 0.5;
  }
  return v * 1.14;
}

float freqAt(float x) {
  return texture2D(u_audio, vec2(clamp(x, 0.0, 1.0), 0.25)).r;
}

float waveAt(float x) {
  return texture2D(u_audio, vec2(clamp(x, 0.0, 1.0), 0.75)).r * 2.0 - 1.0;
}

vec3 toneMap(vec3 col) {
  return col / (1.0 + col * 0.45);
}
`;

/** 1. Alquimia — electric 8-fold kaleidoscopic plasma + high-voltage filaments */
const FRAG_ALQUIMIA = COMMON_GLSL + `
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
  float r = length(p);
  float zoom = 1.0 - u_kick * 0.14 - u_bass * 0.06;
  p *= 2.05 * zoom;

  float t = u_time * 0.42;
  p *= rot2(t * 0.34 + u_kick * 0.22);

  // 8-axis kaleidoscope fold
  float a = atan(p.y, p.x);
  float seg = TAU / 8.0;
  a = abs(mod(a + seg * 0.5, seg) - seg * 0.5);
  vec2 kp = vec2(cos(a), sin(a)) * length(p);

  // Domain-warped FBM liquid energy (3 FBM calls total for max GPU headroom)
  vec2 q = vec2(
    fbm(kp * 1.4 + vec2(t * 0.95, -t * 0.55)),
    fbm(kp * 1.4 + vec2(-t * 0.65, t * 0.85) + vec2(5.2, 1.3))
  );
  float f = fbm(kp * 1.35 + q * (1.95 + u_mid * 0.9));

  // Electric lightning filaments + crisp laser rings
  float spec = freqAt(clamp(r * 0.72, 0.0, 0.85));
  float fil1 = 0.024 / (abs(sin(f * 11.0 - u_time * 1.35 + r * 3.8)) + 0.024);
  float fil2 = 0.018 / (abs(cos(q.x * 9.0 + kp.y * 2.8 - t * 1.9)) + 0.028);
  float arc = 0.014 / (abs(r - (0.34 + sin(a * 6.0 + u_time * 2.2) * 0.055 + spec * 0.12)) + 0.016);

  vec3 c1 = hsv2rgb(vec3(fract(u_hue + f * 0.5 + r * 0.22), 0.96, 1.0));
  vec3 c2 = hsv2rgb(vec3(fract(u_hue + 0.44 + q.y * 0.42), 0.95, 1.0));
  vec3 c3 = hsv2rgb(vec3(fract(u_hue + 0.76 - r * 0.28), 0.92, 1.0));

  vec3 col = vec3(0.012, 0.008, 0.032);
  col += c1 * pow(max(f, 0.0), 1.35) * (0.9 + u_bass * 0.95 + spec * 0.85);
  col += c2 * fil1 * (0.32 + u_mid * 0.28 + u_kick * 0.3);
  col += c3 * fil2 * (0.24 + u_high * 0.28 + spec * 0.22);
  col += vec3(0.55, 0.95, 1.0) * arc * (0.28 + u_kick * 0.45);

  // Hot electric core + shockwave ring
  float core = 0.11 / (r * r * 4.2 + 0.048);
  col += mix(hsv2rgb(vec3(fract(u_hue + 0.12), 0.65, 1.0)), vec3(1.0), 0.45) * core * (0.58 + u_kick * 0.78 + u_bass * 0.45);

  float swR = fract(u_time * 0.48) * 0.88;
  float sw = exp(-abs(r - swR) * 26.0) * (1.0 - swR / 0.88);
  col += hsv2rgb(vec3(fract(u_hue + 0.52), 0.95, 1.0)) * sw * (0.55 + u_kick * 0.8);

  col *= smoothstep(1.18, 0.16, r);
  gl_FragColor = vec4(toneMap(col), 1.0);
}
`;

/** 2. Batería — WMP Battery: smooth SDF reactor core + polar FFT crown + energy halos */
const FRAG_BATERIA = COMMON_GLSL + `
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
  float r = length(p);
  float a = atan(p.y, p.x);

  // Mirror angle cleanly for symmetric crown
  float angNorm = abs(a) / PI;
  float spec = freqAt(angNorm * 0.72);
  float wave = waveAt(angNorm);

  float coreR = 0.155 + u_bass * 0.045 + u_kick * 0.065;
  float crownOuter = coreR + 0.055 + spec * (0.25 + u_kick * 0.09) + 0.025 * sin(angNorm * 18.0 + u_time * 2.0);

  vec3 col = vec3(0.012, 0.012, 0.028);

  // Subtle ambient halo
  float n = fbm(p * 3.0 + vec2(u_time * 0.25, -u_time * 0.2));
  vec3 haloCol = hsv2rgb(vec3(fract(u_hue + n * 0.22 + angNorm * 0.35), 0.92, 1.0));
  col += haloCol * (0.09 + u_bass * 0.14) / (r * 2.2 + 0.22);

  // Smooth SDF radial crown with soft neon glow
  float bandMask = smoothstep(coreR - 0.008, coreR + 0.012, r) * smoothstep(crownOuter + 0.012, crownOuter - 0.012, r);
  float rays = 0.72 + 0.28 * cos(a * 48.0 + u_time * 0.45);
  vec3 crownCol = hsv2rgb(vec3(fract(u_hue + angNorm * 0.48 + r * 0.28), 0.95, 1.0));
  col += crownCol * bandMask * rays * (0.95 + spec * 0.9);

  // Outer glowing rim trace of crown
  float rim = exp(-abs(r - crownOuter) * 58.0);
  col += hsv2rgb(vec3(fract(u_hue + 0.12 + angNorm * 0.4), 0.75, 1.0)) * rim * (0.9 + u_kick * 0.6);

  // Two smooth rotating geometric energy rings
  vec2 q1 = rot2(u_time * 0.55) * p;
  float hex = max(abs(q1.x) * 0.866025 + abs(q1.y) * 0.5, abs(q1.y));
  float hexRing = exp(-abs(hex - (coreR * 1.16 + u_mid * 0.05)) * 72.0);
  col += hsv2rgb(vec3(fract(u_hue + 0.52), 0.9, 1.0)) * hexRing * (0.55 + u_mid * 0.65);

  vec2 q2 = rot2(-u_time * 0.72) * p;
  float oct = max(max(abs(q2.x), abs(q2.y)), (abs(q2.x) + abs(q2.y)) * 0.7071);
  float octRing = exp(-abs(oct - (coreR * 1.55 + u_kick * 0.06)) * 68.0);
  col += hsv2rgb(vec3(fract(u_hue + 0.22), 0.92, 1.0)) * octRing * (0.4 + u_high * 0.6);

  // Polar wave ring riding outside crown
  float waveR = 0.41 + wave * 0.045 + u_kick * 0.02;
  float wGlow = 0.0045 / (abs(r - waveR) + 0.0045);
  col += hsv2rgb(vec3(fract(u_hue + 0.65), 0.82, 1.0)) * wGlow * (0.42 + u_mid * 0.4);

  // Reactor orb core
  float orb = smoothstep(coreR + 0.012, coreR * 0.12, r);
  float orbRim = exp(-abs(r - coreR) * 52.0);
  col += mix(hsv2rgb(vec3(fract(u_hue), 0.92, 1.0)), vec3(1.0, 0.98, 0.94), pow(max(orb, 0.0), 1.8)) * orb * (1.0 + u_kick * 0.5);
  col += hsv2rgb(vec3(fract(u_hue + 0.08), 0.7, 1.0)) * orbRim * 0.9;

  col *= smoothstep(1.15, 0.25, r);
  gl_FragColor = vec4(toneMap(col), 1.0);
}
`;

/** 3. Nebulosa — WMP Ambience: layered volumetric FBM plasma clouds + stars */
const FRAG_NEBULOSA = COMMON_GLSL + `
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
  float r = length(p);
  float t = u_time * 0.22;

  vec2 uv1 = rot2(t * 0.35) * p * 1.9 + vec2(t * 0.7, -t * 0.4);
  vec2 uv2 = rot2(-t * 0.28) * p * 2.4 + vec2(-t * 0.5, t * 0.6);

  float d1 = fbm(uv1);
  float d2 = fbm(uv2 + d1 * 1.6);
  float d3 = fbm(p * 3.1 + d2 * 1.3 - vec2(t, t * 0.6));

  vec3 cA = hsv2rgb(vec3(fract(u_hue + d1 * 0.35), 0.9, 1.0));
  vec3 cB = hsv2rgb(vec3(fract(u_hue + 0.34 + d2 * 0.35), 0.88, 1.0));
  vec3 cC = hsv2rgb(vec3(fract(u_hue + 0.68 + d3 * 0.25), 0.84, 1.0));

  vec3 col = vec3(0.012, 0.008, 0.032);
  col += cA * pow(max(d1, 0.0), 1.8) * (0.65 + u_bass * 0.9);
  col += cB * pow(max(d2, 0.0), 2.1) * (0.72 + u_mid * 0.95);
  col += cC * pow(max(d3, 0.0), 2.6) * (0.6 + u_high * 0.95 + u_kick * 0.45);

  // Soft glowing core aura
  float spec = freqAt(clamp(r * 0.65, 0.0, 0.9));
  col += hsv2rgb(vec3(fract(u_hue + 0.14), 0.55, 1.0)) * (0.14 + u_kick * 0.35 + spec * 0.25) / (r * r * 5.0 + 0.18);

  // Crisp subtle twinkling stars
  vec2 sg = floor(p * 18.0);
  vec2 sf = fract(p * 18.0) - 0.5;
  float sh = hash21(sg);
  if (sh > 0.86) {
    float tw = 0.5 + 0.5 * sin(u_time * 3.5 + sh * 40.0);
    float sd = length(sf - (vec2(fract(sh * 13.7), fract(sh * 7.3)) - 0.5) * 0.5);
    col += vec3(0.95, 0.97, 1.0) * smoothstep(0.09, 0.0, sd) * (0.4 + tw * 0.6 + u_high * 0.5);
  }

  // Soft chromatic ring pulse on kick
  float ring = exp(-abs(r - (0.28 + u_kick * 0.22 + u_bass * 0.08)) * 22.0);
  col += hsv2rgb(vec3(fract(u_hue + 0.5), 0.85, 1.0)) * ring * (0.22 + u_kick * 0.65);

  col *= smoothstep(1.25, 0.15, r);
  gl_FragColor = vec4(toneMap(col), 1.0);
}
`;

/** 4. Túnel 3D — MilkDrop polar-projected infinite twisted neon tunnel */
const FRAG_TUNEL = COMMON_GLSL + `
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
  float r = max(length(p), 0.015);
  float a = atan(p.y, p.x);

  float depth = 0.62 / r;
  float travel = u_time * (1.25 + u_bass * 0.6) + u_kick * 0.22;
  float twist = a / TAU + depth * 0.16 * sin(u_time * 0.4) + u_time * 0.06;

  float z = depth + travel;
  float spec = freqAt(fract(twist * 2.0) * 0.65);

  // Smooth neon rings & longitudinal ribs
  float ring = pow(max(0.5 + 0.5 * cos(z * 5.2), 0.0), 10.0);
  float rib = pow(max(0.5 + 0.5 * cos(twist * TAU * 8.0), 0.0), 12.0);
  float tex = fbm(vec2(twist * 10.0, z * 0.85));

  vec3 cRing = hsv2rgb(vec3(fract(u_hue + z * 0.08), 0.92, 1.0));
  vec3 cRib = hsv2rgb(vec3(fract(u_hue + 0.45 + twist * 0.4), 0.95, 1.0));

  vec3 col = vec3(0.01, 0.01, 0.03);
  col += cRing * tex * 0.42 * (0.6 + u_mid * 0.6);
  col += cRing * ring * (0.85 + spec * 1.15 + u_kick * 0.55);
  col += cRib * rib * (0.52 + u_high * 0.65 + u_bass * 0.35);

  // Distance fog + bright warp center
  float fog = 1.0 - exp(-r * 2.8);
  col *= fog;
  col += hsv2rgb(vec3(fract(u_hue + 0.1), 0.65, 1.0)) * exp(-r * 6.5) * (0.55 + u_kick * 0.9 + u_bass * 0.45);

  gl_FragColor = vec4(toneMap(col), 1.0);
}
`;

/** 5. Picó Neón — Caribbean champeta sound-system GPU visualizer */
const FRAG_PICO = COMMON_GLSL + `
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
  float r = length(p);
  float a = atan(p.y, p.x);
  float angNorm = abs(a) / PI;

  float spec = freqAt(angNorm * 0.72);
  float wooferR = 0.155 + u_bass * 0.065 + u_kick * 0.075;

  vec3 green = vec3(0.0, 1.0, 0.52);
  vec3 yellow = vec3(1.0, 0.84, 0.0);
  vec3 red = vec3(1.0, 0.16, 0.28);

  // Tricolor Caribbean radial aura
  float swirl = 0.5 + 0.5 * sin(a * 3.0 + u_time * 1.1);
  vec3 auraCol = mix(mix(green, yellow, swirl), red, smoothstep(0.18, 0.52, r));
  vec3 col = vec3(0.018, 0.01, 0.018);
  col += auraCol * (0.14 + u_kick * 0.28 + u_bass * 0.12) / (r * 2.4 + 0.2);

  // Two crisp counter-rotating equalizer rings
  float seg1 = 0.5 + 0.5 * cos(a * 36.0 + u_time * 0.55);
  float seg2 = 0.5 + 0.5 * cos(a * 24.0 - u_time * 0.7);
  float eq1 = wooferR + 0.045 + spec * (0.18 + u_kick * 0.07);
  float eq2 = wooferR + 0.175 + freqAt(fract(angNorm + 0.25) * 0.7) * (0.14 + u_high * 0.06);

  float m1 = smoothstep(wooferR + 0.03, wooferR + 0.042, r) * smoothstep(eq1 + 0.01, eq1 - 0.01, r) * smoothstep(0.25, 0.65, seg1);
  float m2 = smoothstep(wooferR + 0.16, wooferR + 0.17, r) * smoothstep(eq2 + 0.01, eq2 - 0.01, r) * smoothstep(0.28, 0.7, seg2);

  float triIdx = fract((a + PI) / TAU * 3.0 + u_time * 0.05);
  vec3 barCol = triIdx < 0.333 ? green : (triIdx < 0.666 ? yellow : red);
  vec3 outerCol = mix(yellow, red, smoothstep(0.0, 1.0, abs(sin(a * 1.5 - u_time * 0.4))));

  col += barCol * m1 * (1.05 + spec * 0.75);
  col += outerCol * m2 * (0.85 + u_high * 0.6);

  // Outer glowing bass shock ring
  float shock = exp(-abs(r - (wooferR + 0.22 + u_kick * 0.14)) * 34.0);
  col += mix(green, yellow, 0.5 + 0.5 * sin(u_time * 2.0)) * shock * (0.35 + u_kick * 0.85);

  // Speaker cone woofer core
  float cone = smoothstep(wooferR + 0.01, 0.02, r);
  float coneRings = 0.78 + 0.22 * sin(r * 95.0 - u_time * 4.0);
  vec3 coreCol = mix(green, mix(red, yellow, smoothstep(wooferR * 0.55, 0.0, r)), smoothstep(wooferR, 0.0, r));
  col += coreCol * cone * coneRings * (0.95 + u_kick * 0.55);
  col += vec3(1.0, 0.96, 0.78) * smoothstep(wooferR * 0.32, 0.0, r) * (0.7 + u_kick * 0.6);

  col *= smoothstep(1.18, 0.24, r);
  gl_FragColor = vec4(toneMap(col), 1.0);
}
`;

/** 6. Onda Plasma — Per-pixel glowing oscilloscope with RGB chromatic dispersion */
const FRAG_ONDA_PLASMA = COMMON_GLSL + `
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 p = uv * 2.0 - 1.0;
  float aspect = u_res.x / u_res.y;
  float chroma = 0.008 + u_kick * 0.028 + u_bass * 0.01;

  vec3 col = vec3(0.012, 0.01, 0.028);

  // Soft plasma background curtain synced to spectrum
  float spec = freqAt(abs(uv.x - 0.5) * 1.45);
  float bgN = fbm(vec2(p.x * aspect * 1.4, p.y * 1.6 + u_time * 0.35));
  col += hsv2rgb(vec3(fract(u_hue + bgN * 0.35 + uv.x * 0.2), 0.88, 1.0)) * pow(max(bgN, 0.0), 2.2) * (0.28 + spec * 0.45);

  // Triple RGB chromatic oscilloscope trace sampled from u_audio row 1
  float idleAmp = 0.14 + 0.04 * sin(u_time * 2.2);
  float wR = waveAt(uv.x - chroma) * (0.55 + u_bass * 0.35) + sin(uv.x * 10.0 + u_time * 2.8) * idleAmp;
  float wG = waveAt(uv.x) * (0.55 + u_mid * 0.35) + sin(uv.x * 10.0 + u_time * 2.8 + 0.25) * idleAmp;
  float wB = waveAt(uv.x + chroma) * (0.55 + u_high * 0.35) + sin(uv.x * 10.0 + u_time * 2.8 + 0.5) * idleAmp;

  float gR = 0.014 / (abs(p.y - wR) + 0.011);
  float gG = 0.014 / (abs(p.y - wG) + 0.011);
  float gB = 0.014 / (abs(p.y - wB) + 0.011);

  col += vec3(gR, 0.0, 0.0) * (0.75 + u_kick * 0.45);
  col += vec3(0.0, gG, 0.0) * (0.75 + u_mid * 0.35);
  col += vec3(0.0, 0.0, gB) * (0.82 + u_high * 0.4);

  // Subtle mirror horizon reflection
  float eqH = spec * (0.28 + u_bass * 0.18);
  float eqBar = smoothstep(eqH + 0.015, eqH - 0.015, abs(p.y));
  col += hsv2rgb(vec3(fract(u_hue + uv.x * 0.55), 0.9, 1.0)) * eqBar * 0.18 * (0.7 + u_kick * 0.6);

  // White hot core line on green channel
  col += vec3(0.95, 0.98, 1.0) * exp(-abs(p.y - wG) * 75.0) * 0.75;

  // Vignette
  col *= smoothstep(1.35, 0.2, length(p * vec2(0.85, 1.0)));
  gl_FragColor = vec4(toneMap(col), 1.0);
}
`;

/** 7. Fuego Fluido — Turbulent procedural FBM rising fire driven by live spectrum */
const FRAG_FUEGO = COMMON_GLSL + `
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  float aspect = u_res.x / u_res.y;
  float xCenter = abs(uv.x - 0.5) * 2.0;
  float spec = freqAt(xCenter * 0.68);

  vec2 fp = vec2((uv.x - 0.5) * aspect * 2.6, uv.y * 3.1 - u_time * (1.85 + u_bass * 0.9 + u_kick * 0.6));
  float n1 = fbm(fp);
  float n2 = fbm(fp * 2.1 + vec2(n1 * 1.4, -u_time * 1.2));
  float turb = n1 * 0.62 + n2 * 0.38;

  // Tallest blaze in center, dancing tongues on sides reacting to FFT
  float heightTarget = 0.42 + (1.0 - xCenter * 0.55) * (0.28 + u_bass * 0.25 + u_kick * 0.22) + spec * 0.32;
  float flame = turb * 1.15 + (1.0 - uv.y / max(heightTarget, 0.2)) * 0.95 - 0.32;
  flame = clamp(flame, 0.0, 1.0);

  vec3 col = vec3(0.02, 0.004, 0.014);
  // Realistic fiery ramp: deep crimson -> blazing orange -> golden yellow -> hot white core
  vec3 c1 = vec3(0.55, 0.02, 0.14);
  vec3 c2 = vec3(0.98, 0.18, 0.04);
  vec3 c3 = vec3(1.0, 0.68, 0.06);
  vec3 c4 = vec3(1.0, 0.96, 0.72);

  vec3 fc = mix(col, c1, smoothstep(0.08, 0.28, flame));
  fc = mix(fc, c2, smoothstep(0.26, 0.5, flame));
  fc = mix(fc, c3, smoothstep(0.48, 0.74, flame));
  fc = mix(fc, c4, smoothstep(0.72, 0.96, flame));

  // Subtle glowing embers drifting upward
  vec2 ep = vec2(uv.x * 16.0, uv.y * 12.0 - u_time * (2.2 + u_high * 1.5));
  vec2 ei = floor(ep);
  vec2 ef = fract(ep) - 0.5;
  float eh = hash21(ei);
  if (eh > 0.9) {
    float ed = length(ef - vec2(fract(eh * 9.3) - 0.5, fract(eh * 5.7) - 0.5) * 0.5);
    fc += vec3(1.0, 0.8, 0.3) * smoothstep(0.11, 0.0, ed) * (1.0 - uv.y * 0.55) * (0.7 + u_high * 0.8);
  }

  gl_FragColor = vec4(toneMap(fc), 1.0);
}
`;

/** 8. Matriz 3D — Anti-aliased synthwave sunset + 3D perspective FFT wireframe terrain */
const FRAG_MATRIZ = COMMON_GLSL + `
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
  float horizon = 0.0;

  vec3 skyTop = vec3(0.03, 0.01, 0.10);
  vec3 skyBot = hsv2rgb(vec3(fract(u_hue + 0.88), 0.78, 0.32 + u_kick * 0.14));
  vec3 col = mix(skyBot, skyTop, smoothstep(horizon, 0.65, p.y));

  if (p.y >= horizon) {
    // Segmented synthwave sun with crisp anti-aliased edge
    float sunR = 0.28 + u_kick * 0.035 + u_bass * 0.02;
    vec2 sp = p - vec2(0.0, 0.06);
    float sd = length(sp);
    float sunMask = smoothstep(sunR + 0.008, sunR - 0.008, sd);
    vec3 sunCol = mix(vec3(1.0, 0.15, 0.52), vec3(1.0, 0.88, 0.28), smoothstep(-sunR, sunR, sp.y));
    float stripe = smoothstep(0.0, 0.15, fract(sp.y * 16.0 - u_time * 0.25) - (1.0 - smoothstep(0.16, -sunR * 0.85, sp.y)) * 0.55);
    if (sp.y > 0.06) stripe = 1.0;
    col = mix(col, sunCol * (1.0 + u_kick * 0.28), sunMask * stripe);

    // Sun halo glow
    col += vec3(1.0, 0.28, 0.62) * exp(-max(sd - sunR, 0.0) * 5.0) * 0.35 * (0.8 + u_kick * 0.5);
  } else {
    // Perspective 3D audio-reactive wireframe grid
    float depth = 0.24 / max(horizon - p.y, 0.008);
    float gx = p.x * depth * 1.15;
    float gz = depth + u_time * (1.85 + u_bass * 0.9 + u_kick * 0.7);

    float spec = freqAt(clamp(abs(p.x) * 1.1, 0.0, 0.85));
    float waveLift = spec * 0.28 * sin(gz * 1.4);

    float lineX = abs(fract(gx + 0.5) - 0.5);
    float lineZ = abs(fract(gz + waveLift + 0.5) - 0.5);
    float wLine = 0.032 + depth * 0.004;

    float grid = max(smoothstep(wLine, 0.0, lineX), smoothstep(wLine, 0.0, lineZ));
    vec3 gridCol = mix(
      hsv2rgb(vec3(fract(u_hue + 0.52), 0.95, 1.0)),
      hsv2rgb(vec3(fract(u_hue + 0.9), 0.95, 1.0)),
      clamp(abs(p.x) * 1.2, 0.0, 1.0)
    );
    float fog = exp(-depth * 0.14);
    col = mix(vec3(0.025, 0.008, 0.065), gridCol * (1.0 + u_kick * 0.45 + spec * 0.4), grid * fog);
  }

  // Horizon neon laser line
  float hGlow = exp(-abs(p.y - horizon) * 85.0);
  col += hsv2rgb(vec3(fract(u_hue + 0.52), 0.75, 1.0)) * hGlow * (1.1 + u_kick * 0.55);

  gl_FragColor = vec4(toneMap(col), 1.0);
}
`;

/** 9. Barras XP — Electric mirrored equalizer + triple-glow wave + perspective floor */
const FRAG_BARRAS_XP = COMMON_GLSL + `
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 p = uv * 2.0 - 1.0;
  float horizon = -0.18;
  vec3 col = vec3(0.01, 0.008, 0.028);

  // Electric perspective grid floor below horizon
  if (uv.y < 0.41) {
    float depth = 0.18 / max(0.41 - uv.y, 0.008);
    float gx = (uv.x - 0.5) * depth * 1.8;
    float gz = depth + u_time * (2.0 + u_bass * 1.0 + u_kick * 0.8);
    float lx = abs(fract(gx + 0.5) - 0.5);
    float lz = abs(fract(gz + 0.5) - 0.5);
    float g = max(smoothstep(0.04, 0.0, lx), smoothstep(0.04, 0.0, lz));
    col += hsv2rgb(vec3(fract(u_hue + 0.55), 0.95, 1.0)) * g * exp(-depth * 0.18) * (0.55 + u_kick * 0.55);
  }

  // Mirrored neon equalizer bars sampled directly from FFT
  float barCount = 32.0;
  float barId = floor(uv.x * barCount);
  float barLocal = fract(uv.x * barCount);
  float dist = abs((barId + 0.5) / barCount - 0.5) * 2.0;
  float raw = freqAt(dist * 0.68);
  float idle = 0.14 + 0.08 * sin(u_time * 3.0 + barId * 0.55);
  float val = max(raw, idle);
  float hTop = val * (0.68 + u_kick * 0.18);
  float barMask = smoothstep(0.14, 0.24, barLocal) * smoothstep(0.86, 0.76, barLocal);
  float yFromH = p.y - horizon;
  vec3 barCol = hsv2rgb(vec3(fract(u_hue + dist * 0.45), 0.98, 1.0));
  if (yFromH >= 0.0) {
    float fill = smoothstep(hTop + 0.02, hTop - 0.01, yFromH) * barMask;
    float cap = exp(-abs(yFromH - hTop - 0.035) * 70.0) * barMask;
    col += barCol * fill * (0.95 + val * 0.6);
    col += vec3(0.95, 0.99, 1.0) * cap * 1.15;
  } else {
    float refl = smoothstep(hTop * 0.45 + 0.02, hTop * 0.45 - 0.01, -yFromH) * barMask;
    col += barCol * refl * 0.38;
  }

  // Triple-glow electric oscilloscope wave in upper band
  float wY = 0.48 + waveAt(uv.x) * (0.34 + u_mid * 0.18) + sin(uv.x * 14.0 + u_time * 3.6) * 0.09;
  float dW = abs(p.y - wY);
  col += hsv2rgb(vec3(fract(u_hue + 0.48), 0.95, 1.0)) * (0.016 / (dW + 0.014)) * (0.85 + u_kick * 0.5);
  col += vec3(1.0) * exp(-dW * 68.0) * 0.95;

  gl_FragColor = vec4(toneMap(col), 1.0);
}
`;

/** 10. Lissajous — Electric CRT XY harmonic laser curves */
const FRAG_LISSAJOUS = COMMON_GLSL + `
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
  p *= 1.12 - u_kick * 0.1;
  float t = u_time * 0.95;
  float minD1 = 9.0;
  float minD2 = 9.0;
  float aF = 3.0;
  float bF = 2.0;

  for (int i = 0; i < 40; i++) {
    float u = float(i) / 40.0 * TAU;
    float w = waveAt(float(i) / 40.0) * 0.09;
    vec2 q1 = vec2(sin(aF * u + t + u_bass * 1.4), sin(bF * u + u_mid * 0.8)) * (0.38 + w);
    vec2 q2 = vec2(sin(2.0 * u - t * 1.2), cos(3.0 * u + u_high * 1.2)) * (0.28 - w * 0.7);
    minD1 = min(minD1, length(p - q1));
    minD2 = min(minD2, length(p - q2));
  }

  vec3 col = vec3(0.008, 0.012, 0.025);
  // Subtle CRT polar glow
  col += hsv2rgb(vec3(fract(u_hue + 0.42), 0.92, 1.0)) * 0.05 / (length(p) * 2.5 + 0.25);

  float g1 = 0.018 / (minD1 + 0.012);
  float g2 = 0.014 / (minD2 + 0.014);
  col += vec3(0.1, 1.0, 0.9) * g1 * (0.9 + u_kick * 0.65);
  col += vec3(1.0, 0.22, 0.92) * g2 * (0.85 + u_mid * 0.55);
  col += vec3(1.0) * (exp(-minD1 * 65.0) + exp(-minD2 * 65.0) * 0.7);

  col *= smoothstep(1.2, 0.25, length(p));
  gl_FragColor = vec4(toneMap(col), 1.0);
}
`;

/** 11. Estrellas — Electric 3-layer hyperspace warp starfield */
const FRAG_ESTRELLAS = COMMON_GLSL + `
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
  float r = max(length(p), 0.008);
  float a = atan(p.y, p.x);

  vec3 col = vec3(0.008, 0.008, 0.028);
  float speed = u_time * (1.2 + u_bass * 0.8) + u_kick * 0.25;

  // Radial electric warp streaks (3 depth layers)
  for (int layer = 0; layer < 3; layer++) {
    float fl = float(layer);
    float spokes = 26.0 + fl * 18.0;
    float aid = floor((a + PI) / TAU * spokes);
    float al = fract((a + PI) / TAU * spokes) - 0.5;
    float h = hash21(vec2(aid, fl * 17.3));
    float z = fract(h - speed * (0.45 + fl * 0.28));
    float radial = 0.06 + (1.0 - z) * 0.95;
    float streakLen = 0.04 + (0.08 + u_kick * 0.14 + u_bass * 0.08) * (1.0 - z);
    float along = smoothstep(radial - streakLen, radial, r) * smoothstep(radial + 0.015, radial, r);
    float across = smoothstep(0.065, 0.0, abs(al));
    float bright = along * across * (1.0 - z);
    vec3 sc = hsv2rgb(vec3(fract(u_hue + h * 0.55 + fl * 0.18), 0.88, 1.0));
    col += mix(sc, vec3(1.0), 0.4) * bright * (1.2 + u_kick * 0.9);
  }

  // Central electric nova burst
  float nova = 0.055 / (r * r * 7.0 + 0.05);
  col += hsv2rgb(vec3(fract(u_hue + 0.1), 0.6, 1.0)) * nova * (0.45 + u_kick * 0.95 + u_bass * 0.4);
  gl_FragColor = vec4(toneMap(col), 1.0);
}
`;

/** 12. Espiral — Electric hypnotic high-voltage vortex spiral */
const FRAG_ESPIRAL = COMMON_GLSL + `
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / min(u_res.x, u_res.y);
  float r = length(p);
  float a = atan(p.y, p.x);

  float spec = freqAt(clamp(r * 0.8, 0.0, 0.88));
  float arms = 4.0;
  float twist = r * (14.0 + u_mid * 4.0) - u_time * (2.6 + u_bass * 1.2 + u_kick * 0.8);
  float sp = sin(a * arms + twist);
  float bolt = 0.032 / (abs(sp) + 0.045);

  float sp2 = cos(a * 3.0 - r * 11.0 + u_time * 1.9);
  float bolt2 = 0.022 / (abs(sp2) + 0.05);

  vec3 c1 = hsv2rgb(vec3(fract(u_hue + r * 0.55 + a / TAU), 0.98, 1.0));
  vec3 c2 = hsv2rgb(vec3(fract(u_hue + 0.48 - r * 0.4), 0.96, 1.0));

  vec3 col = vec3(0.01, 0.008, 0.028);
  col += c1 * bolt * (0.42 + spec * 0.72 + u_kick * 0.35);
  col += c2 * bolt2 * (0.28 + u_high * 0.48 + u_mid * 0.25);
  col += vec3(1.0) * exp(-abs(sp) * 28.0) * (0.45 + spec * 0.5);

  // Hot vortex center
  col += hsv2rgb(vec3(fract(u_hue + 0.15), 0.55, 1.0)) * (0.06 / (r * r * 5.0 + 0.06)) * (0.55 + u_kick * 0.9);
  col *= smoothstep(1.18, 0.18, r);
  gl_FragColor = vec4(toneMap(col), 1.0);
}
`;

/** @type {Array<{ id: string, label: string, icon: string, frag: string }>} */
export const GL_PRESETS = [
  { id: 'alquimia', label: 'Alquimia', icon: 'fa-atom', frag: FRAG_ALQUIMIA },
  { id: 'bateria', label: 'Batería', icon: 'fa-burst', frag: FRAG_BATERIA },
  { id: 'nebulosa', label: 'Nebulosa', icon: 'fa-cloud', frag: FRAG_NEBULOSA },
  { id: 'barras-xp', label: 'Barras XP', icon: 'fa-chart-column', frag: FRAG_BARRAS_XP },
  { id: 'tunel', label: 'Túnel 3D', icon: 'fa-cubes', frag: FRAG_TUNEL },
  { id: 'lissajous', label: 'Lissajous', icon: 'fa-infinity', frag: FRAG_LISSAJOUS },
  { id: 'estrellas', label: 'Estrellas', icon: 'fa-star', frag: FRAG_ESTRELLAS },
  { id: 'pico-neon', label: 'Picó Neón', icon: 'fa-compact-disc', frag: FRAG_PICO },
  { id: 'espiral', label: 'Espiral', icon: 'fa-fan', frag: FRAG_ESPIRAL },
  { id: 'onda-plasma', label: 'Onda Plasma', icon: 'fa-wave-square', frag: FRAG_ONDA_PLASMA },
  { id: 'fuego', label: 'Fuego Fluido', icon: 'fa-fire', frag: FRAG_FUEGO },
  { id: 'matriz', label: 'Matriz 3D', icon: 'fa-border-all', frag: FRAG_MATRIZ },
];

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.error('[gl-visualizer] Shader compile error:', gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

/**
 * Create the WebGL GPU visualizer engine.
 * Returns null if WebGL is unavailable so caller can fall back to Classic 2D.
 * @param {HTMLCanvasElement} canvas
 * @param {AnalyserNode} analyser
 */
export function createGlEngine(canvas, analyser) {
  if (!canvas || !analyser) return null;

  /** @type {WebGLRenderingContext | null} */
  const gl = canvas.getContext('webgl', {
    antialias: false,
    alpha: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  if (!gl) return null;

  const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  if (!vert) return null;

  // Single full-screen triangle covers clip space with zero diagonal seam
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

  // 256x2 LUMINANCE texture: row 0 = FFT spectrum, row 1 = time-domain waveform
  const texData = new Uint8Array(TEX_W * 2);
  texData.fill(128, TEX_W); // neutral silent waveform
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, TEX_W, 2, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, texData);

  const sampleRate = analyser.context?.sampleRate || 44100;
  const binCount = analyser.frequencyBinCount;
  const binHz = (sampleRate / 2) / binCount;
  const bassEnd = Math.max(2, Math.round(140 / binHz));
  const midEnd = Math.max(bassEnd + 2, Math.round(1600 / binHz));
  const highEnd = Math.min(binCount - 1, Math.round(9000 / binHz));

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  /** @type {Map<string, { prog: WebGLProgram, loc: Record<string, WebGLUniformLocation | null>, pos: number }>} */
  const programCache = new Map();

  let bassAvg = 0;
  let lastKickAt = 0;
  let kick = 0;
  let hue = 0.82; // starts in magenta/violet alchemy neon
  let time = 1.4; // start mid-motion so first frame looks lush

  function getProgram(preset) {
    const cached = programCache.get(preset.id);
    if (cached) return cached;

    const frag = compileShader(gl, gl.FRAGMENT_SHADER, preset.frag);
    if (!frag) return null;

    const prog = gl.createProgram();
    if (!prog) {
      gl.deleteShader(frag);
      return null;
    }
    gl.attachShader(prog, vert);
    gl.attachShader(prog, frag);
    gl.linkProgram(prog);
    gl.deleteShader(frag);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error('[gl-visualizer] Program link error:', gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      return null;
    }

    const entry = {
      prog,
      pos: gl.getAttribLocation(prog, 'a_pos'),
      loc: {
        u_res: gl.getUniformLocation(prog, 'u_res'),
        u_time: gl.getUniformLocation(prog, 'u_time'),
        u_bass: gl.getUniformLocation(prog, 'u_bass'),
        u_mid: gl.getUniformLocation(prog, 'u_mid'),
        u_high: gl.getUniformLocation(prog, 'u_high'),
        u_kick: gl.getUniformLocation(prog, 'u_kick'),
        u_hue: gl.getUniformLocation(prog, 'u_hue'),
        u_audio: gl.getUniformLocation(prog, 'u_audio'),
      },
    };
    programCache.set(preset.id, entry);
    return entry;
  }

  function bandAvg(freqData, start, end) {
    let sum = 0;
    const count = Math.max(1, end - start);
    for (let i = start; i < end; i++) sum += freqData[i] || 0;
    return sum / (count * 255);
  }

  function uploadAudio(freqData, timeData) {
    const fLen = freqData.length;
    const tLen = timeData.length;
    for (let i = 0; i < TEX_W; i++) {
      texData[i] = freqData[Math.floor((i * fLen) / TEX_W)] || 0;
      texData[TEX_W + i] = timeData[Math.floor((i * tLen) / TEX_W)] || 128;
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEX_W, 2, gl.LUMINANCE, gl.UNSIGNED_BYTE, texData);
  }

  function render(preset, freqData, timeData, idle) {
    const entry = getProgram(preset);
    if (!entry) return false;

    const w = canvas.width;
    const h = canvas.height;
    if (w < 2 || h < 2) return false;

    const bass = bandAvg(freqData, 0, bassEnd);
    const mid = bandAvg(freqData, bassEnd, midEnd);
    const high = bandAvg(freqData, midEnd, highEnd);
    const energy = bass * 0.5 + mid * 0.32 + high * 0.18;
    const reduced = reducedMotionQuery.matches;

    bassAvg = bassAvg * 0.88 + bass * 0.12;
    const now = performance.now();
    if (!idle && bass > 0.22 && bass - bassAvg > 0.08 && now - lastKickAt > 90) {
      lastKickAt = now;
      kick = Math.min(1.2, Math.max(kick, (bass - bassAvg) * 3.4 + 0.35));
      hue = (hue + (reduced ? 0.02 : 0.055)) % 1.0;
    } else {
      kick *= 0.87;
    }

    const speed = reduced ? 0.35 : 1.0;
    time += (idle ? 0.015 : 0.022 + energy * 0.032) * speed;
    hue = (hue + (idle ? 0.0007 : 0.0016 + mid * 0.004) * speed) % 1.0;

    uploadAudio(freqData, timeData);

    gl.viewport(0, 0, w, h);
    gl.useProgram(entry.prog);

    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(entry.pos);
    gl.vertexAttribPointer(entry.pos, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(entry.loc.u_audio, 0);
    gl.uniform2f(entry.loc.u_res, w, h);
    gl.uniform1f(entry.loc.u_time, time);
    gl.uniform1f(entry.loc.u_bass, bass);
    gl.uniform1f(entry.loc.u_mid, mid);
    gl.uniform1f(entry.loc.u_high, high);
    gl.uniform1f(entry.loc.u_kick, kick);
    gl.uniform1f(entry.loc.u_hue, hue);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }

  return {
    render,
    getHueDeg: () => Math.round(hue * 360) % 360,
    pulseVisual() {
      kick = Math.max(kick, 0.72);
    },
  };
}
