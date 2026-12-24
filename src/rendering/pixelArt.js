// Procedural 16-bit Dark-Fantasy Pixel-Art Sprite Compiler & Atlas
// Compiles crisp 16x16, 24x24, and 32x32 sprites with dark outlines (#120e16),
// directional shading, 4-frame animations, mirrored variants, and white hit-flash caches.

import { createSeededRng, clamp } from '../core/utils.js';

const OUTLINE_COLOR = '#120e16';

const FRAME_NAME_MAP = {
  idle0: 0,
  idle1: 1,
  walk0: 2,
  walk1: 3,
};

// Cached atlases
let atlasInitialized = false;
const entityAtlas = new Map(); // key -> { frames, flipped, flash, flashFlipped, w, h }
const propAtlas = new Map();   // key -> { frames: Canvas[], w, h }
const tileAtlas = new Map();   // `${biome}:${tileKind}:${variant}` -> Canvas
const iconAtlas = new Map();   // iconKey -> Canvas (16x16)
const iconUrlCache = new Map(); // `${iconKey}:${rarityColor||''}` -> dataURL

// ============================================================================
// Low-level Canvas & Color Helpers
// ============================================================================

function createCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) ctx.imageSmoothingEnabled = false;
  return c;
}

function hexToRgb(hex) {
  if (!hex || hex[0] !== '#') return [200, 200, 200];
  const h = hex.length === 4
    ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
    : hex;
  const n = parseInt(h.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r, g, b) {
  const toH = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${toH(r)}${toH(g)}${toH(b)}`;
}

function shadeColor(hex, factor) {
  const [r, g, b] = hexToRgb(hex);
  if (factor >= 1) {
    const t = factor - 1;
    return rgbToHex(r + (255 - r) * t, g + (255 - g) * t, b + (255 - b) * t);
  }
  return rgbToHex(r * factor, g * factor, b * factor);
}

// ============================================================================
// PixelGrid Buffer & Pixel-Art Drawing Primitives
// ============================================================================

class PixelGrid {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.pixels = new Array(w * h).fill(null);
    this.emissive = new Uint8Array(w * h); // pixels that ignore shading/outline dimming
  }

  clone() {
    const g = new PixelGrid(this.w, this.h);
    g.pixels = this.pixels.slice();
    g.emissive = new Uint8Array(this.emissive);
    return g;
  }

  inBounds(x, y) {
    return x >= 0 && y >= 0 && x < this.w && y < this.h;
  }

  set(x, y, color, isEmissive = false) {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (!this.inBounds(ix, iy)) return;
    const idx = iy * this.w + ix;
    this.pixels[idx] = color;
    this.emissive[idx] = isEmissive ? 1 : 0;
  }

  get(x, y) {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (!this.inBounds(ix, iy)) return null;
    return this.pixels[iy * this.w + ix];
  }

  rect(x, y, w, h, color, isEmissive = false) {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        this.set(x + dx, y + dy, color, isEmissive);
      }
    }
  }

  hline(x, y, len, color, isEmissive = false) {
    for (let i = 0; i < len; i++) this.set(x + i, y, color, isEmissive);
  }

  vline(x, y, len, color, isEmissive = false) {
    for (let i = 0; i < len; i++) this.set(x, y + i, color, isEmissive);
  }

  line(x0, y0, x1, y1, color, isEmissive = false) {
    let ix0 = Math.round(x0);
    let iy0 = Math.round(y0);
    const ix1 = Math.round(x1);
    const iy1 = Math.round(y1);
    const dx = Math.abs(ix1 - ix0);
    const dy = Math.abs(iy1 - iy0);
    const sx = ix0 < ix1 ? 1 : -1;
    const sy = iy0 < iy1 ? 1 : -1;
    let err = dx - dy;
    while (true) {
      this.set(ix0, iy0, color, isEmissive);
      if (ix0 === ix1 && iy0 === iy1) break;
      const e2 = 2 * err;
      if (e2 > -dy) { err -= dy; ix0 += sx; }
      if (e2 < dx) { err += dx; iy0 += sy; }
    }
  }

  ellipse(cx, cy, rx, ry, color, isEmissive = false) {
    const minX = Math.floor(cx - rx - 1);
    const maxX = Math.ceil(cx + rx + 1);
    const minY = Math.floor(cy - ry - 1);
    const maxY = Math.ceil(cy + ry + 1);
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const nx = (x - cx) / Math.max(0.5, rx);
        const ny = (y - cy) / Math.max(0.5, ry);
        if (nx * nx + ny * ny <= 1.0) {
          this.set(x, y, color, isEmissive);
        }
      }
    }
  }

  mirrorLeftToRight() {
    const half = Math.floor(this.w / 2);
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < half; x++) {
        const c = this.get(x, y);
        const em = this.emissive[y * this.w + x] === 1;
        if (c !== null) {
          this.set(this.w - 1 - x, y, c, em);
        }
      }
    }
  }

  stampMatrix(rows, palette, ox = 0, oy = 0, emissiveChars = '') {
    for (let y = 0; y < rows.length; y++) {
      const row = rows[y];
      for (let x = 0; x < row.length; x++) {
        const ch = row[x];
        if (ch === '.' || ch === ' ') continue;
        const col = palette[ch];
        if (col) {
          this.set(ox + x, oy + y, col, emissiveChars.includes(ch));
        }
      }
    }
  }

  // Adds subtle top-left directional highlight and bottom-right shadow
  applyDirectionalShading(strength = 0.14) {
    const src = this.pixels.slice();
    const w = this.w;
    const h = this.h;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const c = src[idx];
        if (!c || c === OUTLINE_COLOR || this.emissive[idx]) continue;
        const upEmpty = y === 0 || !src[(y - 1) * w + x] || src[(y - 1) * w + x] === OUTLINE_COLOR;
        const leftEmpty = x === 0 || !src[y * w + (x - 1)] || src[y * w + (x - 1)] === OUTLINE_COLOR;
        const downEmpty = y === h - 1 || !src[(y + 1) * w + x] || src[(y + 1) * w + x] === OUTLINE_COLOR;
        const rightEmpty = x === w - 1 || !src[y * w + (x + 1)] || src[y * w + (x + 1)] === OUTLINE_COLOR;

        if ((upEmpty || leftEmpty) && !(downEmpty && rightEmpty)) {
          this.pixels[idx] = shadeColor(c, 1 + strength);
        } else if ((downEmpty || rightEmpty) && !(upEmpty && leftEmpty)) {
          this.pixels[idx] = shadeColor(c, 1 - strength * 1.15);
        }
      }
    }
    return this;
  }

  // Adds crisp 1px dark-fantasy outline (#120e16) around all solid pixels
  applyOutline(outlineColor = OUTLINE_COLOR) {
    const src = this.pixels.slice();
    const w = this.w;
    const h = this.h;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (src[y * w + x] !== null) continue;
        const hasNeighbor =
          (x > 0 && src[y * w + (x - 1)] !== null) ||
          (x < w - 1 && src[y * w + (x + 1)] !== null) ||
          (y > 0 && src[(y - 1) * w + x] !== null) ||
          (y < h - 1 && src[(y + 1) * w + x] !== null);
        if (hasNeighbor) {
          this.pixels[y * w + x] = outlineColor;
        }
      }
    }
    return this;
  }

  // Shift a vertical region of the sprite by (dx, dy)
  shifted(dx, dy, yMin = 0, yMax = this.h - 1) {
    const out = new PixelGrid(this.w, this.h);
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const idx = y * this.w + x;
        const c = this.pixels[idx];
        if (!c) continue;
        const em = this.emissive[idx] === 1;
        if (y >= yMin && y <= yMax) {
          out.set(x + dx, y + dy, c, em);
        } else {
          out.set(x, y, c, em);
        }
      }
    }
    return out;
  }

  toCanvas(flipX = false, solidOverride = null) {
    const canvas = createCanvas(this.w, this.h);
    const ctx = canvas.getContext('2d');
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const c = this.pixels[y * this.w + x];
        if (!c) continue;
        const dx = flipX ? (this.w - 1 - x) : x;
        ctx.fillStyle = solidOverride || c;
        ctx.fillRect(dx, y, 1, 1);
      }
    }
    return canvas;
  }
}

// ============================================================================
// Procedural 4-Frame Animation Synthesizer
// ============================================================================

function build4Frames(baseGrid, style = 'biped') {
  const w = baseGrid.w;
  const h = baseGrid.h;

  // Frame 0: Base idle
  const f0 = baseGrid.clone();

  // Frame 1: Idle breathe / pulse
  let f1;
  if (style === 'float') {
    f1 = baseGrid.shifted(0, -1, 0, h - 1);
  } else if (style === 'slime') {
    f1 = new PixelGrid(w, h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = baseGrid.get(x, y);
        if (!c) continue;
        const em = baseGrid.emissive[y * w + x] === 1;
        // Squash slightly downward
        const ny = y < h - 3 ? Math.min(h - 2, y + 1) : y;
        f1.set(x, ny, c, em);
      }
    }
  } else {
    // Upper torso breathes down 1px
    const splitY = Math.floor(h * 0.68);
    f1 = baseGrid.shifted(0, 1, 0, splitY);
  }

  // Frame 2 & 3: Walk / Stride frames
  let f2;
  let f3;
  if (style === 'float') {
    f2 = baseGrid.shifted(0, -1, 0, h - 1);
    f3 = baseGrid.shifted(0, 1, 0, h - 1);
    // Subtle lower wisp sway
    const tailY = Math.floor(h * 0.65);
    f2 = f2.shifted(-1, 0, tailY, h - 1);
    f3 = f3.shifted(1, 0, tailY, h - 1);
  } else if (style === 'slime') {
    f2 = baseGrid.shifted(0, -1, 0, h - 1);
    f3 = f1.clone();
  } else if (style === 'quadruped' || style === 'spider') {
    const legY = Math.floor(h * 0.62);
    f2 = baseGrid.shifted(0, -1, 0, legY - 1);
    f3 = baseGrid.clone();
    // Alternate left/right legs horizontally
    const midX = Math.floor(w / 2);
    for (let y = legY; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = baseGrid.get(x, y);
        if (!c) continue;
        const em = baseGrid.emissive[y * w + x] === 1;
        f2.set(x, y, null);
        f3.set(x, y, null);
        if (x < midX) {
          f2.set(x - 1, y, c, em);
          f3.set(x + 1, y, c, em);
        } else {
          f2.set(x + 1, y, c, em);
          f3.set(x - 1, y, c, em);
        }
      }
    }
  } else {
    // Biped & Boss stride: slight vertical bounce + leg alternation
    const legY = Math.floor(h * 0.74);
    const midX = Math.floor(w / 2);
    f2 = baseGrid.shifted(0, -1, 0, legY - 1);
    f3 = baseGrid.shifted(0, 0, 0, legY - 1);
    // Shift legs in opposite directions on walk0 / walk1
    for (let y = legY; y < h; y++) {
      for (let x = 0; x < w; x++) {
        f2.set(x, y, null);
        f3.set(x, y, null);
      }
    }
    for (let y = legY; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const c = baseGrid.get(x, y);
        if (!c) continue;
        const em = baseGrid.emissive[y * w + x] === 1;
        if (x < midX) {
          f2.set(x - 1, y, c, em);
          f3.set(x + 1, Math.max(legY, y - 1), c, em);
        } else {
          f2.set(x + 1, Math.max(legY, y - 1), c, em);
          f3.set(x - 1, y, c, em);
        }
      }
    }
  }

  return [f0, f1, f2, f3].map((g) => {
    g.applyDirectionalShading(0.13);
    g.applyOutline(OUTLINE_COLOR);
    return g;
  });
}

function registerEntity(key, baseGrid, animStyle = 'biped') {
  const grids = build4Frames(baseGrid, animStyle);
  const frames = grids.map((g) => g.toCanvas(false));
  const flipped = grids.map((g) => g.toCanvas(true));
  const flash = grids.map((g) => g.toCanvas(false, '#ffffff'));
  const flashFlipped = grids.map((g) => g.toCanvas(true, '#ffffff'));
  entityAtlas.set(key, {
    frames,
    flipped,
    flash,
    flashFlipped,
    w: baseGrid.w,
    h: baseGrid.h,
  });
}

function registerProp(key, grids, autoOutline = true) {
  const frames = grids.map((g) => {
    const copy = g.clone();
    if (autoOutline) {
      copy.applyDirectionalShading(0.12);
      copy.applyOutline(OUTLINE_COLOR);
    }
    return copy.toCanvas(false);
  });
  propAtlas.set(key, { frames, w: grids[0].w, h: grids[0].h });
}

function matrixGrid(rows, palette, emissiveChars = '') {
  const h = rows.length;
  const w = rows[0].length;
  const g = new PixelGrid(w, h);
  g.stampMatrix(rows, palette, 0, 0, emissiveChars);
  return g;
}

// ============================================================================
// 1. HEROES (16x16)
// ============================================================================

function buildHeroes() {
  // Berserker: horned steel helm, flowing crimson cape, dark iron plate, broad battleaxe
  registerEntity('berserker', matrixGrid([
    '................',
    '...h......h.....',
    '...hsSSSSsh.....',
    '....sSSSSs......',
    '....sfeefs....a.',
    '...rrsSSsrr..aA.',
    '..rRrSSSSaAaaAA.',
    '..rRrSiSiSaaAAa.',
    '..rRrSSSSsw..a..',
    '..rr.sGGsw......',
    '.....dDDd.......',
    '.....d..d.......',
    '....ss..ss......',
    '....dd..dd......',
    '................',
    '................',
  ], {
    h: '#e8e0cc', // horn
    s: '#6e7b8b', // dark steel
    S: '#b0bec5', // bright steel
    f: '#d9a077', // face
    e: '#ffda55', // fierce eyes
    r: '#8c1d24', // dark cape
    R: '#d9363e', // bright crimson cape
    i: '#465260', // iron chest detail
    G: '#d4a238', // gold belt buckle
    d: '#4e3528', // leather/boots
    D: '#724d38', // kilt/belt
    w: '#8d5b3c', // axe haft
    a: '#8c9ba5', // axe blade edge
    A: '#dce6ec', // axe gleam
  }, 'e'), 'biped');

  // Ranger: hooded emerald cloak, quiver on back, nimble leather armor, curved longbow
  registerEntity('ranger', matrixGrid([
    '................',
    '......gg........',
    '.....gGGg.......',
    '....gGggGg..b...',
    '...qgffeeGg..b..',
    '...q.gGGg.g..B..',
    '...qgGllGgg..Bs.',
    '....gGllGgg..Bs.',
    '....ggLLgg...B..',
    '.....dDDd...b...',
    '.....d..d..b....',
    '....dd..dd......',
    '....bb..bb......',
    '................',
    '................',
    '................',
  ], {
    g: '#1f5e3b', // dark emerald cloak
    G: '#34a85a', // bright emerald hood
    f: '#e0ad82', // face
    e: '#aef5c8', // keen eyes
    q: '#a66b38', // quiver & arrow fletching
    l: '#5e4028', // leather jerkin
    L: '#8c623d', // leather highlight
    d: '#3e2b1d', // dark leather pants
    D: '#c79b3b', // belt clasp
    b: '#7a4a24', // bow wood
    B: '#b87a42', // bow highlight
    s: '#e2e8f0', // bowstring/arrow tip
  }, 'e'), 'biped');

  // Arcanist: pointed dark-violet wizard hood/robe, golden trim, glowing arcane staff
  registerEntity('arcanist', matrixGrid([
    '................',
    '.......v........',
    '......vVv....c..',
    '.....vVVVv..cCc.',
    '....vVvvVv...c..',
    '....vveevv...w..',
    '.....vGGv...tw..',
    '....vVVVVv..tw..',
    '...vVvvGVv...w..',
    '...vVvGGVv...w..',
    '...vvVVVVv...w..',
    '...vvvGGvv...w..',
    '....vvvvv....w..',
    '.....d..d.......',
    '................',
    '................',
  ], {
    v: '#3b1d5e', // dark violet robe
    V: '#6d39a8', // royal purple robe
    e: '#67e8f9', // glowing arcane eyes
    G: '#e8b948', // gold mystic trim
    w: '#6b4730', // staff wood
    t: '#9e704c', // staff grip
    c: '#a855f7', // arcane crystal aura
    C: '#e0f2fe', // bright crystal core
    d: '#28163d', // boots
  }, 'ecC'), 'biped');
}

// ============================================================================
// 2. MONSTERS (Outskirts, Crypt, Plague, Ember, Abyss + 4 32x32 Bosses)
// ============================================================================

function buildMonsters() {
  // --- OUTSKIRTS ---
  registerEntity('goblin', matrixGrid([
    '................',
    '................',
    '................',
    '...g......g.....',
    '..ggGggggGgg....',
    '....geggeg......',
    '....gGGGGg..s...',
    '.....gGGg..sS...',
    '....ggbbgg.w....',
    '....g.bb.gw.....',
    '......bb........',
    '.....g..g.......',
    '....gg..gg......',
    '................',
    '................',
    '................',
  ], {
    g: '#3f732c',
    G: '#67ab44',
    e: '#fde047',
    b: '#6e472c',
    w: '#8a5a36',
    s: '#94a3b8',
    S: '#e2e8f0',
  }, 'e'), 'biped');

  registerEntity('wolf', matrixGrid([
    '................',
    '................',
    '................',
    '..........g..g..',
    '..........gGGg..',
    '..t......gGegG..',
    '.ttggggggGGGGw..',
    '..ggGGGGGGGGg...',
    '...gGGGGGGGg....',
    '...gGggggGGg....',
    '...gg....gg.....',
    '...g......g.....',
    '..gg......gg....',
    '................',
    '................',
    '................',
  ], {
    g: '#47505e',
    G: '#7d8899',
    t: '#333a45',
    e: '#fb923c',
    w: '#f1f5f9',
  }, 'e'), 'quadruped');

  registerEntity('bandit', matrixGrid([
    '................',
    '................',
    '.....rrrr.......',
    '....rRRRRr......',
    '....rfeefr...s..',
    '....rRRRRr..sS..',
    '...ddlllls..S...',
    '...ddllllsws....',
    '....dlLLld......',
    '.....dGGd.......',
    '.....d..d.......',
    '....dd..dd......',
    '....kk..kk......',
    '................',
    '................',
    '................',
  ], {
    r: '#8f1d24',
    R: '#dc2626',
    f: '#d6a17c',
    e: '#fef08a',
    d: '#382a24',
    l: '#594236',
    L: '#7d5f4e',
    G: '#d4a238',
    k: '#231b18',
    w: '#7c4d2b',
    s: '#94a3b8',
    S: '#e2e8f0',
  }, 'e'), 'biped');

  // Corrupted Brute (24x24)
  {
    const g = new PixelGrid(24, 24);
    // Massive hunched dark-flesh & iron shouldered brute with purple corruption veins & spiked club
    g.ellipse(11, 11, 6, 5, '#463752'); // hulking torso
    g.ellipse(11, 10, 4, 3, '#5c496b'); // chest highlight
    // Corrupted purple veins
    g.line(8, 9, 10, 13, '#c084fc', true);
    g.line(13, 8, 12, 12, '#a855f7', true);
    // Head
    g.ellipse(11, 5, 3, 2.5, '#4d3d59');
    g.set(10, 5, '#f0abfc', true);
    g.set(12, 5, '#f0abfc', true);
    // Iron horned pauldron
    g.rect(4, 7, 4, 4, '#525b66');
    g.rect(5, 7, 2, 2, '#8b96a6');
    g.line(4, 7, 3, 5, '#cbd5e1');
    // Left arm
    g.rect(4, 11, 3, 5, '#463752');
    // Right arm & huge spiked iron club
    g.rect(15, 9, 3, 5, '#463752');
    g.line(17, 13, 20, 4, '#6b4730');
    g.rect(18, 3, 4, 6, '#4b5563');
    g.set(17, 4, '#e2e8f0');
    g.set(22, 5, '#e2e8f0');
    g.set(19, 2, '#e2e8f0');
    // Belt & legs
    g.rect(7, 15, 8, 2, '#2d232e');
    g.rect(10, 15, 2, 2, '#c084fc', true);
    g.rect(6, 17, 4, 5, '#3b2e45');
    g.rect(12, 17, 4, 5, '#3b2e45');
    g.rect(6, 20, 4, 2, '#261e2c');
    g.rect(12, 20, 4, 2, '#261e2c');
    registerEntity('corrupted_brute', g, 'biped');
  }

  // --- CRYPT ---
  registerEntity('skeleton', matrixGrid([
    '................',
    '................',
    '.....bbbb.......',
    '....bBBBBb......',
    '....bkeekb...s..',
    '.....bBBb...sS..',
    '...cc.bb...sS...',
    '..cCCbbbb..w....',
    '..cCCbkbkw......',
    '..cCC.bb........',
    '...cc.bb........',
    '.....b..b.......',
    '.....b..b.......',
    '....bb..bb......',
    '................',
    '................',
  ], {
    b: '#b8b2a2',
    B: '#ece7d8',
    k: '#1f1a24',
    e: '#38bdf8',
    c: '#5c4b3c',
    C: '#8c7662',
    w: '#785032',
    s: '#8d99a6',
    S: '#dce3eb',
  }, 'e'), 'biped');

  registerEntity('skeleton_archer', matrixGrid([
    '................',
    '.....dddd.......',
    '....dBBBBd..w...',
    '....dkeekd...w..',
    '.....bBBb....W..',
    '....dbbbbd...Ws.',
    '....dbkbbd...Ws.',
    '.....dBBd....W..',
    '.....bbbb...w...',
    '.....b..b..w....',
    '.....b..b.......',
    '....bb..bb......',
    '................',
    '................',
    '................',
    '................',
  ], {
    d: '#393245',
    b: '#b8b2a2',
    B: '#ece7d8',
    k: '#1f1a24',
    e: '#4ade80',
    w: '#6e4526',
    W: '#a86c3b',
    s: '#cbd5e1',
  }, 'e'), 'biped');

  registerEntity('necromancer', matrixGrid([
    '................',
    '......kk........',
    '.....kKKk...g...',
    '....kBBBBk.gGg..',
    '....kgeegk..g...',
    '.....kKKk...w...',
    '....kKttKk..w...',
    '...kKkttKkk.w...',
    '...kKktKKk..w...',
    '...kkKttKkk.w...',
    '...kkkKKkkk.w...',
    '....kKkkKk..w...',
    '....kk..kk......',
    '................',
    '................',
    '................',
  ], {
    k: '#1d222b',
    K: '#323c4a',
    B: '#e2dcc8',
    g: '#10b981',
    G: '#a7f3d0',
    e: '#34d399',
    t: '#134e4a',
    w: '#5c4d42',
  }, 'egG'), 'biped');

  registerEntity('wraith', matrixGrid([
    '................',
    '......cc........',
    '.....cCCc.......',
    '....cCkkCc......',
    '....ckeekc......',
    '...cCCkkCCc.....',
    '..cCCcCCcCCc....',
    '..cC.cCCc.Cc....',
    '.....cCCc.......',
    '....cCCCCc......',
    '....cCccCc......',
    '...cC.cc.Cc.....',
    '...c..c...c.....',
    '................',
    '................',
    '................',
  ], {
    c: '#38bdf8',
    C: '#bae6fd',
    k: '#172554',
    e: '#f0f9ff',
  }, 'ecC'), 'float');

  // BOSS 1: Morgath, Skeletal Lich King (32x32)
  {
    const g = new PixelGrid(32, 32);
    // Flowing dark royal purple-black tattered cloak
    for (let y = 10; y <= 29; y++) {
      const spread = Math.floor((y - 10) * 0.45) + 5;
      const col = y % 3 === 0 ? '#2b193d' : '#3d2257';
      g.hline(16 - spread, y, spread * 2, col);
      // Gold mantle trim
      g.set(16 - spread, y, '#c99732');
      g.set(16 + spread - 1, y, '#c99732');
    }
    // Tattered bottom hem
    for (let x = 5; x < 27; x++) {
      if ((x % 3) === 0) g.set(x, 29, null);
      if ((x % 4) === 1) { g.set(x, 28, null); g.set(x, 29, null); }
    }
    // Ribcage & armored dark-iron shoulders
    g.ellipse(16, 15, 5, 4, '#241c2e');
    for (let ry = 13; ry <= 18; ry += 2) {
      g.hline(12, ry, 8, '#d8d2c0');
      g.set(15, ry, '#1e1626');
      g.set(16, ry, '#1e1626');
    }
    // Glowing green phylactery heart
    g.rect(15, 14, 2, 3, '#34d399', true);
    g.set(15, 15, '#d1fae5', true);
    // Spiked obsidian pauldrons
    g.rect(7, 10, 5, 4, '#475569');
    g.rect(20, 10, 5, 4, '#475569');
    g.line(7, 10, 5, 7, '#cbd5e1');
    g.line(24, 10, 26, 7, '#cbd5e1');
    // Lich Skull
    g.ellipse(16, 8, 3.5, 3, '#e8e2d0');
    g.rect(14, 10, 4, 2, '#ccc5b2');
    g.set(14, 8, '#120e16');
    g.set(18, 8, '#120e16');
    g.set(14, 8, '#34d399', true); // blazing necrotic eyes
    g.set(18, 8, '#34d399', true);
    // Golden Horned Crown
    g.hline(12, 5, 8, '#eab308');
    g.vline(12, 2, 3, '#fde047');
    g.vline(16, 1, 4, '#fde047');
    g.vline(19, 2, 3, '#fde047');
    g.set(16, 4, '#10b981', true); // crown emerald
    // Huge Curved Bone Scythe in right hand
    g.line(24, 26, 26, 5, '#b8b09c');
    g.line(25, 26, 27, 5, '#8c8370');
    // Scythe blade arcing overhead
    g.line(26, 5, 18, 3, '#cbd5e1');
    g.line(25, 6, 17, 4, '#94a3b8');
    g.line(18, 3, 13, 6, '#34d399', true);
    g.line(19, 4, 15, 6, '#a7f3d0', true);
    // Floating soul fire orb in left hand
    g.ellipse(6, 16, 2, 2, '#10b981', true);
    g.set(6, 15, '#ecfdf5', true);

    registerEntity('boss_morgath', g, 'float');
  }

  // --- PLAGUE ---
  registerEntity('slime', matrixGrid([
    '................',
    '................',
    '................',
    '................',
    '................',
    '......gggg......',
    '....ggGGGGgg....',
    '...gGhhGGGGgg...',
    '..gGhGGGGGGggg..',
    '..gGGkGGGkGGgg..',
    '..gGGGGGGGGggg..',
    '..ggGGGGGGgggg..',
    '...gggggggggg...',
    '................',
    '................',
    '................',
  ], {
    g: '#2d7a36',
    G: '#5cd64b',
    h: '#d9f99d',
    k: '#143318',
  }, 'h'), 'slime');

  registerEntity('plague_cultist', matrixGrid([
    '................',
    '......gg........',
    '.....gGGg.......',
    '....gGggGg......',
    '....gbeBbg..p...',
    '.....gBBbg.pPp..',
    '....gGGGGg..w...',
    '...gGgGGgGg.w...',
    '...gGggggGg.w...',
    '...ggGGGGgg.w...',
    '....gGggGg..w...',
    '....gg..gg......',
    '....dd..dd......',
    '................',
    '................',
    '................',
  ], {
    g: '#2a4d34',
    G: '#43754e',
    b: '#c7bea4',
    B: '#ede6d1',
    e: '#a3e635',
    w: '#5e432c',
    p: '#65a30d',
    P: '#d9f99d',
    d: '#212922',
  }, 'epP'), 'biped');

  registerEntity('spider', matrixGrid([
    '................',
    '................',
    '................',
    '................',
    '..k..kkkk..k....',
    '.k.kkKKKKkk.k...',
    '..kkKppKKKkk....',
    'k.kKKpPKKKk.k...',
    '.k.kkKKKKkk.k...',
    '..k.keeeeK.k....',
    '.k...kkkk...k...',
    'k...k....k...k..',
    '................',
    '................',
    '................',
    '................',
  ], {
    k: '#231f2e',
    K: '#443c57',
    p: '#65a30d',
    P: '#bef264',
    e: '#ef4444',
  }, 'epP'), 'spider');

  // Bloated Fiend (24x24)
  {
    const g = new PixelGrid(24, 24);
    g.ellipse(12, 13, 7, 6, '#5c6b42'); // swollen pale-olive belly
    g.ellipse(12, 12, 5, 4, '#798c56');
    // Glowing toxic pustules
    g.ellipse(9, 12, 1.5, 1.5, '#a3e635', true);
    g.ellipse(15, 14, 1.8, 1.5, '#84cc16', true);
    g.set(15, 13, '#ecfccb', true);
    g.set(12, 16, '#a3e635', true);
    // Small grotesque hunched head
    g.ellipse(12, 6, 3, 2.5, '#657548');
    g.set(11, 6, '#fde047', true);
    g.set(13, 6, '#fde047', true);
    g.hline(10, 8, 4, '#362121'); // maw
    // Heavy meaty arms
    g.rect(3, 10, 3, 6, '#4f5e39');
    g.rect(18, 10, 3, 6, '#4f5e39');
    // Stumpy legs
    g.rect(7, 18, 3, 4, '#445231');
    g.rect(14, 18, 3, 4, '#445231');
    registerEntity('bloated_fiend', g, 'biped');
  }

  // BOSS 2: Vella, Venom Spider Queen (32x32)
  {
    const g = new PixelGrid(32, 32);
    // Massive dark-chitin venom abdomen in upper back
    g.ellipse(16, 10, 8, 6.5, '#1e2b24');
    g.ellipse(16, 9, 6, 4.5, '#2d4739');
    // Glowing emerald venom hourglass & veins on abdomen
    g.ellipse(16, 8, 3, 2, '#22c55e', true);
    g.ellipse(16, 11, 2, 1.5, '#86efac', true);
    g.line(11, 10, 14, 9, '#4ade80', true);
    g.line(21, 10, 18, 9, '#4ade80', true);
    // Armored thorax & queen crest
    g.ellipse(16, 18, 5.5, 4, '#2f293d');
    g.ellipse(16, 17, 3.5, 2.5, '#4c4261');
    // 6 glowing spider eyes + crown spikes
    g.set(13, 19, '#bef264', true);
    g.set(15, 20, '#ecfccb', true);
    g.set(17, 20, '#ecfccb', true);
    g.set(19, 19, '#bef264', true);
    g.set(14, 18, '#ef4444', true);
    g.set(18, 18, '#ef4444', true);
    // Dripping venomous fangs
    g.line(14, 21, 13, 25, '#e2e8f0');
    g.line(18, 21, 19, 25, '#e2e8f0');
    g.set(13, 26, '#84cc16', true);
    g.set(19, 26, '#84cc16', true);
    // 8 articulated spider legs (4 left, mirrored to right)
    const legSets = [
      [[11, 16], [5, 11], [2, 16]],
      [[11, 18], [4, 17], [1, 23]],
      [[12, 20], [5, 22], [3, 28]],
      [[13, 21], [8, 26], [7, 30]],
    ];
    for (const [p0, p1, p2] of legSets) {
      g.line(p0[0], p0[1], p1[0], p1[1], '#3b324a');
      g.line(p1[0], p1[1], p2[0], p2[1], '#241e2e');
      g.set(p1[0], p1[1], '#4ade80', true); // toxic joint gleam
      // Mirror right side
      g.line(31 - p0[0], p0[1], 31 - p1[0], p1[1], '#3b324a');
      g.line(31 - p1[0], p1[1], 31 - p2[0], p2[1], '#241e2e');
      g.set(31 - p1[0], p1[1], '#4ade80', true);
    }
    registerEntity('boss_vella', g, 'spider');
  }

  // --- EMBER ---
  registerEntity('flame_imp', matrixGrid([
    '................',
    '................',
    '....h.....h.....',
    '.....rrrrr......',
    '..w.rRyyRr..w...',
    '.wwrrRRRRrrww...',
    '.w..rRffRr..w...',
    '....rRRRRr......',
    '.....rrrr..f....',
    '.....r..r..ff...',
    '....rr..rr.y....',
    '................',
    '................',
    '................',
    '................',
    '................',
  ], {
    h: '#451a1a',
    r: '#991b1b',
    R: '#ef4444',
    w: '#5c1919',
    y: '#fef08a',
    f: '#fb923c',
  }, 'yf'), 'float');

  // Magma Golem (24x24)
  {
    const g = new PixelGrid(24, 24);
    // Cracked obsidian rock body
    g.ellipse(12, 12, 6.5, 5.5, '#2c262b');
    g.rect(6, 7, 12, 9, '#3d343b');
    // Head embedded in rocky shoulders
    g.rect(9, 4, 6, 4, '#3d343b');
    g.set(10, 6, '#fef08a', true);
    g.set(13, 6, '#fef08a', true);
    // Glowing molten magma cracks
    g.line(8, 9, 12, 13, '#f97316', true);
    g.line(15, 8, 12, 13, '#fb923c', true);
    g.line(12, 13, 12, 16, '#fde047', true);
    g.set(12, 12, '#fef9c3', true);
    // Massive rocky fists
    g.rect(2, 9, 4, 7, '#332b30');
    g.set(3, 14, '#f97316', true);
    g.rect(18, 9, 4, 7, '#332b30');
    g.set(20, 14, '#f97316', true);
    // Heavy legs
    g.rect(7, 16, 4, 6, '#262024');
    g.rect(13, 16, 4, 6, '#262024');
    registerEntity('magma_golem', g, 'biped');
  }

  // Hellknight (24x24)
  {
    const g = new PixelGrid(24, 24);
    // Crimson cape
    g.rect(7, 9, 10, 11, '#7f1d1d');
    // Blackened plate armor
    g.rect(8, 9, 8, 8, '#33303a');
    g.rect(9, 10, 6, 4, '#4c4757');
    g.hline(9, 14, 6, '#f97316', true); // fiery belt rune
    // Horned demon helm
    g.rect(9, 4, 6, 5, '#3b3742');
    g.line(9, 4, 6, 1, '#94a3b8');
    g.line(14, 4, 17, 1, '#94a3b8');
    g.hline(10, 6, 4, '#fb923c', true); // glowing visor
    // Spiked pauldrons
    g.rect(5, 8, 3, 4, '#4c4757');
    g.rect(16, 8, 3, 4, '#4c4757');
    // Blazing greatsword
    g.line(19, 15, 22, 3, '#f97316', true);
    g.line(18, 15, 21, 4, '#fef08a', true);
    g.hline(17, 15, 4, '#64748b');
    // Greaves
    g.rect(8, 17, 3, 5, '#2b2830');
    g.rect(13, 17, 3, 5, '#2b2830');
    registerEntity('hellknight', g, 'biped');
  }

  registerEntity('pyromancer', matrixGrid([
    '................',
    '......ff........',
    '.....fFFf...y...',
    '....rRRRRr.fFf..',
    '....ryeeyr..f...',
    '.....rRRr...w...',
    '....rRggRr..w...',
    '...rRrggRrr.w...',
    '...rRrRRrRr.w...',
    '...rrRggRrr.w...',
    '...rrrRRrrr.w...',
    '....rr..rr......',
    '....kk..kk......',
    '................',
    '................',
    '................',
  ], {
    r: '#7f1d1d',
    R: '#dc2626',
    g: '#eab308',
    f: '#f97316',
    F: '#fb923c',
    y: '#fef08a',
    e: '#fde047',
    w: '#593726',
    k: '#291515',
  }, 'fFye'), 'biped');

  // BOSS 3: Kazak, Horned Demon Forger (32x32)
  {
    const g = new PixelGrid(32, 32);
    // Colossal obsidian-crimson demon body
    g.ellipse(15, 16, 8, 7, '#4a1818');
    g.ellipse(15, 15, 6, 5, '#7f1d1d');
    // Molten chest furnace grille
    g.rect(11, 13, 8, 6, '#292226');
    g.rect(12, 14, 6, 4, '#f97316', true);
    g.rect(13, 15, 4, 2, '#fef08a', true);
    g.vline(14, 13, 6, '#292226');
    g.vline(16, 13, 6, '#292226');
    // Massive iron chain pauldrons
    g.ellipse(7, 12, 3.5, 3, '#475569');
    g.ellipse(23, 12, 3.5, 3, '#475569');
    g.set(7, 11, '#94a3b8');
    g.set(23, 11, '#94a3b8');
    // Demon head + huge curved bull horns
    g.ellipse(15, 8, 3.5, 3, '#6b1818');
    g.set(14, 8, '#fef08a', true);
    g.set(16, 8, '#fef08a', true);
    g.line(12, 6, 7, 3, '#d6d3d1');
    g.line(7, 3, 6, 7, '#a8a29e');
    g.line(18, 6, 23, 3, '#d6d3d1');
    g.line(23, 3, 24, 7, '#a8a29e');
    // Muscular arms
    g.rect(4, 14, 4, 7, '#7f1d1d');
    g.rect(22, 14, 4, 7, '#7f1d1d');
    // Gigantic Molten Forger Hammer in right hand
    g.line(25, 23, 27, 7, '#57534e');
    g.rect(22, 4, 9, 6, '#333036');
    g.rect(23, 5, 7, 4, '#ea580c', true);
    g.hline(24, 7, 5, '#fef08a', true);
    // Armored greaves & hooves
    g.rect(9, 22, 5, 8, '#382a2a');
    g.rect(16, 22, 5, 8, '#382a2a');
    g.rect(9, 27, 5, 3, '#1f191a');
    g.rect(16, 27, 5, 3, '#1f191a');
    registerEntity('boss_kazak', g, 'biped');
  }

  // --- ABYSS ---
  registerEntity('void_stalker', matrixGrid([
    '................',
    '................',
    '......kk........',
    '.....kVVk.......',
    '....kVeekV......',
    '...kkVVVVkk..p..',
    '..kVVkVVkVVk.P..',
    '..kV.kppk.Vk....',
    '.....kVVk.......',
    '....kk..kk......',
    '...kk....kk.....',
    '...p......p.....',
    '................',
    '................',
    '................',
    '................',
  ], {
    k: '#1c122e',
    V: '#4c1d95',
    p: '#c084fc',
    P: '#f0abfc',
    e: '#f43f5e',
  }, 'epP'), 'biped');

  registerEntity('arcane_eye', matrixGrid([
    '................',
    '.....vvvv.......',
    '...vvVVVVvv.....',
    '..vVVwwwwVVv....',
    '..vVwpppwVVv....',
    '..vVwpKpwVVv....',
    '..vVwpppwVVv....',
    '..vVVwwwwVVv....',
    '...vvVVVVvv.....',
    '....v.vv.v......',
    '...v..v...v.....',
    '...p..v...p.....',
    '......p.........',
    '................',
    '................',
    '................',
  ], {
    v: '#3b0764',
    V: '#7e22ce',
    w: '#f3e8ff',
    p: '#d946ef',
    K: '#fef08a',
  }, 'pK'), 'float');

  // Abyss Knight (24x24)
  {
    const g = new PixelGrid(24, 24);
    // Starry void cloak
    g.rect(7, 9, 10, 11, '#241242');
    // Astral dark-indigo armor
    g.rect(8, 9, 8, 8, '#2e2554');
    g.rect(9, 10, 6, 5, '#433878');
    g.set(12, 12, '#e879f9', true); // chest star
    // Crested helm
    g.rect(9, 4, 6, 5, '#3b2e6e');
    g.vline(12, 1, 4, '#c084fc', true); // astral plume
    g.hline(10, 6, 4, '#f0abfc', true); // glowing slit
    // Astral greatsword
    g.line(19, 16, 22, 2, '#a855f7', true);
    g.line(18, 16, 21, 3, '#f5d0fe', true);
    g.hline(17, 16, 4, '#c4b5fd');
    // Legs
    g.rect(8, 17, 3, 5, '#1e163b');
    g.rect(13, 17, 3, 5, '#1e163b');
    registerEntity('abyss_knight', g, 'biped');
  }

  registerEntity('shadow_mage', matrixGrid([
    '................',
    '......kk........',
    '.....kVVk.......',
    '....kVkkVk..p...',
    '....kpeepk.pPp..',
    '.....kVVk...p...',
    '...pkVkkVk......',
    '..pP.kVVk.......',
    '...p.kVVk.......',
    '....kVkkVk......',
    '....kkVVkk......',
    '...kk.kk.kk.....',
    '...k......k.....',
    '................',
    '................',
    '................',
  ], {
    k: '#170d29',
    V: '#581c87',
    p: '#c084fc',
    P: '#fae8ff',
    e: '#f472b6',
  }, 'epP'), 'float');

  // BOSS 4: Nyxar, Cosmic Void Devourer (32x32)
  {
    const g = new PixelGrid(32, 32);
    // Writhing lower cosmic tendrils
    const tendrils = [
      [[10, 19], [6, 24], [3, 29]],
      [[12, 21], [9, 26], [8, 30]],
      [[15, 22], [14, 27], [13, 30]],
      [[17, 22], [18, 27], [19, 30]],
      [[20, 21], [23, 26], [24, 30]],
      [[22, 19], [26, 24], [29, 29]],
    ];
    for (const [p0, p1, p2] of tendrils) {
      g.line(p0[0], p0[1], p1[0], p1[1], '#3b0764');
      g.line(p1[0], p1[1], p2[0], p2[1], '#581c87');
      g.set(p2[0], p2[1], '#e879f9', true);
    }
    // Cosmic carapace body
    g.ellipse(16, 13, 9, 8, '#1b0b33');
    g.ellipse(16, 12, 7, 6, '#2e1065');
    // Floating crystalline void crown / halo spikes
    g.line(16, 5, 16, 1, '#c084fc', true);
    g.line(10, 6, 7, 2, '#a855f7', true);
    g.line(22, 6, 25, 2, '#a855f7', true);
    g.line(7, 11, 3, 9, '#7e22ce', true);
    g.line(25, 11, 29, 9, '#7e22ce', true);
    // Starfield sparkles on carapace
    g.set(11, 9, '#e0e7ff', true);
    g.set(21, 8, '#e0e7ff', true);
    g.set(10, 15, '#c084fc', true);
    g.set(22, 15, '#c084fc', true);
    // Huge central blazing cosmic eye
    g.ellipse(16, 12, 4, 3, '#fdf4ff', true);
    g.ellipse(16, 12, 2.5, 2.2, '#e11d48', true);
    g.rect(15, 11, 2, 2, '#fef08a', true);
    // Flanking smaller void eyes
    g.set(10, 12, '#f43f5e', true);
    g.set(22, 12, '#f43f5e', true);
    g.set(13, 17, '#e879f9', true);
    g.set(19, 17, '#e879f9', true);

    registerEntity('boss_nyxar', g, 'float');
  }
}

// ============================================================================
// 3. NPCs & TOWN PROPS (24x24)
// ============================================================================

function buildTownProps() {
  // npc_blacksmith: bearded dwarf smith + glowing anvil + sparks
  {
    const makeFrame = (swing) => {
      const g = new PixelGrid(24, 24);
      // Dwarf smith on left
      g.rect(4, 15, 6, 6, '#5c3b28'); // leather apron
      g.rect(4, 9, 6, 6, '#854d27'); // tunic
      g.rect(5, 5, 4, 4, '#e0ac82'); // head
      g.rect(4, 8, 6, 4, '#b45309'); // lush ginger beard
      g.set(6, 6, '#1e1b24');
      g.set(8, 6, '#1e1b24');
      // Hammer arm
      if (swing) {
        g.line(10, 10, 14, 13, '#854d27');
        g.rect(13, 12, 4, 2, '#94a3b8'); // hammer strikes anvil!
        g.set(15, 11, '#fef08a', true);
        g.set(17, 10, '#fb923c', true);
        g.set(13, 10, '#fde047', true);
      } else {
        g.line(10, 10, 12, 6, '#854d27');
        g.rect(11, 4, 4, 2, '#cbd5e1'); // hammer raised
      }
      // Heavy iron anvil on right
      g.rect(13, 19, 8, 2, '#334155'); // base
      g.rect(15, 17, 4, 2, '#475569'); // waist
      g.rect(12, 14, 10, 3, '#64748b'); // top
      g.hline(13, 14, 8, '#cbd5e1'); // highlight
      // Glowing ingot on anvil
      g.rect(15, 13, 3, 1, '#f97316', true);
      return g;
    };
    registerProp('npc_blacksmith', [makeFrame(false), makeFrame(true)]);
  }

  // npc_bounty: wooden quest notice board with pinned parchment & wax seals
  {
    const makeFrame = (flicker) => {
      const g = new PixelGrid(24, 24);
      // Support posts
      g.rect(4, 5, 2, 17, '#5c3b24');
      g.rect(18, 5, 2, 17, '#5c3b24');
      // Pitched shingle roof
      g.rect(2, 3, 20, 3, '#473022');
      g.hline(3, 3, 18, '#734d36');
      // Main wooden notice board
      g.rect(5, 6, 14, 11, '#7c5132');
      g.rect(6, 7, 12, 9, '#694328');
      // Pinned bounty parchments
      g.rect(7, 8, 4, 5, '#e8dcc0');
      g.set(9, 8, '#dc2626'); // red wax seal
      g.hline(8, 10, 2, '#8c785c');
      g.rect(12, 8, 5, 4, '#f3ebd3');
      g.set(14, 8, '#eab308'); // gold seal
      g.hline(13, 10, 3, '#8c785c');
      g.rect(11, 13, 5, 3, '#dfd1b0');
      // Hanging lantern on right post
      g.set(20, 7, '#64748b');
      g.rect(19, 8, 3, 3, flicker ? '#fef08a' : '#f59e0b', true);
      return g;
    };
    registerProp('npc_bounty', [makeFrame(false), makeFrame(true)]);
  }

  // npc_obelisk: glowing rune portal obelisk
  {
    const makeFrame = (pulse) => {
      const g = new PixelGrid(24, 24);
      // Stepped stone pedestal
      g.rect(4, 19, 16, 3, '#475569');
      g.rect(6, 17, 12, 2, '#64748b');
      // Carved obsidian obelisk shaft
      g.rect(8, 6, 8, 11, '#262436');
      g.rect(9, 4, 6, 2, '#34304a');
      g.rect(10, 2, 4, 2, '#474166');
      // Glowing cyan/violet arcane runes
      const rCol = pulse ? '#e0f2fe' : '#38bdf8';
      const rCol2 = pulse ? '#c084fc' : '#818cf8';
      g.vline(11, 7, 9, rCol, true);
      g.set(10, 8, rCol2, true);
      g.set(13, 9, rCol2, true);
      g.set(10, 12, rCol2, true);
      g.set(13, 14, rCol2, true);
      // Floating crystal apex
      const cy = pulse ? 1 : 2;
      g.rect(11, cy, 2, 2, '#7dd3fc', true);
      return g;
    };
    registerProp('npc_obelisk', [makeFrame(false), makeFrame(true)]);
  }

  // npc_stash: ornate iron-bound & gold-trimmed royal storage chest
  {
    const g = new PixelGrid(24, 24);
    // Chest body
    g.rect(4, 11, 16, 10, '#5c3322');
    g.rect(5, 12, 14, 8, '#7c452d');
    // Curved lid
    g.rect(4, 7, 16, 4, '#6b3b26');
    g.hline(5, 6, 14, '#8f5236');
    // Iron & gold bands
    g.vline(6, 7, 14, '#475569');
    g.vline(17, 7, 14, '#475569');
    g.hline(4, 11, 16, '#eab308');
    g.hline(4, 20, 16, '#475569');
    // Ornate glowing lockplate
    g.rect(10, 10, 4, 4, '#facc15');
    g.rect(11, 11, 2, 2, '#38bdf8', true);
    registerProp('npc_stash', [g]);
  }

  // npc_fountain: glowing azure healing fountain
  {
    const makeFrame = (step) => {
      const g = new PixelGrid(24, 24);
      // Outer carved stone basin
      g.ellipse(12, 16, 9, 5, '#64748b');
      g.ellipse(12, 15, 7.5, 3.8, '#94a3b8');
      // Glowing healing water pool
      g.ellipse(12, 15, 6.5, 3, '#0284c7', true);
      g.ellipse(12, 15, 5, 2, '#38bdf8', true);
      // Central spire
      g.rect(10, 7, 4, 8, '#64748b');
      g.rect(11, 6, 2, 2, '#cbd5e1');
      // Cascading water streams
      const wCol = step === 0 ? '#bae6fd' : '#7dd3fc';
      g.line(11, 6, 8, 14, wCol, true);
      g.line(12, 6, 15, 14, wCol, true);
      // Shimmering mist sparkles
      g.set(step === 0 ? 9 : 14, 13, '#f0f9ff', true);
      g.set(step === 0 ? 15 : 8, 16, '#f0f9ff', true);
      g.set(12, step === 0 ? 4 : 5, '#e0f2fe', true);
      return g;
    };
    registerProp('npc_fountain', [makeFrame(false), makeFrame(true)]);
  }
}

// ============================================================================
// 4. DUNGEON PROPS (16x16 & 24x24)
// ============================================================================

function buildDungeonProps() {
  // Barrel (16x16)
  registerProp('barrel', [matrixGrid([
    '................',
    '................',
    '.....wwwwww.....',
    '....wWwwwwWw....',
    '...iiiiiiiii....',
    '...wWwWwwWwW....',
    '...wWwWwwWwW....',
    '...wWwWwwWwW....',
    '...iiiiiiiii....',
    '...wWwWwwWwW....',
    '....wWwwwwWw....',
    '.....wwwwww.....',
    '................',
    '................',
    '................',
    '................',
  ], { w: '#6e4526', W: '#9c663b', i: '#525b66' })]);

  // Crate (16x16)
  registerProp('crate', [matrixGrid([
    '................',
    '................',
    '...WWWWWWWWWW...',
    '...WwwwwwwwwW...',
    '...WwWWwwwwWW...',
    '...WwwWWwwwWW...',
    '...WwwwWWwwwW...',
    '...WwwwwWWwwW...',
    '...WwwwwwWWwW...',
    '...WwwwwwwWWW...',
    '...WwwwwwwwwW...',
    '...WWWWWWWWWW...',
    '................',
    '................',
    '................',
    '................',
  ], { w: '#6e4728', W: '#a87243' })]);

  // Urn (16x16)
  registerProp('urn', [matrixGrid([
    '................',
    '................',
    '.....gggggg.....',
    '......cccc......',
    '.....cCCCCc.....',
    '....cCCggCCc....',
    '...cCCCccCCCc...',
    '...cCCCCCCCCc...',
    '....cCCCCCCc....',
    '.....cCCCCc.....',
    '......cccc......',
    '.....cccccc.....',
    '................',
    '................',
    '................',
    '................',
  ], { c: '#6e5046', C: '#9e7566', g: '#d4a238' })]);

  // Chest Normal (closed & open)
  registerProp('chest_normal', [matrixGrid([
    '................',
    '................',
    '................',
    '....wwwwwwww....',
    '...wWWiiiiWWw...',
    '...wWWwwwwWWw...',
    '...iiiiiiiiii...',
    '...wWwwGGwwWw...',
    '...wWwwGGwwWw...',
    '...wWwwwwwwWw...',
    '...iiiiiiiiii...',
    '................',
    '................',
    '................',
    '................',
    '................',
  ], { w: '#5c3721', W: '#8a5534', i: '#525d6b', G: '#eab308' })]);

  registerProp('chest_open', [matrixGrid([
    '................',
    '....wwwwwwww....',
    '...wWWiiiiWWw...',
    '...wkkkkkkkkw...',
    '...wkkkkkkkkw...',
    '...iiiiiiiiii...',
    '...wWwwGGwwWw...',
    '...wWwwwwwwWw...',
    '...wWwwwwwwWw...',
    '...iiiiiiiiii...',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................',
  ], { w: '#5c3721', W: '#8a5534', i: '#525d6b', G: '#eab308', k: '#1c1521' })]);

  // Chest Gold (closed & open)
  registerProp('chest_gold', [matrixGrid([
    '................',
    '................',
    '................',
    '....gggggggg....',
    '...gGGrrrrGGg...',
    '...gGGggggGGg...',
    '...GGGGGGGGGG...',
    '...gGggRRggGg...',
    '...gGggRRggGg...',
    '...gGggggggGg...',
    '...GGGGGGGGGG...',
    '................',
    '................',
    '................',
    '................',
    '................',
  ], { g: '#a16207', G: '#facc15', r: '#991b1b', R: '#ef4444' }, 'R')]);

  registerProp('chest_gold_open', [matrixGrid([
    '................',
    '....gggggggg....',
    '...gGGrrrrGGg...',
    '...gkkYYYYkkg...',
    '...gkYYYYYYkg...',
    '...GGGGGGGGGG...',
    '...gGggRRggGg...',
    '...gGggggggGg...',
    '...gGggggggGg...',
    '...GGGGGGGGGG...',
    '................',
    '................',
    '................',
    '................',
    '................',
    '................',
  ], { g: '#a16207', G: '#facc15', r: '#991b1b', R: '#ef4444', k: '#291c12', Y: '#fef08a' }, 'RY')]);

  // Shrines (24x24, animated 2 frames)
  const makeShrine = (primary, bright) => {
    const mk = (pulse) => {
      const g = new PixelGrid(24, 24);
      // Stone plinth
      g.rect(5, 18, 14, 4, '#475569');
      g.rect(7, 15, 10, 3, '#64748b');
      // Pillar body
      g.rect(9, 9, 6, 6, '#334155');
      g.vline(11, 10, 5, primary, true);
      g.vline(12, 10, 5, primary, true);
      // Floating glowing emblem crystal above altar
      const oy = pulse ? 3 : 4;
      g.ellipse(12, oy + 2, 2.5, 3, primary, true);
      g.rect(11, oy + 1, 2, 2, bright, true);
      // Sparkles
      g.set(pulse ? 7 : 16, oy + 2, bright, true);
      g.set(pulse ? 16 : 7, oy + 4, primary, true);
      return g;
    };
    return [mk(false), mk(true)];
  };

  registerProp('shrine_fury', makeShrine('#ef4444', '#fecaca'));
  registerProp('shrine_haste', makeShrine('#06b6d4', '#cffafe'));
  registerProp('shrine_fortune', makeShrine('#eab308', '#fef9c3'));
  registerProp('shrine_heal', makeShrine('#22c55e', '#dcfce7'));

  // Torch (16x16, 3-frame flicker)
  {
    const makeTorch = (f) => {
      const g = new PixelGrid(16, 16);
      // Standing iron brazier torch
      g.rect(6, 13, 4, 2, '#475569');
      g.rect(7, 8, 2, 5, '#64748b');
      g.rect(5, 6, 6, 2, '#334155');
      // Animated flame
      const fx = f === 1 ? 1 : (f === 2 ? -1 : 0);
      g.ellipse(8, 5, 2.5, 2, '#ea580c', true);
      g.ellipse(8 + fx * 0.5, 4, 1.8, 2, '#facc15', true);
      g.set(8 + fx, 2, '#fef9c3', true);
      return g;
    };
    registerProp('torch', [makeTorch(0), makeTorch(1), makeTorch(2)]);
  }

  // Portals (24x24, 4-frame swirling arcane vortex)
  const makePortal = (outer, mid, core) => {
    const frames = [];
    for (let f = 0; f < 4; f++) {
      const g = new PixelGrid(24, 24);
      // Swirling vortex ellipse
      g.ellipse(12, 12, 8, 10, outer, true);
      g.ellipse(12, 12, 6, 8, mid, true);
      g.ellipse(12, 12, 3.5, 5, core, true);
      // Rotating spiral energy dots
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2 + f * (Math.PI / 2) * 0.5;
        const rx = Math.round(12 + Math.cos(ang) * 6);
        const ry = Math.round(12 + Math.sin(ang) * 8);
        g.set(rx, ry, core, true);
        const ix = Math.round(12 + Math.cos(ang + 0.8) * 3.5);
        const iy = Math.round(12 + Math.sin(ang + 0.8) * 5);
        g.set(ix, iy, '#ffffff', true);
      }
      frames.push(g);
    }
    return frames;
  };

  registerProp('portal_blue', makePortal('#1d4ed8', '#38bdf8', '#e0f2fe'));
  registerProp('portal_crimson', makePortal('#991b1b', '#f97316', '#fef08a'));
  registerProp('portal_void', makePortal('#4c1d95', '#a855f7', '#fae8ff'));
}

// ============================================================================
// 5. BIOME TILES (16x16 x 6 Biomes x 6 Kinds)
// ============================================================================

const BIOME_PALETTES = {
  town: {
    floorA: '#4a4540', floorB: '#59534c', floorC: '#3c3834', accent: '#6b6359',
    wall: '#524b47', wallHi: '#6e655f', wallDark: '#332e2c',
    wallTop: '#262224', wallTopEdge: '#665e58',
    hazardA: '#1d4e89', hazardB: '#2563eb', hazardHi: '#7dd3fc',
    carpet: '#7f1d1d', carpetTrim: '#d97706', carpetInner: '#991b1b',
    pillar: '#78716c', pillarHi: '#a8a29e',
  },
  outskirts: {
    floorA: '#35422d', floorB: '#425236', floorC: '#293323', accent: '#5e503a',
    wall: '#3c4033', wallHi: '#525744', wallDark: '#23261e',
    wallTop: '#1c1f19', wallTopEdge: '#4b543b',
    hazardA: '#1e3a5f', hazardB: '#2b547e', hazardHi: '#67e8f9',
    carpet: '#5c4632', carpetTrim: '#856548', carpetInner: '#6e543c',
    pillar: '#57534e', pillarHi: '#78716c',
  },
  crypt: {
    floorA: '#2d2c38', floorB: '#383645', floorC: '#22212b', accent: '#4d4a5e',
    wall: '#3c3a4a', wallHi: '#545166', wallDark: '#23212e',
    wallTop: '#181621', wallTopEdge: '#4e4b61',
    hazardA: '#164e63', hazardB: '#0e7490', hazardHi: '#67e8f9',
    carpet: '#4c1d4b', carpetTrim: '#a16207', carpetInner: '#6b215e',
    pillar: '#5e5b6e', pillarHi: '#8a869e',
  },
  plague: {
    floorA: '#283329', floorB: '#334232', floorC: '#1e261f', accent: '#4d6b3c',
    wall: '#344034', wallHi: '#4a5c47', wallDark: '#1e261f',
    wallTop: '#161c17', wallTopEdge: '#4d6146',
    hazardA: '#365314', hazardB: '#4d7c0f', hazardHi: '#bef264',
    carpet: '#3f4f26', carpetTrim: '#84cc16', carpetInner: '#4e632f',
    pillar: '#4b5946', pillarHi: '#72876b',
  },
  ember: {
    floorA: '#302323', floorB: '#3d2c2b', floorC: '#241a1a', accent: '#613426',
    wall: '#3d2b2b', wallHi: '#593d3b', wallDark: '#241818',
    wallTop: '#1a1112', wallTopEdge: '#6e3b2e',
    hazardA: '#b91c1c', hazardB: '#ea580c', hazardHi: '#fde047',
    carpet: '#6b1c1c', carpetTrim: '#f59e0b', carpetInner: '#8c2323',
    pillar: '#4a3a3a', pillarHi: '#755c5c',
  },
  abyss: {
    floorA: '#201833', floorB: '#2b2045', floorC: '#161024', accent: '#4c2c7a',
    wall: '#2c1f4a', wallHi: '#43306e', wallDark: '#19112b',
    wallTop: '#110b1f', wallTopEdge: '#5b3c96',
    hazardA: '#2e1065', hazardB: '#581c87', hazardHi: '#e879f9',
    carpet: '#3b0764', carpetTrim: '#c084fc', carpetInner: '#581c87',
    pillar: '#3d2c66', pillarHi: '#6b50a8',
  },
};

function buildTileCanvas(biome, kind, variant = 0) {
  const pal = BIOME_PALETTES[biome] || BIOME_PALETTES.crypt;
  const rng = createSeededRng((biome.charCodeAt(0) * 997) + (kind.charCodeAt(0) * 131) + variant * 37);
  const c = createCanvas(16, 16);
  const ctx = c.getContext('2d');

  if (kind === 'floor') {
    ctx.fillStyle = pal.floorA;
    ctx.fillRect(0, 0, 16, 16);

    // Subtle organic cobblestone / flagstone pattern
    if (biome === 'outskirts') {
      // Organic grass & dirt tufts
      for (let i = 0; i < 24; i++) {
        const px = Math.floor(rng() * 16);
        const py = Math.floor(rng() * 16);
        ctx.fillStyle = rng() < 0.5 ? pal.floorB : pal.floorC;
        ctx.fillRect(px, py, 2, 1);
      }
      if (variant === 1) {
        ctx.fillStyle = pal.accent; // dirt pebble patch
        ctx.fillRect(4, 5, 3, 2);
        ctx.fillRect(10, 11, 2, 2);
      } else if (variant === 2) {
        ctx.fillStyle = '#5c7a43'; // bright moss/grass blades
        ctx.fillRect(3, 10, 1, 2);
        ctx.fillRect(5, 11, 1, 2);
        ctx.fillRect(11, 4, 1, 2);
      }
    } else {
      // Flagstone grid with subtle mortar joints
      ctx.fillStyle = pal.floorC;
      ctx.fillRect(0, 7, 16, 1);
      ctx.fillRect(0, 15, 16, 1);
      ctx.fillRect(7, 0, 1, 8);
      ctx.fillRect(15, 8, 1, 8);
      // Stone bevel highlights
      ctx.fillStyle = pal.floorB;
      ctx.fillRect(1, 1, 5, 1);
      ctx.fillRect(9, 1, 6, 1);
      ctx.fillRect(1, 9, 6, 1);
      ctx.fillRect(9, 9, 5, 1);

      // Subtle noise speckles
      for (let i = 0; i < 12; i++) {
        ctx.fillStyle = rng() < 0.5 ? pal.floorB : pal.floorC;
        ctx.fillRect(Math.floor(rng() * 16), Math.floor(rng() * 16), 1, 1);
      }

      if (variant === 1) {
        // Cracks & worn edges
        ctx.fillStyle = pal.floorC;
        ctx.fillRect(3, 3, 1, 3);
        ctx.fillRect(4, 5, 2, 1);
        ctx.fillStyle = pal.accent;
        ctx.fillRect(11, 11, 2, 2);
      } else if (variant === 2) {
        // Biome-specific detail (moss, embers, runes, cobble)
        ctx.fillStyle = pal.accent;
        ctx.fillRect(2, 11, 3, 2);
        ctx.fillRect(10, 3, 2, 2);
        if (biome === 'ember') {
          ctx.fillStyle = '#ea580c';
          ctx.fillRect(10, 4, 1, 1);
        } else if (biome === 'abyss') {
          ctx.fillStyle = '#a855f7';
          ctx.fillRect(3, 12, 1, 1);
          ctx.fillRect(11, 3, 1, 1);
        } else if (biome === 'plague') {
          ctx.fillStyle = '#84cc16';
          ctx.fillRect(3, 12, 2, 1);
        }
      }
    }
  } else if (kind === 'wall') {
    // 2.5D brick wall face with mortar, top highlight & bottom shadow
    ctx.fillStyle = pal.wall;
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = pal.wallDark;
    ctx.fillRect(0, 5, 16, 1);
    ctx.fillRect(0, 11, 16, 1);
    ctx.fillRect(7, 0, 1, 5);
    ctx.fillRect(3, 6, 1, 5);
    ctx.fillRect(11, 6, 1, 5);
    ctx.fillRect(8, 12, 1, 4);
    // Top rim highlight
    ctx.fillStyle = pal.wallHi;
    ctx.fillRect(0, 0, 16, 1);
    ctx.fillRect(1, 6, 2, 1);
    ctx.fillRect(5, 6, 5, 1);
    ctx.fillRect(1, 12, 6, 1);
    // Baseboard shadow
    ctx.fillStyle = OUTLINE_COLOR;
    ctx.fillRect(0, 15, 16, 1);
  } else if (kind === 'wall_top') {
    ctx.fillStyle = pal.wallTop;
    ctx.fillRect(0, 0, 16, 16);
    // Subtle dark masonry texture
    ctx.fillStyle = pal.wallDark;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(Math.floor(rng() * 14) + 1, Math.floor(rng() * 14) + 1, 2, 1);
    }
    ctx.fillStyle = pal.wallTopEdge;
    ctx.fillRect(0, 14, 16, 1);
    ctx.fillStyle = OUTLINE_COLOR;
    ctx.fillRect(0, 15, 16, 1);
  } else if (kind === 'hazard') {
    ctx.fillStyle = pal.hazardA;
    ctx.fillRect(0, 0, 16, 16);
    // Rippling waves / molten veins / toxic bubbles / void stars
    const shift = (variant * 5) % 16;
    ctx.fillStyle = pal.hazardB;
    for (let y = 1; y < 16; y += 4) {
      const wx = (shift + y * 2) % 12;
      ctx.fillRect(wx, y, 5, 2);
      ctx.fillRect((wx + 8) % 14, y + 1, 3, 1);
    }
    ctx.fillStyle = pal.hazardHi;
    ctx.fillRect((shift + 3) % 14, 3, 2, 1);
    ctx.fillRect((shift + 10) % 14, 10, 2, 1);
    if (biome === 'abyss') {
      ctx.fillRect((shift + 6) % 15, 6, 1, 1);
      ctx.fillRect((shift + 13) % 15, 13, 1, 1);
    }
  } else if (kind === 'carpet') {
    ctx.fillStyle = pal.carpet;
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = pal.carpetTrim;
    ctx.fillRect(0, 1, 16, 1);
    ctx.fillRect(0, 14, 16, 1);
    ctx.fillStyle = pal.carpetInner;
    ctx.fillRect(0, 3, 16, 10);
    // Woven diamond motif
    ctx.fillStyle = pal.carpetTrim;
    ctx.fillRect(7, 5, 2, 1);
    ctx.fillRect(6, 6, 1, 4);
    ctx.fillRect(9, 6, 1, 4);
    ctx.fillRect(7, 10, 2, 1);
  } else if (kind === 'pillar') {
    // Draw floor beneath pillar so corners blend seamlessly
    const floorBase = buildTileCanvas(biome, 'floor', 0);
    ctx.drawImage(floorBase, 0, 0);
    // Cast shadow
    ctx.fillStyle = 'rgba(10, 8, 16, 0.55)';
    ctx.fillRect(3, 13, 12, 3);
    // Carved pillar column
    ctx.fillStyle = OUTLINE_COLOR;
    ctx.fillRect(2, 1, 12, 14);
    ctx.fillStyle = pal.pillar;
    ctx.fillRect(3, 2, 10, 12);
    // Fluted highlights & cap
    ctx.fillStyle = pal.pillarHi;
    ctx.fillRect(3, 2, 10, 2);
    ctx.fillRect(4, 5, 2, 7);
    ctx.fillRect(8, 5, 2, 7);
    ctx.fillStyle = pal.wallDark;
    ctx.fillRect(3, 12, 10, 2);
  }

  return c;
}

function buildAllTiles() {
  const biomes = Object.keys(BIOME_PALETTES);
  for (const biome of biomes) {
    for (let v = 0; v < 3; v++) {
      tileAtlas.set(`${biome}:floor:${v}`, buildTileCanvas(biome, 'floor', v));
      tileAtlas.set(`${biome}:hazard:${v}`, buildTileCanvas(biome, 'hazard', v));
    }
    tileAtlas.set(`${biome}:wall:0`, buildTileCanvas(biome, 'wall', 0));
    tileAtlas.set(`${biome}:wall_top:0`, buildTileCanvas(biome, 'wall_top', 0));
    tileAtlas.set(`${biome}:carpet:0`, buildTileCanvas(biome, 'carpet', 0));
    tileAtlas.set(`${biome}:pillar:0`, buildTileCanvas(biome, 'pillar', 0));
  }
}

// ============================================================================
// 6. ITEM ICONS (19 Icons, 16x16)
// ============================================================================

function registerIcon(key, rows, palette, emissiveChars = '') {
  const g = matrixGrid(rows, palette, emissiveChars);
  g.applyDirectionalShading(0.12);
  g.applyOutline(OUTLINE_COLOR);
  iconAtlas.set(key, g.toCanvas(false));
}

function buildIcons() {
  registerIcon('sword', [
    '................',
    '............SS..',
    '...........sSS..',
    '..........sSSs..',
    '.........sSSs...',
    '........sSSs....',
    '.......sSSs.....',
    '......sSSs......',
    '.....sSSs.......',
    '...ggSSs........',
    '....gGg.........',
    '...wwgg.........',
    '..ww............',
    '..G.............',
    '................',
    '................',
  ], { s: '#8d99ae', S: '#e2e8f0', g: '#b45309', G: '#facc15', w: '#6e4526' });

  registerIcon('axe', [
    '................',
    '.......ssSS.....',
    '......sSSSSs....',
    '.....sSSwwSS....',
    '.....sSw..sS....',
    '......sw........',
    '......w.........',
    '.....w..........',
    '....w...........',
    '...w............',
    '..w.............',
    '..G.............',
    '................',
    '................',
    '................',
    '................',
  ], { s: '#788596', S: '#e2e8f0', w: '#7c4d2b', G: '#eab308' });

  registerIcon('bow', [
    '................',
    '........www.....',
    '......ww..s.....',
    '.....w....s.....',
    '....w.....s.....',
    '...w......s.....',
    '...w......s.....',
    '...w......s.....',
    '...w......s.....',
    '....w.....s.....',
    '.....w....s.....',
    '......ww..s.....',
    '........www.....',
    '................',
    '................',
    '................',
  ], { w: '#a66b38', s: '#cbd5e1' });

  registerIcon('staff', [
    '................',
    '..........cc....',
    '.........cCCc...',
    '.........cCCc...',
    '.........ggcg...',
    '........wgg.....',
    '.......w........',
    '......w.........',
    '.....w..........',
    '....w...........',
    '...w............',
    '..w.............',
    '..G.............',
    '................',
    '................',
    '................',
  ], { c: '#a855f7', C: '#e0f2fe', g: '#eab308', G: '#ca8a04', w: '#6e4526' }, 'cC');

  registerIcon('dagger', [
    '................',
    '................',
    '...........SS...',
    '..........sSS...',
    '.........sSSs...',
    '........sSSs....',
    '.......sSSs.....',
    '......sSSs......',
    '....ggSS........',
    '.....gGg........',
    '....ww.g........',
    '...ww...........',
    '................',
    '................',
    '................',
    '................',
  ], { s: '#94a3b8', S: '#f1f5f9', g: '#9a7b4f', G: '#facc15', w: '#5c3721' });

  registerIcon('shield', [
    '................',
    '................',
    '...GGGGGGGGGG...',
    '...GssssssssG...',
    '...GsSSGGSSsG...',
    '...GsSSGGSSsG...',
    '...GsGGGGGGsG...',
    '...GsSSGGSSsG...',
    '....GssGGssG....',
    '....GssGGssG....',
    '.....GssssG.....',
    '......GssG......',
    '.......GG.......',
    '................',
    '................',
    '................',
  ], { G: '#d97706', s: '#475569', S: '#94a3b8' });

  registerIcon('quiver', [
    '................',
    '......f.f.f.....',
    '......s.s.s.....',
    '.....wwwwwww....',
    '....wWWWWWWw....',
    '....wWggggWw....',
    '....wWWWWWWw....',
    '....wWWWWWWw....',
    '.....wWWWWw.....',
    '.....wWWWWw.....',
    '......wWWw......',
    '......wwww......',
    '................',
    '................',
    '................',
    '................',
  ], { f: '#ef4444', s: '#cbd5e1', w: '#5c3721', W: '#945b35', g: '#d97706' });

  registerIcon('tome', [
    '................',
    '................',
    '....pppppppp....',
    '...pPPPPPPPg....',
    '...pPPGGGPPg....',
    '...pPPGPGPPg....',
    '...pPPGGGPPg....',
    '...pPPPPPPPg....',
    '...pPPPPPPPg....',
    '...pPPPPPPPg....',
    '...pwwwwwwwg....',
    '....gggggggg....',
    '................',
    '................',
    '................',
    '................',
  ], { p: '#4c1d95', P: '#7c3aed', g: '#eab308', G: '#fef08a', w: '#e7e0c8' }, 'G');

  registerIcon('helmet', [
    '................',
    '................',
    '.....ssssss.....',
    '....sSSSSSSs....',
    '...sSSGGGGSSs...',
    '...sSSSSSSSSs...',
    '...sSkkSSkkSs...',
    '...sSkkSSkkSs...',
    '...sSSkSSkSSs...',
    '....sSSSSSSs....',
    '....sSs..sSs....',
    '....ss....ss....',
    '................',
    '................',
    '................',
    '................',
  ], { s: '#64748b', S: '#cbd5e1', G: '#eab308', k: '#1e1b24' });

  registerIcon('chest', [
    '................',
    '................',
    '...sss....sss...',
    '..sSSSs..sSSSs..',
    '..sSSSSssSSSSs..',
    '...sSSGGGGSSs...',
    '...sSSSSSSSSs...',
    '....sSSSSSSs....',
    '....sSSGGSSs....',
    '....sSSSSSSs....',
    '....sGGGGGGs....',
    '....sSSssSSs....',
    '.....ss..ss.....',
    '................',
    '................',
    '................',
  ], { s: '#475569', S: '#94a3b8', G: '#eab308' });

  registerIcon('gloves', [
    '................',
    '................',
    '.....w.w.w......',
    '....wWwWwWw.....',
    '....wWWWWWw.....',
    '...wwWWWWWw.....',
    '...wWWWWWWw.....',
    '....wWWWWWw.....',
    '....gGGGGgg.....',
    '....wWWWWWw.....',
    '....wwwwwww.....',
    '................',
    '................',
    '................',
    '................',
    '................',
  ], { w: '#5c3a24', W: '#9c663b', g: '#a16207', G: '#facc15' });

  registerIcon('boots', [
    '................',
    '................',
    '.....wwwww......',
    '.....wGGGw......',
    '.....wWWWw......',
    '.....wWWWw......',
    '.....wWWWw......',
    '.....wWWWWww....',
    '....wWWWWWWWw...',
    '....wWWWWWWWw...',
    '....kkkkkkkkk...',
    '................',
    '................',
    '................',
    '................',
    '................',
  ], { w: '#523422', W: '#8a5938', G: '#d97706', k: '#29201c' });

  registerIcon('amulet', [
    '................',
    '.....gggggg.....',
    '....g......g....',
    '....g......g....',
    '.....g....g.....',
    '......gggg......',
    '.....gGGGGg.....',
    '....gGrrrrGg....',
    '....gGrRRrGg....',
    '....gGrrrrGg....',
    '.....gGGGGg.....',
    '......gggg......',
    '................',
    '................',
    '................',
    '................',
  ], { g: '#ca8a04', G: '#fde047', r: '#dc2626', R: '#fecaca' }, 'rR');

  registerIcon('ring', [
    '................',
    '................',
    '......cCCc......',
    '.....cCCCCc.....',
    '......gGGg......',
    '....ggGGGGgg....',
    '...gGG....GGg...',
    '...gG......Gg...',
    '...gG......Gg...',
    '...gGG....GGg...',
    '....ggGGGGgg....',
    '......gggg......',
    '................',
    '................',
    '................',
    '................',
  ], { g: '#b45309', G: '#facc15', c: '#0284c7', C: '#bae6fd' }, 'cC');

  registerIcon('potion_hp', [
    '................',
    '......wwww......',
    '......gggg......',
    '.......gg.......',
    '......gGGg......',
    '.....gRrrGg.....',
    '....gRrrrrGg....',
    '....gRrrrrrg....',
    '....grrrrrrg....',
    '....grrrrrrg....',
    '.....grrrrg.....',
    '......gggg......',
    '................',
    '................',
    '................',
    '................',
  ], { w: '#a67449', g: '#94a3b8', G: '#e2e8f0', r: '#dc2626', R: '#fca5a5' }, 'rR');

  registerIcon('potion_mp', [
    '................',
    '......wwww......',
    '......gggg......',
    '.......gg.......',
    '......gGGg......',
    '.....gBbbGg.....',
    '....gBbbbbGg....',
    '....gBbbbbbg....',
    '....gbbbbbbg....',
    '....gbbbbbbg....',
    '.....gbbbbg.....',
    '......gggg......',
    '................',
    '................',
    '................',
    '................',
  ], { w: '#a67449', g: '#94a3b8', G: '#e2e8f0', b: '#2563eb', B: '#93c5fd' }, 'bB');

  registerIcon('waystone', [
    '................',
    '.......ss.......',
    '......sSSs......',
    '.....sScCSs.....',
    '....sSScCSSs....',
    '....sScCCCss....',
    '...sSScCCcSSs...',
    '...sSSscCSsSs...',
    '....sSScCSSs....',
    '....sSSccSSs....',
    '.....sSSSSs.....',
    '......sSSs......',
    '.......ss.......',
    '................',
    '................',
    '................',
  ], { s: '#334155', S: '#64748b', c: '#0ea5e9', C: '#bae6fd' }, 'cC');

  registerIcon('abyss_seal', [
    '................',
    '......pppp......',
    '....ppPPPPpp....',
    '...pPPkkkkPPp...',
    '..pPPkrrrrkPPp..',
    '..pPkrrRRrrkPp..',
    '..pPkrRYYRrkPp..',
    '..pPkrrRRrrkPp..',
    '..pPPkrrrrkPPp..',
    '...pPPkkkkPPp...',
    '....ppPPPPpp....',
    '......pppp......',
    '................',
    '................',
    '................',
    '................',
  ], { p: '#581c87', P: '#a855f7', k: '#1e1033', r: '#e11d48', R: '#fb7185', Y: '#fef08a' }, 'rRY');

  registerIcon('gold', [
    '................',
    '................',
    '................',
    '......gggg......',
    '.....gGGGGg.....',
    '....gGYYYYGg....',
    '...ggGYYYYGgg...',
    '..gGGGggggGGGg..',
    '..gGYGYYYYGYGg..',
    '..gGGGGGGGGGGg..',
    '...gggggggggg...',
    '................',
    '................',
    '................',
    '................',
    '................',
  ], { g: '#a16207', G: '#eab308', Y: '#fef08a' }, 'Y');
}

// ============================================================================
// Public Atlas API
// ============================================================================

export function initSpriteAtlas() {
  if (atlasInitialized) return;
  atlasInitialized = true;
  buildHeroes();
  buildMonsters();
  buildTownProps();
  buildDungeonProps();
  buildAllTiles();
  buildIcons();
}

function normalizeFrameIdx(frame) {
  if (typeof frame === 'string') {
    return FRAME_NAME_MAP[frame] ?? 0;
  }
  const n = Math.floor(frame || 0);
  return ((n % 4) + 4) % 4;
}

export function getEntitySprite(key, frameIdx = 0, flipX = false, flashWhite = false) {
  if (!atlasInitialized) initSpriteAtlas();
  const entry = entityAtlas.get(key) || entityAtlas.get('goblin');
  const idx = normalizeFrameIdx(frameIdx);
  if (flashWhite) {
    return flipX ? entry.flashFlipped[idx] : entry.flash[idx];
  }
  return flipX ? entry.flipped[idx] : entry.frames[idx];
}

export function getFlashSprite(key, frame = 0, facingLeft = false) {
  return getEntitySprite(key, frame, facingLeft, true);
}

export function getPropSprite(key, animTick = 0) {
  if (!atlasInitialized) initSpriteAtlas();
  const entry = propAtlas.get(key) || propAtlas.get('crate');
  const idx = Math.abs(Math.floor(animTick || 0)) % entry.frames.length;
  return entry.frames[idx];
}

export function getTileSprite(biome = 'crypt', tileKind = 'floor', variant = 0) {
  if (!atlasInitialized) initSpriteAtlas();
  const safeBiome = BIOME_PALETTES[biome] ? biome : 'crypt';
  let v = 0;
  if (tileKind === 'floor' || tileKind === 'hazard') {
    v = Math.abs(Math.floor(variant || 0)) % 3;
  }
  const key = `${safeBiome}:${tileKind}:${v}`;
  return tileAtlas.get(key) || tileAtlas.get(`${safeBiome}:floor:0`);
}

export function getIconCanvas(iconKey) {
  if (!atlasInitialized) initSpriteAtlas();
  return iconAtlas.get(iconKey) || iconAtlas.get('sword');
}

export function getIconDataUrl(iconKey, rarityColor = null) {
  if (!atlasInitialized) initSpriteAtlas();
  const cacheKey = `${iconKey || 'sword'}:${rarityColor || ''}`;
  const cached = iconUrlCache.get(cacheKey);
  if (cached) return cached;

  const src = getIconCanvas(iconKey);
  const out = createCanvas(32, 32);
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  if (rarityColor) {
    const grad = ctx.createRadialGradient(16, 16, 2, 16, 16, 16);
    grad.addColorStop(0, `${rarityColor}55`);
    grad.addColorStop(1, `${rarityColor}00`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 32, 32);
  }

  ctx.drawImage(src, 0, 0, 16, 16, 0, 0, 32, 32);
  const url = out.toDataURL('image/png');
  iconUrlCache.set(cacheKey, url);
  return url;
}
