/*
 * Pigment sets. Each pigment is the colour a full-strength wash lets through (so the painting
 * multiplies paper by pigment, the way glazes stack). The night set is the reverse: pale
 * pigments on dark paper, given as the colour they should reach.
 */

const rgb = (hex) => [
  parseInt(hex.slice(1, 3), 16) / 255,
  parseInt(hex.slice(3, 5), 16) / 255,
  parseInt(hex.slice(5, 7), 16) / 255,
];

export const PIGMENT_ORDER = [
  'grass',
  'forest',
  'marsh',
  'ochre',
  'sienna',
  'rock',
  'sand',
  'seaShallow',
  'seaMid',
  'seaDeep',
  'shadow',
  'warm',
];

export const PALETTES = {
  classic: {
    name: 'Classic atlas',
    night: false,
    paper: rgb('#eee3c7'),
    paperEdge: rgb('#c9ae79'),
    ink: rgb('#1d2233'),
    inkSoft: rgb('#3a3b4a'),
    contour: rgb('#7a4f2a'),
    rubric: rgb('#a8341c'),
    waterInk: rgb('#2f4d7e'),
    roof: rgb('#c5472c'),
    pigments: {
      grass: rgb('#9dc069'),
      forest: rgb('#5d8a52'),
      marsh: rgb('#93b58f'),
      ochre: rgb('#e8b85c'),
      sienna: rgb('#b9754a'),
      rock: rgb('#9c96a6'),
      sand: rgb('#f2d590'),
      seaShallow: rgb('#a9dbd2'),
      seaMid: rgb('#58a0bd'),
      seaDeep: rgb('#2a3a82'),
      shadow: rgb('#8a9bd2'),
      warm: rgb('#f8e08a'),
    },
    snowLine: 0.8,
    treeStyle: 'round',
    paperGrain: 1,
  },
  frost: {
    name: 'Northern frost',
    night: false,
    paper: rgb('#ecebe2'),
    paperEdge: rgb('#bdbdb0'),
    ink: rgb('#1a2438'),
    inkSoft: rgb('#344256'),
    contour: rgb('#4f6075'),
    rubric: rgb('#9c3a2a'),
    waterInk: rgb('#2a4a86'),
    roof: rgb('#b8553c'),
    pigments: {
      grass: rgb('#b4c9a2'),
      forest: rgb('#5f8a82'),
      marsh: rgb('#a6c2bc'),
      ochre: rgb('#d3c7a9'),
      sienna: rgb('#a89288'),
      rock: rgb('#8c9ab8'),
      sand: rgb('#e6e2d4'),
      seaShallow: rgb('#bce4ee'),
      seaMid: rgb('#6ea6d2'),
      seaDeep: rgb('#2c4690'),
      shadow: rgb('#7f98d6'),
      warm: rgb('#f2ead2'),
    },
    snowLine: 0.36,
    treeStyle: 'fir',
    paperGrain: 0.9,
  },
  desert: {
    name: 'Desert',
    night: false,
    paper: rgb('#f2e4c2'),
    paperEdge: rgb('#d2a566'),
    ink: rgb('#2c2030'),
    inkSoft: rgb('#4a3a3c'),
    contour: rgb('#8a4a28'),
    rubric: rgb('#b03a1c'),
    waterInk: rgb('#1c5a70'),
    roof: rgb('#c8502a'),
    pigments: {
      grass: rgb('#e0c878'),
      forest: rgb('#9a9a48'),
      marsh: rgb('#7fb58c'),
      ochre: rgb('#f0b050'),
      sienna: rgb('#cc6a3e'),
      rock: rgb('#b8806c'),
      sand: rgb('#f6d890'),
      seaShallow: rgb('#98e0c8'),
      seaMid: rgb('#3aa8a8'),
      seaDeep: rgb('#1e5a7a'),
      shadow: rgb('#a88ac4'),
      warm: rgb('#fcd878'),
    },
    snowLine: 1.4,
    treeStyle: 'palm',
    paperGrain: 1.1,
  },
  night: {
    name: 'Night',
    night: true,
    // A calm moonlit chart: cool, desaturated, quiet washes under pale silver ink.
    paper: rgb('#141a2a'),
    paperEdge: rgb('#0a0d17'),
    ink: rgb('#c6d2e4'),
    inkSoft: rgb('#9aabc4'),
    contour: rgb('#7488a8'),
    rubric: rgb('#b6808f'),
    waterInk: rgb('#8cb0cf'),
    roof: rgb('#b08874'),
    // Colours reached at full strength, rather than multipliers.
    pigments: {
      grass: rgb('#2a4452'),
      forest: rgb('#223f46'),
      marsh: rgb('#2c4a50'),
      ochre: rgb('#38495a'),
      sienna: rgb('#454d62'),
      rock: rgb('#4a566e'),
      sand: rgb('#41566a'),
      seaShallow: rgb('#1f4456'),
      seaMid: rgb('#17304f'),
      seaDeep: rgb('#0b1530'),
      shadow: rgb('#0e1226'),
      warm: rgb('#e8eeff'),
    },
    snowLine: 0.82,
    treeStyle: 'round',
    paperGrain: 0.5,
  },
};

/** Absorbance for each pigment, as the shader wants it: paper * exp(-sum(density * absorbance)). */
export function absorbances(palette) {
  const out = [];
  for (const name of PIGMENT_ORDER) {
    const c = palette.pigments[name];
    let ratio;
    if (palette.night) {
      if (name === 'shadow') ratio = [0.62, 0.68, 0.82];
      else if (name === 'warm') ratio = [1.1, 1.13, 1.2];
      else ratio = c.map((v, k) => Math.min(7, Math.max(0.2, v / palette.paper[k])));
    } else ratio = c;
    for (const v of ratio) out.push(-Math.log(Math.max(0.02, v)));
  }
  return new Float32Array(out);
}

/** The colour a wash of the given density leaves on this palette's paper. */
export function washColour(palette, name, density = 1) {
  const abs = absorbances(palette);
  const i = PIGMENT_ORDER.indexOf(name) * 3;
  return palette.paper.map((p, k) => Math.min(1, p * Math.exp(-density * abs[i + k])));
}
