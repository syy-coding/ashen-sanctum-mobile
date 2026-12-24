// Diablo-inspired procedural item generation, drop rolling, set evaluation, and item modification

import {
  RARITY,
  RARITY_INFO,
  EQUIP_SLOTS,
  ELITE_TIER,
} from '../core/constants.js';
import {
  nextId,
  clamp,
  randInt,
  randFloat,
  chance,
  pickRandom,
  pickWeighted,
} from '../core/utils.js';
import {
  BASE_ITEMS,
  BASE_ITEMS_BY_ID,
  AFFIX_POOL,
  RARE_NAME_PREFIXES,
  RARE_NAME_SUFFIXES,
  UNIQUE_ITEMS,
  ITEM_SETS,
  SET_ITEMS,
} from '../data/items.js';
import { CLASSES } from '../data/classes.js';

export const MAX_UPGRADE_LEVEL = 5;
export const UPGRADE_BONUS_PER_LEVEL = 0.08;

// Global 1/10 Rarity Weights for Rare / Set / Unique so high-tier drops feel truly thrilling!
const RARITY_BASE_WEIGHTS = {
  normal: {
    [RARITY.COMMON]: 74,
    [RARITY.MAGIC]: 24.7,
    [RARITY.RARE]: 1.1,
    [RARITY.SET]: 0.11,
    [RARITY.UNIQUE]: 0.09,
  },
  elite: {
    [RARITY.COMMON]: 32,
    [RARITY.MAGIC]: 62.3,
    [RARITY.RARE]: 4.4,
    [RARITY.SET]: 0.65,
    [RARITY.UNIQUE]: 0.65,
  },
  boss: {
    [RARITY.COMMON]: 10,
    [RARITY.MAGIC]: 81.2,
    [RARITY.RARE]: 5.4,
    [RARITY.SET]: 1.6,
    [RARITY.UNIQUE]: 1.8,
  },
  chest: {
    [RARITY.COMMON]: 48,
    [RARITY.MAGIC]: 48.6,
    [RARITY.RARE]: 2.8,
    [RARITY.SET]: 0.32,
    [RARITY.UNIQUE]: 0.28,
  },
  chest_gold: {
    [RARITY.COMMON]: 12,
    [RARITY.MAGIC]: 80.0,
    [RARITY.RARE]: 5.6,
    [RARITY.SET]: 1.2,
    [RARITY.UNIQUE]: 1.2,
  },
  gamble: {
    [RARITY.COMMON]: 25,
    [RARITY.MAGIC]: 70.2,
    [RARITY.RARE]: 3.5,
    [RARITY.SET]: 0.6,
    [RARITY.UNIQUE]: 0.7,
  },
  bounty: {
    [RARITY.COMMON]: 12,
    [RARITY.MAGIC]: 80.2,
    [RARITY.RARE]: 5.8,
    [RARITY.SET]: 1.0,
    [RARITY.UNIQUE]: 1.0,
  },
};

/**
 * Computes required character level to equip an item (Diablo II style level gate).
 */
export function computeItemReqLevel(ilvl, rarity = RARITY.COMMON, baseMinLevel = 1) {
  const safeIlvl = Math.max(1, Math.round(ilvl || 1));
  if (safeIlvl <= 2) return 1;
  const minFromIlvl =
    rarity === RARITY.COMMON
      ? Math.max(1, safeIlvl - 2)
      : rarity === RARITY.MAGIC
        ? Math.max(1, safeIlvl - 1)
        : safeIlvl;
  return Math.max(1, baseMinLevel || 1, minFromIlvl);
}

/**
 * Resolves required level for both newly generated and legacy saved items.
 */
export function getItemReqLevel(item) {
  if (!item) return 1;
  if (typeof item.reqLevel === 'number' && item.reqLevel >= 1) return Math.round(item.reqLevel);
  const baseDef = item.baseId ? BASE_ITEMS_BY_ID[item.baseId] : null;
  return computeItemReqLevel(item.ilvl || 1, item.rarity || RARITY.COMMON, baseDef?.minLevel || 1);
}

const COMPARE_STAT_DEFS = [
  { stat: 'avgDmg', label: '武器均伤', isPercent: false },
  { stat: 'weaponSpeed', label: '武器攻速', isPercent: false, decimals: 2 },
  { stat: 'armor', label: '护甲值', isPercent: false },
  { stat: 'blockChance', label: '格挡率', isPercent: true },
  { stat: 'maxHp', label: '最大生命', isPercent: false },
  { stat: 'maxMp', label: '最大法力', isPercent: false },
  { stat: 'pctPhysDmg', label: '物理伤害', isPercent: true },
  { stat: 'pctSpellDmg', label: '法术伤害', isPercent: true },
  { stat: 'attackSpeedPct', label: '攻击速度', isPercent: true },
  { stat: 'critChance', label: '暴击率', isPercent: true },
  { stat: 'critDmg', label: '暴击伤害', isPercent: true },
  { stat: 'allRes', label: '全元素抗性', isPercent: true },
  { stat: 'dmgReduction', label: '伤害减免', isPercent: true },
  { stat: 'dodge', label: '闪避率', isPercent: true },
  { stat: 'moveSpeed', label: '移动速度', isPercent: true },
  { stat: 'cdr', label: '冷却缩减', isPercent: true },
  { stat: 'lifeSteal', label: '生命偷取', isPercent: true },
  { stat: 'manaSteal', label: '法力偷取', isPercent: true },
  { stat: 'magicFind', label: '掉宝率', isPercent: true },
  { stat: 'str', label: '力量', isPercent: false },
  { stat: 'dex', label: '敏捷', isPercent: false },
  { stat: 'vit', label: '体力', isPercent: false },
  { stat: 'eng', label: '精力', isPercent: false },
  { stat: 'allStats', label: '全属性', isPercent: false },
];

/**
 * Roll item rarity with Diablo II-style diminishing Magic Find scaling.
 */
function rollRarity(source = 'normal', magicFind = 0, uniqueRateMult = 1) {
  const base = RARITY_BASE_WEIGHTS[source] || RARITY_BASE_WEIGHTS.normal;
  const mf = Math.max(0, magicFind);

  // Diablo II diminishing MF curve so MF helps without flooding Rare/Set/Unique
  const mfMagic = 1 + (mf * 0.55) / (1 + mf / 400) / 100;
  const mfRare = 1 + (mf * 0.45) / (1 + mf / 300) / 100;
  const mfSet = (1 + (mf * 0.35) / (1 + mf / 250) / 100) * uniqueRateMult;
  const mfUnique = (1 + (mf * 0.32) / (1 + mf / 240) / 100) * uniqueRateMult;

  const entries = [
    { rarity: RARITY.COMMON, weight: base[RARITY.COMMON] },
    { rarity: RARITY.MAGIC, weight: base[RARITY.MAGIC] * mfMagic },
    { rarity: RARITY.RARE, weight: base[RARITY.RARE] * mfRare },
    { rarity: RARITY.SET, weight: base[RARITY.SET] * mfSet },
    { rarity: RARITY.UNIQUE, weight: base[RARITY.UNIQUE] * mfUnique },
  ].filter((e) => e.weight > 0);

  return pickWeighted(entries, (e) => e.weight)?.rarity || RARITY.COMMON;
}

/**
 * Pick an appropriate base item matching optional slot, ilvl, and classHint.
 */
function pickBaseItem(ilvl, slot = null, classHint = null) {
  let pool = slot ? BASE_ITEMS.filter((b) => b.slot === slot) : BASE_ITEMS.slice();
  if (pool.length === 0) pool = BASE_ITEMS.slice();

  let eligible = pool.filter((b) => b.minLevel <= ilvl + 2);
  if (eligible.length === 0) {
    // Fallback to lowest level base items in this slot
    const minLv = Math.min(...pool.map((b) => b.minLevel));
    eligible = pool.filter((b) => b.minLevel === minLv);
  }

  return pickWeighted(eligible, (item) => {
    const gap = Math.abs(ilvl - item.minLevel);
    // Prefer bases closer to the current ilvl so players see tier progression
    const proximityWeight = Math.max(0.18, 1.8 - gap * 0.075);
    const classBonus = classHint && item.preferredClass === classHint ? 1.55 : 1.0;
    return (item.weight || 8) * proximityWeight * classBonus;
  });
}

/**
 * Roll variance and ilvl scaling on a base item's inherent stats.
 */
function rollBaseStats(baseDef, ilvl, bonusMult = 1.0) {
  const result = {};
  const levelDiff = Math.max(0, ilvl - (baseDef.minLevel || 1));
  const ilvlScale = 1 + levelDiff * 0.042;
  const variance = randFloat(0.88, 1.12);

  for (const [key, rawVal] of Object.entries(baseDef.baseStats || {})) {
    if (key === 'attackSpeed' && baseDef.slot === 'weapon') {
      // Weapon base attackSpeed is attacks-per-second (e.g. 1.15)
      result[key] = +clamp(rawVal * randFloat(0.96, 1.04), 0.75, 2.1).toFixed(2);
    } else if (
      key === 'minDmg' ||
      key === 'maxDmg' ||
      key === 'armor' ||
      key === 'maxHp' ||
      key === 'maxMp' ||
      key === 'flatMinDmg' ||
      key === 'flatMaxDmg'
    ) {
      result[key] = Math.max(1, Math.round(rawVal * ilvlScale * bonusMult * variance));
    } else if (key === 'mpRegen' || key === 'lifeSteal') {
      result[key] = +(rawVal * (1 + levelDiff * 0.02) * bonusMult * randFloat(0.92, 1.08)).toFixed(1);
    } else {
      // Percentage or flat secondary base stats (critChance, allRes, moveSpeed, blockChance, etc.)
      result[key] = Math.max(1, Math.round(rawVal * (1 + levelDiff * 0.015) * bonusMult * randFloat(0.92, 1.08)));
    }
  }

  if (result.minDmg !== undefined && result.maxDmg !== undefined) {
    if (result.maxDmg <= result.minDmg) {
      result.maxDmg = result.minDmg + Math.max(2, Math.round(result.minDmg * 0.25));
    }
  }

  return result;
}

/**
 * Roll a single value from an affix definition's eligible tier brackets for `ilvl`.
 */
function rollSingleAffix(affixDef, ilvl) {
  let eligibleTiers = affixDef.tiers.filter((t) => t.minIlvl <= ilvl);
  if (eligibleTiers.length === 0) eligibleTiers = [affixDef.tiers[0]];

  // Favor higher unlocked tiers while still allowing some roll variance
  const chosenTier = pickWeighted(eligibleTiers, (t, idx) => {
    const rank = eligibleTiers.indexOf(t);
    return Math.pow(1.65, rank);
  });

  // Gentle post-cap scaling when ilvl exceeds tier 5 threshold (ilvl 35+)
  const overCapMult = ilvl > 36 ? Math.min(1.55, 1 + (ilvl - 36) * 0.014) : 1.0;
  const rawVal = randInt(chosenTier.min, chosenTier.max);
  const value = Math.max(1, Math.round(rawVal * overCapMult));

  return {
    id: affixDef.id,
    kind: affixDef.kind,
    name: affixDef.name,
    stat: affixDef.stat,
    value,
    tier: chosenTier.tier,
    isPercent: !!affixDef.isPercent,
    label: affixDef.label(value),
  };
}

/**
 * Roll `count` non-duplicate affixes valid for `slot` at `ilvl`.
 */
function rollAffixesForSlot(slot, ilvl, count, excludedStats = []) {
  if (count <= 0) return [];
  const usedIds = new Set();
  const usedStats = new Set(excludedStats);
  const rolled = [];

  const slotPool = AFFIX_POOL.filter((a) => a.slots.includes(slot));
  if (slotPool.length === 0) return [];

  for (let i = 0; i < count; i++) {
    const candidates = slotPool.filter((a) => !usedIds.has(a.id) && !usedStats.has(a.stat));
    if (candidates.length === 0) break;

    const chosen = pickRandom(candidates);
    usedIds.add(chosen.id);
    usedStats.add(chosen.stat);
    rolled.push(rollSingleAffix(chosen, ilvl));
  }

  return rolled;
}

/**
 * Roll fixed affixes defined on Unique or Set templates, with gentle scaling if ilvl exceeds minLevel.
 */
function rollFixedAffixes(templateId, fixedAffixes, ilvl, minLevel) {
  const overLevel = Math.max(0, ilvl - (minLevel || 1) - 4);
  const scale = overLevel > 0 ? Math.min(1.45, 1 + overLevel * 0.015) : 1.0;

  return (fixedAffixes || []).map((fa, idx) => {
    const baseVal = randInt(fa.min, fa.max);
    const value = Math.max(1, Math.round(baseVal * scale));
    return {
      id: `${templateId}_aff_${idx}`,
      kind: 'fixed',
      name: '',
      stat: fa.stat,
      value,
      tier: 5,
      isPercent: !!fa.isPercent,
      label: typeof fa.label === 'function' ? fa.label(value) : `+${value} ${fa.stat}`,
    };
  });
}

/**
 * Generate Diablo-style Chinese name for Common/Magic/Rare items.
 */
function buildItemName(baseName, rarity, affixes) {
  if (rarity === RARITY.COMMON) return baseName;

  if (rarity === RARITY.MAGIC) {
    const prefix = affixes.find((a) => a.kind === 'prefix');
    const suffix = affixes.find((a) => a.kind === 'suffix');
    if (prefix && suffix) {
      const cleanPrefix = prefix.name.replace(/的$/, '');
      return `${cleanPrefix}·${suffix.name}${baseName}`;
    }
    if (prefix) return `${prefix.name}${baseName}`;
    if (suffix) return `${suffix.name}${baseName}`;
    return `附魔${baseName}`;
  }

  if (rarity === RARITY.RARE) {
    return `${pickRandom(RARE_NAME_PREFIXES)}${pickRandom(RARE_NAME_SUFFIXES)}`;
  }

  return baseName;
}

/**
 * Combine base stats (including upgradeLevel +8%/level) and affix stats into a flat map.
 * Used by both characterSystem and tooltip comparison.
 */
export function getEffectiveItemStats(item) {
  if (!item) return {};
  const stats = {};
  const upgLevel = clamp(item.upgradeLevel || 0, 0, MAX_UPGRADE_LEVEL);
  const upgMult = 1 + upgLevel * UPGRADE_BONUS_PER_LEVEL;

  const add = (key, val) => {
    if (val === undefined || val === null || Number.isNaN(val)) return;
    stats[key] = (stats[key] || 0) + val;
  };

  // 1. Base stats (with upgrade scaling)
  for (const [key, val] of Object.entries(item.baseStats || {})) {
    if (key === 'attackSpeed' && item.slot === 'weapon') {
      stats.weaponSpeed = +val.toFixed(2);
    } else if (key === 'attackSpeed') {
      add('attackSpeedPct', val);
    } else if (
      key === 'minDmg' ||
      key === 'maxDmg' ||
      key === 'armor' ||
      key === 'maxHp' ||
      key === 'maxMp' ||
      key === 'flatMinDmg' ||
      key === 'flatMaxDmg'
    ) {
      add(key, Math.round(val * upgMult));
    } else if (key === 'pctSpellDmg' || key === 'pctPhysDmg') {
      add(key, Math.round(val * upgMult));
    } else {
      add(key, val);
    }
  }

  // 2. Affix stats
  for (const aff of item.affixes || []) {
    if (!aff || !aff.stat) continue;
    if (aff.stat === 'attackSpeed') {
      add('attackSpeedPct', aff.value);
    } else {
      add(aff.stat, aff.value);
    }
  }

  // Fold flatMinDmg/flatMaxDmg into weapon minDmg/maxDmg for direct weapon display & calculation
  if (item.slot === 'weapon') {
    const minD = (stats.minDmg || 0) + (stats.flatMinDmg || 0);
    const maxD = Math.max(minD + 1, (stats.maxDmg || 0) + (stats.flatMaxDmg || 0));
    stats.minDmg = Math.round(minD);
    stats.maxDmg = Math.round(maxD);
    stats.flatMinDmg = 0;
    stats.flatMaxDmg = 0;
    stats.avgDmg = +((stats.minDmg + stats.maxDmg) / 2).toFixed(1);
    stats.weaponSpeed = stats.weaponSpeed || 1.1;
    stats.attackSpeed = +(stats.weaponSpeed * (1 + (stats.attackSpeedPct || 0) / 100)).toFixed(2);
  } else {
    stats.attackSpeed = stats.attackSpeedPct || 0;
  }

  return stats;
}

/**
 * Heuristic item power score for sorting, quick comparison, and pricing.
 */
export function computeItemPowerScore(item) {
  if (!item) return 0;
  const s = getEffectiveItemStats(item);
  let score = 0;

  if (item.slot === 'weapon') {
    const avg = ((s.minDmg || 0) + (s.maxDmg || 0)) / 2;
    score += avg * (s.weaponSpeed || 1.1) * 3.8;
  } else {
    score += ((s.flatMinDmg || 0) + (s.flatMaxDmg || 0)) * 2.2;
  }

  score += (s.flatFireDmg || 0) * 1.9;
  score += (s.flatColdDmg || 0) * 1.9;
  score += (s.flatLightningDmg || 0) * 1.9;
  score += (s.pctPhysDmg || 0) * 2.4;
  score += (s.pctSpellDmg || 0) * 2.4;
  score += (s.attackSpeedPct || 0) * 3.6;
  score += (s.critChance || 0) * 7.5;
  score += (s.critDmg || 0) * 1.6;
  score += (s.armor || 0) * 0.72;
  score += (s.blockChance || 0) * 4.0;
  score += (s.maxHp || 0) * 0.68;
  score += (s.maxMp || 0) * 0.52;
  score += (s.allRes || 0) * 4.5;
  score += (s.dmgReduction || 0) * 7.0;
  score += (s.dodge || 0) * 4.2;
  score += (s.lifeSteal || 0) * 8.0;
  score += (s.manaSteal || 0) * 5.0;
  score += (s.lifeOnKill || 0) * 1.5;
  score += (s.hpRegen || 0) * 2.6;
  score += (s.mpRegen || 0) * 3.0;
  score += (s.moveSpeed || 0) * 3.5;
  score += (s.cdr || 0) * 6.0;
  score += (s.magicFind || 0) * 1.3;
  score += (s.goldFind || 0) * 0.45;
  score += (s.xpBonus || 0) * 2.0;
  score += ((s.str || 0) + (s.dex || 0) + (s.vit || 0) + (s.eng || 0)) * 3.2;
  score += (s.allStats || 0) * 11.5;

  if (item.uniqueEffect) score += 65 + (item.ilvl || 1) * 2.5;
  if (item.setId) score += 45 + (item.ilvl || 1) * 1.8;

  return Math.max(1, Math.round(score));
}

function computeSellPrice(ilvl, rarity, upgradeLevel = 0, powerScore = 10) {
  const mult = RARITY_INFO[rarity]?.sellMult || 1;
  const base = (12 + ilvl * 5.5 + powerScore * 0.16) * mult;
  const upgMult = 1 + upgradeLevel * 0.25;
  return Math.max(5, Math.round(base * upgMult));
}

function pickUniqueTemplate(ilvl, slot = null, classHint = null) {
  let pool = slot ? UNIQUE_ITEMS.filter((u) => u.slot === slot) : UNIQUE_ITEMS.slice();
  if (pool.length === 0) pool = UNIQUE_ITEMS.slice();

  let eligible = pool.filter((u) => u.minLevel <= ilvl + 4);
  if (eligible.length === 0) {
    // Graceful fallback: pick closest minLevel unique(s)
    const sorted = pool.slice().sort((a, b) => Math.abs(a.minLevel - ilvl) - Math.abs(b.minLevel - ilvl));
    const bestGap = Math.abs(sorted[0].minLevel - ilvl);
    eligible = sorted.filter((u) => Math.abs(u.minLevel - ilvl) <= bestGap + 3);
  }

  return pickWeighted(eligible, (u) => {
    const gap = Math.abs(ilvl - u.minLevel);
    const proximity = Math.max(0.25, 2.0 - gap * 0.06);
    const base = BASE_ITEMS_BY_ID[u.baseId];
    const classBonus = classHint && base?.preferredClass === classHint ? 1.45 : 1.0;
    return proximity * classBonus;
  });
}

function pickSetTemplate(ilvl, slot = null, classHint = null) {
  let pool = slot ? SET_ITEMS.filter((s) => s.slot === slot) : SET_ITEMS.slice();
  if (pool.length === 0) return null;

  let eligible = pool.filter((s) => s.minLevel <= ilvl + 5);
  if (eligible.length === 0) {
    const sorted = pool.slice().sort((a, b) => Math.abs(a.minLevel - ilvl) - Math.abs(b.minLevel - ilvl));
    eligible = sorted.slice(0, Math.min(3, sorted.length));
  }

  return pickWeighted(eligible, (s) => {
    const setDef = ITEM_SETS[s.setId];
    const classBonus = classHint && setDef?.classHint === classHint ? 1.75 : 1.0;
    const gap = Math.abs(ilvl - s.minLevel);
    return Math.max(0.3, 1.8 - gap * 0.05) * classBonus;
  });
}

/**
 * Procedural Diablo-style item generator.
 */
export function generateItem({
  ilvl = 1,
  slot = null,
  forcedRarity = null,
  forcedBaseId = null,
  magicFind = 0,
  source = 'normal',
  classHint = null,
  uniqueRateMult = 1.0,
} = {}) {
  const safeIlvl = Math.max(1, Math.round(ilvl));
  let rarity = forcedRarity || rollRarity(source, magicFind, uniqueRateMult);

  // If forcedBaseId is provided, build directly from that base item (e.g., starting gear)
  if (forcedBaseId && BASE_ITEMS_BY_ID[forcedBaseId]) {
    const baseDef = BASE_ITEMS_BY_ID[forcedBaseId];
    const r = forcedRarity || RARITY.COMMON;
    const [minAff, maxAff] = RARITY_INFO[r].affixRange;
    const affCount = maxAff > 0 ? randInt(minAff, maxAff) : 0;
    const baseStats = rollBaseStats(baseDef, safeIlvl, 1.0);
    const affixes = rollAffixesForSlot(baseDef.slot, safeIlvl, affCount);
    const item = {
      id: nextId('item'),
      baseId: baseDef.id,
      name: buildItemName(baseDef.name, r, affixes),
      baseName: baseDef.name,
      slot: baseDef.slot,
      subType: baseDef.subType,
      icon: baseDef.icon,
      rarity: r,
      ilvl: safeIlvl,
      reqLevel: computeItemReqLevel(safeIlvl, r, baseDef.minLevel),
      upgradeLevel: 0,
      baseStats,
      affixes,
      sellPrice: 0,
      powerScore: 0,
    };
    item.powerScore = computeItemPowerScore(item);
    item.sellPrice = computeSellPrice(safeIlvl, r, 0, item.powerScore);
    return item;
  }

  // UNIQUE item generation
  if (rarity === RARITY.UNIQUE) {
    const uniqDef = pickUniqueTemplate(safeIlvl, slot, classHint);
    if (uniqDef) {
      const baseDef = BASE_ITEMS_BY_ID[uniqDef.baseId] || pickBaseItem(safeIlvl, uniqDef.slot, classHint);
      const effectiveIlvl = Math.max(safeIlvl, uniqDef.minLevel);
      const bonusMult = randFloat(1.15, 1.25);
      const baseStats = rollBaseStats(baseDef, effectiveIlvl, bonusMult);
      const affixes = rollFixedAffixes(uniqDef.id, uniqDef.fixedAffixes, effectiveIlvl, uniqDef.minLevel);

      const item = {
        id: nextId('item'),
        baseId: baseDef.id,
        uniqueId: uniqDef.id,
        name: uniqDef.name,
        baseName: baseDef.name,
        slot: uniqDef.slot,
        subType: baseDef.subType,
        icon: uniqDef.icon || baseDef.icon,
        rarity: RARITY.UNIQUE,
        ilvl: effectiveIlvl,
        reqLevel: computeItemReqLevel(effectiveIlvl, RARITY.UNIQUE, Math.max(baseDef.minLevel || 1, uniqDef.minLevel || 1)),
        upgradeLevel: 0,
        baseStats,
        affixes,
        uniqueEffect: uniqDef.uniqueEffect
          ? {
              id: uniqDef.uniqueEffect.id,
              name: uniqDef.uniqueEffect.name,
              description: uniqDef.uniqueEffect.description,
              params: { ...(uniqDef.uniqueEffect.params || {}) },
            }
          : null,
        lore: uniqDef.lore || '',
        sellPrice: 0,
        powerScore: 0,
      };
      item.powerScore = computeItemPowerScore(item);
      item.sellPrice = computeSellPrice(effectiveIlvl, RARITY.UNIQUE, 0, item.powerScore);
      return item;
    }
    rarity = RARITY.RARE;
  }

  // SET item generation
  if (rarity === RARITY.SET) {
    let setDef = pickSetTemplate(safeIlvl, slot, classHint);
    // If forced SET on a slot with no set pieces (e.g. ring), fall back to any set piece; otherwise downgrade to RARE
    if (!setDef && forcedRarity === RARITY.SET) {
      setDef = pickSetTemplate(safeIlvl, null, classHint);
    }
    if (setDef) {
      const baseDef = BASE_ITEMS_BY_ID[setDef.baseId] || pickBaseItem(safeIlvl, setDef.slot, classHint);
      const effectiveIlvl = Math.max(safeIlvl, setDef.minLevel);
      const bonusMult = randFloat(1.10, 1.18);
      const baseStats = rollBaseStats(baseDef, effectiveIlvl, bonusMult);
      const affixes = rollFixedAffixes(setDef.id, setDef.fixedAffixes, effectiveIlvl, setDef.minLevel);

      // High-level set pieces can roll 1 extra random affix
      if (effectiveIlvl >= 22 && chance(0.45)) {
        const extra = rollAffixesForSlot(
          setDef.slot,
          effectiveIlvl,
          1,
          affixes.map((a) => a.stat)
        );
        affixes.push(...extra);
      }

      const setGroup = ITEM_SETS[setDef.setId];
      const item = {
        id: nextId('item'),
        baseId: baseDef.id,
        setItemId: setDef.id,
        setId: setDef.setId,
        setName: setGroup ? setGroup.name : setDef.setId,
        name: setDef.name,
        baseName: baseDef.name,
        slot: setDef.slot,
        subType: baseDef.subType,
        icon: setDef.icon || baseDef.icon,
        rarity: RARITY.SET,
        ilvl: effectiveIlvl,
        reqLevel: computeItemReqLevel(effectiveIlvl, RARITY.SET, Math.max(baseDef.minLevel || 1, setDef.minLevel || 1)),
        upgradeLevel: 0,
        baseStats,
        affixes,
        lore: setDef.lore || '',
        sellPrice: 0,
        powerScore: 0,
      };
      item.powerScore = computeItemPowerScore(item);
      item.sellPrice = computeSellPrice(effectiveIlvl, RARITY.SET, 0, item.powerScore);
      return item;
    }
    rarity = RARITY.RARE;
  }

  // COMMON / MAGIC / RARE generation
  const chosenSlot = slot || pickRandom(EQUIP_SLOTS);
  const baseDef = pickBaseItem(safeIlvl, chosenSlot, classHint);
  const [minAff, maxAff] = RARITY_INFO[rarity]?.affixRange || [0, 0];
  const affCount = maxAff > 0 ? randInt(minAff, maxAff) : 0;

  const rarityBaseBonus = rarity === RARITY.RARE ? 1.06 : rarity === RARITY.MAGIC ? 1.02 : 1.0;
  const baseStats = rollBaseStats(baseDef, safeIlvl, rarityBaseBonus);
  const affixes = rollAffixesForSlot(baseDef.slot, safeIlvl, affCount);

  const item = {
    id: nextId('item'),
    baseId: baseDef.id,
    name: buildItemName(baseDef.name, rarity, affixes),
    baseName: baseDef.name,
    slot: baseDef.slot,
    subType: baseDef.subType,
    icon: baseDef.icon,
    rarity,
    ilvl: safeIlvl,
    reqLevel: computeItemReqLevel(safeIlvl, rarity, baseDef.minLevel),
    upgradeLevel: 0,
    baseStats,
    affixes,
    sellPrice: 0,
    powerScore: 0,
  };
  item.powerScore = computeItemPowerScore(item);
  item.sellPrice = computeSellPrice(safeIlvl, rarity, 0, item.powerScore);
  return item;
}

/**
 * Generates starter weapon and chest armor matching the chosen class.
 */
export function generateStartingGear(classId) {
  const cls = CLASSES[classId] || CLASSES.berserker;

  const weapon = generateItem({
    ilvl: 1,
    forcedBaseId: cls.startingWeaponBaseId,
    forcedRarity: RARITY.MAGIC,
    classHint: classId,
  });

  const chest = generateItem({
    ilvl: 1,
    forcedBaseId: cls.startingArmorBaseId,
    forcedRarity: RARITY.COMMON,
    classHint: classId,
  });

  return { weapon, chest };
}

/**
 * Rolls full monster drop bundle: gold, items, potions, waystones, and abyssSeals.
 */
export function rollMonsterDrops(monster, dungeonCtx = {}, playerDerivedStats = {}) {
  const eliteTier = monster.eliteTier || (monster.isBoss ? ELITE_TIER.BOSS : ELITE_TIER.NORMAL);
  const tierInfo = dungeonCtx.tierInfo || { tier: 1, mfBonus: 0, abyssSealDropBonus: 0 };
  const dungeonDef = dungeonCtx.dungeonDef || null;
  const categoryInfo = dungeonCtx.categoryInfo || null;
  const catB = categoryInfo?.bonuses || {};
  const modifiers = dungeonCtx.modifiers || [];
  const classHint = dungeonCtx.classHint || null;

  let modMf = 0;
  let modGoldMult = 1;
  let modWaystoneMult = 1;
  let modUniqueRateMult = 1;
  for (const mod of modifiers) {
    modMf += mod.mfBonus || 0;
    if (mod.effects?.goldMult) modGoldMult *= mod.effects.goldMult;
    if (mod.effects?.waystoneDropMult) modWaystoneMult *= mod.effects.waystoneDropMult;
    if (mod.effects?.uniqueRateMult) modUniqueRateMult *= mod.effects.uniqueRateMult;
  }

  const totalMf =
    (playerDerivedStats.magicFind || 0) +
    (dungeonDef?.mfBonus || 0) +
    (tierInfo.mfBonus || 0) +
    (catB.mfBonus || 0) +
    modMf;

  const goldFind = playerDerivedStats.goldFind || 0;
  const greedUnique = playerDerivedStats.uniqueEffects?.greed_fortune;
  const greedGoldMult = greedUnique?.params?.goldMult || 1;
  const catGoldMult = catB.goldMult || 1;
  const catWaystoneMult = catB.waystoneMult || 1;
  const catSealMult = catB.sealMult || 1;
  const catItemDropMult = catB.itemDropMult || 1;
  const catUniqueRateMult = catB.uniqueRateMult || 1;

  // --- Gold ---
  const baseGold = monster.gold || 10;
  const tierGoldMult = 1 + ((tierInfo.tier || 1) - 1) * 0.25;
  const gold = Math.max(
    1,
    Math.round(baseGold * randFloat(0.8, 1.25) * tierGoldMult * modGoldMult * catGoldMult * greedGoldMult * (1 + goldFind / 100))
  );

  // --- Direct Arcane Dust Drops (Signature Reward of Material Dungeons!) ---
  let dust = 0;
  const lvDustScale = 1 + Math.max(0, (monster.level || 1) - 1) * 0.09 + ((tierInfo.tier || 1) - 1) * 0.35;
  if (catB.dustDropBonus) {
    if (eliteTier === ELITE_TIER.BOSS) {
      dust = Math.round(randInt(28, 46) * lvDustScale);
    } else if (eliteTier === ELITE_TIER.RARE) {
      dust = Math.round(randInt(10, 18) * lvDustScale);
    } else if (eliteTier === ELITE_TIER.CHAMPION) {
      dust = Math.round(randInt(6, 11) * lvDustScale);
    } else if (chance(0.45)) {
      dust = Math.max(2, Math.round(randInt(2, 5) * lvDustScale));
    }
  } else if (eliteTier === ELITE_TIER.BOSS) {
    dust = Math.round(randInt(6, 12) * lvDustScale);
  }

  // --- Item Level ---
  const eliteIlvlBonus =
    eliteTier === ELITE_TIER.BOSS
      ? 3
      : eliteTier === ELITE_TIER.RARE
        ? 2
        : eliteTier === ELITE_TIER.CHAMPION
          ? 1
          : 0;
  const ilvl = Math.max(1, (monster.level || 1) + eliteIlvlBonus);

  // --- Items (Tightened Diablo II drop cadence + 1/10 Rare/Set/Unique rates + Dungeon Category scaling) ---
  const effUniqueMult = modUniqueRateMult * catUniqueRateMult;
  const items = [];
  if (eliteTier === ELITE_TIER.BOSS) {
    const dropCount = Math.max(1, Math.round(randInt(2, 4) * catItemDropMult));
    for (let i = 0; i < dropCount; i++) {
      const forcedRarity = i === 0 && chance((0.028 + totalMf * 0.0001) * catUniqueRateMult) ? RARITY.UNIQUE : null;
      items.push(
        generateItem({
          ilvl,
          forcedRarity,
          magicFind: totalMf + 20,
          source: 'boss',
          classHint,
          uniqueRateMult: effUniqueMult * (1 + ((tierInfo.tier || 1) - 1) * 0.08),
        })
      );
    }
  } else if (eliteTier === ELITE_TIER.RARE) {
    const dropCount = chance(clamp(0.55 * catItemDropMult, 0.2, 0.95)) ? 2 : 1;
    for (let i = 0; i < dropCount; i++) {
      items.push(
        generateItem({
          ilvl,
          magicFind: totalMf + 12,
          source: 'elite',
          classHint,
          uniqueRateMult: effUniqueMult,
        })
      );
    }
  } else if (eliteTier === ELITE_TIER.CHAMPION) {
    if (chance(clamp(0.75 * catItemDropMult, 0.25, 0.98))) {
      items.push(
        generateItem({
          ilvl,
          magicFind: totalMf + 6,
          source: 'elite',
          classHint,
          uniqueRateMult: effUniqueMult,
        })
      );
    }
  } else {
    const normalDropChance = clamp((0.12 + totalMf * 0.0003) * catItemDropMult, 0.04, 0.28);
    if (chance(normalDropChance)) {
      items.push(
        generateItem({
          ilvl,
          magicFind: totalMf,
          source: 'normal',
          classHint,
          uniqueRateMult: effUniqueMult,
        })
      );
    }
  }

  // Harlequin Crest unique bonus on elites/bosses
  if (greedUnique && eliteTier !== ELITE_TIER.NORMAL && chance((greedUnique.params?.extraLootChance || 0.35) * 0.45 * catItemDropMult)) {
    items.push(
      generateItem({
        ilvl,
        magicFind: totalMf,
        source: 'elite',
        classHint,
        uniqueRateMult: effUniqueMult,
      })
    );
  }

  // --- Potions ---
  const potions = { hp: 0, mp: 0 };
  if (eliteTier === ELITE_TIER.BOSS) {
    potions.hp = randInt(1, 2);
    potions.mp = randInt(1, 2);
  } else if (eliteTier === ELITE_TIER.RARE || eliteTier === ELITE_TIER.CHAMPION) {
    if (chance(0.55)) potions.hp += 1;
    if (chance(0.45)) potions.mp += 1;
  } else {
    if (chance(0.11)) potions.hp += 1;
    else if (chance(0.08)) potions.mp += 1;
  }

  // --- Waystones (暗影符石) ---
  let waystones = 0;
  const baseWsRate = (dungeonDef?.waystoneDropChance ?? 0.2) * modWaystoneMult * catWaystoneMult;
  const isOutskirts = dungeonDef?.isOpenField || dungeonDef?.id === 'outskirts';

  if (eliteTier === ELITE_TIER.BOSS) {
    waystones = randInt(1, 2) + (chance(clamp(0.35 * modWaystoneMult * catWaystoneMult, 0.2, 0.95)) ? 1 : 0) + (catWaystoneMult >= 1.8 ? 1 : 0);
  } else if (eliteTier === ELITE_TIER.RARE) {
    if (isOutskirts) {
      waystones = 1 + (chance(clamp(0.55 * catWaystoneMult, 0.4, 0.95)) ? 1 : 0);
    } else if (chance(clamp(baseWsRate * 2.6, 0.35, 0.95))) {
      waystones = 1 + (catWaystoneMult >= 1.8 && chance(0.45) ? 1 : 0);
    }
  } else if (eliteTier === ELITE_TIER.CHAMPION) {
    if (isOutskirts) {
      if (chance(clamp(0.75 * catWaystoneMult, 0.5, 0.98))) waystones = 1;
    } else if (chance(clamp(baseWsRate * 1.6, 0.22, 0.8))) {
      waystones = 1;
    }
  } else {
    const normalWsChance = isOutskirts ? baseWsRate * 0.38 : baseWsRate * 0.22;
    if (chance(clamp(normalWsChance, 0.02, 0.2))) waystones = 1;
  }

  // --- Abyss Seals (深渊印记) ---
  let abyssSeals = 0;
  const tierNum = tierInfo.tier || 1;
  const sealBonus = tierInfo.abyssSealDropBonus || 0;

  if (eliteTier === ELITE_TIER.BOSS) {
    const bossSealChance =
      tierNum >= 2
        ? clamp((0.60 + sealBonus) * catSealMult, 0.60, 1.0)
        : dungeonDef?.id === 'ember' || dungeonDef?.id === 'abyss'
          ? clamp(0.55 * catSealMult, 0.55, 1.0)
          : clamp(0.35 * catSealMult, 0.35, 0.95);
    if (chance(bossSealChance)) abyssSeals += 1;
    if ((tierNum >= 5 || catSealMult >= 1.8) && chance(clamp(sealBonus * 0.65 + (catSealMult >= 1.8 ? 0.28 : 0), 0.1, 0.8))) {
      abyssSeals += 1;
    }
  } else if ((eliteTier === ELITE_TIER.RARE || eliteTier === ELITE_TIER.CHAMPION) && (tierNum >= 2 || catSealMult >= 1.8)) {
    const eliteSealChance = clamp(((eliteTier === ELITE_TIER.RARE ? 0.14 : 0.08) + sealBonus * 0.4) * catSealMult, 0, 0.65);
    if (chance(eliteSealChance)) abyssSeals += 1;
  }

  return {
    gold,
    dust,
    items,
    potions,
    waystones,
    abyssSeals,
  };
}

/**
 * Counts equipped pieces per Set and returns active set bonus entries.
 */
export function computeSetCounts(equipment = {}) {
  const counts = {};
  const seenItemIds = new Set();

  for (const slot of EQUIP_SLOTS) {
    const item = equipment[slot];
    if (!item || !item.setId) continue;
    // Prevent duplicate counting if somehow same piece exists twice
    const uniqueKey = item.setItemId || `${item.setId}_${slot}`;
    if (seenItemIds.has(uniqueKey)) continue;
    seenItemIds.add(uniqueKey);
    counts[item.setId] = (counts[item.setId] || 0) + 1;
  }

  const activeBonuses = [];
  for (const [setId, pieceCount] of Object.entries(counts)) {
    const setDef = ITEM_SETS[setId];
    if (!setDef || !setDef.bonuses) continue;
    for (const [reqStr, bonusDef] of Object.entries(setDef.bonuses)) {
      const requiredCount = Number(reqStr);
      if (pieceCount >= requiredCount) {
        activeBonuses.push({
          setId,
          setName: setDef.name,
          pieceCount,
          requiredCount,
          description: bonusDef.description,
          stats: { ...(bonusDef.stats || {}) },
          effectId: bonusDef.effectId || null,
        });
      }
    }
  }

  return { counts, activeBonuses };
}

/**
 * Compares candidateItem vs currently equippedItem for hover tooltips.
 * Returns { powerDelta, diffs: [{ stat, label, delta, isPercent, positive }] }.
 */
export function compareItems(candidateItem, equippedItem) {
  if (!candidateItem) return { powerDelta: 0, diffs: [] };

  const candStats = getEffectiveItemStats(candidateItem);
  const eqStats = equippedItem ? getEffectiveItemStats(equippedItem) : {};

  const diffs = [];
  for (const def of COMPARE_STAT_DEFS) {
    const cVal = candStats[def.stat] || 0;
    const eVal = eqStats[def.stat] || 0;
    const rawDelta = cVal - eVal;
    if (Math.abs(rawDelta) < 0.01) continue;

    const delta = def.decimals ? +rawDelta.toFixed(def.decimals) : Math.round(rawDelta * 10) / 10;
    diffs.push({
      stat: def.stat,
      label: def.label,
      candidateVal: cVal,
      equippedVal: eVal,
      delta,
      isPercent: !!def.isPercent,
      positive: delta > 0,
    });
  }

  const candScore = candidateItem.powerScore || computeItemPowerScore(candidateItem);
  const eqScore = equippedItem ? equippedItem.powerScore || computeItemPowerScore(equippedItem) : 0;

  return {
    powerDelta: Math.round(candScore - eqScore),
    diffs,
  };
}

/**
 * Rerolls all affixes on a Magic or Rare item while preserving baseId, ilvl, rarity, upgradeLevel.
 */
export function reforgeItemAffixes(item) {
  if (!item) return { ok: false, reason: '无效装备' };
  if (item.rarity !== RARITY.MAGIC && item.rarity !== RARITY.RARE) {
    return { ok: false, reason: '仅魔法与稀有装备可重铸词缀' };
  }

  const [minAff, maxAff] = RARITY_INFO[item.rarity].affixRange;
  const count = randInt(minAff, maxAff);
  item.affixes = rollAffixesForSlot(item.slot, item.ilvl || 1, count);
  item.name = buildItemName(item.baseName, item.rarity, item.affixes);
  item.powerScore = computeItemPowerScore(item);
  item.sellPrice = computeSellPrice(item.ilvl || 1, item.rarity, item.upgradeLevel || 0, item.powerScore);

  return { ok: true, item };
}

/**
 * Increments item.upgradeLevel (max +5) and updates powerScore & sellPrice.
 */
export function upgradeItem(item) {
  if (!item) return { ok: false, reason: '无效装备' };
  const cur = item.upgradeLevel || 0;
  if (cur >= MAX_UPGRADE_LEVEL) {
    return { ok: false, reason: `已达到最高强化等级 (+${MAX_UPGRADE_LEVEL})` };
  }

  item.upgradeLevel = cur + 1;
  item.powerScore = computeItemPowerScore(item);
  item.sellPrice = computeSellPrice(item.ilvl || 1, item.rarity, item.upgradeLevel, item.powerScore);

  return { ok: true, item, upgradeLevel: item.upgradeLevel };
}
