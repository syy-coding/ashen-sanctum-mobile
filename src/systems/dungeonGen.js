// Procedural town, wilderness outskirts, and multi-room dungeon generator + collision & fog helpers

import {
  TILE_SIZE,
  TILE_TYPE,
  ZONE_TYPE,
  ELITE_TIER,
  DUNGEON_CATEGORY,
  DUNGEON_CATEGORY_INFO,
} from '../core/constants.js';
import {
  nextId,
  clamp,
  dist,
  randInt,
  randFloat,
  chance,
  pickRandom,
  shuffle,
} from '../core/utils.js';
import { MONSTERS, ELITE_AFFIXES } from '../data/monsters.js';
import { BIOMES, DUNGEONS_BY_ID, DIFFICULTY_TIERS } from '../data/dungeons.js';

export const SHRINE_DEFS = {
  shrine_fury: {
    shrineType: 'shrine_fury',
    name: '狂怒圣坛',
    description: '25 秒内提升 +35% 总伤害与 +15% 暴击率',
    color: '#ef4444',
    duration: 25,
    healFull: false,
    stats: { dmgPct: 35, critChance: 15 },
  },
  shrine_haste: {
    shrineType: 'shrine_haste',
    name: '迅捷圣坛',
    description: '25 秒内提升 +30% 移速、+25% 攻速与 +20% 冷却缩减',
    color: '#38bdf8',
    duration: 25,
    healFull: false,
    stats: { moveSpeed: 30, attackSpeed: 25, cdr: 20 },
  },
  shrine_fortune: {
    shrineType: 'shrine_fortune',
    name: '秘宝圣坛',
    description: '35 秒内提升 +85% 掉宝率与 +85% 金币获取',
    color: '#facc15',
    duration: 35,
    healFull: false,
    stats: { magicFind: 85, goldFind: 85 },
  },
  shrine_heal: {
    shrineType: 'shrine_heal',
    name: '圣愈圣坛',
    description: '立即回满生命与法力，并在 15 秒内大幅提升恢复速度',
    color: '#4ade80',
    duration: 15,
    healFull: true,
    stats: { hpRegenPct: 4, mpRegenPct: 60 },
  },
};

const SHRINE_KEYS = Object.keys(SHRINE_DEFS);

const WALKABLE_TILES = new Set([
  TILE_TYPE.FLOOR,
  TILE_TYPE.FLOOR_ALT,
  TILE_TYPE.DOOR,
  TILE_TYPE.CARPET,
]);

function createGrid(width, height, fillValue) {
  const grid = new Array(height);
  for (let y = 0; y < height; y++) {
    grid[y] = new Array(width).fill(fillValue);
  }
  return grid;
}

function createVariantGrid(width, height) {
  const grid = new Array(height);
  for (let y = 0; y < height; y++) {
    const row = new Array(width);
    for (let x = 0; x < width; x++) {
      // Deterministic-feeling noisy floor variant 0..2
      const r = Math.random();
      row[x] = r < 0.62 ? 0 : r < 0.88 ? 1 : 2;
    }
    grid[y] = row;
  }
  return grid;
}

function tileCenterWorld(tx, ty) {
  return {
    x: tx * TILE_SIZE + TILE_SIZE * 0.5,
    y: ty * TILE_SIZE + TILE_SIZE * 0.5,
  };
}

function fillRect(tiles, x, y, w, h, tileType) {
  const maxH = tiles.length;
  const maxW = tiles[0].length;
  for (let ty = y; ty < y + h; ty++) {
    if (ty < 0 || ty >= maxH) continue;
    for (let tx = x; tx < x + w; tx++) {
      if (tx < 0 || tx >= maxW) continue;
      tiles[ty][tx] = tileType;
    }
  }
}

function isWalkableTileType(t) {
  return WALKABLE_TILES.has(t);
}

/**
 * Wraps every walkable floor tile with WALL / WALL_TOP borders so dungeon silhouettes look crisp.
 */
function buildWallsAroundFloors(tiles) {
  const h = tiles.length;
  const w = tiles[0].length;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (tiles[y][x] !== TILE_TYPE.VOID) continue;

      let touchesFloor = false;
      for (let dy = -1; dy <= 1 && !touchesFloor; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const ny = y + dy;
          const nx = x + dx;
          if (ny >= 0 && ny < h && nx >= 0 && nx < w && isWalkableTileType(tiles[ny][nx])) {
            touchesFloor = true;
            break;
          }
        }
      }

      if (touchesFloor) {
        // Wall directly above a floor tile gets front-facing WALL; upper cap gets WALL_TOP
        const floorBelow = y + 1 < h && isWalkableTileType(tiles[y + 1][x]);
        tiles[y][x] = floorBelow ? TILE_TYPE.WALL : TILE_TYPE.WALL_TOP;
      }
    }
  }
}

/**
 * Finds a verified walkable world position inside a rectangular tile bounds, away from occupied points.
 */
function findWalkablePointInRect(tiles, rx, ry, rw, rh, occupied = [], minSep = 34) {
  for (let attempt = 0; attempt < 36; attempt++) {
    const tx = randInt(rx, rx + rw - 1);
    const ty = randInt(ry, ry + rh - 1);
    if (ty <= 1 || ty >= tiles.length - 2 || tx <= 1 || tx >= tiles[0].length - 2) continue;
    if (!isWalkableTileType(tiles[ty][tx])) continue;
    const pos = tileCenterWorld(tx, ty);
    let tooClose = false;
    for (const o of occupied) {
      if (dist(pos.x, pos.y, o.x, o.y) < minSep) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) return pos;
  }
  return null;
}

function makeShrineProp(shrineType, x, y) {
  const def = SHRINE_DEFS[shrineType] || SHRINE_DEFS.shrine_fury;
  return {
    id: nextId('shrine'),
    kind: 'shrine',
    propType: def.shrineType,
    shrineType: def.shrineType,
    name: def.name,
    description: def.description,
    color: def.color,
    duration: def.duration,
    healFull: def.healFull,
    stats: { ...def.stats },
    x,
    y,
    radius: 18,
    interactRadius: 62,
    used: false,
  };
}

function makeChestProp(x, y, isGold = false) {
  return {
    id: nextId('chest'),
    kind: 'chest',
    propType: isGold ? 'chest_gold' : 'chest',
    isGold,
    name: isGold ? '璀璨黄金宝箱' : '陈旧秘宝箱',
    x,
    y,
    radius: 16,
    interactRadius: 58,
    opened: false,
  };
}

function makeDestructibleProp(biome, x, y) {
  const poolByBiome = {
    outskirts: ['barrel', 'crate', 'barrel'],
    crypt: ['urn', 'bone_pile', 'barrel'],
    plague: ['barrel', 'urn', 'crate'],
    ember: ['urn', 'crate', 'barrel'],
    abyss: ['urn', 'bone_pile', 'urn'],
  };
  const propType = pickRandom(poolByBiome[biome] || ['barrel', 'crate', 'urn']);
  return {
    id: nextId('prop'),
    kind: 'destructible',
    propType,
    x,
    y,
    radius: 13,
    hp: 1,
    maxHp: 1,
    broken: false,
  };
}

/**
 * Instantiates a ready-to-simulate monster entity scaled to level, eliteTier, difficulty tier, and modifiers.
 */
export function spawnMonsterEntity(
  monsterDef,
  x,
  y,
  level = 1,
  eliteTier = ELITE_TIER.NORMAL,
  tierInfo = null,
  modifiers = []
) {
  if (!monsterDef) return null;
  const safeLv = Math.max(1, Math.round(level));
  const tier = tierInfo || DIFFICULTY_TIERS[0];

  // Aggregate dungeon modifier effects
  let modHpMult = 1;
  let modDmgMult = 1;
  let modSpeedMult = 1;
  let modAtkSpdMult = 1;
  let modProjSpdMult = 1;
  let modBossHpMult = 1;
  let extraEliteAffix = 0;

  for (const mod of modifiers || []) {
    const e = mod.effects || {};
    if (e.enemyHpMult) modHpMult *= e.enemyHpMult;
    if (e.enemyDmgMult) modDmgMult *= e.enemyDmgMult;
    if (e.enemySpeedMult) modSpeedMult *= e.enemySpeedMult;
    if (e.enemyAttackSpeedMult) modAtkSpdMult *= e.enemyAttackSpeedMult;
    if (e.enemyProjSpeedMult) modProjSpdMult *= e.enemyProjSpeedMult;
    if (e.bossHpMult) modBossHpMult *= e.bossHpMult;
    if (e.extraEliteAffix) extraEliteAffix += e.extraEliteAffix;
  }

  // Calibrated mid/endgame level scaling: gentle Lv.1-4 onboarding ramp + serious mid/endgame challenge
  const earlyEase = safeLv <= 4 ? 0.86 : 1.0;
  const lvHpScale = (1 + (safeLv - 1) * 0.22) * Math.pow(1.036, Math.max(0, safeLv - 5));
  const lvDmgScale = (1 + (safeLv - 1) * 0.16) * Math.pow(1.024, Math.max(0, safeLv - 5)) * earlyEase;
  const lvXpScale = 1 + (safeLv - 1) * 0.24;

  let eliteHpMult = 1.0;
  let eliteDmgMult = 1.0;
  let eliteXpMult = 1.0;
  let eliteGoldMult = 1.0;
  let affixCount = 0;

  if (eliteTier === ELITE_TIER.CHAMPION) {
    eliteHpMult = 2.15;
    eliteDmgMult = 1.24;
    eliteXpMult = 2.5;
    eliteGoldMult = 2.6;
    affixCount = 1 + (extraEliteAffix > 0 && chance(0.6) ? 1 : 0);
  } else if (eliteTier === ELITE_TIER.RARE) {
    eliteHpMult = 3.25;
    eliteDmgMult = 1.42;
    eliteXpMult = 4.2;
    eliteGoldMult = 4.5;
    affixCount = 2 + extraEliteAffix;
  } else if (eliteTier === ELITE_TIER.BOSS || monsterDef.isBoss) {
    eliteHpMult = modBossHpMult;
    eliteDmgMult = 1.08;
    eliteXpMult = 1.0;
    eliteGoldMult = 1.0;
    affixCount = ((tier.tier || 1) >= 4 ? 1 : 0) + extraEliteAffix;
  }

  // Roll unique elite affixes
  const rolledAffixes = [];
  if (affixCount > 0) {
    const shuffled = shuffle(ELITE_AFFIXES);
    for (let i = 0; i < Math.min(affixCount, shuffled.length, 3); i++) {
      rolledAffixes.push(shuffled[i]);
    }
  }

  let affHpMult = 1;
  let affDmgMult = 1;
  let affSpeedMult = 1;
  let affCdMult = 1;
  let dmgReduction = 0;
  let lifeSteal = 0;
  const affixTags = [];

  for (const aff of rolledAffixes) {
    const sm = aff.statMults || {};
    if (sm.hpMult) affHpMult *= sm.hpMult;
    if (sm.dmgMult) affDmgMult *= sm.dmgMult;
    if (sm.speedMult) affSpeedMult *= sm.speedMult;
    if (sm.attackCooldownMult) affCdMult *= sm.attackCooldownMult;
    if (sm.dmgReduction) dmgReduction += sm.dmgReduction;
    if (sm.lifeSteal) lifeSteal += sm.lifeSteal;
    if (aff.tags) affixTags.push(...aff.tags);
  }

  const maxHp = Math.max(
    18,
    Math.round(monsterDef.baseHp * lvHpScale * (tier.hpMult || 1) * modHpMult * eliteHpMult * affHpMult)
  );
  const dmg = Math.max(
    3,
    Math.round(monsterDef.baseDmg * lvDmgScale * (tier.dmgMult || 1) * modDmgMult * eliteDmgMult * affDmgMult)
  );
  const speed = Math.round(clamp(monsterDef.speed * modSpeedMult * affSpeedMult, 48, 255));
  const lvAtkSpdMult = 1 + Math.min(0.35, Math.max(0, safeLv - 5) * 0.009) + ((tier.tier || 1) - 1) * 0.05;
  const attackCooldown = +clamp((monsterDef.attackCooldown * affCdMult) / (modAtkSpdMult * lvAtkSpdMult), 0.36, 3.0).toFixed(2);
  const xp = Math.max(5, Math.round(monsterDef.xpValue * lvXpScale * (tier.xpMult || 1) * eliteXpMult));
  const gold = Math.max(3, Math.round(monsterDef.goldValue * (1 + (safeLv - 1) * 0.14) * eliteGoldMult));

  // Pre-seed boss ability timers with staggered initial delays so bosses don't fire everything on frame 1
  const abilityTimers = {};
  if (Array.isArray(monsterDef.bossAbilities)) {
    monsterDef.bossAbilities.forEach((ab, idx) => {
      abilityTimers[ab.id] = 1.6 + idx * 1.4;
    });
  }

  const displayName =
    eliteTier === ELITE_TIER.RARE && rolledAffixes.length > 0
      ? `${rolledAffixes[0].name}·${monsterDef.name}`
      : monsterDef.name;

  return {
    id: nextId(monsterDef.isBoss ? 'boss' : 'mob'),
    defId: monsterDef.id,
    name: displayName,
    baseName: monsterDef.name,
    title: monsterDef.title || null,
    sprite: monsterDef.sprite,
    biome: monsterDef.biome,
    isBoss: !!monsterDef.isBoss,
    eliteTier: monsterDef.isBoss ? ELITE_TIER.BOSS : eliteTier,
    level: safeLv,
    x,
    y,
    vx: 0,
    vy: 0,
    spawnX: x,
    spawnY: y,
    facingLeft: false,
    radius: monsterDef.radius + (eliteTier === ELITE_TIER.RARE ? 3 : eliteTier === ELITE_TIER.CHAMPION ? 1 : 0),
    hp: maxHp,
    maxHp,
    dmg,
    baseDmg: dmg,
    speed,
    baseSpeed: speed,
    attackRange: monsterDef.attackRange,
    attackCooldown,
    projSpeedMult: modProjSpdMult,
    aiType: monsterDef.aiType,
    damageType: monsterDef.damageType,
    projectileColor: monsterDef.projectileColor,
    summonId: monsterDef.summonId || null,
    summonCooldown: monsterDef.summonCooldown || 8.0,
    maxSummons: monsterDef.maxSummons || 2,
    summonTimer: 3.0,
    summonIds: [],
    xp,
    gold,
    affixes: rolledAffixes.map((a) => ({
      id: a.id,
      name: a.name,
      color: a.color,
      bonusDamageType: a.bonusDamageType || null,
      tags: a.tags ? a.tags.slice() : [],
    })),
    affixTags,
    dmgReduction: clamp(dmgReduction, 0, 0.5),
    lifeSteal,
    aiState: 'idle',
    aggroRange: monsterDef.isBoss ? 360 : 275,
    attackTimer: randFloat(0.2, 0.7),
    chargeTimer: 0,
    arcanePulseTimer: randFloat(2.5, 4.5),
    shieldCooldown: 0,
    abilityTimers,
    bossAbilities: monsterDef.bossAbilities ? monsterDef.bossAbilities.map((ab) => ({ ...ab })) : [],
    activeTelegraph: null,
    statuses: {},
    flashTimer: 0,
    animTimer: randFloat(0, 6),
    dead: false,
  };
}

/**
 * Creates the atmospheric 38x28 Ashen Sanctum Town Hub map with all 5 interactive NPCs & North Exit Gate.
 */
export function createTownMap() {
  const width = 38;
  const height = 28;
  const tiles = createGrid(width, height, TILE_TYPE.FLOOR);
  const tileVariants = createVariantGrid(width, height);
  const explored = createGrid(width, height, true); // Town is fully explored

  // Outer perimeter walls (2 tiles thick at edges)
  fillRect(tiles, 0, 0, width, 2, TILE_TYPE.WALL_TOP);
  fillRect(tiles, 0, 2, width, 1, TILE_TYPE.WALL);
  fillRect(tiles, 0, height - 2, width, 2, TILE_TYPE.WALL_TOP);
  fillRect(tiles, 0, 0, 2, height, TILE_TYPE.WALL_TOP);
  fillRect(tiles, width - 2, 0, 2, height, TILE_TYPE.WALL_TOP);

  // North gate archway opening (leading to Outskirts)
  fillRect(tiles, 16, 1, 6, 2, TILE_TYPE.CARPET);
  fillRect(tiles, 15, 2, 1, 1, TILE_TYPE.PILLAR);
  fillRect(tiles, 22, 2, 1, 1, TILE_TYPE.PILLAR);

  // Cobblestone plaza center + alternating border stonework
  fillRect(tiles, 6, 6, 26, 16, TILE_TYPE.FLOOR_ALT);
  fillRect(tiles, 12, 9, 14, 10, TILE_TYPE.FLOOR);

  // Grand crimson carpet cross connecting North Gate, Obelisk, Fountain, Blacksmith, Bounty Board, Stash
  fillRect(tiles, 17, 3, 4, 21, TILE_TYPE.CARPET);
  fillRect(tiles, 8, 12, 22, 3, TILE_TYPE.CARPET);

  // Decorative corner pillars around central plaza
  const pillarCoords = [
    [12, 9],
    [25, 9],
    [12, 18],
    [25, 18],
    [7, 7],
    [30, 7],
    [7, 20],
    [30, 20],
  ];
  for (const [px, py] of pillarCoords) {
    tiles[py][px] = TILE_TYPE.PILLAR;
  }

  // Small decorative alcoves on west/east edges
  fillRect(tiles, 2, 3, 3, 3, TILE_TYPE.WALL);
  fillRect(tiles, width - 5, 3, 3, 3, TILE_TYPE.WALL);
  fillRect(tiles, 2, height - 6, 3, 3, TILE_TYPE.WALL);
  fillRect(tiles, width - 5, height - 6, 3, 3, TILE_TYPE.WALL);

  // Warm braziers & torches
  const torchCoords = [
    [15, 4],
    [22, 4],
    [14, 8],
    [23, 8],
    [11, 11],
    [26, 11],
    [11, 16],
    [26, 16],
    [15, 21],
    [22, 21],
    [8, 12],
    [29, 12],
  ];
  const torches = torchCoords.map(([tx, ty]) => {
    const p = tileCenterWorld(tx, ty);
    return {
      id: nextId('torch'),
      x: p.x,
      y: p.y,
      color: BIOMES.town.torchColor,
      radius: 128,
    };
  });

  // 7 Interactive Town NPCs (including 3 Specialized Dungeon Guides along the North Courtyard!)
  const fPos = tileCenterWorld(19, 13);
  const bPos = tileCenterWorld(10, 13);
  const qPos = tileCenterWorld(28, 13);
  const matPos = tileCenterWorld(14, 7);
  const gearPos = tileCenterWorld(19, 7);
  const xpPos = tileCenterWorld(24, 7);
  const sPos = tileCenterWorld(13, 20);

  const npcs = [
    {
      id: 'npc_fountain',
      type: 'fountain',
      name: '圣愈圣泉',
      title: '生命与法力恢复',
      sprite: 'npc_fountain',
      color: '#38bdf8',
      x: fPos.x,
      y: fPos.y,
      radius: 22,
      interactRadius: 72,
      greeting: '清冽的圣光泉水抚平了你身上的所有伤痕。',
    },
    {
      id: 'npc_blacksmith',
      type: 'blacksmith',
      name: '铁匠·格伦',
      title: '强化 / 重铸 / 赌博 / 药水',
      sprite: 'npc_blacksmith',
      color: '#fb923c',
      x: bPos.x,
      y: bPos.y,
      radius: 20,
      interactRadius: 74,
      greeting: '灰烬锻炉从未熄灭——把你的战利品拿来重铸或强化吧！',
    },
    {
      id: 'npc_bounty',
      type: 'bounty',
      name: '悬赏官·艾琳',
      title: '可重复赏金任务',
      sprite: 'npc_bounty',
      color: '#facc15',
      x: qPos.x,
      y: qPos.y,
      radius: 20,
      interactRadius: 74,
      greeting: '营地外魔物横行，完成赏金契约即可领取丰厚符石与金币！',
    },
    {
      id: 'npc_dungeon_material',
      type: 'dungeon_material',
      name: '熔炉执事·奥林',
      title: '材料副本 · 粉尘/金币/符石',
      sprite: 'npc_obelisk',
      color: '#f59e0b',
      x: matPos.x,
      y: matPos.y,
      radius: 22,
      interactRadius: 78,
      greeting: '需要秘境粉尘、金币或暗影符石来扩建背包与锻造？材料秘境矿脉最丰饶！',
    },
    {
      id: 'npc_dungeon_gear',
      type: 'dungeon_gear',
      name: '暗影秘境官·维克',
      title: '装备副本 · 稀有/套装/暗金',
      sprite: 'npc_obelisk',
      color: '#c084fc',
      x: gearPos.x,
      y: gearPos.y,
      radius: 22,
      interactRadius: 78,
      greeting: '渴望传说中的暗金与套装？装备秘境精英云集，掉宝率大幅提升！',
    },
    {
      id: 'npc_dungeon_xp',
      type: 'dungeon_xp',
      name: '试炼导师·塞拉',
      title: '经验副本 · 密集魔群/2.4倍经验',
      sprite: 'npc_obelisk',
      color: '#38bdf8',
      x: xpPos.x,
      y: xpPos.y,
      radius: 22,
      interactRadius: 78,
      greeting: '想快速升级解锁高阶装备与巅峰属性？经验秘境魔群密集，经验翻倍！',
    },
    {
      id: 'npc_stash',
      type: 'stash',
      name: '个人储物箱',
      title: '存放珍贵暗金与套装',
      sprite: 'npc_stash',
      color: '#eab308',
      x: sPos.x,
      y: sPos.y,
      radius: 18,
      interactRadius: 70,
      greeting: '将多余的套装与暗金装备妥善收存于此。',
    },
  ];

  // North Exit Gate portal directly to Outskirts
  const gatePos = tileCenterWorld(19, 3);
  const portals = [
    {
      id: 'portal_outskirts',
      type: 'outskirts',
      targetZone: 'outskirts',
      label: '前往：荒野试炼场 (免费)',
      x: gatePos.x,
      y: gatePos.y,
      radius: 34,
      interactRadius: 56,
      color: '#84cc16',
    },
  ];

  const spawnPos = tileCenterWorld(19, 17);

  return {
    id: nextId('map_town'),
    name: '灰烬营地',
    biome: 'town',
    zoneType: ZONE_TYPE.TOWN,
    width,
    height,
    tiles,
    tileVariants,
    explored,
    spawnPos,
    npcs,
    props: [],
    monsters: [],
    loots: [],
    torches,
    portals,
    rooms: [{ x: 2, y: 3, w: width - 4, h: height - 5, kind: 'town' }],
    dungeonDef: null,
    tierInfo: DIFFICULTY_TIERS[0],
    modifiers: [],
    monsterLevel: 1,
    bossSpawned: false,
    bossDefeated: false,
    totalMonstersInitial: 0,
    killedCount: 0,
  };
}

/**
 * Generates a spacious 56x46 open-field Outskirts wilderness arena with ruins, elite packs, chests, and shrines.
 */
export function generateOutskirtsMap(playerLevel = 1, category = DUNGEON_CATEGORY.XP) {
  const catInfo = DUNGEON_CATEGORY_INFO[category] || DUNGEON_CATEGORY_INFO[DUNGEON_CATEGORY.XP];
  const width = 56;
  const height = 46;
  const dungeonDef = DUNGEONS_BY_ID.outskirts;
  const tierInfo = DIFFICULTY_TIERS[0];
  const monsterLevel = Math.max(1, Math.round(playerLevel));

  const tiles = createGrid(width, height, TILE_TYPE.FLOOR);
  const tileVariants = createVariantGrid(width, height);
  const explored = createGrid(width, height, false);

  // Thick outer border walls
  fillRect(tiles, 0, 0, width, 2, TILE_TYPE.WALL_TOP);
  fillRect(tiles, 0, 2, width, 1, TILE_TYPE.WALL);
  fillRect(tiles, 0, height - 2, width, 2, TILE_TYPE.WALL_TOP);
  fillRect(tiles, 0, 0, 2, height, TILE_TYPE.WALL_TOP);
  fillRect(tiles, width - 2, 0, 2, height, TILE_TYPE.WALL_TOP);

  // Natural dirt/grass patches
  for (let i = 0; i < 24; i++) {
    const rw = randInt(4, 10);
    const rh = randInt(3, 8);
    const rx = randInt(3, width - rw - 3);
    const ry = randInt(4, height - rh - 3);
    fillRect(tiles, rx, ry, rw, rh, TILE_TYPE.FLOOR_ALT);
  }

  // Spawn clearing on west-center side
  const spawnTx = 7;
  const spawnTy = Math.floor(height / 2);
  fillRect(tiles, 3, spawnTy - 5, 9, 10, TILE_TYPE.FLOOR);
  const spawnPos = tileCenterWorld(spawnTx, spawnTy);

  // Broken ancient ruin walls & pillars scattered for tactical kiting (never near spawn)
  const ruinCenters = [];
  for (let i = 0; i < 12; i++) {
    const rx = randInt(14, width - 8);
    const ry = randInt(6, height - 8);
    if (dist(rx, ry, spawnTx, spawnTy) < 10) continue;
    ruinCenters.push({ x: rx, y: ry });

    // Broken L-shaped stone ruin
    const horizLen = randInt(2, 4);
    const vertLen = randInt(2, 3);
    const dirX = chance(0.5) ? 1 : -1;
    const dirY = chance(0.5) ? 1 : -1;
    for (let dx = 0; dx < horizLen; dx++) {
      const tx = clamp(rx + dx * dirX, 4, width - 5);
      tiles[ry][tx] = TILE_TYPE.WALL;
    }
    for (let dy = 1; dy < vertLen; dy++) {
      const ty = clamp(ry + dy * dirY, 4, height - 5);
      tiles[ty][rx] = TILE_TYPE.WALL;
    }
  }

  // Scattered standalone pillars
  for (let i = 0; i < 16; i++) {
    const px = randInt(12, width - 5);
    const py = randInt(5, height - 5);
    if (dist(px, py, spawnTx, spawnTy) < 9) continue;
    if (isWalkableTileType(tiles[py][px])) {
      tiles[py][px] = TILE_TYPE.PILLAR;
    }
  }

  // 2 small decorative shallow pools (non-blocking)
  for (let p = 0; p < 2; p++) {
    const px = randInt(18, width - 10);
    const py = randInt(8, height - 10);
    fillRect(tiles, px, py, randInt(2, 3), randInt(2, 3), TILE_TYPE.WATER_OR_LAVA);
  }

  // Town Return Portal right beside spawn in Outskirts (plus Main Trial spawns bonus Return Altar!)
  const portalPos = tileCenterWorld(5, spawnTy);
  const portals = [
    {
      id: nextId('portal'),
      type: 'town',
      targetZone: 'town',
      label: '返回：灰烬营地',
      x: portalPos.x,
      y: portalPos.y,
      radius: 30,
      interactRadius: 56,
      color: '#60a5fa',
    },
  ];

  const occupied = [spawnPos, portalPos];
  const torches = [
    {
      id: nextId('torch'),
      x: tileCenterWorld(6, spawnTy - 3).x,
      y: tileCenterWorld(6, spawnTy - 3).y,
      color: BIOMES.outskirts.torchColor,
      radius: 130,
    },
    {
      id: nextId('torch'),
      x: tileCenterWorld(6, spawnTy + 3).x,
      y: tileCenterWorld(6, spawnTy + 3).y,
      color: BIOMES.outskirts.torchColor,
      radius: 130,
    },
  ];

  const monsters = [];
  const props = [];
  const mobPool = dungeonDef.monsterIds.map((id) => MONSTERS[id]).filter(Boolean);

  // Spawn 11 wild camps across the field; 3 of them are guaranteed Elite packs (2 Champion, 1 Rare)
  const totalCamps = 11;
  const eliteCampIndices = new Set([3, 7, 10]);

  for (let c = 0; c < totalCamps; c++) {
    // Spread camps progressively deeper eastward so far east feels richer
    const minX = c < 3 ? 14 : c < 7 ? 22 : 34;
    const maxX = c < 3 ? 28 : c < 7 ? 42 : width - 5;
    let campCenter = null;
    for (let tries = 0; tries < 25; tries++) {
      const candidate = findWalkablePointInRect(tiles, minX, 5, maxX - minX, height - 10, occupied, 110);
      if (candidate && dist(candidate.x, candidate.y, spawnPos.x, spawnPos.y) >= 9 * TILE_SIZE) {
        campCenter = candidate;
        break;
      }
    }
    if (!campCenter) continue;
    occupied.push(campCenter);

    // Add camp brazier/torch for atmosphere
    if (chance(0.55)) {
      torches.push({
        id: nextId('torch'),
        x: campCenter.x,
        y: campCenter.y,
        color: BIOMES.outskirts.torchColor,
        radius: 120,
      });
    }

    const isEliteCamp = eliteCampIndices.has(c);
    const isRareLeader = c === 10 || (isEliteCamp && c === 7 && chance(0.65));
    const packSize = isEliteCamp ? randInt(3, 4) : randInt(3, 5);
    const leadDef = pickRandom(mobPool);

    for (let m = 0; m < packSize; m++) {
      const ox = campCenter.x + randFloat(-58, 58);
      const oy = campCenter.y + randFloat(-58, 58);
      const tx = Math.floor(ox / TILE_SIZE);
      const ty = Math.floor(oy / TILE_SIZE);
      if (ty <= 2 || ty >= height - 3 || tx <= 2 || tx >= width - 3) continue;
      if (!isWalkableTileType(tiles[ty][tx])) continue;

      let eliteTier = ELITE_TIER.NORMAL;
      if (isEliteCamp) {
        if (isRareLeader) {
          eliteTier = m === 0 ? ELITE_TIER.RARE : ELITE_TIER.NORMAL;
        } else if (m < 2) {
          eliteTier = ELITE_TIER.CHAMPION;
        }
      }

      const def = m === 0 || chance(0.55) ? leadDef : pickRandom(mobPool);
      const lvJitter = c >= 8 ? 1 : 0;
      const mob = spawnMonsterEntity(def, ox, oy, monsterLevel + lvJitter, eliteTier, tierInfo, []);
      if (mob) monsters.push(mob);
    }
  }

  // 3-4 Chests (far east chest is always Golden Resplendent Chest!)
  const chestCount = randInt(3, 4);
  for (let i = 0; i < chestCount; i++) {
    const isGold = i === chestCount - 1;
    const minX = isGold ? width - 16 : 14;
    const pos = findWalkablePointInRect(tiles, minX, 5, width - minX - 4, height - 10, occupied, 96);
    if (pos) {
      occupied.push(pos);
      props.push(makeChestProp(pos.x, pos.y, isGold));
    }
  }

  // 2 Shrines
  const shrineChoices = shuffle(SHRINE_KEYS).slice(0, 2);
  for (const sKey of shrineChoices) {
    const pos = findWalkablePointInRect(tiles, 15, 6, width - 20, height - 12, occupied, 120);
    if (pos) {
      occupied.push(pos);
      props.push(makeShrineProp(sKey, pos.x, pos.y));
    }
  }

  // 16 Destructible barrels & crates
  for (let i = 0; i < 16; i++) {
    const pos = findWalkablePointInRect(tiles, 10, 4, width - 14, height - 8, occupied, 44);
    if (pos) {
      occupied.push(pos);
      props.push(makeDestructibleProp('outskirts', pos.x, pos.y));
    }
  }

  // Waypoint Pads across the Outskirts (fast-travel network)
  const wpWest = tileCenterWorld(6, spawnTy);
  const wpCenter = findWalkablePointInRect(tiles, Math.floor(width * 0.44), Math.floor(height * 0.42), 8, 8, occupied, 48)
    || tileCenterWorld(Math.floor(width * 0.48), Math.floor(height * 0.5));
  const wpEast = findWalkablePointInRect(tiles, width - 14, Math.floor(height * 0.36), 8, 12, occupied, 48)
    || tileCenterWorld(width - 10, Math.floor(height * 0.5));
  const waypoints = [
    { id: nextId('wp'), name: '荒野营地传送阵', roomKind: 'start', x: wpWest.x, y: wpWest.y, radius: 22, activated: true },
    { id: nextId('wp'), name: '古迹广场传送阵', roomKind: 'mid', x: wpCenter.x, y: wpCenter.y, radius: 22, activated: false },
    { id: nextId('wp'), name: '幽暗林地传送阵', roomKind: 'deep', x: wpEast.x, y: wpEast.y, radius: 22, activated: false },
  ];

  const mainQuest = {
    title: '荒野主线试炼',
    kind: 'outskirts_trial',
    objectiveText: '清剿荒野魔物并击败 1 名荒野精英',
    killProgress: 0,
    killTarget: 10,
    eliteProgress: 0,
    eliteTarget: 1,
    completed: false,
    altarSpawned: false,
    altarClaimed: false,
  };

  const map = {
    id: nextId('map_outskirts'),
    name: `${catInfo.shortName} · 荒野试炼场`,
    biome: 'outskirts',
    zoneType: ZONE_TYPE.OUTSKIRTS,
    dungeonCategory: catInfo.id,
    categoryInfo: catInfo,
    width,
    height,
    tiles,
    tileVariants,
    explored,
    spawnPos,
    npcs: [],
    props,
    monsters,
    loots: [],
    torches,
    portals,
    waypoints,
    mainQuest,
    rooms: [{ x: 3, y: 3, w: width - 6, h: height - 6, kind: 'outskirts' }],
    dungeonDef,
    tierInfo,
    modifiers: [],
    monsterLevel,
    bossSpawned: false,
    bossDefeated: false,
    totalMonstersInitial: monsters.length,
    killedCount: 0,
  };

  revealFog(map, spawnPos.x, spawnPos.y, 8);
  return map;
}

/**
 * Carves a 3-tile-wide L-shaped corridor between two room centers.
 */
function carveWideCorridor(tiles, x1, y1, x2, y2) {
  const maxH = tiles.length - 3;
  const maxW = tiles[0].length - 3;
  const clampX = (x) => clamp(Math.round(x), 3, maxW);
  const clampY = (y) => clamp(Math.round(y), 3, maxH);

  const sx = clampX(x1);
  const sy = clampY(y1);
  const ex = clampX(x2);
  const ey = clampY(y2);

  const carveBrush = (cx, cy) => {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = clamp(cx + dx, 2, tiles[0].length - 3);
        const ny = clamp(cy + dy, 2, tiles.length - 3);
        if (tiles[ny][nx] === TILE_TYPE.VOID) {
          tiles[ny][nx] = TILE_TYPE.FLOOR;
        }
      }
    }
  };

  const horizFirst = chance(0.5);
  if (horizFirst) {
    const stepX = sx <= ex ? 1 : -1;
    for (let x = sx; x !== ex + stepX; x += stepX) carveBrush(x, sy);
    const stepY = sy <= ey ? 1 : -1;
    for (let y = sy; y !== ey + stepY; y += stepY) carveBrush(ex, y);
  } else {
    const stepY = sy <= ey ? 1 : -1;
    for (let y = sy; y !== ey + stepY; y += stepY) carveBrush(sx, y);
    const stepX = sx <= ex ? 1 : -1;
    for (let x = sx; x !== ex + stepX; x += stepX) carveBrush(x, ey);
  }
}

/**
 * Generates a procedural multi-room dungeon (8–12 rooms, 3-tile-wide corridors, elites, chests, shrines, and Boss Arena).
 */
export function generateDungeonMap(dungeonDef, tierInfo = null, modifiers = [], playerLevel = 1, category = DUNGEON_CATEGORY.GEAR) {
  const def = dungeonDef || DUNGEONS_BY_ID.crypt;
  const catInfo = DUNGEON_CATEGORY_INFO[category] || DUNGEON_CATEGORY_INFO[DUNGEON_CATEGORY.GEAR];
  const catB = catInfo.bonuses || {};
  if (def.isOpenField || def.id === 'outskirts') {
    return generateOutskirtsMap(playerLevel, catInfo.id);
  }

  const tier = tierInfo || DIFFICULTY_TIERS[0];
  const tierNum = tier.tier || 1;
  const width = clamp(64 + (tierNum - 1) * 2, 64, 76);
  const height = clamp(54 + (tierNum - 1) * 2, 54, 64);

  const monsterLevel = Math.max(
    1,
    Math.round(Math.max(def.recommendedLevel || 1, playerLevel) + (tier.levelOffset || 0))
  );

  // Extract dungeon category + modifier spawn multipliers
  let eliteChanceMult = catInfo.id === DUNGEON_CATEGORY.GEAR ? 1.35 : 1.0;
  let packDensityMult = (def.packDensity || 1) * (catB.packDensityMult || 1);
  let chestCountMult = catB.chestMult || 1;

  for (const mod of modifiers || []) {
    const e = mod.effects || {};
    if (e.eliteChanceMult) eliteChanceMult *= e.eliteChanceMult;
    if (e.packDensityMult) packDensityMult *= e.packDensityMult;
    if (e.chestCountMult) chestCountMult *= e.chestCountMult;
  }

  const tiles = createGrid(width, height, TILE_TYPE.VOID);
  const tileVariants = createVariantGrid(width, height);
  const explored = createGrid(width, height, false);

  // 1. Place 8–12 non-overlapping rooms
  const targetRoomCount = clamp((def.roomCount || 10) + Math.floor((tierNum - 1) / 3), 8, 12);
  const rooms = [];

  const overlapsAny = (rx, ry, rw, rh, pad = 3) => {
    for (const r of rooms) {
      if (
        rx < r.x + r.w + pad &&
        rx + rw + pad > r.x &&
        ry < r.y + r.h + pad &&
        ry + rh + pad > r.y
      ) {
        return true;
      }
    }
    return false;
  };

  // Room 0: Start room near west-south or random quadrant
  const startW = 10;
  const startH = 10;
  const startX = randInt(4, 10);
  const startY = randInt(Math.floor(height * 0.35), Math.floor(height * 0.65) - startH);
  rooms.push({
    x: startX,
    y: startY,
    w: startW,
    h: startH,
    cx: Math.floor(startX + startW / 2),
    cy: Math.floor(startY + startH / 2),
    kind: 'start',
  });

  // Attempt to place remaining rooms
  for (let attempt = 0; attempt < 240 && rooms.length < targetRoomCount; attempt++) {
    const isLarge = rooms.length === targetRoomCount - 1;
    const rw = isLarge ? randInt(13, 15) : randInt(8, 13);
    const rh = isLarge ? randInt(11, 13) : randInt(7, 11);
    const rx = randInt(4, width - rw - 4);
    const ry = randInt(4, height - rh - 4);

    if (overlapsAny(rx, ry, rw, rh, 3)) continue;

    rooms.push({
      x: rx,
      y: ry,
      w: rw,
      h: rh,
      cx: Math.floor(rx + rw / 2),
      cy: Math.floor(ry + rh / 2),
      kind: 'normal',
    });
  }

  // Pick farthest room from Start Room as Grand Boss Arena
  let bossRoomIdx = rooms.length - 1;
  let maxDistFromStart = -1;
  for (let i = 1; i < rooms.length; i++) {
    const d = dist(rooms[0].cx, rooms[0].cy, rooms[i].cx, rooms[i].cy);
    if (d > maxDistFromStart) {
      maxDistFromStart = d;
      bossRoomIdx = i;
    }
  }
  const bossRoom = rooms[bossRoomIdx];
  bossRoom.kind = 'boss';

  // Ensure Boss Arena is roomy (expand slightly if safe)
  if (bossRoom.w < 12 && bossRoom.x + 12 < width - 3) {
    bossRoom.w = 12;
    bossRoom.cx = Math.floor(bossRoom.x + bossRoom.w / 2);
  }
  if (bossRoom.h < 10 && bossRoom.y + 10 < height - 3) {
    bossRoom.h = 10;
    bossRoom.cy = Math.floor(bossRoom.y + bossRoom.h / 2);
  }

  // 2. Carve rooms (with occasional L-shaped alcoves on normal rooms)
  for (const r of rooms) {
    fillRect(tiles, r.x, r.y, r.w, r.h, TILE_TYPE.FLOOR);
    if (r.kind === 'normal') {
      // Subtle floor_alt center rug / masonry
      if (r.w >= 9 && r.h >= 8) {
        fillRect(tiles, r.x + 2, r.y + 2, r.w - 4, r.h - 4, TILE_TYPE.FLOOR_ALT);
      }
      // Occasional L-shaped room wing for architectural variety
      if (chance(0.32)) {
        const wingW = randInt(4, 6);
        const wingH = randInt(4, 5);
        const wx = clamp(r.x + r.w - 2, 3, width - wingW - 3);
        const wy = clamp(r.y + randInt(0, Math.max(1, r.h - wingH)), 3, height - wingH - 3);
        fillRect(tiles, wx, wy, wingW, wingH, TILE_TYPE.FLOOR);
      }
    } else if (r.kind === 'start') {
      fillRect(tiles, r.x + 2, r.y + 2, r.w - 4, r.h - 4, TILE_TYPE.FLOOR_ALT);
    } else if (r.kind === 'boss') {
      fillRect(tiles, r.x + 1, r.y + 1, r.w - 2, r.h - 2, TILE_TYPE.FLOOR_ALT);
      fillRect(tiles, r.x + 3, r.y + 3, r.w - 6, r.h - 6, TILE_TYPE.CARPET);
    }
  }

  // 3. Connect all rooms via Minimum Spanning Tree + 2 extra loop corridors (3-tile-wide!)
  const connected = new Set([0]);
  const unconnected = new Set();
  for (let i = 1; i < rooms.length; i++) unconnected.add(i);

  const edges = [];
  while (unconnected.size > 0) {
    let bestA = 0;
    let bestB = -1;
    let bestD = Infinity;
    for (const a of connected) {
      for (const b of unconnected) {
        const d = dist(rooms[a].cx, rooms[a].cy, rooms[b].cx, rooms[b].cy);
        if (d < bestD) {
          bestD = d;
          bestA = a;
          bestB = b;
        }
      }
    }
    if (bestB === -1) break;
    edges.push([bestA, bestB]);
    connected.add(bestB);
    unconnected.delete(bestB);
  }

  // Add 1-2 extra loop edges between non-boss rooms for fun flow
  const loopCandidates = [];
  for (let i = 0; i < rooms.length; i++) {
    if (i === bossRoomIdx) continue;
    for (let j = i + 1; j < rooms.length; j++) {
      if (j === bossRoomIdx) continue;
      const already = edges.some(([a, b]) => (a === i && b === j) || (a === j && b === i));
      if (!already) {
        loopCandidates.push({ i, j, d: dist(rooms[i].cx, rooms[i].cy, rooms[j].cx, rooms[j].cy) });
      }
    }
  }
  loopCandidates.sort((a, b) => a.d - b.d);
  for (let k = 0; k < Math.min(2, loopCandidates.length); k++) {
    edges.push([loopCandidates[k].i, loopCandidates[k].j]);
  }

  for (const [a, b] of edges) {
    carveWideCorridor(tiles, rooms[a].cx, rooms[a].cy, rooms[b].cx, rooms[b].cy);
  }

  // 4. Generate crisp walls around all carved floors
  buildWallsAroundFloors(tiles);

  // Add 4 symmetric pillars inside Boss Arena (inset safely from entrances)
  if (bossRoom.w >= 11 && bossRoom.h >= 9) {
    const pCoords = [
      [bossRoom.x + 2, bossRoom.y + 2],
      [bossRoom.x + bossRoom.w - 3, bossRoom.y + 2],
      [bossRoom.x + 2, bossRoom.y + bossRoom.h - 3],
      [bossRoom.x + bossRoom.w - 3, bossRoom.y + bossRoom.h - 3],
    ];
    for (const [px, py] of pCoords) {
      tiles[py][px] = TILE_TYPE.PILLAR;
    }
  }

  // 5. Populate Start Room
  const startRoom = rooms[0];
  const spawnPos = tileCenterWorld(startRoom.cx, startRoom.cy);
  const portalPos = tileCenterWorld(startRoom.x + 2, startRoom.cy);

  const biomeDef = BIOMES[def.biome] || BIOMES.crypt;
  const torches = [
    {
      id: nextId('torch'),
      x: tileCenterWorld(startRoom.x + 1, startRoom.y + 1).x,
      y: tileCenterWorld(startRoom.x + 1, startRoom.y + 1).y,
      color: biomeDef.torchColor,
      radius: 135,
    },
    {
      id: nextId('torch'),
      x: tileCenterWorld(startRoom.x + startRoom.w - 2, startRoom.y + 1).x,
      y: tileCenterWorld(startRoom.x + startRoom.w - 2, startRoom.y + 1).y,
      color: biomeDef.torchColor,
      radius: 135,
    },
  ];

  // Start Room has an activated Dungeon Waypoint Pad (Return-to-Town Altar spawns upon completing the Main Quest!)
  const portals = [];
  const waypoints = [
    {
      id: nextId('wp'),
      name: '入口传送阵',
      roomKind: 'start',
      x: portalPos.x,
      y: portalPos.y,
      radius: 22,
      activated: true,
    },
  ];

  const monsters = [];
  const props = [];
  const mobPool = (def.monsterIds || []).map((id) => MONSTERS[id]).filter(Boolean);

  // 6. Populate Middle Rooms (monsters, elites, chests, shrines, destructibles, torches)
  const middleRooms = rooms.filter((r) => r.kind === 'normal');
  const shuffledMiddle = shuffle(middleRooms);

  // Select shrine rooms (2-3 shrines)
  const shrineCount = Math.min(shuffledMiddle.length, randInt(2, 3));
  const shrineRooms = new Set(shuffledMiddle.slice(0, shrineCount));

  // Select chest rooms (3-4 chests, scaled by treasure_trove modifier; 1-2 Golden)
  const baseChestCount = Math.round(randInt(3, 4) * chestCountMult);
  const chestRoomList = shuffle(middleRooms);

  let guaranteedRarePlaced = false;

  for (let idx = 0; idx < middleRooms.length; idx++) {
    const r = middleRooms[idx];
    const roomOccupied = [];

    // Room corner torches
    torches.push({
      id: nextId('torch'),
      x: tileCenterWorld(r.x + 1, r.y + 1).x,
      y: tileCenterWorld(r.x + 1, r.y + 1).y,
      color: biomeDef.torchColor,
      radius: 125,
    });
    if (r.w >= 10) {
      torches.push({
        id: nextId('torch'),
        x: tileCenterWorld(r.x + r.w - 2, r.y + r.h - 2).x,
        y: tileCenterWorld(r.x + r.w - 2, r.y + r.h - 2).y,
        color: biomeDef.torchColor,
        radius: 120,
      });
    }

    // Monster pack in room
    const packCount = Math.max(2, Math.round(randInt(3, 5) * packDensityMult));
    const rareChance = clamp(0.22 * eliteChanceMult, 0.22, 0.55);
    const champChance = clamp(0.32 * eliteChanceMult, 0.32, 0.7);

    let roomEliteMode = 'normal';
    if (!guaranteedRarePlaced && idx === middleRooms.length - 1) {
      roomEliteMode = 'rare';
      guaranteedRarePlaced = true;
    } else if (chance(rareChance)) {
      roomEliteMode = 'rare';
      guaranteedRarePlaced = true;
    } else if (chance(champChance)) {
      roomEliteMode = 'champion';
    }

    const packLeaderDef = pickRandom(mobPool);
    for (let m = 0; m < packCount; m++) {
      const pos = findWalkablePointInRect(tiles, r.x + 1, r.y + 1, r.w - 2, r.h - 2, roomOccupied, 32);
      if (!pos) continue;
      roomOccupied.push(pos);

      let eliteTier = ELITE_TIER.NORMAL;
      if (roomEliteMode === 'rare') {
        eliteTier = m === 0 ? ELITE_TIER.RARE : ELITE_TIER.NORMAL;
      } else if (roomEliteMode === 'champion' && m < Math.min(3, packCount)) {
        eliteTier = ELITE_TIER.CHAMPION;
      }

      const mDef = m === 0 || chance(0.5) ? packLeaderDef : pickRandom(mobPool);
      const mob = spawnMonsterEntity(mDef, pos.x, pos.y, monsterLevel, eliteTier, tier, modifiers);
      if (mob) monsters.push(mob);
    }

    // Shrine in selected rooms
    if (shrineRooms.has(r)) {
      const sPos = findWalkablePointInRect(tiles, r.x + 2, r.y + 2, r.w - 4, r.h - 4, roomOccupied, 38);
      if (sPos) {
        roomOccupied.push(sPos);
        props.push(makeShrineProp(pickRandom(SHRINE_KEYS), sPos.x, sPos.y));
      }
    }

    // Destructible props (2-3 per room)
    const propCount = randInt(2, 3);
    for (let p = 0; p < propCount; p++) {
      const pPos = findWalkablePointInRect(tiles, r.x + 1, r.y + 1, r.w - 2, r.h - 2, roomOccupied, 30);
      if (pPos) {
        roomOccupied.push(pPos);
        props.push(makeDestructibleProp(def.biome, pPos.x, pPos.y));
      }
    }
  }

  // Place chests across middle rooms (1–2 Golden Resplendent Chests)
  const goldenTarget = Math.max(1, Math.min(2, Math.round(1 + (chestCountMult - 1))));
  for (let i = 0; i < baseChestCount && chestRoomList.length > 0; i++) {
    const r = chestRoomList[i % chestRoomList.length];
    const isGold = i < goldenTarget;
    const pos = findWalkablePointInRect(tiles, r.x + 1, r.y + 1, r.w - 2, r.h - 2, [], 34);
    if (pos) {
      props.push(makeChestProp(pos.x, pos.y, isGold));
    }
  }

  // 7. Populate Grand Boss Arena
  const bossCornerTorches = [
    [bossRoom.x + 1, bossRoom.y + 1],
    [bossRoom.x + bossRoom.w - 2, bossRoom.y + 1],
    [bossRoom.x + 1, bossRoom.y + bossRoom.h - 2],
    [bossRoom.x + bossRoom.w - 2, bossRoom.y + bossRoom.h - 2],
  ];
  for (const [tx, ty] of bossCornerTorches) {
    const p = tileCenterWorld(tx, ty);
    torches.push({
      id: nextId('torch'),
      x: p.x,
      y: p.y,
      color: biomeDef.accentColor || biomeDef.torchColor,
      radius: 155,
    });
  }

  let bossSpawned = false;
  const bossDef = def.bossId ? MONSTERS[def.bossId] : null;
  if (bossDef) {
    const bPos = tileCenterWorld(bossRoom.cx, bossRoom.cy);
    const bossEntity = spawnMonsterEntity(bossDef, bPos.x, bPos.y, monsterLevel + 2, ELITE_TIER.BOSS, tier, modifiers);
    if (bossEntity) {
      monsters.push(bossEntity);
      bossSpawned = true;
    }
  }

  // Reward Golden Chest tucked at the far edge of the Boss Arena
  const bossChestPos = findWalkablePointInRect(
    tiles,
    bossRoom.x + 2,
    bossRoom.y + 1,
    bossRoom.w - 4,
    2,
    [],
    28
  );
  if (bossChestPos) {
    props.push(makeChestProp(bossChestPos.x, bossChestPos.y, true));
  }

  // Place 2-3 additional Waypoint Pads across well-spaced dungeon rooms (including Boss Antechamber!)
  if (middleRooms.length > 0) {
    // Sort middle rooms by distance from startRoom so we pick mid-depth & boss-adjacent rooms cleanly
    const byDistFromBoss = middleRooms
      .slice()
      .sort((a, b) => dist(a.cx, a.cy, bossRoom.cx, bossRoom.cy) - dist(b.cx, b.cy, bossRoom.cx, bossRoom.cy));
    const antechamber = byDistFromBoss[0];
    const usedWpRooms = new Set();

    // Pick 1-2 mid-depth rooms far from both start and antechamber
    const midCandidates = middleRooms
      .filter((r) => r !== antechamber)
      .sort((a, b) => dist(a.cx, a.cy, startRoom.cx, startRoom.cy) - dist(b.cx, b.cy, startRoom.cx, startRoom.cy));

    const midNames = ['中庭传送阵', '暗廊传送阵'];
    if (midCandidates.length >= 2) {
      const pick1 = midCandidates[Math.floor(midCandidates.length * 0.4)];
      const pick2 = midCandidates[Math.floor(midCandidates.length * 0.78)];
      [pick1, pick2].forEach((rm, i) => {
        if (!rm || usedWpRooms.has(rm)) return;
        usedWpRooms.add(rm);
        const wpPos = tileCenterWorld(rm.cx, rm.cy);
        waypoints.push({
          id: nextId('wp'),
          name: midNames[i] || `秘境传送阵 ${i + 1}`,
          roomKind: 'mid',
          x: wpPos.x,
          y: wpPos.y,
          radius: 22,
          activated: false,
        });
      });
    } else if (midCandidates.length === 1) {
      const rm = midCandidates[0];
      usedWpRooms.add(rm);
      const wpPos = tileCenterWorld(rm.cx, rm.cy);
      waypoints.push({
        id: nextId('wp'),
        name: midNames[0],
        roomKind: 'mid',
        x: wpPos.x,
        y: wpPos.y,
        radius: 22,
        activated: false,
      });
    }

    if (antechamber && !usedWpRooms.has(antechamber)) {
      const wpPos = tileCenterWorld(antechamber.cx, antechamber.cy);
      waypoints.push({
        id: nextId('wp'),
        name: '首领前厅传送阵',
        roomKind: 'antechamber',
        x: wpPos.x,
        y: wpPos.y,
        radius: 22,
        activated: false,
      });
    }
  }

  const mainQuest = {
    title: '秘境主线任务',
    kind: 'kill_boss',
    objectiveText: bossDef ? `击败本层首领【${bossDef.name}】` : '清剿本层所有魔物',
    targetBossId: def.bossId || null,
    targetBossName: bossDef?.name || '秘境首领',
    progress: 0,
    target: 1,
    completed: false,
    altarSpawned: false,
    altarClaimed: false,
  };

  const map = {
    id: nextId(`map_${def.id}`),
    name: `${catInfo.shortName} · ${def.name}`,
    biome: def.biome,
    zoneType: ZONE_TYPE.DUNGEON,
    dungeonCategory: catInfo.id,
    categoryInfo: catInfo,
    width,
    height,
    tiles,
    tileVariants,
    explored,
    spawnPos,
    npcs: [],
    props,
    monsters,
    loots: [],
    torches,
    portals,
    waypoints,
    mainQuest,
    rooms,
    dungeonDef: def,
    tierInfo: tier,
    modifiers: modifiers ? modifiers.slice() : [],
    monsterLevel,
    bossSpawned,
    bossDefeated: false,
    totalMonstersInitial: monsters.length,
    killedCount: 0,
  };

  revealFog(map, spawnPos.x, spawnPos.y, 7);
  return map;
}

/**
 * Reveals circular fog-of-war around a world position.
 */
export function revealFog(map, worldX, worldY, radiusTiles = 7) {
  if (!map || !map.explored) return;
  const cx = Math.floor(worldX / TILE_SIZE);
  const cy = Math.floor(worldY / TILE_SIZE);
  const rSq = radiusTiles * radiusTiles;

  const minY = Math.max(0, cy - radiusTiles);
  const maxY = Math.min(map.height - 1, cy + radiusTiles);
  const minX = Math.max(0, cx - radiusTiles);
  const maxX = Math.min(map.width - 1, cx + radiusTiles);

  for (let ty = minY; ty <= maxY; ty++) {
    const dy = ty - cy;
    const row = map.explored[ty];
    for (let tx = minX; tx <= maxX; tx++) {
      const dx = tx - cx;
      if (dx * dx + dy * dy <= rSq) {
        row[tx] = true;
      }
    }
  }
}

/**
 * Returns whether tile coordinate `(tileX, tileY)` is walkable.
 */
export function isTileWalkable(map, tileX, tileY) {
  if (!map || !map.tiles) return false;
  if (tileX < 0 || tileY < 0 || tileX >= map.width || tileY >= map.height) return false;
  return isWalkableTileType(map.tiles[tileY][tileX]);
}

/**
 * Smooth circle-vs-solid-tile sliding collision resolution against walls, pillars, and water/lava.
 */
export function resolveCircleTileCollision(map, x, y, radius) {
  if (!map || !map.tiles) return { x, y, collided: false };

  let cx = clamp(x, radius, map.width * TILE_SIZE - radius);
  let cy = clamp(y, radius, map.height * TILE_SIZE - radius);
  let collided = false;

  // Run 2 iterations for crisp corner sliding
  for (let iter = 0; iter < 2; iter++) {
    const minTx = Math.max(0, Math.floor((cx - radius) / TILE_SIZE) - 1);
    const maxTx = Math.min(map.width - 1, Math.floor((cx + radius) / TILE_SIZE) + 1);
    const minTy = Math.max(0, Math.floor((cy - radius) / TILE_SIZE) - 1);
    const maxTy = Math.min(map.height - 1, Math.floor((cy + radius) / TILE_SIZE) + 1);

    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        if (isWalkableTileType(map.tiles[ty][tx])) continue;

        const rx = tx * TILE_SIZE;
        const ry = ty * TILE_SIZE;
        const closestX = clamp(cx, rx, rx + TILE_SIZE);
        const closestY = clamp(cy, ry, ry + TILE_SIZE);
        const dx = cx - closestX;
        const dy = cy - closestY;
        const distSq = dx * dx + dy * dy;

        if (distSq < radius * radius) {
          collided = true;
          if (distSq > 0.0001) {
            const d = Math.sqrt(distSq);
            const overlap = radius - d;
            cx += (dx / d) * overlap;
            cy += (dy / d) * overlap;
          } else {
            // Center is inside solid tile: push out along nearest edge
            const leftPen = cx - rx;
            const rightPen = rx + TILE_SIZE - cx;
            const topPen = cy - ry;
            const bottomPen = ry + TILE_SIZE - cy;
            const minPen = Math.min(leftPen, rightPen, topPen, bottomPen);
            if (minPen === leftPen) cx = rx - radius;
            else if (minPen === rightPen) cx = rx + TILE_SIZE + radius;
            else if (minPen === topPen) cy = ry - radius;
            else cy = ry + TILE_SIZE + radius;
          }
        }
      }
    }
  }

  return { x: cx, y: cy, collided };
}
