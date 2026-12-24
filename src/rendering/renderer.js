// Crisp 60 FPS Dark-Fantasy Pixel-Art World & Minimap Renderer for Ashen Sanctum (灰烬圣所)
// Handles smooth camera tracking, culled tilemaps with fog-of-war, Y-sorted entities,
// dynamic offscreen radial lighting, Diablo-style loot beams & clickable non-overlapping labels,
// hover/click hit-testing, biome ambient particles, and tactical minimap rendering.

import {
  TILE_SIZE,
  SPRITE_SCALE,
  TILE_TYPE,
  ZONE_TYPE,
  CLASS_ID,
  RARITY,
  RARITY_INFO,
  ELITE_TIER,
  DAMAGE_TYPE,
  DAMAGE_COLORS,
} from '../core/constants.js';
import { clamp, lerp, dist, angleBetween, formatNumber } from '../core/utils.js';
import { BIOMES } from '../data/dungeons.js';
import { CLASSES } from '../data/classes.js';
import {
  initSpriteAtlas,
  getEntitySprite,
  getPropSprite,
  getTileSprite,
  getIconCanvas,
} from './pixelArt.js';

const FONT_UI = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif';

const CLASS_AURA_COLORS = {
  berserker: '#ef4444',
  ranger: '#4ade80',
  arcanist: '#a855f7',
};

const BIOME_LIGHT_TINTS = {
  town: [14, 10, 18],
  outskirts: [10, 14, 14],
  crypt: [8, 10, 22],
  plague: [8, 16, 12],
  ember: [20, 8, 10],
  abyss: [14, 6, 26],
};

const BIOME_MINIMAP_FLOOR = {
  town: '#3c3632',
  outskirts: '#2c382a',
  crypt: '#2b2d3b',
  plague: '#233428',
  ember: '#382422',
  abyss: '#281e3f',
};

const RARITY_LABEL_PRIORITY = {
  [RARITY.UNIQUE]: 100,
  [RARITY.SET]: 90,
  abyss_seal: 85,
  [RARITY.RARE]: 75,
  waystone: 65,
  [RARITY.MAGIC]: 50,
  potion_hp: 35,
  potion_mp: 34,
  [RARITY.COMMON]: 20,
  gold: 10,
};

function hexToRgba(hex, alpha) {
  if (!hex || hex[0] !== '#') return `rgba(255, 255, 255, ${alpha})`;
  const h = hex.length === 4
    ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
    : hex;
  const n = parseInt(h.slice(1, 7), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function getLootKind(loot) {
  if (!loot) return 'unknown';
  if (loot.item) return 'item';
  return loot.kind || loot.type || 'gold';
}

function getLootDisplayMeta(loot) {
  const kind = getLootKind(loot);
  if (kind === 'item' && loot.item) {
    const item = loot.item;
    const info = RARITY_INFO[item.rarity] || RARITY_INFO[RARITY.COMMON];
    const plus = item.upgradeLevel > 0 ? ` +${item.upgradeLevel}` : '';
    const prefix = item.rarity === RARITY.UNIQUE ? '★ ' : item.rarity === RARITY.SET ? '◆ ' : '';
    return {
      text: `${prefix}${item.name}${plus}`,
      color: info.color,
      border: info.border,
      beamColor: info.beamColor,
      icon: item.icon || 'sword',
      priority: RARITY_LABEL_PRIORITY[item.rarity] ?? 20,
      isHighValue: item.rarity === RARITY.RARE || item.rarity === RARITY.SET || item.rarity === RARITY.UNIQUE,
    };
  }
  if (kind === 'gold') {
    const amt = loot.amount ?? loot.value ?? 1;
    return {
      text: `${formatNumber(amt)} 金币`,
      color: '#facc15',
      border: '#a16207',
      beamColor: null,
      icon: 'gold',
      priority: RARITY_LABEL_PRIORITY.gold,
      isHighValue: false,
    };
  }
  if (kind === 'dust') {
    const amt = loot.amount ?? loot.value ?? 1;
    return {
      text: `${formatNumber(amt)} 秘境粉尘`,
      color: '#38bdf8',
      border: '#0284c7',
      beamColor: null,
      icon: 'waystone',
      priority: RARITY_LABEL_PRIORITY.gold + 2,
      isHighValue: false,
    };
  }
  if (kind === 'potion_hp' || kind === 'hp_potion') {
    const amt = loot.amount > 1 ? ` ×${loot.amount}` : '';
    return {
      text: `生命药水${amt}`,
      color: '#fca5a5',
      border: '#dc2626',
      beamColor: null,
      icon: 'potion_hp',
      priority: RARITY_LABEL_PRIORITY.potion_hp,
      isHighValue: false,
    };
  }
  if (kind === 'potion_mp' || kind === 'mp_potion') {
    const amt = loot.amount > 1 ? ` ×${loot.amount}` : '';
    return {
      text: `法力药水${amt}`,
      color: '#93c5fd',
      border: '#2563eb',
      beamColor: null,
      icon: 'potion_mp',
      priority: RARITY_LABEL_PRIORITY.potion_mp,
      isHighValue: false,
    };
  }
  if (kind === 'waystone' || kind === 'waystones') {
    const amt = loot.amount > 1 ? ` ×${loot.amount}` : '';
    return {
      text: `暗影符石${amt}`,
      color: '#38bdf8',
      border: '#0284c7',
      beamColor: '#38bdf8',
      icon: 'waystone',
      priority: RARITY_LABEL_PRIORITY.waystone,
      isHighValue: true,
    };
  }
  if (kind === 'abyss_seal' || kind === 'abyssSeals') {
    const amt = loot.amount > 1 ? ` ×${loot.amount}` : '';
    return {
      text: `★ 深渊印记${amt}`,
      color: '#e879f9',
      border: '#a855f7',
      beamColor: '#c084fc',
      icon: 'abyss_seal',
      priority: RARITY_LABEL_PRIORITY.abyss_seal,
      isHighValue: true,
    };
  }
  return {
    text: loot.name || '战利品',
    color: '#e2e8f0',
    border: '#64748b',
    beamColor: null,
    icon: loot.icon || 'gold',
    priority: 15,
    isHighValue: false,
  };
}

function resolvePortalSpriteKey(portal) {
  if (!portal) return 'portal_blue';
  if (portal.sprite) return portal.sprite;
  const t = portal.type || portal.targetZone || '';
  if (t === 'town') return 'portal_blue';
  if (t === 'abyss' || t === 'void') return 'portal_void';
  if (t === 'ember' || t === 'boss' || t === 'dungeon') return 'portal_crimson';
  return 'portal_blue';
}

function isExploredAtWorld(map, wx, wy) {
  if (!map || map.zoneType === ZONE_TYPE.TOWN || !map.explored) return true;
  const tx = Math.floor(wx / TILE_SIZE);
  const ty = Math.floor(wy / TILE_SIZE);
  if (ty < 0 || ty >= map.height || tx < 0 || tx >= map.width) return false;
  return Boolean(map.explored[ty][tx]);
}

function hasStatus(entity, keys) {
  const st = entity?.statuses;
  if (!st) return false;
  for (const k of keys) {
    const v = st[k];
    if (!v) continue;
    if (typeof v === 'number' && v > 0) return true;
    if (typeof v === 'object' && ((v.timer ?? v.duration ?? v.remaining ?? 1) > 0)) return true;
    if (v === true) return true;
  }
  return false;
}

function hasBuff(player, keys) {
  const buffs = player?.buffs;
  if (!Array.isArray(buffs)) return false;
  for (const b of buffs) {
    if (!b) continue;
    if ((b.timer ?? b.remaining ?? b.duration ?? 1) <= 0) continue;
    const id = b.id || b.type || b.skillId || '';
    for (const k of keys) {
      if (id === k || id.includes(k)) return true;
    }
  }
  return false;
}

export class WorldRenderer {
  constructor(canvas, minimapCanvas = null) {
    initSpriteAtlas();

    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.minimapCanvas = minimapCanvas;
    this.minimapCtx = minimapCanvas ? minimapCanvas.getContext('2d') : null;

    this.zoom = 1.25;
    this.dpr = 1;
    this.screenWidth = 1280;
    this.screenHeight = 720;

    // Smooth camera state (world coordinates of top-left corner)
    this.camX = 0;
    this.camY = 0;
    this.renderCamX = 0;
    this.renderCamY = 0;
    this.camInitialized = false;
    this._lastMapId = null;
    this._lastTime = 0;

    // Offscreen lighting canvas (rendered at 0.5x screen resolution for silky 60 FPS glow)
    this.lightScale = 0.5;
    this.lightCanvas = document.createElement('canvas');
    this.lightCtx = this.lightCanvas.getContext('2d');

    // Screen-space clickable & hoverable ground loot nameplates
    this.lastLootLabels = [];

    // Biome atmospheric floating motes
    this.ambientParticles = [];
    this._ambientBiome = null;

    // Reusable per-frame pools to reduce GC pressure
    this._lightsBuffer = [];
    this._drawList = [];
    this._overlayTags = [];

    this.resize();
  }

  resize() {
    if (!this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(320, Math.round(rect.width || this.canvas.clientWidth || window.innerWidth || 1280));
    const cssH = Math.max(240, Math.round(rect.height || this.canvas.clientHeight || window.innerHeight || 720));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.screenWidth = cssW;
    this.screenHeight = cssH;
    this.dpr = dpr;

    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    if (this.ctx) {
      this.ctx.imageSmoothingEnabled = false;
    }

    const lw = Math.max(1, Math.ceil(cssW * this.lightScale));
    const lh = Math.max(1, Math.ceil(cssH * this.lightScale));
    if (this.lightCanvas.width !== lw || this.lightCanvas.height !== lh) {
      this.lightCanvas.width = lw;
      this.lightCanvas.height = lh;
    }

    if (this.minimapCanvas && this.minimapCtx) {
      this.minimapCtx.imageSmoothingEnabled = false;
    }
  }

  setZoom(zoom) {
    this.zoom = clamp(Number(zoom) || 1.25, 0.85, 2.25);
  }

  getCamera() {
    const viewW = this.screenWidth / this.zoom;
    const viewH = this.screenHeight / this.zoom;
    return {
      x: this.renderCamX,
      y: this.renderCamY,
      width: viewW,
      height: viewH,
      viewW,
      viewH,
      zoom: this.zoom,
      screenWidth: this.screenWidth,
      screenHeight: this.screenHeight,
    };
  }

  screenToWorld(sx, sy) {
    return {
      x: this.renderCamX + sx / this.zoom,
      y: this.renderCamY + sy / this.zoom,
    };
  }

  worldToScreen(wx, wy) {
    return {
      x: (wx - this.renderCamX) * this.zoom,
      y: (wy - this.renderCamY) * this.zoom,
    };
  }

  /**
   * Returns the top-most ground loot label under `(screenX, screenY)` or `null`.
   */
  hitTestLootLabel(screenX, screenY) {
    for (let i = this.lastLootLabels.length - 1; i >= 0; i--) {
      const lbl = this.lastLootLabels[i];
      if (
        screenX >= lbl.x &&
        screenX <= lbl.x + lbl.w &&
        screenY >= lbl.y &&
        screenY <= lbl.y + lbl.h
      ) {
        return lbl;
      }
    }
    return null;
  }

  /**
   * Returns the hovered interactive entity under `(screenX, screenY)`:
   * `{ kind: 'monster' | 'npc' | 'prop' | 'portal', type, entity }` or `null`.
   */
  hitTestEntity(state, screenX, screenY) {
    if (!state || !state.map) return null;
    const map = state.map;
    const { x: wx, y: wy } = this.screenToWorld(screenX, screenY);

    // 1. Check alive visible monsters (prioritize Boss / Rare / closest to cursor)
    let bestMonster = null;
    let bestMonsterDist = Infinity;
    const monsters = map.monsters || [];
    for (let i = 0; i < monsters.length; i++) {
      const m = monsters[i];
      if (!m || m.dead) continue;
      if (!isExploredAtWorld(map, m.x, m.y)) continue;
      const hitR = Math.max(20, (m.radius || 14) * (m.isBoss ? 1.55 : 1.45));
      const cy = m.y - (m.isBoss ? 14 : 6);
      const d = dist(wx, wy, m.x, cy);
      if (d <= hitR && d < bestMonsterDist) {
        bestMonsterDist = d;
        bestMonster = m;
      }
    }
    if (bestMonster) {
      return { kind: 'monster', type: 'monster', entity: bestMonster };
    }

    // 2. Check Town NPCs
    const npcs = map.npcs || [];
    for (let i = 0; i < npcs.length; i++) {
      const npc = npcs[i];
      if (!npc) continue;
      const hitR = Math.max(24, (npc.radius || 20) + 10);
      if (dist(wx, wy, npc.x, npc.y - 8) <= hitR) {
        return { kind: 'npc', type: 'npc', entity: npc };
      }
    }

    // 3. Check Interactive Props (chests, shrines, unbroken destructibles)
    const props = map.props || [];
    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      if (!p || p.broken) continue;
      if (p.kind === 'chest' && p.opened) continue;
      if (p.kind === 'shrine' && p.used) continue;
      if (!isExploredAtWorld(map, p.x, p.y)) continue;
      const hitR = Math.max(18, (p.radius || 16) + 6);
      if (dist(wx, wy, p.x, p.y - 4) <= hitR) {
        return { kind: 'prop', type: 'prop', entity: p };
      }
    }

    // 4. Check Portals (including Main-Quest Return Altar)
    const portals = map.portals || [];
    for (let i = 0; i < portals.length; i++) {
      const portal = portals[i];
      if (!portal) continue;
      if (!isExploredAtWorld(map, portal.x, portal.y)) continue;
      const hitR = Math.max(28, portal.radius || 30);
      if (dist(wx, wy, portal.x, portal.y - 6) <= hitR) {
        return { kind: 'portal', type: 'portal', entity: portal };
      }
    }

    // 5. Check Dungeon Waypoints
    const waypoints = map.waypoints || [];
    for (let i = 0; i < waypoints.length; i++) {
      const wp = waypoints[i];
      if (!wp) continue;
      if (!isExploredAtWorld(map, wp.x, wp.y)) continue;
      if (dist(wx, wy, wp.x, wp.y) <= 28) {
        return { kind: 'waypoint', type: 'waypoint', entity: wp };
      }
    }

    return null;
  }

  // ==========================================================================
  // Main Render Pipeline
  // ==========================================================================

  render(state, time = performance.now() * 0.001) {
    if (!this.ctx || !state || !state.map) return;
    const ctx = this.ctx;
    const map = state.map;
    const player = state.player;
    const biomeDef = BIOMES[map.biome] || BIOMES.crypt;

    // Normalize time to seconds if caller passed milliseconds
    const tSec = time > 1e8 ? time * 0.001 : time;
    const dt = this._lastTime > 0 ? clamp(tSec - this._lastTime, 0.001, 0.05) : 0.016;
    this._lastTime = tSec;

    // Update camera smoothly centered on player
    this._updateCamera(state, dt);
    const cam = this.getCamera();

    // Update ambient biome particles
    this._updateAmbientParticles(biomeDef, cam, dt);

    // Clear full backing canvas with deep obsidian void
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#07050b';
    ctx.fillRect(0, 0, this.screenWidth, this.screenHeight);

    // Prepare per-frame buffers
    this._lightsBuffer.length = 0;
    this._drawList.length = 0;
    this._overlayTags.length = 0;

    // Begin world-space camera transform (pixel-snapped to prevent subpixel tile seams)
    const snapCamX = Math.round(cam.x * this.zoom * this.dpr) / (this.zoom * this.dpr);
    const snapCamY = Math.round(cam.y * this.zoom * this.dpr) / (this.zoom * this.dpr);
    const renderCam = { ...cam, x: snapCamX, y: snapCamY };

    ctx.save();
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(-snapCamX, -snapCamY);
    ctx.imageSmoothingEnabled = false;

    // LAYER 1: Culled Tilemap & Fog-of-War
    this._renderTilemap(ctx, map, player, renderCam, tSec);

    // LAYER 2: Ground Decals, Portals, Hazards, Boss Telegraphs, Elite Auras & Ground World VFX
    this._renderGroundLayer(ctx, state, renderCam, tSec);

    // LAYER 3: Y-Sorted World Entities (Props, Torches, NPCs, Monsters, Player)
    this._renderEntities(ctx, state, renderCam, tSec);

    // LAYER 4: Projectiles & Trails
    this._renderProjectiles(ctx, state, renderCam, tSec);

    // Ambient biome particles (behind darkness or softly glowing)
    this._renderAmbientParticles(ctx, biomeDef, tSec);

    ctx.restore();

    // LAYER 5: Atmospheric Dynamic Offscreen Lighting Overlay & Warm Additive Torchlight
    this._renderLighting(ctx, state, biomeDef, renderCam, tSec);

    // LAYER 6A: Ground Loot Items & Shimmering Loot Beams (rendered over darkness so drops gleam!)
    ctx.save();
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(-snapCamX, -snapCamY);
    ctx.imageSmoothingEnabled = false;
    const visibleLoots = this._renderGroundLootSpritesAndBeams(ctx, state, renderCam, tSec);

    // LAYER 7: Overlay VFX (Slashes, Whirlwinds, Lightning, Particles, Floating Damage Numbers)
    if (state.vfx && typeof state.vfx.renderOverlay === 'function') {
      state.vfx.renderOverlay(ctx, renderCam);
    }
    ctx.restore();

    // Screen-space crisp text layers (NPC nameplates, Portal signs, Clickable Loot Labels)
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this._renderScreenSpaceTags(ctx, state, renderCam, tSec);
    this._renderLootLabels(ctx, state, visibleLoots, renderCam);
  }

  // ==========================================================================
  // Camera Update
  // ==========================================================================

  _updateCamera(state, dt) {
    const map = state.map;
    const player = state.player;
    const viewW = this.screenWidth / this.zoom;
    const viewH = this.screenHeight / this.zoom;
    const mapPxW = map.width * TILE_SIZE;
    const mapPxH = map.height * TILE_SIZE;

    const focusX = player ? player.x : (map.spawnPos?.x ?? mapPxW * 0.5);
    const focusY = player ? player.y : (map.spawnPos?.y ?? mapPxH * 0.5);

    let targetX = focusX - viewW * 0.5;
    let targetY = focusY - viewH * 0.5;

    // Keep viewport neatly framed to map edges (or centered if map is smaller than viewport)
    if (mapPxW <= viewW) {
      targetX = (mapPxW - viewW) * 0.5;
    } else {
      targetX = clamp(targetX, -TILE_SIZE, mapPxW - viewW + TILE_SIZE);
    }
    if (mapPxH <= viewH) {
      targetY = (mapPxH - viewH) * 0.5;
    } else {
      targetY = clamp(targetY, -TILE_SIZE, mapPxH - viewH + TILE_SIZE);
    }

    const mapChanged = this._lastMapId !== map.id;
    const jumpDist = dist(this.camX, this.camY, targetX, targetY);
    if (!this.camInitialized || mapChanged || jumpDist > 360) {
      this.camX = targetX;
      this.camY = targetY;
      this.camInitialized = true;
      this._lastMapId = map.id;
    } else {
      const alpha = 1 - Math.exp(-11 * dt);
      this.camX = lerp(this.camX, targetX, alpha);
      this.camY = lerp(this.camY, targetY, alpha);
    }

    const shake = state.vfx?.getShakeOffset?.() || { x: 0, y: 0 };
    this.renderCamX = this.camX + (shake.x || 0);
    this.renderCamY = this.camY + (shake.y || 0);
  }

  // ==========================================================================
  // LAYER 1: Tilemap & Fog of War
  // ==========================================================================

  _renderTilemap(ctx, map, player, cam, time) {
    const minTx = Math.max(0, Math.floor(cam.x / TILE_SIZE) - 1);
    const maxTx = Math.min(map.width - 1, Math.ceil((cam.x + cam.width) / TILE_SIZE) + 1);
    const minTy = Math.max(0, Math.floor(cam.y / TILE_SIZE) - 1);
    const maxTy = Math.min(map.height - 1, Math.ceil((cam.y + cam.height) / TILE_SIZE) + 1);

    const isTown = map.zoneType === ZONE_TYPE.TOWN;
    const px = player ? player.x : map.spawnPos?.x || 0;
    const py = player ? player.y : map.spawnPos?.y || 0;
    const sightInner = 6.2 * TILE_SIZE;
    const sightOuter = 8.4 * TILE_SIZE;
    const sightInnerSq = sightInner * sightInner;
    const sightOuterSq = sightOuter * sightOuter;
    const hazardFrame = Math.floor(time * 2.4);

    for (let ty = minTy; ty <= maxTy; ty++) {
      const tileRow = map.tiles[ty];
      const varRow = map.tileVariants ? map.tileVariants[ty] : null;
      const expRow = map.explored ? map.explored[ty] : null;
      const wy = ty * TILE_SIZE;

      for (let tx = minTx; tx <= maxTx; tx++) {
        const t = tileRow[tx];
        if (t === TILE_TYPE.VOID) continue;
        if (!isTown && expRow && !expRow[tx]) continue;

        const wx = tx * TILE_SIZE;
        const v = varRow ? varRow[tx] : 0;

        let kind = 'floor';
        let variant = v;
        if (t === TILE_TYPE.FLOOR_ALT) {
          kind = 'floor';
          variant = (v + 1) % 3;
        } else if (t === TILE_TYPE.WALL) {
          kind = 'wall';
          variant = 0;
        } else if (t === TILE_TYPE.WALL_TOP) {
          kind = 'wall_top';
          variant = 0;
        } else if (t === TILE_TYPE.WATER_OR_LAVA) {
          kind = 'hazard';
          variant = (hazardFrame + ((tx + ty) & 3)) % 3;
        } else if (t === TILE_TYPE.CARPET) {
          kind = 'carpet';
          variant = 0;
        } else if (t === TILE_TYPE.PILLAR) {
          kind = 'pillar';
          variant = 0;
        } else if (t === TILE_TYPE.DOOR) {
          kind = 'floor';
          variant = 0;
        }

        const sprite = getTileSprite(map.biome, kind, variant);
        if (sprite) {
          ctx.drawImage(sprite, wx, wy, TILE_SIZE, TILE_SIZE);
        }

        // Subtle tint differentiation on FLOOR_ALT for architectural richness
        if (t === TILE_TYPE.FLOOR_ALT) {
          ctx.fillStyle = 'rgba(255, 245, 220, 0.035)';
          ctx.fillRect(wx, wy, TILE_SIZE, TILE_SIZE);
        }

        // Subtle ambient wall drop shadow cast onto walkable tile immediately south of a WALL
        if (
          (t === TILE_TYPE.FLOOR || t === TILE_TYPE.FLOOR_ALT || t === TILE_TYPE.CARPET) &&
          ty > 0 &&
          map.tiles[ty - 1][tx] === TILE_TYPE.WALL
        ) {
          ctx.fillStyle = 'rgba(5, 3, 12, 0.34)';
          ctx.fillRect(wx, wy, TILE_SIZE, 6);
        }

        // Explored-but-distant fog dimming in dungeons & outskirts
        if (!isTown) {
          const cx = wx + TILE_SIZE * 0.5;
          const cy = wy + TILE_SIZE * 0.5;
          const dx = cx - px;
          const dy = cy - py;
          const dSq = dx * dx + dy * dy;
          if (dSq > sightInnerSq) {
            const frac = dSq >= sightOuterSq
              ? 1
              : (Math.sqrt(dSq) - sightInner) / (sightOuter - sightInner);
            ctx.fillStyle = `rgba(5, 4, 10, ${(0.45 * frac).toFixed(3)})`;
            ctx.fillRect(wx, wy, TILE_SIZE, TILE_SIZE);
          }
        }
      }
    }
  }

  // ==========================================================================
  // LAYER 2: Portals, Ground Hazards, Boss Telegraphs, Elite Auras & World VFX
  // ==========================================================================

  _renderGroundLayer(ctx, state, cam, time) {
    const map = state.map;

    // 1. World-level VFX (telegraphs, expanding nova rings, beams) beneath feet
    if (state.vfx && typeof state.vfx.renderWorld === 'function') {
      state.vfx.renderWorld(ctx, cam);
    }

    // 1.5. Live Primary Attack & Skill Range / Hitbox Indicators (in combat zones)
    this._renderCombatIndicators(ctx, state, time);

    // 2. Dungeon Waypoint Pads
    const waypoints = map.waypoints || [];
    for (let i = 0; i < waypoints.length; i++) {
      const wp = waypoints[i];
      if (!wp) continue;
      if (!this._inCam(wp.x, wp.y, 72, cam)) continue;
      if (!isExploredAtWorld(map, wp.x, wp.y)) continue;
      this._drawWaypoint(ctx, wp, state, time);
    }

    // 2.5. Portals & Main-Quest Return Altar
    const portals = map.portals || [];
    for (let i = 0; i < portals.length; i++) {
      const portal = portals[i];
      if (!portal) continue;
      if (!this._inCam(portal.x, portal.y, 72, cam)) continue;
      if (!isExploredAtWorld(map, portal.x, portal.y)) continue;
      this._drawPortal(ctx, portal, state, time);
    }

    // 3. Active Ground Hazards (traps, elemental pools, boss telegraphs)
    const hazards = state.hazards || [];
    for (let i = 0; i < hazards.length; i++) {
      const h = hazards[i];
      if (!h) continue;
      const r = h.radius || 48;
      if (!this._inCam(h.x, h.y, r + 32, cam)) continue;
      this._drawHazard(ctx, h, time);
    }

    // 4. Elite Ground Auras & Monster-attached Telegraphs
    const monsters = map.monsters || [];
    for (let i = 0; i < monsters.length; i++) {
      const m = monsters[i];
      if (!m || m.dead) continue;
      if (!this._inCam(m.x, m.y, 200, cam)) continue;
      if (!isExploredAtWorld(map, m.x, m.y)) continue;

      if (m.activeTelegraph) {
        this._drawMonsterTelegraph(ctx, m, m.activeTelegraph, time);
      }

      if (m.eliteTier && m.eliteTier !== ELITE_TIER.NORMAL) {
        this._drawEliteGroundAura(ctx, m, time);
      }

      // Mobile Smart Auto-Target Lock Reticle (pulsing golden corners around locked enemy!)
      if (state.lockedMonster && state.lockedMonster.id === m.id && !m.dead) {
        const lr = (m.radius || 14) + 8 + Math.sin(time * 8) * 1.6;
        const lry = lr * 0.52;
        ctx.save();
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 2.0;
        ctx.globalAlpha = 0.92;
        ctx.beginPath();
        ctx.ellipse(m.x, m.y + 4, lr, lry, 0, 0, Math.PI * 2);
        ctx.stroke();
        // Tiny golden diamond pointer above head
        const bob = Math.sin(time * 7) * 2;
        const py = m.y - (m.isBoss ? 48 : 30) + bob;
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.moveTo(m.x, py + 6);
        ctx.lineTo(m.x - 4, py);
        ctx.lineTo(m.x + 4, py);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Hover target ring
      if (this._isHovered(state, m.id)) {
        ctx.save();
        ctx.strokeStyle = m.isBoss ? '#f43f5e' : '#facc15';
        ctx.lineWidth = 1.6;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.ellipse(m.x, m.y + 4, (m.radius || 14) + 5, ((m.radius || 14) + 5) * 0.45, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  _drawWaypoint(ctx, wp, state, time) {
    const active = Boolean(wp.activated);
    const isNear = state.player && dist(state.player.x, state.player.y, wp.x, wp.y) <= 78;
    const isHovered = this._isHovered(state, wp.id);
    const pulse = 0.78 + Math.sin(time * 4.2 + wp.x * 0.1) * 0.22;

    if (active) {
      this._lightsBuffer.push({
        x: wp.x,
        y: wp.y,
        radius: 105 * (0.94 + 0.08 * pulse),
        color: '#38bdf8',
        intensity: 0.78,
        glowAlpha: 0.14,
      });
    }

    ctx.save();
    // Carved stone octagonal pad
    ctx.fillStyle = active ? '#1b263b' : '#1b1824';
    ctx.strokeStyle = isHovered || isNear ? '#fde047' : active ? '#38bdf8' : '#524b63';
    ctx.lineWidth = isHovered || isNear ? 2 : 1.5;
    ctx.beginPath();
    ctx.ellipse(wp.x, wp.y, 22, 13, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Inner rune ring
    ctx.strokeStyle = active ? `rgba(103, 232, 249, ${(0.75 * pulse).toFixed(2)})` : 'rgba(148, 163, 184, 0.28)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(wp.x, wp.y, 14, 8, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Rotating glowing cyan rune diamond & rising motes when activated
    if (active) {
      const a = time * 1.8;
      ctx.fillStyle = `rgba(56, 189, 248, ${(0.28 * pulse).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(wp.x, wp.y, 12, 6.5, 0, 0, Math.PI * 2);
      ctx.fill();

      for (let i = 0; i < 4; i++) {
        const ang = a + (i * Math.PI) / 2;
        const rx = wp.x + Math.cos(ang) * 14;
        const ry = wp.y + Math.sin(ang) * 8;
        ctx.fillStyle = '#bae6fd';
        ctx.fillRect(Math.round(rx) - 1, Math.round(ry) - 1, 2, 2);
      }

      // Vertical floating arcane motes
      for (let i = 0; i < 3; i++) {
        const p = (time * 0.9 + i * 0.33) % 1;
        ctx.fillStyle = `rgba(125, 211, 252, ${((1 - p) * 0.85).toFixed(2)})`;
        ctx.fillRect(Math.round(wp.x + Math.sin(time * 4 + i * 2) * 7), Math.round(wp.y - 4 - p * 26), 2, 2);
      }
    }
    ctx.restore();

    if (isNear || isHovered || active) {
      this._overlayTags.push({
        x: wp.x,
        y: wp.y - 22,
        text: active ? `传送阵 · ${wp.name}` : `${wp.name} (靠近激活)`,
        color: isNear || isHovered ? '#fef08a' : active ? '#7dd3fc' : '#94a3b8',
      });
    }
  }

  _renderCombatIndicators(ctx, state, time) {
    const map = state.map;
    const player = state.player;
    if (!map || !player || player.dead) return;
    if (map.zoneType === ZONE_TYPE.TOWN) return;

    const aimX = typeof state.aimWorldX === 'number' ? state.aimWorldX : player.x + Math.cos(player.facingAngle || 0) * 100;
    const aimY = typeof state.aimWorldY === 'number' ? state.aimWorldY : player.y + Math.sin(player.facingAngle || 0) * 100;
    const aimAngle = angleBetween(player.x, player.y, aimX, aimY);
    const swingFlash = clamp((player.attackAnimTimer || 0) / Math.max(0.01, player.attackAnimDuration || 0.22), 0, 1);

    ctx.save();

    // 1. Primary Attack Live Hitbox / Range Visualization
    if (player.classId === CLASS_ID.BERSERKER) {
      const range = 68;
      const halfArc = 1.0; // 2.0 rad total (~115 deg, exact match to usePrimaryAttack)
      const startA = aimAngle - halfArc;
      const endA = aimAngle + halfArc;

      // Translucent cleave sector on floor
      ctx.beginPath();
      ctx.moveTo(player.x, player.y);
      ctx.arc(player.x, player.y, range, startA, endA);
      ctx.closePath();
      ctx.fillStyle = swingFlash > 0
        ? `rgba(239, 68, 68, ${(0.14 + 0.24 * swingFlash).toFixed(3)})`
        : 'rgba(248, 250, 252, 0.065)';
      ctx.fill();

      // Crisp arc perimeter so player sees exact cleave reach
      ctx.strokeStyle = swingFlash > 0
        ? `rgba(254, 226, 226, ${(0.45 + 0.5 * swingFlash).toFixed(3)})`
        : 'rgba(248, 250, 252, 0.28)';
      ctx.lineWidth = swingFlash > 0 ? 2.2 : 1.3;
      ctx.setLineDash(swingFlash > 0 ? [] : [5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Highlight every living enemy inside Berserker's cleave hitbox!
      for (const m of map.monsters || []) {
        if (!m || m.dead) continue;
        const d = dist(player.x, player.y, m.x, m.y);
        if (d > range + (m.radius || 12)) continue;
        const diff = Math.abs(Math.atan2(Math.sin(angleBetween(player.x, player.y, m.x, m.y) - aimAngle), Math.cos(angleBetween(player.x, player.y, m.x, m.y) - aimAngle)));
        if (d <= 26 || diff <= halfArc) {
          this._drawTargetBracket(ctx, m, swingFlash > 0 ? '#fde047' : '#f87171', time);
        }
      }
    } else if (player.classId === CLASS_ID.RANGER) {
      const maxLen = 360;
      const dCursor = clamp(dist(player.x, player.y, aimX, aimY), 40, maxLen);
      const ex = player.x + Math.cos(aimAngle) * dCursor;
      const ey = player.y + Math.sin(aimAngle) * dCursor;

      // Dotted aim sightline
      ctx.strokeStyle = swingFlash > 0 ? 'rgba(254, 240, 138, 0.65)' : 'rgba(134, 239, 172, 0.26)';
      ctx.lineWidth = swingFlash > 0 ? 1.8 : 1.2;
      ctx.setLineDash([5, 6]);
      ctx.beginPath();
      ctx.moveTo(player.x + Math.cos(aimAngle) * 16, player.y + Math.sin(aimAngle) * 16);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      ctx.setLineDash([]);

      // Crisp aim reticle at cursor
      ctx.strokeStyle = swingFlash > 0 ? '#fde047' : 'rgba(134, 239, 172, 0.62)';
      ctx.lineWidth = 1.4;
      const r = swingFlash > 0 ? 9 : 7;
      ctx.beginPath();
      ctx.arc(aimX, aimY, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(aimX - r - 3, aimY); ctx.lineTo(aimX - r + 2, aimY);
      ctx.moveTo(aimX + r - 2, aimY); ctx.lineTo(aimX + r + 3, aimY);
      ctx.moveTo(aimX, aimY - r - 3); ctx.lineTo(aimX, aimY - r + 2);
      ctx.moveTo(aimX, aimY + r - 2); ctx.lineTo(aimX, aimY + r + 3);
      ctx.stroke();

      // Highlight enemies near the arrow line
      const dirX = Math.cos(aimAngle);
      const dirY = Math.sin(aimAngle);
      for (const m of map.monsters || []) {
        if (!m || m.dead) continue;
        const rx = m.x - player.x;
        const ry = m.y - player.y;
        const proj = rx * dirX + ry * dirY;
        if (proj < 10 || proj > maxLen) continue;
        const perp = Math.abs(rx * -dirY + ry * dirX);
        if (perp <= (m.radius || 12) + 8) {
          this._drawTargetBracket(ctx, m, '#86efac', time);
        }
      }
    } else if (player.classId === CLASS_ID.ARCANIST) {
      const maxLen = 340;
      const dCursor = clamp(dist(player.x, player.y, aimX, aimY), 24, maxLen);
      const tx = player.x + Math.cos(aimAngle) * dCursor;
      const ty = player.y + Math.sin(aimAngle) * dCursor;
      const splashR = 38; // Exact match to arcane_bolt aoeRadius

      ctx.strokeStyle = swingFlash > 0 ? 'rgba(216, 180, 254, 0.65)' : 'rgba(192, 132, 252, 0.25)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      ctx.moveTo(player.x + Math.cos(aimAngle) * 16, player.y + Math.sin(aimAngle) * 16);
      ctx.lineTo(tx, ty);
      ctx.stroke();

      // Arcane bolt splash radius preview around cursor target!
      ctx.fillStyle = swingFlash > 0 ? 'rgba(192, 132, 252, 0.16)' : 'rgba(192, 132, 252, 0.06)';
      ctx.beginPath();
      ctx.arc(tx, ty, splashR, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = swingFlash > 0 ? 'rgba(233, 213, 255, 0.78)' : 'rgba(192, 132, 252, 0.35)';
      ctx.stroke();
      ctx.setLineDash([]);

      for (const m of map.monsters || []) {
        if (!m || m.dead) continue;
        if (dist(tx, ty, m.x, m.y) <= splashR + (m.radius || 12)) {
          this._drawTargetBracket(ctx, m, '#d8b4fe', time);
        }
      }
    }

    // 2. Skill Hover OR Touch Press-and-Drag Range / AoE Preview
    const hoveredIdx = state.hoveredSkillIndex;
    if (typeof hoveredIdx === 'number' && hoveredIdx >= 1) {
      const cls = CLASSES[player.classId];
      const activeSkills = cls ? cls.skills.filter((s) => s.type === 'active') : [];
      const sk = activeSkills[hoveredIdx - 1];
      if (sk) {
        const previewAimX = typeof state.skillDragAimX === 'number' ? state.skillDragAimX : aimX;
        const previewAimY = typeof state.skillDragAimY === 'number' ? state.skillDragAimY : aimY;
        const previewAngle = angleBetween(player.x, player.y, previewAimX, previewAimY);
        ctx.save();
        if (state.dragAimCancelled) ctx.globalAlpha = 0.32;
        this._drawSkillPreview(ctx, player, sk, previewAngle, previewAimX, previewAimY);
        ctx.restore();
      }
    }

    ctx.restore();
  }

  _drawTargetBracket(ctx, m, color, time) {
    const r = (m.radius || 14) + 5 + Math.sin(time * 9) * 1.2;
    const ry = r * 0.48;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.ellipse(m.x, m.y + 4, r, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  _drawSkillPreview(ctx, player, sk, aimAngle, aimX, aimY) {
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 2;

    if (sk.id === 'cleave') {
      const range = sk.range || 86;
      const half = (sk.arcAngle || 2.1) * 0.5;
      ctx.fillStyle = 'rgba(239, 68, 68, 0.16)';
      ctx.strokeStyle = '#f87171';
      ctx.beginPath();
      ctx.moveTo(player.x, player.y);
      ctx.arc(player.x, player.y, range, aimAngle - half, aimAngle + half);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (sk.id === 'whirlwind' || sk.id === 'battle_cry' || sk.id === 'frost_nova') {
      const rad = sk.id === 'whirlwind' ? (sk.radius || 78) : sk.id === 'battle_cry' ? 128 : (sk.radius || 138);
      const col = sk.id === 'frost_nova' ? '#67e8f9' : sk.id === 'battle_cry' ? '#f59e0b' : '#ef4444';
      ctx.fillStyle = hexToRgba(col, 0.14);
      ctx.strokeStyle = col;
      ctx.beginPath();
      ctx.arc(player.x, player.y, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (sk.id === 'leap_slam' || sk.id === 'frost_trap' || sk.id === 'arcane_blink' || sk.id === 'shadow_dash') {
      const maxD = sk.id === 'leap_slam' ? (sk.maxDistance || 230) : sk.id === 'frost_trap' ? 200 : sk.id === 'arcane_blink' ? 215 : (sk.dashDistance || 175);
      const col = sk.id === 'frost_trap' ? '#67e8f9' : sk.id === 'arcane_blink' ? '#c084fc' : sk.id === 'shadow_dash' ? '#4ade80' : '#f97316';
      // Max cast reach ring
      ctx.strokeStyle = hexToRgba(col, 0.35);
      ctx.beginPath();
      ctx.arc(player.x, player.y, maxD, 0, Math.PI * 2);
      ctx.stroke();
      // Landing / blast preview at clamped cursor
      const d = Math.min(maxD, dist(player.x, player.y, aimX, aimY));
      const tx = player.x + Math.cos(aimAngle) * d;
      const ty = player.y + Math.sin(aimAngle) * d;
      const blastR = sk.id === 'leap_slam' ? (sk.impactRadius || 96) : sk.id === 'frost_trap' ? (sk.blastRadius || 112) : sk.id === 'arcane_blink' ? 76 : 24;
      ctx.fillStyle = hexToRgba(col, 0.18);
      ctx.strokeStyle = col;
      ctx.beginPath();
      ctx.arc(tx, ty, blastR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (sk.id === 'multishot') {
      const spread = sk.spreadAngle || 0.58;
      ctx.fillStyle = 'rgba(250, 204, 21, 0.14)';
      ctx.strokeStyle = '#fde047';
      ctx.beginPath();
      ctx.moveTo(player.x, player.y);
      ctx.arc(player.x, player.y, 290, aimAngle - spread * 0.5, aimAngle + spread * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (sk.id === 'piercing_arrow') {
      ctx.strokeStyle = '#67e8f9';
      ctx.lineWidth = 10;
      ctx.globalAlpha = 0.3;
      ctx.beginPath();
      ctx.moveTo(player.x, player.y);
      ctx.lineTo(player.x + Math.cos(aimAngle) * 340, player.y + Math.sin(aimAngle) * 340);
      ctx.stroke();
    } else if (sk.id === 'void_orb') {
      const d = Math.min(310, dist(player.x, player.y, aimX, aimY));
      const tx = player.x + Math.cos(aimAngle) * d;
      const ty = player.y + Math.sin(aimAngle) * d;
      ctx.fillStyle = 'rgba(249, 115, 22, 0.16)';
      ctx.strokeStyle = '#fb923c';
      ctx.beginPath();
      ctx.arc(tx, ty, sk.blastRadius || 88, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (sk.id === 'chain_lightning') {
      ctx.strokeStyle = '#fde047';
      ctx.fillStyle = 'rgba(253, 224, 71, 0.12)';
      ctx.beginPath();
      ctx.arc(player.x, player.y, sk.bounceRange || 185, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.setLineDash([]);
    ctx.restore();
  }

  _drawPortal(ctx, portal, state, time) {
    const isAltar = Boolean(portal.isAltar || portal.type === 'return_altar');
    if (isAltar) {
      const pulse = 0.78 + Math.sin(time * 4.2) * 0.22;
      const isNear = state.player && dist(state.player.x, state.player.y, portal.x, portal.y) <= (portal.interactRadius || 72) + 14;
      const isHovered = this._isHovered(state, portal.id);

      this._lightsBuffer.push({
        x: portal.x,
        y: portal.y - 12,
        radius: 175 * (0.95 + 0.08 * pulse),
        color: '#fde047',
        intensity: 1.0,
        glowAlpha: 0.24,
      });

      ctx.save();
      // Radiant outer sanctuary halo
      ctx.fillStyle = `rgba(250, 204, 21, ${(0.18 * pulse).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(portal.x, portal.y + 6, 36, 17, 0, 0, Math.PI * 2);
      ctx.fill();

      // Rotating sacred circle
      ctx.strokeStyle = `rgba(254, 240, 138, ${(0.82 * pulse).toFixed(3)})`;
      ctx.lineWidth = isNear || isHovered ? 2.6 : 1.8;
      ctx.beginPath();
      ctx.ellipse(portal.x, portal.y + 6, 28, 13, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Stepped stone-gold altar pedestal
      ctx.fillStyle = '#2a2234';
      ctx.strokeStyle = '#d4aa5a';
      ctx.lineWidth = 2;
      ctx.fillRect(portal.x - 16, portal.y - 4, 32, 12);
      ctx.strokeRect(portal.x - 16, portal.y - 4, 32, 12);

      ctx.fillStyle = '#3d304c';
      ctx.fillRect(portal.x - 11, portal.y - 14, 22, 11);
      ctx.strokeRect(portal.x - 11, portal.y - 14, 22, 11);

      // Levitating golden-cyan crystal core
      const bob = Math.sin(time * 4.8) * 3;
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.moveTo(portal.x, portal.y - 34 + bob);
      ctx.lineTo(portal.x + 8, portal.y - 24 + bob);
      ctx.lineTo(portal.x, portal.y - 14 + bob);
      ctx.lineTo(portal.x - 8, portal.y - 24 + bob);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(portal.x - 2, portal.y - 27 + bob, 4, 6);

      // Tall golden skyward beacon beam so the Altar is unmistakable!
      if (state.vfx && typeof state.vfx.renderLootBeam === 'function') {
        state.vfx.renderLootBeam(ctx, portal.x, portal.y - 18, '#fde047', time);
      }
      ctx.restore();

      this._overlayTags.push({
        x: portal.x,
        y: portal.y - 46,
        text: isNear || isHovered ? '✦ [F] 圣光回城祭坛 · 领取秘匣并回城' : '✦ 圣光回城祭坛',
        color: '#fef08a',
      });
      return;
    }

    const col = portal.color || '#38bdf8';
    const pulse = 0.78 + Math.sin(time * 4.5 + portal.x) * 0.22;
    const isNear = state.player && dist(state.player.x, state.player.y, portal.x, portal.y) <= (portal.interactRadius || 58) + 12;
    const isHovered = this._isHovered(state, portal.id);

    // Register dynamic light
    this._lightsBuffer.push({
      x: portal.x,
      y: portal.y - 6,
      radius: 122 * (0.95 + 0.08 * pulse),
      color: col,
      intensity: 0.92,
      glowAlpha: 0.16,
    });

    ctx.save();
    // Swirling outer magic ring on ground
    ctx.fillStyle = hexToRgba(col, 0.16 * pulse);
    ctx.beginPath();
    ctx.ellipse(portal.x, portal.y + 6, 26, 12, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = hexToRgba(col, isNear || isHovered ? 0.95 : 0.65 * pulse);
    ctx.lineWidth = isNear || isHovered ? 2.2 : 1.5;
    ctx.beginPath();
    ctx.ellipse(portal.x, portal.y + 6, 24, 11, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Rotating magic arcs
    ctx.strokeStyle = '#ffffff';
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1.2;
    for (let a = 0; a < 3; a++) {
      const start = time * 2.4 + (a * Math.PI * 2) / 3;
      ctx.beginPath();
      ctx.ellipse(portal.x, portal.y + 6, 20, 9, 0, start, start + 0.65);
      ctx.stroke();
    }
    ctx.restore();

    // Animated pixel vortex sprite
    const sprite = getPropSprite(resolvePortalSpriteKey(portal), Math.floor(time * 7));
    if (sprite) {
      const w = sprite.width * SPRITE_SCALE;
      const h = sprite.height * SPRITE_SCALE;
      const bob = Math.sin(time * 3.5) * 2;
      ctx.drawImage(sprite, Math.round(portal.x - w * 0.5), Math.round(portal.y - h * 0.72 + bob), w, h);
    }

    // Queue crisp screen-space label
    this._overlayTags.push({
      wx: portal.x,
      wy: portal.y - 44,
      title: portal.label || '传送门',
      subtitle: isNear ? '[F / 点击] 进入' : null,
      color: col,
      highlight: isNear || isHovered,
    });
  }

  _drawHazard(ctx, h, time) {
    const x = h.x;
    const y = h.y;
    const r = h.radius || 46;
    const type = h.type || h.kind || 'arcane';
    const col = h.color ||
      (type.includes('frost') || type.includes('cold') ? '#67e8f9' :
       type.includes('poison') || type.includes('acid') ? '#4ade80' :
       type.includes('fire') || type.includes('meteor') || type.includes('lava') ? '#fb923c' :
       type.includes('telegraph') || type.includes('boss') ? '#ef4444' : '#c084fc');

    const maxDur = h.maxDuration || h.duration || h.maxLife || 1;
    const rem = h.timer ?? h.life ?? h.remaining ?? maxDur;
    const progress = clamp(1 - rem / Math.max(0.01, maxDur), 0, 1);
    const pulse = 0.75 + Math.sin(time * 9 + x) * 0.25;

    ctx.save();
    if (h.isTelegraph || type === 'telegraph') {
      // Growing red/violet boss telegraph
      ctx.fillStyle = hexToRgba(col, 0.14);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = hexToRgba(col, 0.22 + progress * 0.22);
      ctx.beginPath();
      ctx.arc(x, y, Math.max(4, r * progress), 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      // Persistent ground pool / frost trap / arcane zone
      ctx.fillStyle = hexToRgba(col, 0.22 * pulse);
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * 0.72, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = hexToRgba(col, 0.78);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * 0.72, 0, 0, Math.PI * 2);
      ctx.stroke();

      // Inner animated elemental detail
      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = 0.45 * pulse;
      ctx.lineWidth = 1;
      const innerR = r * (0.45 + 0.15 * Math.sin(time * 5));
      ctx.beginPath();
      ctx.ellipse(x, y, innerR, innerR * 0.72, 0, time * 2, time * 2 + Math.PI * 1.1);
      ctx.stroke();
    }
    ctx.restore();

    this._lightsBuffer.push({
      x,
      y,
      radius: Math.max(54, r * 1.4),
      color: col,
      intensity: 0.65,
      glowAlpha: 0.10,
    });
  }

  _drawMonsterTelegraph(ctx, monster, tele, time) {
    const col = tele.color || '#ef4444';
    const maxDur = Math.max(0.05, tele.duration || tele.maxTimer || 0.9);
    const rem = clamp(tele.timer ?? tele.remaining ?? 0, 0, maxDur);
    const prog = clamp(1 - rem / maxDur, 0, 1);

    ctx.save();
    if (tele.type === 'charge' || tele.shape === 'line') {
      const ang = tele.angle ?? Math.atan2((tele.targetY ?? monster.y) - monster.y, (tele.targetX ?? monster.x) - monster.x);
      const len = tele.range || tele.length || 220;
      const w = tele.width || 44;
      ctx.translate(monster.x, monster.y);
      ctx.rotate(ang);
      ctx.fillStyle = hexToRgba(col, 0.15);
      ctx.fillRect(0, -w * 0.5, len, w);
      ctx.fillStyle = hexToRgba(col, 0.34);
      ctx.fillRect(0, -w * 0.5, len * prog, w);
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.strokeRect(0, -w * 0.5, len, w);
    } else {
      const tx = tele.x ?? monster.x;
      const ty = tele.y ?? monster.y;
      const r = tele.radius || 140;
      ctx.fillStyle = hexToRgba(col, 0.13);
      ctx.beginPath();
      ctx.arc(tx, ty, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = hexToRgba(col, 0.25 + prog * 0.22);
      ctx.beginPath();
      ctx.arc(tx, ty, Math.max(4, r * prog), 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(tx, ty, r, 0, Math.PI * 2);
      ctx.stroke();

      // Pulsing danger crosshairs
      ctx.globalAlpha = 0.5 + 0.35 * Math.sin(time * 22);
      ctx.beginPath();
      ctx.arc(tx, ty, r * 0.92, time * 3, time * 3 + Math.PI * 0.6);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawEliteGroundAura(ctx, m, time) {
    const r = (m.radius || 14) + 6;
    const pulse = 0.72 + Math.sin(time * 5.2 + m.x) * 0.28;

    ctx.save();
    if (m.eliteTier === ELITE_TIER.CHAMPION) {
      ctx.fillStyle = `rgba(96, 165, 250, ${(0.16 * pulse).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(m.x, m.y + 4, r, r * 0.48, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(96, 165, 250, ${(0.78 * pulse).toFixed(3)})`;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    } else if (m.eliteTier === ELITE_TIER.RARE) {
      ctx.fillStyle = `rgba(250, 204, 21, ${(0.18 * pulse).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(m.x, m.y + 4, r + 3, (r + 3) * 0.48, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(250, 204, 21, ${(0.88 * pulse).toFixed(3)})`;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Rotating golden rune arcs
      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 1.2;
      for (let i = 0; i < 4; i++) {
        const a = time * 1.8 + (i * Math.PI) / 2;
        ctx.beginPath();
        ctx.ellipse(m.x, m.y + 4, r + 6, (r + 6) * 0.48, 0, a, a + 0.45);
        ctx.stroke();
      }
    } else if (m.eliteTier === ELITE_TIER.BOSS) {
      const br = r + 10;
      const bossCol = m.biome === 'abyss' ? '#c084fc' : m.biome === 'plague' ? '#4ade80' : m.biome === 'crypt' ? '#38bdf8' : '#f43f5e';
      ctx.fillStyle = hexToRgba(bossCol, 0.18 * pulse);
      ctx.beginPath();
      ctx.ellipse(m.x, m.y + 6, br, br * 0.48, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = hexToRgba('#f43f5e', 0.82 * pulse);
      ctx.lineWidth = 2.2;
      ctx.stroke();

      // Rotating arcane boss sigil arcs
      ctx.strokeStyle = hexToRgba(bossCol, 0.9);
      ctx.lineWidth = 1.5;
      for (let i = 0; i < 6; i++) {
        const a = -time * 1.5 + (i * Math.PI) / 3;
        ctx.beginPath();
        ctx.ellipse(m.x, m.y + 6, br + 6, (br + 6) * 0.48, 0, a, a + 0.38);
        ctx.stroke();
      }

      this._lightsBuffer.push({
        x: m.x,
        y: m.y - 10,
        radius: 130,
        color: bossCol,
        intensity: 0.72,
        glowAlpha: 0.14,
      });
    }

    // Affix visual cues (fire aura / shielded)
    if (Array.isArray(m.affixTags)) {
      if (m.affixTags.includes('fire_aura')) {
        const fr = r + 12;
        ctx.strokeStyle = `rgba(251, 146, 60, ${(0.45 * pulse).toFixed(3)})`;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.ellipse(m.x, m.y + 4, fr, fr * 0.5, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (m.affixTags.includes('shielded')) {
        ctx.strokeStyle = `rgba(250, 204, 21, ${(0.55 * pulse).toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(m.x, m.y - 6, r + 4, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // ==========================================================================
  // LAYER 3: Y-Sorted World Entities (Props, Torches, NPCs, Monsters, Player)
  // ==========================================================================

  _renderEntities(ctx, state, cam, time) {
    const map = state.map;
    const player = state.player;
    const list = this._drawList;
    list.length = 0;

    // 1. Torches / Braziers
    const torches = map.torches || [];
    for (let i = 0; i < torches.length; i++) {
      const torch = torches[i];
      if (!torch || !this._inCam(torch.x, torch.y, 160, cam)) continue;
      if (!isExploredAtWorld(map, torch.x, torch.y)) continue;

      const flicker = 0.93 + Math.sin(time * 9.5 + torch.x * 0.17) * 0.045 + Math.sin(time * 18.3 + torch.y * 0.13) * 0.025;
      this._lightsBuffer.push({
        x: torch.x,
        y: torch.y - 8,
        radius: (torch.radius || 125) * flicker,
        color: torch.color || '#ffaa44',
        intensity: 0.95,
        glowAlpha: 0.14,
      });

      if (this._inCam(torch.x, torch.y, 40, cam)) {
        list.push({ sortY: torch.y, kind: 'torch', obj: torch });
      }
    }

    // 2. Dungeon Props (Chests, Shrines, Destructibles)
    const props = map.props || [];
    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      if (!p || p.broken) continue;
      if (!this._inCam(p.x, p.y, 80, cam)) continue;
      if (!isExploredAtWorld(map, p.x, p.y)) continue;
      list.push({ sortY: p.y, kind: 'prop', obj: p });
    }

    // 3. Town NPCs
    const npcs = map.npcs || [];
    for (let i = 0; i < npcs.length; i++) {
      const npc = npcs[i];
      if (!npc || !this._inCam(npc.x, npc.y, 90, cam)) continue;
      list.push({ sortY: npc.y, kind: 'npc', obj: npc, idx: i });
    }

    // 4. Alive Monsters
    const monsters = map.monsters || [];
    for (let i = 0; i < monsters.length; i++) {
      const m = monsters[i];
      if (!m || m.dead) continue;
      if (!this._inCam(m.x, m.y, 90, cam)) continue;
      if (!isExploredAtWorld(map, m.x, m.y)) continue;
      list.push({ sortY: m.y, kind: 'monster', obj: m });
    }

    // 5. Player
    if (player) {
      list.push({ sortY: player.y, kind: 'player', obj: player });
    }

    // Stable Y-sort so feet depth overlaps naturally
    list.sort((a, b) => a.sortY - b.sortY);

    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      if (entry.kind === 'torch') {
        this._drawTorch(ctx, entry.obj, time);
      } else if (entry.kind === 'prop') {
        this._drawProp(ctx, entry.obj, state, time);
      } else if (entry.kind === 'npc') {
        this._drawNpc(ctx, entry.obj, entry.idx, state, time);
      } else if (entry.kind === 'monster') {
        this._drawMonster(ctx, entry.obj, state, time);
      } else if (entry.kind === 'player') {
        this._drawPlayer(ctx, entry.obj, state, time);
      }
    }
  }

  _drawShadow(ctx, x, y, rx, ry) {
    ctx.fillStyle = 'rgba(6, 4, 12, 0.52)';
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  _drawTorch(ctx, torch, time) {
    this._drawShadow(ctx, torch.x, torch.y + 4, 9, 4);
    const frame = Math.floor(time * 8.5 + torch.x * 0.07) % 3;
    const sprite = getPropSprite('torch', frame);
    if (sprite) {
      const w = sprite.width * SPRITE_SCALE;
      const h = sprite.height * SPRITE_SCALE;
      ctx.drawImage(sprite, Math.round(torch.x - w * 0.5), Math.round(torch.y - h + 8), w, h);
    }
  }

  _drawProp(ctx, prop, state, time) {
    const isNear = state.player && dist(state.player.x, state.player.y, prop.x, prop.y) <= (prop.interactRadius || 58);
    const isHovered = this._isHovered(state, prop.id);

    if (prop.kind === 'shrine') {
      const active = !prop.used;
      const col = prop.color || '#38bdf8';
      this._drawShadow(ctx, prop.x, prop.y + 5, 16, 6);

      if (active) {
        const pulse = 0.72 + Math.sin(time * 4.2 + prop.x) * 0.28;
        ctx.save();
        ctx.fillStyle = hexToRgba(col, 0.16 * pulse);
        ctx.beginPath();
        ctx.ellipse(prop.x, prop.y + 5, 22, 10, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(col, isNear || isHovered ? 0.95 : 0.65 * pulse);
        ctx.lineWidth = isNear || isHovered ? 2 : 1.3;
        ctx.stroke();
        ctx.restore();

        this._lightsBuffer.push({
          x: prop.x,
          y: prop.y - 10,
          radius: 105 * (0.94 + 0.08 * pulse),
          color: col,
          intensity: 0.88,
          glowAlpha: 0.15,
        });
      }

      const spriteKey = prop.shrineType || prop.propType || 'shrine_fury';
      const sprite = getPropSprite(spriteKey, active ? Math.floor(time * 3.5) : 0);
      if (sprite) {
        const w = sprite.width * SPRITE_SCALE;
        const h = sprite.height * SPRITE_SCALE;
        ctx.save();
        if (!active) ctx.globalAlpha = 0.48;
        ctx.drawImage(sprite, Math.round(prop.x - w * 0.5), Math.round(prop.y - h + 10), w, h);
        ctx.restore();
      }

      if (active && (isNear || isHovered)) {
        this._overlayTags.push({
          wx: prop.x,
          wy: prop.y - 42,
          title: prop.name || '神秘圣坛',
          subtitle: isNear ? '[F / 点击] 祈祷激活' : prop.description,
          color: col,
          highlight: true,
        });
      }
      return;
    }

    if (prop.kind === 'chest') {
      this._drawShadow(ctx, prop.x, prop.y + 5, 14, 5);
      const isGold = Boolean(prop.isGold || prop.propType === 'chest_gold');
      const closed = !prop.opened;

      if (closed && (isGold || isNear || isHovered)) {
        const col = isGold ? '#facc15' : '#e2e8f0';
        const pulse = 0.72 + Math.sin(time * 4.8 + prop.x) * 0.28;
        ctx.save();
        ctx.strokeStyle = hexToRgba(col, isNear || isHovered ? 0.95 : 0.55 * pulse);
        ctx.lineWidth = isNear || isHovered ? 2 : 1.3;
        ctx.beginPath();
        ctx.ellipse(prop.x, prop.y + 5, 19, 8, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        if (isGold) {
          this._lightsBuffer.push({
            x: prop.x,
            y: prop.y - 4,
            radius: 78,
            color: '#facc15',
            intensity: 0.75,
            glowAlpha: 0.12,
          });
        }
      }

      const spriteKey = isGold
        ? (prop.opened ? 'chest_gold_open' : 'chest_gold')
        : (prop.opened ? 'chest_open' : 'chest_normal');
      const sprite = getPropSprite(spriteKey, 0);
      if (sprite) {
        const w = sprite.width * SPRITE_SCALE;
        const h = sprite.height * SPRITE_SCALE;
        ctx.drawImage(sprite, Math.round(prop.x - w * 0.5), Math.round(prop.y - h + 10), w, h);
      }

      if (closed && (isNear || isHovered)) {
        this._overlayTags.push({
          wx: prop.x,
          wy: prop.y - 28,
          title: prop.name || (isGold ? '璀璨黄金宝箱' : '秘宝箱'),
          subtitle: isNear ? '[F / 点击] 开启' : null,
          color: isGold ? '#facc15' : '#cbd5e1',
          highlight: true,
        });
      }
      return;
    }

    // Destructibles (barrel, crate, urn, bone_pile)
    this._drawShadow(ctx, prop.x, prop.y + 4, 11, 4);
    if (isHovered) {
      ctx.save();
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.ellipse(prop.x, prop.y + 4, 15, 6, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (prop.propType === 'bone_pile') {
      this._drawBonePile(ctx, prop.x, prop.y);
      return;
    }
    const sprite = getPropSprite(prop.propType || 'barrel', 0);
    if (sprite) {
      const w = sprite.width * SPRITE_SCALE;
      const h = sprite.height * SPRITE_SCALE;
      ctx.drawImage(sprite, Math.round(prop.x - w * 0.5), Math.round(prop.y - h + 9), w, h);
    }
  }

  _drawBonePile(ctx, x, y) {
    // Crisp procedural pixel-art bone pile with dark outline for Crypt/Abyss rooms
    const px = Math.round(x - 10);
    const py = Math.round(y - 8);
    ctx.fillStyle = '#120e16';
    ctx.fillRect(px - 1, py + 4, 22, 10);
    ctx.fillRect(px + 3, py, 14, 13);
    ctx.fillStyle = '#b8b2a2';
    ctx.fillRect(px + 1, py + 6, 18, 6);
    ctx.fillRect(px + 4, py + 2, 12, 8);
    ctx.fillStyle = '#ece7d8';
    ctx.fillRect(px + 5, py + 2, 6, 5);
    ctx.fillRect(px + 2, py + 8, 6, 2);
    ctx.fillRect(px + 12, py + 7, 6, 2);
    // Tiny skull eyes
    ctx.fillStyle = '#120e16';
    ctx.fillRect(px + 6, py + 4, 1, 2);
    ctx.fillRect(px + 9, py + 4, 1, 2);
  }

  _drawNpc(ctx, npc, idx, state, time) {
    const col = npc.color || '#facc15';
    const isNear = state.player && dist(state.player.x, state.player.y, npc.x, npc.y) <= (npc.interactRadius || 72);
    const isHovered = this._isHovered(state, npc.id);
    const pulse = 0.78 + Math.sin(time * 3.8 + idx) * 0.22;

    this._drawShadow(ctx, npc.x, npc.y + 6, 18, 7);

    // Subtle ground highlight circle
    ctx.save();
    ctx.fillStyle = hexToRgba(col, (isNear || isHovered ? 0.24 : 0.11) * pulse);
    ctx.beginPath();
    ctx.ellipse(npc.x, npc.y + 6, 23, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(col, isNear || isHovered ? 0.95 : 0.48 * pulse);
    ctx.lineWidth = isNear || isHovered ? 2 : 1.2;
    ctx.stroke();
    ctx.restore();

    // Dynamic ambient light for radiant Town NPCs (including all 3 Dungeon Category Guides)
    if (
      npc.type === 'fountain' ||
      npc.type === 'obelisk' ||
      npc.type === 'blacksmith' ||
      npc.type === 'dungeon_material' ||
      npc.type === 'dungeon_gear' ||
      npc.type === 'dungeon_xp'
    ) {
      this._lightsBuffer.push({
        x: npc.x,
        y: npc.y - 8,
        radius: 124,
        color: col,
        intensity: 0.88,
        glowAlpha: 0.16,
      });
    }

    const animTick = Math.floor(time * (npc.type === 'blacksmith' ? 2.4 : 3.2) + idx);
    const sprite = getPropSprite(npc.sprite || 'npc_blacksmith', animTick);
    if (sprite) {
      const w = sprite.width * SPRITE_SCALE;
      const h = sprite.height * SPRITE_SCALE;
      ctx.drawImage(sprite, Math.round(npc.x - w * 0.5), Math.round(npc.y - h + 11), w, h);
    }

    // Golden exclamation mark above Bounty NPC if a bounty is ready to claim
    const hasClaimableBounty =
      npc.type === 'bounty' &&
      Array.isArray(state.bounties) &&
      state.bounties.some((b) => b && (b.completed || (b.progress >= b.target)) && !b.claimed);

    if (hasClaimableBounty) {
      const bobY = Math.sin(time * 6) * 3;
      ctx.save();
      ctx.fillStyle = '#120e16';
      ctx.beginPath();
      ctx.arc(npc.x, npc.y - 44 + bobY, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#facc15';
      ctx.font = `bold 12px ${FONT_UI}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('!', npc.x, npc.y - 43 + bobY);
      ctx.restore();
    }

    // Crisp Chinese nameplate queued for screen-space pass
    this._overlayTags.push({
      wx: npc.x,
      wy: npc.y - (hasClaimableBounty ? 56 : 42),
      title: npc.name || '营地旅人',
      subtitle: isNear ? `[F / 点击] ${npc.title || '交互'}` : npc.title || null,
      color: col,
      highlight: isNear || isHovered,
      isNpc: true,
    });
  }

  _drawMonster(ctx, m, state, time) {
    const moving = Math.hypot(m.vx || 0, m.vy || 0) > 8;
    const animT = m.animTimer ?? time * 5;
    const frame = moving
      ? 2 + (Math.floor(animT * 5.2) % 2)
      : Math.floor(animT * 2.2) % 2;

    const tierScale =
      m.eliteTier === ELITE_TIER.BOSS ? 1.35 :
      m.eliteTier === ELITE_TIER.RARE ? 1.22 :
      m.eliteTier === ELITE_TIER.CHAMPION ? 1.12 : 1.0;

    const flash = (m.flashTimer || 0) > 0;
    const sprite = getEntitySprite(m.sprite || m.defId || 'goblin', frame, Boolean(m.facingLeft), flash);
    if (!sprite) return;

    const w = Math.round(sprite.width * SPRITE_SCALE * tierScale);
    const h = Math.round(sprite.height * SPRITE_SCALE * tierScale);
    const drawX = Math.round(m.x - w * 0.5);
    const drawY = Math.round(m.y - h + 8);

    // Drop shadow
    this._drawShadow(ctx, m.x, m.y + 4, Math.max(9, (m.radius || 12) * 0.92), Math.max(4, (m.radius || 12) * 0.38));

    // Main pixel sprite with crisp hit squash-and-stretch impact crunch!
    const squashFrac = clamp((m.hitScaleTimer || 0) / 0.14, 0, 1);
    if (squashFrac > 0) {
      const sx = 1 + 0.26 * squashFrac;
      const sy = 1 - 0.19 * squashFrac;
      const sw = Math.round(w * sx);
      const sh = Math.round(h * sy);
      ctx.drawImage(sprite, Math.round(m.x - sw * 0.5), Math.round(m.y - sh + 8), sw, sh);
    } else {
      ctx.drawImage(sprite, drawX, drawY, w, h);
    }

    // Status effect tints & indicators
    const isFrozen = hasStatus(m, ['frozen', 'freeze', 'chilled', 'chill', 'slow']);
    const isBurning = hasStatus(m, ['burning', 'burn', 'ignite']);
    const isPoisoned = hasStatus(m, ['poisoned', 'poison']);
    const isStunned = hasStatus(m, ['stunned', 'stun']);
    const isCursed = hasStatus(m, ['cursed', 'curse', 'vulnerable']);

    if (isFrozen) {
      ctx.save();
      ctx.fillStyle = 'rgba(103, 232, 249, 0.28)';
      ctx.fillRect(drawX + 3, drawY + 3, w - 6, h - 6);
      ctx.strokeStyle = '#67e8f9';
      ctx.lineWidth = 1;
      ctx.strokeRect(drawX + 4, drawY + 4, w - 8, h - 8);
      ctx.restore();
    }
    if (isBurning) {
      ctx.save();
      for (let i = 0; i < 3; i++) {
        const prog = (time * 2.5 + i * 0.33 + m.x * 0.02) % 1;
        const ex = m.x + Math.sin(time * 8 + i * 2.1) * (w * 0.26);
        const ey = m.y - prog * h * 0.75;
        ctx.fillStyle = i === 0 ? '#fef08a' : '#f97316';
        ctx.globalAlpha = 1 - prog;
        ctx.fillRect(Math.round(ex), Math.round(ey), 2, 2);
      }
      ctx.restore();
    }
    if (isPoisoned) {
      ctx.save();
      for (let i = 0; i < 3; i++) {
        const prog = (time * 1.9 + i * 0.37 + m.y * 0.02) % 1;
        const px = m.x + Math.cos(time * 5 + i * 2.4) * (w * 0.28);
        const py = m.y - prog * h * 0.65;
        ctx.fillStyle = '#4ade80';
        ctx.globalAlpha = (1 - prog) * 0.85;
        ctx.fillRect(Math.round(px), Math.round(py), 2, 2);
      }
      ctx.restore();
    }
    if (isStunned) {
      ctx.save();
      for (let i = 0; i < 3; i++) {
        const ang = time * 6.5 + (i * Math.PI * 2) / 3;
        const sx = m.x + Math.cos(ang) * 10;
        const sy = drawY - 4 + Math.sin(ang) * 3.5;
        ctx.fillStyle = '#fde047';
        ctx.fillRect(Math.round(sx) - 1, Math.round(sy) - 1, 3, 3);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(Math.round(sx), Math.round(sy), 1, 1);
      }
      ctx.restore();
    }
    if (isCursed) {
      ctx.save();
      ctx.strokeStyle = '#c084fc';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(m.x - 4, drawY - 7);
      ctx.lineTo(m.x + 4, drawY - 7);
      ctx.lineTo(m.x, drawY - 2);
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }

    // Overhead mini HP bar (shown when injured, elite, boss, or hovered)
    const isElite = m.eliteTier && m.eliteTier !== ELITE_TIER.NORMAL;
    const isHovered = this._isHovered(state, m.id);
    const injured = m.hp < m.maxHp;

    if (injured || isElite || isHovered) {
      const hpRatio = clamp((m.hp || 0) / Math.max(1, m.maxHp || 1), 0, 1);
      const barW = m.isBoss ? 64 : m.eliteTier === ELITE_TIER.RARE ? 44 : m.eliteTier === ELITE_TIER.CHAMPION ? 38 : 30;
      const barH = m.isBoss ? 6 : 4;
      const bx = Math.round(m.x - barW * 0.5);
      const by = Math.round(drawY - (isStunned ? 13 : 8));

      const fillCol =
        m.eliteTier === ELITE_TIER.BOSS ? '#f43f5e' :
        m.eliteTier === ELITE_TIER.RARE ? '#facc15' :
        m.eliteTier === ELITE_TIER.CHAMPION ? '#60a5fa' : '#ef4444';

      ctx.fillStyle = 'rgba(10, 8, 16, 0.88)';
      ctx.fillRect(bx - 1, by - 1, barW + 2, barH + 2);
      ctx.fillStyle = '#291720';
      ctx.fillRect(bx, by, barW, barH);
      ctx.fillStyle = fillCol;
      ctx.fillRect(bx, by, Math.max(0, Math.round(barW * hpRatio)), barH);

      // Highlight top 1px sheen
      ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.fillRect(bx, by, Math.max(0, Math.round(barW * hpRatio)), 1);

      // Elite affix gem pips above bar
      if (Array.isArray(m.affixes) && m.affixes.length > 0) {
        const totalPipW = m.affixes.length * 6 - 2;
        let px = Math.round(m.x - totalPipW * 0.5);
        for (let a = 0; a < m.affixes.length; a++) {
          ctx.fillStyle = '#120e16';
          ctx.fillRect(px - 1, by - 6, 5, 5);
          ctx.fillStyle = m.affixes[a].color || '#facc15';
          ctx.fillRect(px, by - 5, 3, 3);
          px += 6;
        }
      }
    }
  }

  _drawPlayer(ctx, player, state, time) {
    const moving = Math.hypot(player.vx || 0, player.vy || 0) > 8;
    const frame = moving
      ? 2 + (Math.floor(time * 9.5) % 2)
      : Math.floor(time * 2.5) % 2;

    const auraCol = CLASS_AURA_COLORS[player.classId] || '#f59e0b';
    const isWhirlwind = Boolean(player.isWhirlwinding || (player.whirlwindTimer || 0) > 0 || hasBuff(player, ['whirlwind']));
    const hasShield = (player.shield || 0) > 0 || hasBuff(player, ['shield', 'barrier', 'arcane_shield']);
    const isDashing = (player.dashTimer || 0) > 0 || (player.invulnTimer || 0) > 0.08;

    // Drop shadow
    this._drawShadow(ctx, player.x, player.y + 4, 12, 5);

    // Subtle class-tinted feet aura
    ctx.save();
    ctx.strokeStyle = hexToRgba(auraCol, 0.36);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.ellipse(player.x, player.y + 4, 15, 6.5, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Active shrine/skill buff orbiters
    if (Array.isArray(player.buffs) && player.buffs.length > 0) {
      let idx = 0;
      for (let i = 0; i < player.buffs.length; i++) {
        const b = player.buffs[i];
        if (!b || (b.timer ?? b.remaining ?? 1) <= 0) continue;
        const ang = time * 3.8 + idx * 1.7;
        const bx = player.x + Math.cos(ang) * 18;
        const by = player.y + 2 + Math.sin(ang) * 7.5;
        ctx.fillStyle = b.color || '#facc15';
        ctx.fillRect(Math.round(bx) - 1, Math.round(by) - 1, 3, 3);
        idx += 1;
        if (idx >= 4) break;
      }
    }
    ctx.restore();

    // Whirlwind spinning blade streaks
    if (isWhirlwind) {
      ctx.save();
      ctx.translate(player.x, player.y - 6);
      const spin = time * 18;
      for (let i = 0; i < 2; i++) {
        const a = spin + i * Math.PI;
        ctx.strokeStyle = i === 0 ? 'rgba(248, 250, 252, 0.78)' : 'rgba(239, 68, 68, 0.65)';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(0, 0, 34, a, a + 1.55);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Player pixel sprite with crisp attack lunge / recoil & visible weapon swing!
    const atkFrac = clamp((player.attackAnimTimer || 0) / Math.max(0.01, player.attackAnimDuration || 0.22), 0, 1);
    const atkAngle = typeof player.attackAnimAngle === 'number' ? player.attackAnimAngle : (player.facingAngle || 0);
    let stepOffX = 0;
    let stepOffY = 0;
    if (atkFrac > 0) {
      const kick = Math.sin(atkFrac * Math.PI);
      const dirSign = player.classId === CLASS_ID.BERSERKER ? 5.5 : -3.2;
      stepOffX = Math.cos(atkAngle) * kick * dirSign;
      stepOffY = Math.sin(atkAngle) * kick * dirSign;
    }

    const sprite = getEntitySprite(
      player.classId || 'berserker',
      frame,
      Boolean(player.facingLeft),
      (player.flashTimer || 0) > 0,
    );
    if (sprite) {
      const w = sprite.width * SPRITE_SCALE;
      const h = sprite.height * SPRITE_SCALE;
      ctx.save();
      if (isDashing) ctx.globalAlpha = 0.72;
      ctx.drawImage(
        sprite,
        Math.round(player.x + stepOffX - w * 0.5),
        Math.round(player.y + stepOffY - h + 8),
        w,
        h
      );
      ctx.restore();
    }

    // Crisp visible pixel weapon swing / muzzle flash so every mouse click feels unmistakable!
    if (atkFrac > 0) {
      const prog = 1 - atkFrac;
      ctx.save();
      ctx.translate(player.x + stepOffX, player.y + stepOffY - 6);
      if (player.classId === CLASS_ID.BERSERKER) {
        const side = player.swingSide || 1;
        const bladeAngle = atkAngle + side * (-1.05 + prog * 2.1);
        ctx.rotate(bladeAngle);
        ctx.globalAlpha = clamp(atkFrac * 1.4, 0, 1);
        // Steel blade + glowing edge
        ctx.fillStyle = '#cbd5e1';
        ctx.fillRect(10, -3, 28, 6);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(14, -2, 26, 2);
        ctx.fillStyle = '#ef4444';
        ctx.fillRect(28, -4, 12, 8);
      } else if (player.classId === CLASS_ID.RANGER) {
        ctx.rotate(atkAngle);
        ctx.globalAlpha = clamp(atkFrac * 1.5, 0, 1);
        ctx.strokeStyle = '#fde68a';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(10, 0, 9, -0.9, 0.9);
        ctx.stroke();
      } else {
        ctx.rotate(atkAngle);
        ctx.globalAlpha = clamp(atkFrac * 1.5, 0, 1);
        ctx.fillStyle = '#e9d5ff';
        ctx.beginPath();
        ctx.arc(16, 0, 4 + atkFrac * 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Energy Shield bubble overlay
    if (hasShield) {
      const pulse = 0.7 + Math.sin(time * 7) * 0.3;
      ctx.save();
      ctx.fillStyle = `rgba(103, 232, 249, ${(0.12 * pulse).toFixed(3)})`;
      ctx.strokeStyle = `rgba(165, 243, 252, ${(0.72 * pulse).toFixed(3)})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(player.x, player.y - 8, 20, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Register player lantern light
    this._lightsBuffer.push({
      x: player.x,
      y: player.y - 8,
      radius: 220 + Math.sin(time * 5.2) * 5,
      color: '#ffcf86',
      intensity: 1.0,
      glowAlpha: 0.08,
    });
  }

  // ==========================================================================
  // LAYER 4: Projectiles & Glowing Trails
  // ==========================================================================

  _renderProjectiles(ctx, state, cam, time) {
    const projectiles = state.projectiles || [];
    for (let i = 0; i < projectiles.length; i++) {
      const p = projectiles[i];
      if (!p || p.dead) continue;
      if (!this._inCam(p.x, p.y, 40, cam)) continue;

      const isEnemy = Boolean(p.isEnemy || p.fromEnemy || p.owner === 'enemy');
      const dmgType = p.damageType || DAMAGE_TYPE.PHYSICAL;
      const col = p.color || DAMAGE_COLORS[dmgType] || (isEnemy ? '#ff4d4f' : '#fde047');
      const vx = p.vx || 0;
      const vy = p.vy || 0;
      const ang = p.angle ?? Math.atan2(vy, vx);
      const r = p.radius || 5;
      const kind = p.kind || p.style || p.shape || '';
      const isArrow = kind === 'arrow' || kind === 'bolt' || kind === 'pierce';

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(ang);

      if (isArrow) {
        // Motion streak
        ctx.strokeStyle = hexToRgba(col, 0.35);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-18, 0);
        ctx.lineTo(-4, 0);
        ctx.stroke();

        // Crisp pixel arrow shaft + glowing head + fletching
        ctx.fillStyle = '#120e16';
        ctx.fillRect(-9, -2, 18, 4);
        ctx.fillStyle = '#b8834d';
        ctx.fillRect(-7, -1, 12, 2);
        // Fletching
        ctx.fillStyle = isEnemy ? '#ef4444' : '#4ade80';
        ctx.fillRect(-8, -2, 3, 1);
        ctx.fillRect(-8, 1, 3, 1);
        // Broadhead
        ctx.fillStyle = col;
        ctx.fillRect(4, -2, 3, 4);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(6, -1, 3, 2);
      } else if (dmgType === DAMAGE_TYPE.COLD || kind === 'frost') {
        // Crystalline frost shard
        ctx.fillStyle = hexToRgba('#67e8f9', 0.32);
        ctx.beginPath();
        ctx.ellipse(-3, 0, r * 2.2, r * 1.1, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(r + 5, 0);
        ctx.lineTo(0, r * 0.9);
        ctx.lineTo(-r - 4, 0);
        ctx.lineTo(0, -r * 0.9);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(-2, -1, 5, 2);
      } else {
        // Glowing elemental / arcane / enemy orb with trailing tail
        ctx.fillStyle = hexToRgba(col, 0.25);
        ctx.beginPath();
        ctx.ellipse(-r * 1.1, 0, r * 2.3, r * 1.2, 0, 0, Math.PI * 2);
        ctx.fill();

        // High-contrast outline for enemy shots so dodging feels crisp
        if (isEnemy) {
          ctx.fillStyle = '#120e16';
          ctx.beginPath();
          ctx.arc(0, 0, r + 2, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(0, 0, r + 0.5, 0, Math.PI * 2);
        ctx.fill();

        // Hot core
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(1, 0, Math.max(2, r * 0.48), 0, Math.PI * 2);
        ctx.fill();

        // Electric crackle for lightning orbs
        if (dmgType === DAMAGE_TYPE.LIGHTNING) {
          ctx.strokeStyle = '#fef9c3';
          ctx.lineWidth = 1;
          const j = Math.sin(time * 40 + p.x) * 3;
          ctx.beginPath();
          ctx.moveTo(-r - 2, j);
          ctx.lineTo(0, -j);
          ctx.lineTo(r + 2, j * 0.5);
          ctx.stroke();
        }
      }
      ctx.restore();

      // Glowing spell projectiles dynamically illuminate dark dungeon walls!
      if (!isArrow && this._lightsBuffer.length < 48) {
        this._lightsBuffer.push({
          x: p.x,
          y: p.y,
          radius: Math.max(46, r * 10),
          color: col,
          intensity: 0.72,
          glowAlpha: 0.11,
        });
      }
    }
  }

  // ==========================================================================
  // Biome Ambient Floating Particles
  // ==========================================================================

  _updateAmbientParticles(biomeDef, cam, dt) {
    const pType = biomeDef?.particleType || 'dust';
    const targetCount = 42;

    if (this._ambientBiome !== biomeDef?.id) {
      this._ambientBiome = biomeDef?.id;
      this.ambientParticles.length = 0;
    }

    while (this.ambientParticles.length < targetCount) {
      this.ambientParticles.push({
        x: cam.x + Math.random() * cam.width,
        y: cam.y + Math.random() * cam.height,
        vx: (Math.random() - 0.5) * 16,
        vy: pType === 'ember' ? -(14 + Math.random() * 22) : pType === 'ash' ? (8 + Math.random() * 14) : (Math.random() - 0.5) * 12,
        size: Math.random() < 0.7 ? 2 : 3,
        phase: Math.random() * Math.PI * 2,
      });
    }

    const pad = 28;
    for (let i = 0; i < this.ambientParticles.length; i++) {
      const p = this.ambientParticles[i];
      p.phase += dt * 2.4;
      p.x += (p.vx + Math.sin(p.phase) * 8) * dt;
      p.y += p.vy * dt;

      // Wrap smoothly inside camera bounds
      if (p.x < cam.x - pad) p.x = cam.x + cam.width + pad * 0.5;
      else if (p.x > cam.x + cam.width + pad) p.x = cam.x - pad * 0.5;
      if (p.y < cam.y - pad) p.y = cam.y + cam.height + pad * 0.5;
      else if (p.y > cam.y + cam.height + pad) p.y = cam.y - pad * 0.5;
    }
  }

  _renderAmbientParticles(ctx, biomeDef, time) {
    const pType = biomeDef?.particleType || 'dust';
    let colorA = '#cbd5e1';
    let colorB = '#94a3b8';
    let baseAlpha = 0.28;

    if (pType === 'ember') {
      colorA = '#fb923c';
      colorB = '#fef08a';
      baseAlpha = 0.52;
    } else if (pType === 'spore') {
      colorA = '#86efac';
      colorB = '#a3e635';
      baseAlpha = 0.42;
    } else if (pType === 'void') {
      colorA = '#c084fc';
      colorB = '#f0abfc';
      baseAlpha = 0.48;
    } else if (pType === 'ash') {
      colorA = '#d6d3d1';
      colorB = '#a8a29e';
      baseAlpha = 0.32;
    }

    ctx.save();
    for (let i = 0; i < this.ambientParticles.length; i++) {
      const p = this.ambientParticles[i];
      const twinkle = 0.55 + 0.45 * Math.sin(time * 3.2 + p.phase);
      ctx.globalAlpha = baseAlpha * twinkle;
      ctx.fillStyle = (i & 1) === 0 ? colorA : colorB;
      ctx.fillRect(Math.round(p.x), Math.round(p.y), p.size, p.size);
    }
    ctx.restore();
  }

  // ==========================================================================
  // LAYER 5: Offscreen Dynamic Atmospheric Lighting
  // ==========================================================================

  _renderLighting(ctx, state, biomeDef, cam, time) {
    const lctx = this.lightCtx;
    if (!lctx) return;

    const lw = this.lightCanvas.width;
    const lh = this.lightCanvas.height;
    const scale = this.lightScale;
    const map = state.map;

    // Also register Rare/Set/Unique ground loot lights so legendary drops illuminate the floor
    const loots = map.loots || state.loots || [];
    for (let i = 0; i < loots.length; i++) {
      const loot = loots[i];
      if (!loot || !this._inCam(loot.x, loot.y, 100, cam)) continue;
      if (!isExploredAtWorld(map, loot.x, loot.y)) continue;
      const meta = getLootDisplayMeta(loot);
      if (meta.beamColor) {
        this._lightsBuffer.push({
          x: loot.x,
          y: loot.y - 10,
          radius: 82 + Math.sin(time * 5 + loot.x) * 6,
          color: meta.beamColor,
          intensity: 0.85,
          glowAlpha: 0.14,
        });
      }
    }

    const darkness = clamp(biomeDef?.ambientDarkness ?? 0.38, 0.14, 0.58);
    const [tr, tg, tb] = BIOME_LIGHT_TINTS[map.biome] || [10, 8, 18];

    lctx.globalCompositeOperation = 'source-over';
    lctx.clearRect(0, 0, lw, lh);
    lctx.fillStyle = `rgba(${tr}, ${tg}, ${tb}, ${darkness})`;
    lctx.fillRect(0, 0, lw, lh);

    // Punch soft radial light holes with destination-out
    lctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < this._lightsBuffer.length; i++) {
      const light = this._lightsBuffer[i];
      const sx = (light.x - cam.x) * cam.zoom * scale;
      const sy = (light.y - cam.y) * cam.zoom * scale;
      const sr = Math.max(8, light.radius * cam.zoom * scale);
      if (sx + sr < 0 || sx - sr > lw || sy + sr < 0 || sy - sr > lh) continue;

      const grad = lctx.createRadialGradient(sx, sy, sr * 0.08, sx, sy, sr);
      grad.addColorStop(0, `rgba(0, 0, 0, ${clamp(light.intensity ?? 0.95, 0, 1)})`);
      grad.addColorStop(0.55, `rgba(0, 0, 0, ${((light.intensity ?? 0.95) * 0.52).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      lctx.fillStyle = grad;
      lctx.beginPath();
      lctx.arc(sx, sy, sr, 0, Math.PI * 2);
      lctx.fill();
    }

    // Composite darkness mask onto main canvas
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.lightCanvas, 0, 0, this.screenWidth, this.screenHeight);

    // Subtle colored additive torch/magic glow for warm Diablo II ambiance
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < this._lightsBuffer.length; i++) {
      const light = this._lightsBuffer[i];
      const ga = light.glowAlpha ?? 0.10;
      if (ga <= 0 || !light.color) continue;
      const sx = (light.x - cam.x) * cam.zoom;
      const sy = (light.y - cam.y) * cam.zoom;
      const sr = light.radius * cam.zoom * 0.72;
      if (sx + sr < 0 || sx - sr > this.screenWidth || sy + sr < 0 || sy - sr > this.screenHeight) continue;

      const grad = ctx.createRadialGradient(sx, sy, 2, sx, sy, sr);
      grad.addColorStop(0, hexToRgba(light.color, ga));
      grad.addColorStop(0.5, hexToRgba(light.color, ga * 0.35));
      grad.addColorStop(1, hexToRgba(light.color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    }

    // Soft dark cinematic edge vignette
    ctx.globalCompositeOperation = 'source-over';
    const cx = this.screenWidth * 0.5;
    const cy = this.screenHeight * 0.5;
    const outerR = Math.hypot(cx, cy);
    const vig = ctx.createRadialGradient(cx, cy, outerR * 0.52, cx, cy, outerR);
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(1, 'rgba(4, 3, 9, 0.42)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, this.screenWidth, this.screenHeight);
    ctx.restore();
  }

  // ==========================================================================
  // LAYER 6: Ground Loot Sprites, Shimmering Beams & Clickable Nameplates
  // ==========================================================================

  _renderGroundLootSpritesAndBeams(ctx, state, cam, time) {
    const map = state.map;
    const loots = map.loots || state.loots || [];
    const visible = [];

    for (let i = 0; i < loots.length; i++) {
      const loot = loots[i];
      if (!loot || loot.pickedUp) continue;
      if (!this._inCam(loot.x, loot.y, 90, cam)) continue;
      if (!isExploredAtWorld(map, loot.x, loot.y)) continue;

      const meta = getLootDisplayMeta(loot);
      visible.push({ loot, meta });

      // Shimmering vertical Diablo Loot Beam for Rare / Set / Unique / Waystone / Abyss Seal
      if (meta.beamColor) {
        if (state.vfx && typeof state.vfx.renderLootBeam === 'function') {
          state.vfx.renderLootBeam(ctx, loot.x, loot.y, meta.beamColor, time);
        } else {
          this._drawFallbackLootBeam(ctx, loot.x, loot.y, meta.beamColor, time);
        }
      }

      // Drop shadow & bobbing pixel icon
      const bob = Math.sin(time * 4.2 + loot.x * 0.13 + loot.y * 0.09) * 2.2;
      this._drawShadow(ctx, loot.x, loot.y + 3, 8, 3.2);

      const iconCanvas = getIconCanvas(meta.icon);
      if (iconCanvas) {
        const sz = meta.isHighValue ? 22 : 18;
        ctx.drawImage(iconCanvas, Math.round(loot.x - sz * 0.5), Math.round(loot.y - sz + 4 + bob), sz, sz);
      }
    }

    return visible;
  }

  _drawFallbackLootBeam(ctx, x, y, color, time) {
    ctx.save();
    const pulse = 0.72 + Math.sin(time * 5 + x * 0.1) * 0.22;
    const h = 72;
    const grad = ctx.createLinearGradient(x, y, x, y - h);
    grad.addColorStop(0, hexToRgba(color, 0.65 * pulse));
    grad.addColorStop(1, hexToRgba(color, 0));
    ctx.fillStyle = grad;
    ctx.fillRect(Math.round(x - 4), Math.round(y - h), 8, h);
    ctx.fillStyle = `rgba(255, 255, 255, ${(0.5 * pulse).toFixed(2)})`;
    ctx.fillRect(Math.round(x - 1), Math.round(y - h * 0.7), 2, Math.round(h * 0.7));
    ctx.restore();
  }

  _renderScreenSpaceTags(ctx, state, cam) {
    if (this._overlayTags.length === 0) return;

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < this._overlayTags.length; i++) {
      const tag = this._overlayTags[i];
      const sx = Math.round((tag.wx - cam.x) * cam.zoom);
      const sy = Math.round((tag.wy - cam.y) * cam.zoom);
      if (sx < -140 || sx > this.screenWidth + 140 || sy < -60 || sy > this.screenHeight + 60) continue;

      ctx.font = `bold 12px ${FONT_UI}`;
      const titleW = ctx.measureText(tag.title).width;
      let subW = 0;
      if (tag.subtitle) {
        ctx.font = `10px ${FONT_UI}`;
        subW = ctx.measureText(tag.subtitle).width;
      }

      const padX = 8;
      const pillW = Math.ceil(Math.max(titleW, subW) + padX * 2);
      const pillH = tag.subtitle ? 31 : 20;
      const bx = Math.round(sx - pillW * 0.5);
      const by = Math.round(sy - pillH * 0.5);

      ctx.fillStyle = tag.highlight ? 'rgba(22, 18, 34, 0.94)' : 'rgba(10, 8, 16, 0.80)';
      ctx.fillRect(bx, by, pillW, pillH);

      ctx.strokeStyle = tag.highlight ? tag.color : hexToRgba(tag.color, 0.58);
      ctx.lineWidth = tag.highlight ? 1.5 : 1;
      ctx.strokeRect(bx + 0.5, by + 0.5, pillW - 1, pillH - 1);

      ctx.font = `bold 12px ${FONT_UI}`;
      ctx.fillStyle = tag.color;
      ctx.fillText(tag.title, sx, by + (tag.subtitle ? 10 : 10));

      if (tag.subtitle) {
        ctx.font = `10px ${FONT_UI}`;
        ctx.fillStyle = tag.highlight ? '#fef08a' : '#cbd5e1';
        ctx.fillText(tag.subtitle, sx, by + 23);
      }
    }
    ctx.restore();
  }

  _renderLootLabels(ctx, state, visibleLoots, cam) {
    this.lastLootLabels = [];
    if (!visibleLoots || visibleLoots.length === 0) return;

    const hoveredLootId = state.hoveredLootId || null;

    // Sort highest-value drops first so Unique/Set/Rare labels stay anchored closest to their drop beam
    visibleLoots.sort((a, b) => {
      if (b.meta.priority !== a.meta.priority) return b.meta.priority - a.meta.priority;
      return a.loot.y - b.loot.y;
    });

    ctx.save();
    ctx.font = `bold 11px ${FONT_UI}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const pillH = 20;
    const placed = [];

    for (let i = 0; i < visibleLoots.length; i++) {
      const { loot, meta } = visibleLoots[i];
      const sx = (loot.x - cam.x) * cam.zoom;
      const sy = (loot.y - cam.y) * cam.zoom;
      const textW = ctx.measureText(meta.text).width;
      const pillW = Math.ceil(textW + 14);

      let bx = Math.round(clamp(sx - pillW * 0.5, 6, this.screenWidth - pillW - 6));
      let by = Math.round(sy - 26 - pillH);

      // Smart non-overlapping vertical stacking
      for (let pass = 0; pass < 14; pass++) {
        let collided = false;
        for (let j = 0; j < placed.length; j++) {
          const o = placed[j];
          const overlapX = bx < o.x + o.w + 3 && bx + pillW + 3 > o.x;
          const overlapY = by < o.y + o.h + 2 && by + pillH + 2 > o.y;
          if (overlapX && overlapY) {
            by = o.y - pillH - 3;
            collided = true;
            break;
          }
        }
        if (!collided) break;
      }

      // Skip if stacked completely off-screen
      if (by + pillH < 4 || by > this.screenHeight - 4) continue;

      const labelRect = {
        lootId: loot.id,
        x: bx,
        y: by,
        w: pillW,
        h: pillH,
        item: loot.item || null,
        loot,
      };
      placed.push(labelRect);
      this.lastLootLabels.push(labelRect);

      const isHovered = hoveredLootId === loot.id;
      const isSpecial = loot.item && (loot.item.rarity === RARITY.UNIQUE || loot.item.rarity === RARITY.SET);

      // Pill background
      ctx.fillStyle = isHovered
        ? 'rgba(38, 30, 58, 0.96)'
        : isSpecial
          ? 'rgba(18, 12, 24, 0.92)'
          : 'rgba(9, 7, 15, 0.85)';
      ctx.fillRect(bx, by, pillW, pillH);

      // Crisp rarity border
      ctx.strokeStyle = isHovered ? '#ffffff' : meta.border;
      ctx.lineWidth = isHovered || isSpecial ? 1.5 : 1;
      ctx.strokeRect(bx + 0.5, by + 0.5, pillW - 1, pillH - 1);

      // Text shadow + crisp colored label
      const tx = Math.round(bx + pillW * 0.5);
      const ty = Math.round(by + pillH * 0.5 + 0.5);
      ctx.fillStyle = '#09070f';
      ctx.fillText(meta.text, tx + 1, ty + 1);
      ctx.fillStyle = meta.color;
      ctx.fillText(meta.text, tx, ty);
    }

    ctx.restore();
  }

  // ==========================================================================
  // Minimap Renderer (returns exploration percentage 0..100)
  // ==========================================================================

  renderMinimap(state) {
    if (!state || !state.map) return 0;
    const map = state.map;

    // Always calculate accurate exploration percentage
    let totalWalkable = 0;
    let exploredWalkable = 0;
    const isTown = map.zoneType === ZONE_TYPE.TOWN;

    for (let ty = 0; ty < map.height; ty++) {
      const tRow = map.tiles[ty];
      const eRow = map.explored ? map.explored[ty] : null;
      for (let tx = 0; tx < map.width; tx++) {
        const t = tRow[tx];
        if (t === TILE_TYPE.FLOOR || t === TILE_TYPE.FLOOR_ALT || t === TILE_TYPE.CARPET || t === TILE_TYPE.DOOR) {
          totalWalkable += 1;
          if (isTown || (eRow && eRow[tx])) {
            exploredWalkable += 1;
          }
        }
      }
    }
    const explorePct = totalWalkable > 0 ? clamp(Math.round((exploredWalkable / totalWalkable) * 100), 0, 100) : 100;

    const ctx = this.minimapCtx;
    const canvas = this.minimapCanvas;
    if (!ctx || !canvas) return explorePct;

    const mw = canvas.width || 164;
    const mh = canvas.height || 164;
    const halfW = mw * 0.5;
    const halfH = mh * 0.5;
    const tilePx = 3;

    const player = state.player;
    const ptx = (player ? player.x : (map.spawnPos?.x ?? 0)) / TILE_SIZE;
    const pty = (player ? player.y : (map.spawnPos?.y ?? 0)) / TILE_SIZE;

    const toMiniX = (wx) => Math.round(halfW + (wx / TILE_SIZE - ptx) * tilePx);
    const toMiniY = (wy) => Math.round(halfH + (wy / TILE_SIZE - pty) * tilePx);

    // Background
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#08060e';
    ctx.fillRect(0, 0, mw, mh);

    const floorCol = BIOME_MINIMAP_FLOOR[map.biome] || '#2b2d3b';
    const minTx = Math.max(0, Math.floor(ptx - halfW / tilePx) - 1);
    const maxTx = Math.min(map.width - 1, Math.ceil(ptx + halfW / tilePx) + 1);
    const minTy = Math.max(0, Math.floor(pty - halfH / tilePx) - 1);
    const maxTy = Math.min(map.height - 1, Math.ceil(pty + halfH / tilePx) + 1);

    // 1. Explored tiles
    for (let ty = minTy; ty <= maxTy; ty++) {
      const tRow = map.tiles[ty];
      const eRow = map.explored ? map.explored[ty] : null;
      const py = Math.round(halfH + (ty - pty) * tilePx);

      for (let tx = minTx; tx <= maxTx; tx++) {
        const t = tRow[tx];
        if (t === TILE_TYPE.VOID) continue;
        if (!isTown && eRow && !eRow[tx]) continue;

        const px = Math.round(halfW + (tx - ptx) * tilePx);
        if (t === TILE_TYPE.WALL || t === TILE_TYPE.WALL_TOP || t === TILE_TYPE.PILLAR) {
          ctx.fillStyle = '#68738c';
        } else if (t === TILE_TYPE.CARPET) {
          ctx.fillStyle = '#6e283b';
        } else if (t === TILE_TYPE.WATER_OR_LAVA) {
          ctx.fillStyle = map.biome === 'ember' ? '#b45309' : '#1d4ed8';
        } else {
          ctx.fillStyle = floorCol;
        }
        ctx.fillRect(px, py, tilePx, tilePx);
      }
    }

    // 2. Town NPCs
    const npcs = map.npcs || [];
    for (let i = 0; i < npcs.length; i++) {
      const npc = npcs[i];
      if (!npc) continue;
      const mx = toMiniX(npc.x);
      const my = toMiniY(npc.y);
      ctx.fillStyle = npc.color || '#facc15';
      ctx.fillRect(mx - 2, my - 2, 4, 4);
    }

    // 3. Chests & Shrines
    const props = map.props || [];
    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      if (!p || p.broken) continue;
      if (p.kind !== 'chest' && p.kind !== 'shrine') continue;
      if (p.kind === 'chest' && p.opened) continue;
      if (p.kind === 'shrine' && p.used) continue;
      if (!isExploredAtWorld(map, p.x, p.y)) continue;

      const mx = toMiniX(p.x);
      const my = toMiniY(p.y);
      if (mx < 0 || mx >= mw || my < 0 || my >= mh) continue;

      ctx.fillStyle = p.kind === 'shrine' ? '#4ade80' : '#facc15';
      ctx.fillRect(mx - 1, my - 1, 3, 3);
    }

    // 3.5. Dungeon Waypoints
    const waypoints = map.waypoints || [];
    for (let i = 0; i < waypoints.length; i++) {
      const wp = waypoints[i];
      if (!wp) continue;
      if (!wp.activated && !isExploredAtWorld(map, wp.x, wp.y)) continue;
      const mx = toMiniX(wp.x);
      const my = toMiniY(wp.y);
      if (mx < 0 || mx >= mw || my < 0 || my >= mh) continue;
      ctx.fillStyle = wp.activated ? '#38bdf8' : '#64748b';
      ctx.fillRect(mx - 2, my - 2, 5, 5);
      ctx.fillStyle = wp.activated ? '#e0f2fe' : '#94a3b8';
      ctx.fillRect(mx - 1, my - 1, 3, 3);
    }

    // 4. Portals & Main-Quest Return Altar
    const portals = map.portals || [];
    for (let i = 0; i < portals.length; i++) {
      const portal = portals[i];
      if (!portal) continue;
      const isAltar = Boolean(portal.isAltar || portal.type === 'return_altar');
      if (!isAltar && !isExploredAtWorld(map, portal.x, portal.y)) continue;
      const mx = toMiniX(portal.x);
      const my = toMiniY(portal.y);
      if (isAltar) {
        ctx.fillStyle = '#fde047';
        ctx.fillRect(mx - 3, my - 1, 7, 3);
        ctx.fillRect(mx - 1, my - 3, 3, 7);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(mx - 1, my - 1, 3, 3);
      } else {
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(mx - 2, my - 2, 5, 5);
        ctx.fillStyle = '#e0f2fe';
        ctx.fillRect(mx - 1, my - 1, 3, 3);
      }
    }

    // 5. High-value ground loot stars (Set / Unique / Abyss Seal)
    const loots = map.loots || state.loots || [];
    for (let i = 0; i < loots.length; i++) {
      const loot = loots[i];
      if (!loot || loot.pickedUp) continue;
      const kind = getLootKind(loot);
      const isStar = (loot.item && (loot.item.rarity === RARITY.UNIQUE || loot.item.rarity === RARITY.SET)) || kind === 'abyss_seal';
      if (!isStar) continue;
      if (!isExploredAtWorld(map, loot.x, loot.y)) continue;

      const mx = toMiniX(loot.x);
      const my = toMiniY(loot.y);
      if (mx < 0 || mx >= mw || my < 0 || my >= mh) continue;
      ctx.fillStyle = loot.item?.rarity === RARITY.SET ? '#4ade80' : loot.item?.rarity === RARITY.UNIQUE ? '#ff9636' : '#e879f9';
      ctx.fillRect(mx - 2, my, 5, 1);
      ctx.fillRect(mx, my - 2, 1, 5);
    }

    // 6. Alive Monsters inside explored fog
    const pulse = 0.65 + 0.35 * Math.sin(performance.now() * 0.008);
    const monsters = map.monsters || [];
    for (let i = 0; i < monsters.length; i++) {
      const m = monsters[i];
      if (!m || m.dead) continue;
      if (!isExploredAtWorld(map, m.x, m.y)) continue;
      const mx = toMiniX(m.x);
      const my = toMiniY(m.y);
      if (mx < -4 || mx > mw + 4 || my < -4 || my > mh + 4) continue;

      if (m.eliteTier === ELITE_TIER.BOSS) {
        // Pulsing crimson boss skull/diamond marker
        ctx.fillStyle = `rgba(244, 63, 94, ${pulse.toFixed(2)})`;
        ctx.beginPath();
        ctx.moveTo(mx, my - 5);
        ctx.lineTo(mx + 5, my);
        ctx.lineTo(mx, my + 5);
        ctx.lineTo(mx - 5, my);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(mx - 1, my - 1, 2, 2);
      } else if (m.eliteTier === ELITE_TIER.RARE) {
        // Orange-gold elite diamond
        ctx.fillStyle = '#fb923c';
        ctx.beginPath();
        ctx.moveTo(mx, my - 3);
        ctx.lineTo(mx + 3, my);
        ctx.lineTo(mx, my + 3);
        ctx.lineTo(mx - 3, my);
        ctx.closePath();
        ctx.fill();
      } else if (m.eliteTier === ELITE_TIER.CHAMPION) {
        // Royal blue champion diamond
        ctx.fillStyle = '#60a5fa';
        ctx.beginPath();
        ctx.moveTo(mx, my - 3);
        ctx.lineTo(mx + 3, my);
        ctx.lineTo(mx, my + 3);
        ctx.lineTo(mx - 3, my);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillStyle = '#ef4444';
        ctx.fillRect(mx - 1, my - 1, 2, 2);
      }
    }

    // 7. Player marker at center (bright white/gold directional arrow)
    const dirX = player?.facingLeft ? -1 : 1;
    ctx.fillStyle = '#fef08a';
    ctx.beginPath();
    ctx.moveTo(halfW + dirX * 4, halfH);
    ctx.lineTo(halfW - dirX * 3, halfH - 3);
    ctx.lineTo(halfW - dirX * 1.5, halfH);
    ctx.lineTo(halfW - dirX * 3, halfH + 3);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(Math.round(halfW) - 1, Math.round(halfH) - 1, 2, 2);

    // Subtle crisp frame border
    ctx.strokeStyle = 'rgba(212, 162, 56, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, mw - 1, mh - 1);

    return explorePct;
  }

  // ==========================================================================
  // Helpers
  // ==========================================================================

  _isHovered(state, entityId) {
    if (!entityId || !state?.hoveredEntity) return false;
    const h = state.hoveredEntity;
    return (h.entity?.id ?? h.id) === entityId;
  }

  _inCam(x, y, pad, cam) {
    return (
      x >= cam.x - pad &&
      x <= cam.x + cam.width + pad &&
      y >= cam.y - pad &&
      y <= cam.y + cam.height + pad
    );
  }
}
