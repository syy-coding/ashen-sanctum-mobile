// Shared constants, enums, colors, and progression formulas for Ashen Sanctum (灰烬圣所)

export const TILE_SIZE = 32; // Rendered tile size in world pixels (16x16 art scaled 2x)
export const SPRITE_SCALE = 2;

export const GAME_STATE = {
  TITLE: 'title',
  PLAYING: 'playing',
  PAUSED: 'paused',
  DEAD: 'dead',
};

export const ZONE_TYPE = {
  TOWN: 'town',
  OUTSKIRTS: 'outskirts',
  DUNGEON: 'dungeon',
};

export const CLASS_ID = {
  BERSERKER: 'berserker',
  RANGER: 'ranger',
  ARCANIST: 'arcanist',
};

export const RARITY = {
  COMMON: 'common',
  MAGIC: 'magic',
  RARE: 'rare',
  SET: 'set',
  UNIQUE: 'unique',
};

export const RARITY_INFO = {
  [RARITY.COMMON]: {
    id: RARITY.COMMON,
    name: '普通',
    color: '#d8d4cc',
    bg: 'rgba(140, 136, 128, 0.16)',
    border: '#6f6b64',
    beamColor: null,
    affixRange: [0, 0],
    sellMult: 1,
    dustYield: 1,
  },
  [RARITY.MAGIC]: {
    id: RARITY.MAGIC,
    name: '魔法',
    color: '#5ea6ff',
    bg: 'rgba(59, 130, 246, 0.18)',
    border: '#3b82f6',
    beamColor: null,
    affixRange: [1, 2],
    sellMult: 2.2,
    dustYield: 3,
  },
  [RARITY.RARE]: {
    id: RARITY.RARE,
    name: '稀有',
    color: '#ffd84d',
    bg: 'rgba(234, 179, 8, 0.18)',
    border: '#eab308',
    beamColor: '#ffd84d',
    affixRange: [3, 5],
    sellMult: 5,
    dustYield: 8,
  },
  [RARITY.SET]: {
    id: RARITY.SET,
    name: '套装',
    color: '#4ade80',
    bg: 'rgba(34, 197, 94, 0.20)',
    border: '#22c55e',
    beamColor: '#4ade80',
    affixRange: [3, 4],
    sellMult: 10,
    dustYield: 20,
  },
  [RARITY.UNIQUE]: {
    id: RARITY.UNIQUE,
    name: '暗金',
    color: '#ff9636',
    bg: 'rgba(249, 115, 22, 0.22)',
    border: '#f97316',
    beamColor: '#ff7b1c',
    affixRange: [4, 5],
    sellMult: 14,
    dustYield: 30,
  },
};

export const EQUIP_SLOTS = [
  'weapon',
  'offhand',
  'helmet',
  'chest',
  'gloves',
  'boots',
  'amulet',
  'ring',
];

export const SLOT_NAMES = {
  weapon: '主手武器',
  offhand: '副手装备',
  helmet: '头盔',
  chest: '胸甲',
  gloves: '护手',
  boots: '战靴',
  amulet: '项链',
  ring: '戒指',
};

export const STAT_KEYS = ['str', 'dex', 'vit', 'eng'];

export const STAT_NAMES = {
  str: '力量',
  dex: '敏捷',
  vit: '体力',
  eng: '精力',
};

export const STAT_DESCRIPTIONS = {
  str: '每点提供 +1.5% 物理/近战伤害、+2.4 护甲、+0.9 基础攻击上限',
  dex: '每点提供 +1.4% 远程伤害、+0.30% 暴击率、+0.35% 攻速、+0.25% 闪避率',
  vit: '每点提供 +11 最大生命、+0.25 生命回复/秒、+0.05% 伤害减免',
  eng: '每点提供 +9 最大法力、+0.35 法力回复/秒、+1.6% 法术/元素伤害',
};

// Soft Level Cap & Diminishing Returns Configuration
export const SOFT_CAP_LEVEL = 30;
export const PARAGON_TIER2_LEVEL = 50;
export const BASE_BACKPACK_SIZE = 32;
export const BASE_STASH_SIZE = 36;
export const MAX_BACKPACK_SIZE = BASE_BACKPACK_SIZE;
export const MAX_STASH_SIZE = BASE_STASH_SIZE;

// Progressive Storage Expansion Tiers (背包 +8/阶 至 64格，仓库 +12/阶 至 84格；材料消耗固定递增，不锁角色等级)
export const BACKPACK_EXPANSIONS = [
  {
    level: 1,
    addSlots: 8,
    cost: { gold: 4000, dust: 80, waystones: 6, abyssSeals: 0 },
  },
  {
    level: 2,
    addSlots: 8,
    cost: { gold: 15000, dust: 240, waystones: 16, abyssSeals: 3 },
  },
  {
    level: 3,
    addSlots: 8,
    cost: { gold: 50000, dust: 650, waystones: 38, abyssSeals: 10 },
  },
  {
    level: 4,
    addSlots: 8,
    cost: { gold: 140000, dust: 1600, waystones: 80, abyssSeals: 25 },
  },
];

export const STASH_EXPANSIONS = [
  {
    level: 1,
    addSlots: 12,
    cost: { gold: 5000, dust: 100, waystones: 8, abyssSeals: 0 },
  },
  {
    level: 2,
    addSlots: 12,
    cost: { gold: 18000, dust: 280, waystones: 20, abyssSeals: 4 },
  },
  {
    level: 3,
    addSlots: 12,
    cost: { gold: 60000, dust: 750, waystones: 45, abyssSeals: 12 },
  },
  {
    level: 4,
    addSlots: 12,
    cost: { gold: 170000, dust: 1850, waystones: 95, abyssSeals: 30 },
  },
];

// Three Specialized Dungeon Categories (Corresponding to 3 Dedicated Town NPCs)
export const DUNGEON_CATEGORY = {
  MATERIAL: 'material',
  GEAR: 'gear',
  XP: 'xp',
};

export const DUNGEON_CATEGORY_INFO = {
  [DUNGEON_CATEGORY.MATERIAL]: {
    id: DUNGEON_CATEGORY.MATERIAL,
    name: '材料秘境',
    shortName: '材料副本',
    npcName: '熔炉执事·奥林',
    color: '#f59e0b',
    badge: '粉尘 / 金币 / 符石',
    summary: '矿脉丰饶、宝箱密集：金币 2.6×、怪物额外掉落秘境粉尘、暗影符石与深渊印记掉率 2.2×；装备掉率较低，专攻扩建与锻造材料。',
    bonuses: {
      goldMult: 2.6,
      dustDropBonus: true,
      waystoneMult: 2.2,
      sealMult: 2.0,
      xpMult: 0.85,
      itemDropMult: 0.45,
      mfBonus: 0,
      uniqueRateMult: 0.6,
      packDensityMult: 1.0,
      chestMult: 1.75,
    },
  },
  [DUNGEON_CATEGORY.GEAR]: {
    id: DUNGEON_CATEGORY.GEAR,
    name: '装备秘境',
    shortName: '装备副本',
    npcName: '暗影秘境官·维克',
    color: '#c084fc',
    badge: '稀有 / 套装 / 暗金',
    summary: '精英云集、宝藏暗藏：额外 +60% 寻宝率，稀有/套装/暗金掉率 1.8×，装备掉落数量更高，是构筑核心词条与传奇装的首选战场。',
    bonuses: {
      goldMult: 0.85,
      dustDropBonus: false,
      waystoneMult: 0.9,
      sealMult: 1.15,
      xpMult: 0.9,
      itemDropMult: 1.45,
      mfBonus: 60,
      uniqueRateMult: 1.8,
      packDensityMult: 1.1,
      chestMult: 1.25,
    },
  },
  [DUNGEON_CATEGORY.XP]: {
    id: DUNGEON_CATEGORY.XP,
    name: '经验秘境',
    shortName: '经验副本',
    npcName: '试炼导师·塞拉',
    color: '#38bdf8',
    badge: '2.4× 经验 / 密集魔群',
    summary: '魔潮涌动、试炼历练：怪物集群密度 1.55×，击杀经验 2.4×，且圣光回城祭坛额外赐予巨额经验圣卷，助你飞速升级与突破巅峰。',
    bonuses: {
      goldMult: 0.8,
      dustDropBonus: false,
      waystoneMult: 0.9,
      sealMult: 0.8,
      xpMult: 2.4,
      itemDropMult: 0.4,
      mfBonus: 0,
      uniqueRateMult: 0.55,
      packDensityMult: 1.55,
      chestMult: 0.8,
    },
  },
};

export function getBackpackCapacity(player) {
  const lv = Math.max(0, Math.min(BACKPACK_EXPANSIONS.length, player?.backpackLevel || 0));
  let cap = BASE_BACKPACK_SIZE;
  for (let i = 0; i < lv; i++) cap += BACKPACK_EXPANSIONS[i].addSlots;
  return cap;
}

export function getStashCapacity(player) {
  const lv = Math.max(0, Math.min(STASH_EXPANSIONS.length, player?.stashLevel || 0));
  let cap = BASE_STASH_SIZE;
  for (let i = 0; i < lv; i++) cap += STASH_EXPANSIONS[i].addSlots;
  return cap;
}

/**
 * Returns level progression tier & per-level gains.
 * Lv 1-30: Full growth (5 stat pts, 1 skill pt, 100% base vitals)
 * Lv 31-50: Diminishing Tier I (2 stat pts, 1 skill pt every 3 levels, 50% base vitals, +1.5% MF)
 * Lv 51+: Diminishing Tier II (1 stat pt, 0 skill pts, 25% base vitals, +1% MF)
 */
export function getLevelTierInfo(level) {
  if (level <= SOFT_CAP_LEVEL) {
    return {
      tier: 0,
      label: '成长期',
      color: '#facc15',
      statPointsPerLevel: 5,
      skillPointOnLevel: true,
      vitalGrowthMult: 1.0,
      mfBonusPerLevel: 0,
      summary: `Lv.1-${SOFT_CAP_LEVEL} 标准成长：每级 +5 属性点、+1 技能点、100% 基础生命/法力成长`,
    };
  }
  if (level <= PARAGON_TIER2_LEVEL) {
    return {
      tier: 1,
      label: '巅峰期 (递减I)',
      color: '#c084fc',
      statPointsPerLevel: 2,
      skillPointOnLevel: (level - SOFT_CAP_LEVEL) % 3 === 0,
      vitalGrowthMult: 0.5,
      mfBonusPerLevel: 1.5,
      summary: `Lv.${SOFT_CAP_LEVEL + 1}-${PARAGON_TIER2_LEVEL} 软上限后增益递减：每级 +2 属性点、每3级 +1 技能点、50% 生命/法力成长、+1.5% 掉宝率`,
    };
  }
  return {
    tier: 2,
    label: '余烬期 (递减II)',
    color: '#fb923c',
    statPointsPerLevel: 1,
    skillPointOnLevel: false,
    vitalGrowthMult: 0.25,
    mfBonusPerLevel: 1.0,
    summary: `Lv.${PARAGON_TIER2_LEVEL + 1}+ 深度递减期：每级 +1 属性点、25% 生命/法力成长、+1% 掉宝率`,
  };
}

/**
 * XP required to advance from `level` to `level + 1`.
 * Smooth Diablo-like curve up to Lv 30, then steeper post-cap curve.
 */
export function getXpToNextLevel(level) {
  if (level <= SOFT_CAP_LEVEL) {
    return Math.round(90 * Math.pow(level, 1.55) + 40 * level);
  }
  const over = level - SOFT_CAP_LEVEL;
  const capXp = Math.round(90 * Math.pow(SOFT_CAP_LEVEL, 1.55) + 40 * SOFT_CAP_LEVEL);
  return Math.round(capXp * Math.pow(1.13, over) + over * 2400);
}

export const TILE_TYPE = {
  VOID: 0,
  FLOOR: 1,
  FLOOR_ALT: 2,
  WALL: 3,
  WALL_TOP: 4,
  WATER_OR_LAVA: 5,
  DOOR: 6,
  CARPET: 7,
  PILLAR: 8,
};

export const DAMAGE_TYPE = {
  PHYSICAL: 'physical',
  FIRE: 'fire',
  COLD: 'cold',
  LIGHTNING: 'lightning',
  POISON: 'poison',
  ARCANE: 'arcane',
};

export const DAMAGE_COLORS = {
  [DAMAGE_TYPE.PHYSICAL]: '#f8fafc',
  [DAMAGE_TYPE.FIRE]: '#ff7838',
  [DAMAGE_TYPE.COLD]: '#67e8f9',
  [DAMAGE_TYPE.LIGHTNING]: '#fde047',
  [DAMAGE_TYPE.POISON]: '#86efac',
  [DAMAGE_TYPE.ARCANE]: '#d8b4fe',
  crit: '#ffd43b',
  heal: '#4ade80',
  mana: '#60a5fa',
  enemyHit: '#ff4d4f',
  dodge: '#94a3b8',
};

export const CURRENCY_NAMES = {
  gold: '金币',
  dust: '秘境粉尘',
  waystones: '暗影符石',
  abyssSeals: '深渊印记',
};

export const ELITE_TIER = {
  NORMAL: 'normal',
  CHAMPION: 'champion',
  RARE: 'rare',
  BOSS: 'boss',
};
