/*
 * The sample world's geometry, ported from apps/api/src/db/sample-map.ts as plain JS.
 * It replays the same seeded random stream, in the same order, so the islands, the mountain
 * spine, the woods, the places, the road and the sea lane land exactly where the sample puts
 * them. Only the SVG drawing is left out.
 */

export const WIDTH = 2400;
export const HEIGHT = 1600;

export function randomSource(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeIsland(random, cx, cy, radius, stretch) {
  const waves = [2, 3, 5, 8, 13].map((frequency) => ({
    frequency,
    phase: random() * Math.PI * 2,
    amount: (0.34 / Math.sqrt(frequency)) * (0.6 + random() * 0.8),
  }));
  const steps = Math.max(40, Math.round(radius / 3.2));
  const outline = [];
  for (let i = 0; i < steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    let r = radius;
    for (const wave of waves)
      r += radius * wave.amount * Math.sin(angle * wave.frequency + wave.phase);
    r = Math.max(radius * 0.38, r);
    outline.push([cx + Math.cos(angle) * r * stretch, cy + Math.sin(angle) * r]);
  }
  return { cx, cy, outline };
}

export function insidePolygon(pts, x, y) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function spot(island, along, inland) {
  const p = island.outline[Math.floor(along * island.outline.length) % island.outline.length];
  return [p[0] + (island.cx - p[0]) * inland, p[1] + (island.cy - p[1]) * inland];
}

export function buildWorld(seed = 20261114) {
  const random = randomSource(seed);
  const kaldor = makeIsland(random, 1040, 800, 430, 1.35);
  const others = [
    makeIsland(random, 1930, 420, 150, 1.2),
    makeIsland(random, 2060, 980, 120, 1.0),
    makeIsland(random, 1790, 1290, 95, 1.4),
    makeIsland(random, 330, 330, 110, 1.25),
    makeIsland(random, 290, 1220, 135, 0.95),
    makeIsland(random, 1810, 640, 58, 1.1),
    makeIsland(random, 2180, 680, 46, 1.0),
    makeIsland(random, 740, 1445, 52, 1.5),
  ];
  const islands = [kaldor, ...others];
  const inside = (island, x, y) => insidePolygon(island.outline, x, y);
  const onLand = (x, y) => islands.some((island) => inside(island, x, y));

  // Replay the sample's random stream in order, so the later draws stay in step.
  for (let i = 0; i < 26; i++) {
    random();
    random();
    random();
    random();
  }
  for (let i = 0; i < 420; i++) {
    const x = 110 + random() * (WIDTH - 220);
    const y = 110 + random() * (HEIGHT - 220);
    if (onLand(x, y) || onLand(x + 26, y)) continue;
  }
  for (const island of islands) for (let i = 0; i < island.outline.length; i++) random();

  const ridge = [];
  for (let i = 0; i < 26; i++) {
    const t = i / 25;
    const x = kaldor.cx - 330 + t * 560 + (random() - 0.5) * 50;
    const y = kaldor.cy - 190 + Math.sin(t * Math.PI) * -70 + t * 170 + (random() - 0.5) * 60;
    if (inside(kaldor, x, y) && inside(kaldor, x, y + 40)) ridge.push([x, y]);
  }
  ridge.sort((a, b) => a[1] - b[1]);
  const peaks = [];
  for (const [x, y] of ridge) peaks.push({ x, y, s: 0.9 + random() * 0.7, island: 0 });
  const outlierPeaks = [];
  others.slice(0, 3).forEach((island, k) => {
    for (let i = 0; i < 4; i++) {
      const x = island.cx + (random() - 0.5) * 90;
      const y = island.cy + (random() - 0.5) * 60;
      if (inside(island, x, y + 14))
        outlierPeaks.push({ x, y, s: 0.7 + random() * 0.4, island: k + 1 });
    }
  });
  const woods = [];
  for (let i = 0; i < 150; i++) {
    const x = kaldor.cx - 420 + random() * 420;
    const y = kaldor.cy + 60 + random() * 260;
    if (!inside(kaldor, x, y) || !inside(kaldor, x - 24, y + 16)) continue;
    woods.push([x, y]);
  }

  const vesh = spot(kaldor, 0.06, 0.07);
  const saltmere = spot(kaldor, 0.3, 0.08);
  const road = [vesh];
  for (const along of [0.11, 0.16, 0.21, 0.26]) road.push(spot(kaldor, along, 0.16));
  road.push(saltmere);
  const lampRockIsle = others[5];
  const lampRock = [lampRockIsle.cx, lampRockIsle.cy];
  const kaldorPeak = ridge[Math.floor(ridge.length / 2)] ?? [kaldor.cx, kaldor.cy];
  const places = {
    vesh,
    eel: [vesh[0] - 26, vesh[1] + 18],
    guildHall: [vesh[0] - 6, vesh[1] - 30],
    kaldorPeak,
    northCape: spot(kaldor, 0.78, 0.06),
    saltmere,
    wreck: [others[1].cx - 150, others[1].cy - 110],
    lampRock,
  };
  const seaLane = [
    vesh,
    [vesh[0] + 90, vesh[1] - 40],
    [lampRock[0] - 70, lampRock[1] + 30],
    lampRock,
  ];
  return { islands, kaldor, others, peaks, outlierPeaks, woods, places, road, seaLane };
}
