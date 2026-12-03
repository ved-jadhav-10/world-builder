/*
 * The painting: paper, watercolour wash and painted relief, drawn by one WebGL2 fragment shader
 * from the height texture (A) and the coast / ground-type texture (B). The ink layer (a 2D
 * canvas) is laid over it in the same shader so that ink sits in the paper's grain.
 */
import { GW, GH } from './terrain.js';
import { PIGMENT_ORDER, absorbances } from './palettes.js';

const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uA;      // height, d/dx, d/dy, cavity
uniform sampler2D uB;      // signed distance to coast (inland +), forest, marsh, dry
uniform sampler2D uInkTex;
uniform vec2 uRes;
uniform vec2 uCenter;
uniform float uZoom;       // pixels per world unit
uniform float uInk;        // 0..1
uniform float uColour;     // 0..1
uniform float uDetail;     // 0 far .. 1 near: fine relief, contours, canopy
uniform float uRelief;     // strength of the painted relief
uniform float uBaseRelief; // share of the broad relief (the 3D bake leaves it to the lights)
uniform float uSunAz;      // radians, 0 = light from the north-west
uniform vec3 uPaper;
uniform vec3 uPaperEdge;
uniform vec3 uContour;
uniform vec3 uInkCol;
uniform vec3 uAbs[12];
uniform float uSnow;
uniform float uNight;
uniform float uGrain;
uniform vec2 uSheet;

out vec4 outColor;

const ivec2 GRID = ivec2(${GW}, ${GH});
const float CELL = 2.0;
const float K_RELIEF = 85.0;

// pigment indices
const int GRASS = 0, FOREST = 1, MARSH = 2, OCHRE = 3, SIENNA = 4, ROCK = 5, SAND = 6;
const int SEA_SHALLOW = 7, SEA_MID = 8, SEA_DEEP = 9, SHADOW = 10, WARM = 11;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = hash12(i), b = hash12(i + vec2(1, 0)), c = hash12(i + vec2(0, 1)), d = hash12(i + vec2(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
vec3 noised(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  float a = hash12(i), b = hash12(i + vec2(1, 0)), c = hash12(i + vec2(0, 1)), d = hash12(i + vec2(1, 1));
  float k1 = b - a, k2 = c - a, k4 = a - b - c + d;
  return vec3(a + k1 * u.x + k2 * u.y + k4 * u.x * u.y, du * (vec2(k1, k2) + k4 * u.yx));
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(17.3, -9.1); a *= 0.5; }
  return s / 0.9375;
}

// Paper grain that keeps a roughly constant size on the screen: three octave levels cross-fade as
// the zoom changes, so the pigment never turns into sub-pixel static or into blur.
float grainLevel(vec2 p, float j) { return vnoise(p * exp2(j) * 0.93 + vec2(j * 7.3, j * 3.1)) - 0.5; }
float grain(vec2 p, float shift) {
  float l = log2(uZoom) - shift;
  float j = floor(l), f = l - j;
  float v = grainLevel(p, j - 1.0) * (1.0 - f) + grainLevel(p, j) + grainLevel(p, j + 1.0) * f;
  return v / sqrt((1.0 - f) * (1.0 - f) + 1.0 + f * f) * 2.2;
}

vec4 fetchTex(sampler2D tex, vec2 p) {
  vec2 t = p / CELL - 0.5;
  vec2 f = fract(t);
  ivec2 i0 = ivec2(floor(t));
  ivec2 lo = clamp(i0, ivec2(0), GRID - 1);
  ivec2 hi = clamp(i0 + 1, ivec2(0), GRID - 1);
  vec4 a = texelFetch(tex, ivec2(lo.x, lo.y), 0);
  vec4 b = texelFetch(tex, ivec2(hi.x, lo.y), 0);
  vec4 c = texelFetch(tex, ivec2(lo.x, hi.y), 0);
  vec4 d = texelFetch(tex, ivec2(hi.x, hi.y), 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Eroded, ridged fine detail with its own slope.
vec3 detailNoise(vec2 p0, float ridge) {
  float a = 1.0, f = 0.0;
  vec2 d = vec2(0.0), g = vec2(0.0);
  mat2 R = mat2(1.0);
  const mat2 M = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    vec3 n = noised(R * p0 + vec2(float(i) * 11.7, float(i) * 5.3));
    float s = 2.0 * n.x - 1.0;
    float rv = 1.0 - abs(s);
    vec2 drv = -sign(s) * 2.0 * n.yz;
    float val = mix(n.x, rv, ridge);
    vec2 dval = mix(n.yz, drv, ridge);
    vec2 d0 = transpose(R) * dval;
    d += a * d0;
    float damp = 1.0 / (1.0 + dot(d, d) * 0.12);
    f += a * val * damp;
    g += a * d0 * damp;
    a *= 0.42;
    R = M * R * 2.0;
  }
  return vec3(f / 1.72, g / 1.72);
}

float cellNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  float md = 8.0;
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = hash22(i + g);
      vec2 r = g + o - f;
      md = min(md, dot(r, r));
    }
  return sqrt(md);
}

// The dark line where a wash dried, as a narrow ring around a threshold.
float ring(float v, float t, float w) {
  float x = (v - t) / max(w, 1e-5);
  return exp(-x * x);
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec2 p = uCenter + vec2(frag.x - 0.5 * uRes.x, 0.5 * uRes.y - frag.y) / uZoom;
  float px = 1.0 / uZoom;
  vec2 uv = frag / uRes;

  float gf = grain(p, 0.0);          // paper tooth, 1 to 2 px
  float gr = grain(p + 13.1, 0.9);   // pigment mottling, 2 to 4 px
  float gr2 = grain(p + 91.7, 2.5);  // soft clouds of pigment, 5 to 10 px
  // A moonlit chart is calm: the mottling is turned right down.
  float calm = mix(1.0, 0.22, uNight);
  gr *= calm;
  gr2 *= calm;
  gf *= mix(1.0, 0.5, uNight);

  // ---- paper
  vec2 q = abs(p - uSheet * 0.5) / (uSheet * 0.5);
  float r = max(q.x, q.y);
  float age = smoothstep(0.80, 1.18, r);
  float mottle = fbm(p * 0.0035 + 4.0) - 0.5;
  float blot = smoothstep(0.62, 0.8, fbm(p * 0.0075 + 21.0));
  vec3 paper = mix(uPaper, uPaperEdge, age * 0.6 + blot * 0.07);
  paper *= 1.0 + mottle * 0.09 + gf * 0.02 * uGrain + gr * 0.012 * uGrain + gr2 * 0.01 * uGrain;
  paper *= vec3(1.0 + gf * 0.006, 1.0, 1.0 - gr * 0.012 * uGrain);

  // ---- terrain samples
  vec4 A = fetchTex(uA, p);
  vec4 B = fetchTex(uB, p);
  float h0 = A.r;
  float coastWobble = (vnoise(p * 0.07 + 3.7) - 0.5) * 2.2 * px + (vnoise(p * 0.45 + 1.3) - 0.5) * 0.8 * px;
  float sd = B.r + coastWobble;
  float landA = smoothstep(-0.55 * px, 0.55 * px, sd);

  float g = uColour;
  float dens = mix(0.30, 1.32, pow(g, 0.85));
  float vary = mix(1.0, 0.3, uNight);
  float flow = 1.0 + 0.26 * vary * (fbm(p * 0.0085 + 12.0) - 0.5) * 2.0;
  float flow2 = 1.0 + 0.16 * vary * (fbm(p * 0.028 + 3.0) - 0.5) * 2.0;

  // ---------------------------------------------------------------- sea
  vec3 seaAbs = vec3(0.0);
  {
    float s = max(-sd, 0.0);
    float warp = (fbm(p * 0.016 + 31.0) - 0.5) * 22.0 + (fbm(p * 0.07 + 5.0) - 0.5) * 5.0;
    float sw = s + warp;
    float t = smoothstep(0.0, 430.0, sw);
    // A shelf of turquoise along the coast with a dried edge, over a graded wash that deepens to indigo.
    float bleed1 = 6.0 + 18.0 * vnoise(p * 0.011 + 2.0);
    float e1 = 46.0;
    float shelf = 1.0 - smoothstep(e1 - bleed1, e1 + bleed1, sw);
    float ring1 = ring(sw, e1 - bleed1 * 0.3 - 1.6 * px, 1.8 * px + bleed1 * 0.14) * (1.0 - smoothstep(8.0, 22.0, bleed1)) * step(1.0, sw);
    float bleed2 = 10.0 + 22.0 * vnoise(p * 0.009 + 17.0);
    float e2 = 132.0;
    float step2 = smoothstep(e2 - bleed2, e2 + bleed2, sw);
    float ring2 = ring(sw, e2 - bleed2 * 0.3 - 1.4 * px, 1.6 * px + bleed2 * 0.1) * (1.0 - smoothstep(10.0, 26.0, bleed2));
    float halo = smoothstep(0.0, 3.2 * px + 1.2, s) * 0.45 + 0.55;
    float cloud = 1.0 + 0.16 * (fbm(p * 0.006 + 50.0) - 0.5) * 2.0;
    float sg = 1.0 + 0.1 * gf + 0.16 * gr + 0.2 * gr2;
    seaAbs += uAbs[SEA_SHALLOW] * (0.34 * (1.0 - t) + shelf * 0.62 + ring1 * 0.22);
    seaAbs += uAbs[SEA_MID] * (0.74 * smoothstep(0.02, 0.5, t) * (1.0 - 0.55 * smoothstep(0.5, 1.0, t)) + step2 * 0.1 + ring2 * 0.08);
    seaAbs += uAbs[SEA_DEEP] * (1.0 * smoothstep(0.26, 1.0, t));
    seaAbs *= dens * flow * flow2 * cloud * sg * halo;
  }

  // ---------------------------------------------------------------- land
  vec3 landAbs = vec3(0.0);
  vec3 shadowAbs = vec3(0.0);
  float lit = 0.0;
  float shd = 0.0;
  float Ht = h0;
  float ctLine = 0.0;
  float ctInk = 0.0;
  float hatch = 0.0;
  float coolAmt = 0.0;
  float snowOut = 0.0;
  if (landA > 0.0) {
    // Fine relief: grows with zoom, strongest in the mountains.
    vec3 dn = vec3(0.5, 0.0, 0.0);
    float ridgeMix = smoothstep(0.32, 0.62, h0);
    float amp = uDetail * 0.034 * (0.35 + 0.65 * smoothstep(0.18, 0.6, h0)) * smoothstep(0.012, 0.2, h0);
    vec2 detailGrad = vec2(0.0);
    if (amp > 0.0004) {
      dn = detailNoise(p * 0.043, ridgeMix);
      Ht = h0 + (dn.x - 0.5) * amp;
      detailGrad = dn.yz * 0.043 * amp;
    }
    vec2 slopeV = A.gb * uBaseRelief + detailGrad;
    float slope = length(slopeV) * K_RELIEF;
    vec3 n = normalize(vec3(-slopeV * K_RELIEF, 1.0));
    float ca = cos(uSunAz), sa = sin(uSunAz);
    vec3 L0 = normalize(vec3(-0.56, -0.56, 0.62));
    vec3 L = vec3(L0.x * ca - L0.y * sa, L0.x * sa + L0.y * ca, L0.z);
    float shade = dot(n, L) - L.z;
    float haze = mix(0.5, 1.0, smoothstep(0.0, 0.5, h0));
    lit = smoothstep(0.02, 0.5, shade) * haze * uRelief;
    shd = smoothstep(0.0, 0.62, -shade) * mix(0.65, 1.0, haze) * uRelief;

    // Where the colours lie. The hypsometric edges wander like a brush would.
    float wander = (fbm(p * 0.012 + 8.0) - 0.5) * 0.12 + (fbm(p * 0.05 + 2.0) - 0.5) * 0.04;
    float e = h0 + wander;
    float forest = B.g, marsh = B.b, dry = B.a;
    float wGrass = 1.0 - smoothstep(0.13, 0.30, e);
    float wOchre = smoothstep(0.15, 0.33, e) * (1.0 - smoothstep(0.50, 0.70, e));
    float wSienna = smoothstep(0.34, 0.52, e) * (1.0 - smoothstep(0.64, 0.84, e));
    float steep = smoothstep(2.2, 5.0, slope) * smoothstep(0.22, 0.5, h0);
    float wRock = smoothstep(0.54, 0.74, e) + steep * 0.8;
    float snow = smoothstep(uSnow, uSnow + 0.075, e + (dn.x - 0.5) * 0.05 * uDetail);
    snowOut = snow;

    float canopy = 1.0;
    float stripe = 1.0;
    if (uDetail > 0.04) {
      float c = cellNoise(p / 3.4 + 7.0);
      canopy = 1.0 + uDetail * 0.55 * (smoothstep(0.1, 0.62, c) - 0.55) * smoothstep(0.2, 0.8, forest);
      float st = vnoise(vec2(p.x * 0.2, p.y * 1.5));
      stripe = 1.0 + uDetail * 0.5 * (st - 0.5) * smoothstep(0.2, 0.8, marsh);
    }
    float dunes = 1.0 + uDetail * 0.28 * (sin(dot(p, vec2(0.42, 0.21)) + 7.0 * fbm(p * 0.012)) * 0.5) * dry;

    float notWood = (1.0 - forest) * (1.0 - marsh) * (1.0 - dry);
    float dGrass = wGrass * notWood * 0.95;
    float dForest = forest * (wGrass + wOchre * 0.7 + 0.15) * 1.0 * canopy;
    float dMarsh = marsh * wGrass * 0.95 * stripe;
    float dSand = dry * (wGrass + wOchre * 0.9 + 0.1) * 0.85 * dunes;
    float dOchre = wOchre * 0.78 * (1.0 - forest * 0.75) * (1.0 - dry * 0.6);
    float dSienna = wSienna * 0.55;
    float dRock = wRock * 0.8;
    landAbs += uAbs[GRASS] * dGrass + uAbs[FOREST] * dForest + uAbs[MARSH] * dMarsh + uAbs[SAND] * dSand;
    landAbs += uAbs[OCHRE] * dOchre + uAbs[SIENNA] * dSienna + uAbs[ROCK] * dRock;
    // The lowland wash is never quite even: a yellower pool here, a bluer one there.
    float yellow = smoothstep(0.42, 0.66, fbm(p * 0.0062 + 61.0));
    float bluer = smoothstep(0.5, 0.72, fbm(p * 0.0075 + 77.0));
    landAbs += (uAbs[OCHRE] * 0.3 * yellow - uAbs[GRASS] * 0.16 * bluer + uAbs[SEA_SHALLOW] * 0.12 * bluer) * wGrass * notWood;

    // Pools where a wash dried: at the edges between the washes.
    float gw = max(length(A.gb) * px * 1.3, 0.0004);
    float broken = smoothstep(0.25, 0.6, vnoise(p * 0.06 + 14.0));
    float rg = (ring(e, 0.235, gw) * 0.20 + ring(e, 0.47, gw) * 0.2 + ring(e, 0.67, gw) * 0.26) * broken;
    landAbs += uAbs[OCHRE] * rg * 0.55 + uAbs[SIENNA] * rg * 0.5;
    float fe = ring(forest, 0.5, max(fwidth(forest) * 1.3, 0.001)) * 0.35;
    landAbs += uAbs[FOREST] * fe * 0.5;

    // Land colour is a sum of glazes; bright slopes thin them and add a warm glaze.
    // Granulation settles down as the brush gets closer: soft clouds stay, the speckle goes.
    float granAmt = 0.5 * (dGrass + dMarsh) + 1.0 * (dOchre + dSienna + dRock + dSand) + 0.7 * dForest;
    float nearCalm = mix(1.0, 0.4, uDetail);
    float granW = 1.0 + (gr * 0.24 * nearCalm + gr2 * 0.3 * mix(1.0, 0.7, uDetail) + gf * 0.1 * nearCalm) * (granAmt / (dGrass + dMarsh + dOchre + dSienna + dRock + dSand + dForest + 0.05));
    landAbs *= (1.0 - 0.42 * lit);
    landAbs *= 1.0 - snow * 0.93;
    landAbs *= (1.0 + 0.36 * vary * (fbm(p * 0.0085 + 12.0) - 0.5) * 2.0) * flow2 * granW;

    // The shore: pigment pools along the coast, with a pale margin just inside it.
    float inland = max(sd, 0.0);
    float rim = (exp(-inland / (2.4 * px + 1.0)) * 0.45 + exp(-inland / (9.0 * px + 4.0)) * 0.14) * mix(1.0, 0.3, uNight);
    landAbs += (uAbs[GRASS] * 0.7 + uAbs[OCHRE] * 0.3) * rim * (1.0 - snow);

    landAbs *= dens;

    // Painted relief: a warm glaze on the lit slopes, and (after the wash is laid down) a cool,
    // translucent shadow glaze on the far side.
    float cav = A.a * smoothstep(0.02, 0.14, h0);
    float cavHigh = smoothstep(0.1, 0.3, h0);
    coolAmt = shd * 0.95 + clamp(-cav * 8.0, 0.0, 1.0) * 0.22 * cavHigh * uRelief;
    coolAmt += smoothstep(1.8, 4.5, slope) * 0.08 * uRelief;
    coolAmt *= mix(0.55, 1.0, g) * mix(0.65, 1.0, cavHigh);
    // The glaze breathes a little (soft clouds of pigment, no speckle).
    coolAmt *= 1.0 + gr2 * 0.1 + gr * 0.04 * (1.0 - uDetail);
    shadowAbs += uAbs[WARM] * (lit * 0.34 + clamp(cav * 10.0, 0.0, 1.0) * 0.12 * uRelief) * mix(0.7, 1.0, g);

    // Ink at close range. The Ink slider decides how much of it comes back.
    float ik = pow(smoothstep(0.08, 1.0, uInk), 1.4);
    if (uDetail > 0.05) {
      float ct = Ht / 0.03;
      float w = fwidth(ct);
      float tri = abs(fract(ct - 0.5) - 0.5);
      float line = 1.0 - smoothstep(0.0, 1.0, tri / max(w * (0.8 + 0.7 * ik), 0.0001));
      line *= 1.0 - smoothstep(0.35, 0.8, w);
      float it = Ht / 0.12;
      float wi = fwidth(it);
      float tri2 = abs(fract(it - 0.5) - 0.5);
      float line2 = 1.0 - smoothstep(0.0, 1.0, tri2 / max(wi * (1.1 + 1.7 * ik), 0.0001));
      line2 *= 1.0 - smoothstep(0.35, 0.8, wi);
      float lowland = smoothstep(0.012, 0.05, h0);
      ctLine = (line * (0.06 + 0.5 * ik) + line2 * (0.16 + 0.8 * ik)) * lowland * uDetail * (1.0 - snow * 0.4);
      ctInk = ik;

      // Hachures: short engraver's ticks down the slopes, one per cell, along the fall line. They
      // lean on the shadowed side and on steep ground, and they only appear with the ink.
      if (uInk > 0.08 && uDetail > 0.3) {
        const float S = 4.4;
        vec2 ci = floor(p / S);
        float acc = 0.0;
        float lw = px * (0.6 + 0.5 * ik);
        for (int oy = -1; oy <= 1; oy++)
          for (int ox = -1; ox <= 1; ox++) {
            vec2 cell = ci + vec2(float(ox), float(oy));
            vec2 hj = hash22(cell + 3.7);
            vec2 cc = (cell + 0.2 + 0.6 * hj) * S;
            vec4 Ac = fetchTex(uA, cc);
            float gl = length(Ac.gb);
            float sl = gl * K_RELIEF;
            vec2 dir = Ac.gb / max(gl, 1e-6);
            vec3 nc = normalize(vec3(-Ac.gb * K_RELIEF, 1.0));
            float shc = dot(nc, L) - L.z;
            float hc = Ac.r;
            float want = smoothstep(0.25, 1.5, sl) * smoothstep(0.1, 0.3, hc);
            want *= 0.18 + 0.82 * smoothstep(0.02, -0.14, shc);
            float gate = hash12(cell * 1.7 + 11.0);
            if (gate < want * (0.08 + 1.5 * ik) * smoothstep(0.08, 0.3, uInk)) {
              float len = S * (1.0 + 0.9 * hj.x) * (0.55 + 0.45 * smoothstep(0.9, 3.5, sl));
              vec2 rp = p - cc;
              float along = dot(rp, dir);
              float across = dot(rp, vec2(-dir.y, dir.x));
              float taper = 1.0 - 0.6 * smoothstep(0.0, 1.0, (along / len + 0.5));
              float dd = length(vec2(max(abs(along) - 0.5 * len, 0.0), across));
              acc = max(acc, (1.0 - smoothstep(0.0, 1.0, dd / (lw * taper + 1e-4))) * (0.55 + 0.45 * ik));
            }
          }
        hatch = acc * uDetail * (1.0 - snow * 0.7) * smoothstep(0.012, 0.06, h0);
      }
    }
    landAbs += shadowAbs;
    // On dark paper the glazes add light, and overlapping washes would glow: cap how bright they get.
    if (uNight > 0.5) landAbs = max(landAbs, vec3(-1.05));
  }

  vec3 seaCol = paper * exp(-seaAbs);
  vec3 landCol = paper * exp(-landAbs);
  if (uNight > 0.5) landCol = mix(landCol, vec3(0.47, 0.55, 0.70), snowOut * 0.8);
  {
    // Shadow glaze: lose the warm wash's mud and lay a cool violet-grey over it, translucent.
    float cool = clamp(coolAmt, 0.0, 1.0);
    vec3 tint = exp(-uAbs[SHADOW] * 1.0);
    float lum = dot(landCol, vec3(0.3, 0.59, 0.11));
    landCol = mix(landCol, vec3(lum), 0.34 * cool);
    landCol *= mix(vec3(1.0), tint, cool * 0.8);
  }
  vec3 contourCol = mix(uContour, uInkCol, ctInk * 0.75);
  landCol = mix(landCol, contourCol, ctLine * 0.75);
  landCol = mix(landCol, mix(uInkCol, uContour, 0.25), hatch * 0.8);
  vec3 col = mix(seaCol, landCol, landA);

  // ---- outside the neat line there is only paper
  vec2 bq = abs(p - uSheet * 0.5) - (uSheet * 0.5 - 70.0);
  float bd = max(bq.x, bq.y);
  col = mix(col, paper, smoothstep(-0.5 * px, 0.5 * px, bd));

  // ---- ink and stamps from the overlay, lying in the paper's tooth
  vec4 inkv = texture(uInkTex, uv);
  float tooth = 0.88 + 0.12 * smoothstep(-0.5, 0.5, gf * 0.6 + gr * 0.4);
  col = col * (1.0 - inkv.a * tooth) + inkv.rgb * tooth;

  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    throw new Error(`Shader error: ${log}\n${source.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n')}`);
  }
  return shader;
}

export class Painter {
  constructor(canvas, terrain, { preserve = false } = {}) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: preserve });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    this.program = program;
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.uniforms = {};
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(program, i);
      this.uniforms[info.name.replace('[0]', '')] = gl.getUniformLocation(program, info.name);
    }
    const makeTex = (data, unit) => {
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, GW, GH, 0, gl.RGBA, gl.FLOAT, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.texA = makeTex(terrain.texA, 0);
    this.texB = makeTex(terrain.texB, 1);
    this.inkTex = gl.createTexture();
    gl.uniform1i(this.uniforms.uA, 0);
    gl.uniform1i(this.uniforms.uB, 1);
    gl.uniform1i(this.uniforms.uInkTex, 2);
    this.palette = null;
  }

  setPalette(palette) {
    this.palette = palette;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.uniform3fv(this.uniforms.uAbs, absorbances(palette));
    gl.uniform3fv(this.uniforms.uPaper, palette.paper);
    gl.uniform3fv(this.uniforms.uPaperEdge, palette.paperEdge);
    gl.uniform3fv(this.uniforms.uContour, palette.contour);
    gl.uniform3fv(this.uniforms.uInkCol, palette.ink);
    gl.uniform1f(this.uniforms.uSnow, palette.snowLine);
    gl.uniform1f(this.uniforms.uNight, palette.night ? 1 : 0);
    gl.uniform1f(this.uniforms.uGrain, palette.paperGrain);
  }

  uploadInk(inkCanvas) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.inkTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, inkCanvas);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  setView(v) {
    const gl = this.gl;
    const u = this.uniforms;
    gl.useProgram(this.program);
    gl.uniform2f(u.uRes, v.width, v.height);
    gl.uniform2f(u.uCenter, v.cx, v.cy);
    gl.uniform1f(u.uZoom, v.zoom);
    gl.uniform1f(u.uInk, v.ink);
    gl.uniform1f(u.uColour, v.colour);
    gl.uniform1f(u.uDetail, v.detail);
    gl.uniform1f(u.uRelief, v.relief);
    gl.uniform1f(u.uBaseRelief, v.baseRelief ?? 1);
    gl.uniform1f(u.uSunAz, v.sunAz ?? 0);
    gl.uniform2f(u.uSheet, 2400, 1600);
  }

  /** One pass over the whole canvas (or over a tile of it). */
  draw(tile) {
    const gl = this.gl;
    const t = tile || [0, 0, this.canvas.width, this.canvas.height];
    gl.viewport(t[0], t[1], t[2], t[3]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  async drawTiled(size = 768) {
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    for (let y = 0; y < h; y += size)
      for (let x = 0; x < w; x += size) {
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(x, y, Math.min(size, w - x), Math.min(size, h - y));
        gl.viewport(0, 0, w, h);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.finish();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    gl.disable(gl.SCISSOR_TEST);
  }
}

export { PIGMENT_ORDER };
