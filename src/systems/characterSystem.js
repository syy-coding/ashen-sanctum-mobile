// Player character creation, soft-cap progression, derived stat computation, skills, and inventory management

import {
  CLASS_ID,
  EQUIP_SLOTS,
  STAT_KEYS,
  RARITY,
  getBackpackCapacity,
  getLevelTierInfo,
  getXpToNextLevel,
} from '../core/constants.js';
import { clamp, deepClone } from '../core/utils.js';
import { CLASSES, getClassSkill } from '../data/classes.js';
import {
  generateStartingGear,
  getEffectiveItemStats,
  computeSetCounts,
  computeItemPowerScore,
  getItemReqLevel,
} from './lootSystem.js';

export function canEquipItem(player, item) {
  if (!player || !item) return { ok: false, reqLevel: 1, reason: '无效装备' };
  const reqLevel = getItemReqLevel(item);
  const playerLv = player.level || 1;
  if (playerLv < reqLevel) {
    return {
      ok: false,
      reqLevel,
      reason: `等级不足：需要 Lv.${reqLevel} 才能装备【${item.name}】（当前 Lv.${playerLv}）`,
    };
  }
  return { ok: true, reqLevel };
}

const RARITY_SORT_ORDER = {
  [RARITY.UNIQUE]: 5,
  [RARITY.SET]: 4,
  [RARITY.RARE]: 3,
  [RARITY.MAGIC]: 2,
  [RARITY.COMMON]: 1,
};

const SLOT_SORT_ORDER = Object.fromEntries(EQUIP_SLOTS.map((slot, idx) => [slot, idx]));

/**
 * Creates a brand-new player state object with starter gear, all 4 active skills unlocked at rank 1,
 * plus 1 free skill point to spend immediately.
 */
export function createNewCharacter(classId = CLASS_ID.BERSERKER, name = '') {
  const cls = CLASSES[classId] || CLASSES[CLASS_ID.BERSERKER];
  const resolvedClassId = cls.id;

  const skillLevels = {};
  for (const sk of cls.skills) {
    skillLevels[sk.id] = sk.type === 'active' ? 1 : 0;
  }

  const equipment = {};
  for (const slot of EQUIP_SLOTS) {
    equipment[slot] = null;
  }
  const starterGear = generateStartingGear(resolvedClassId);
  equipment.weapon = starterGear.weapon;
  equipment.chest = starterGear.chest;

  const player = {
    classId: resolvedClassId,
    name: (name && name.trim()) || cls.name,
    level: 1,
    xp: 0,
    statPoints: 0,
    skillPoints: 1,
    baseStats: deepClone(cls.baseStats),
    skillLevels,
    equipment,
    backpack: [],
    stash: [],
    backpackLevel: 0,
    stashLevel: 0,
    currencies: {
      gold: 120,
      dust: 15,
      waystones: 2,
      abyssSeals: 0,
    },
    potions: {
      hp: 5,
      mp: 3,
    },
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    facingLeft: false,
    hp: cls.baseHp,
    mp: cls.baseMp,
    shield: 0,
    cooldowns: {},
    potionCooldowns: { hp: 0, mp: 0 },
    buffs: [],
    statuses: {},
    derived: {},
  };

  recomputeDerivedStats(player);
  player.hp = player.derived.maxHp;
  player.mp = player.derived.maxMp;
  return player;
}

/**
 * Recomputes all derived combat, defense, utility, unique effect, and soft-cap level stats on `player.derived`.
 */
export function recomputeDerivedStats(player) {
  const cls = CLASSES[player.classId] || CLASSES[CLASS_ID.BERSERKER];
  const level = Math.max(1, player.level || 1);

  // 1. Integrate soft-cap level vital growth & post-cap Paragon MF across levels 1..level
  let levelHp = cls.baseHp;
  let levelMp = cls.baseMp;
  let paragonMf = 0;

  for (let lv = 2; lv <= level; lv++) {
    const ti = getLevelTierInfo(lv);
    levelHp += cls.hpPerLevel * ti.vitalGrowthMult;
    levelMp += cls.mpPerLevel * ti.vitalGrowthMult;
    paragonMf += ti.mfBonusPerLevel;
  }

  // Accumulator for flat & percentage bonuses from gear, sets, passives, and buffs
  const sum = {
    str: player.baseStats?.str || 0,
    dex: player.baseStats?.dex || 0,
    vit: player.baseStats?.vit || 0,
    eng: player.baseStats?.eng || 0,
    allStats: 0,
    maxHp: 0,
    maxHpPct: 0,
    maxMp: 0,
    maxMpPct: 0,
    hpRegen: 0,
    hpRegenPct: 0,
    mpRegen: 0,
    mpRegenPct: 0,
    flatMinDmg: 0,
    flatMaxDmg: 0,
    pctPhysDmg: 0,
    pctSpellDmg: 0,
    globalDmgPct: 0,
    flatFireDmg: 0,
    flatColdDmg: 0,
    flatLightningDmg: 0,
    attackSpeedPct: 0,
    critChance: 0,
    critDmg: 0,
    armor: 0,
    armorPct: 0,
    dmgReduction: 0,
    allRes: 0,
    dodge: 0,
    blockChance: 0,
    lifeSteal: 0,
    manaSteal: 0,
    lifeOnKill: 0,
    moveSpeedPct: 0,
    magicFind: 0,
    goldFind: 0,
    xpBonus: 0,
    cdr: 0,
  };

  let weaponMinDmg = 5;
  let weaponMaxDmg = 9;
  let weaponSpeed = 1.15;
  const uniqueEffects = {};

  const applyBonusMap = (map) => {
    if (!map) return;
    for (const [key, val] of Object.entries(map)) {
      if (typeof val !== 'number' || Number.isNaN(val)) continue;
      if (key === 'moveSpeed') {
        sum.moveSpeedPct += val;
      } else if (key === 'attackSpeed') {
        sum.attackSpeedPct += val;
      } else if (key === 'dmgPct') {
        sum.globalDmgPct += val;
      } else if (key in sum) {
        sum[key] += val;
      }
    }
  };

  // 2. Equipped gear (strictly seals any legacy equipped gear whose reqLevel > player.level!)
  const equipment = player.equipment || {};
  const activeEquipment = {};
  const overLevelSlots = [];
  for (const slot of EQUIP_SLOTS) {
    const item = equipment[slot];
    if (!item) continue;
    const reqLv = getItemReqLevel(item);
    if (reqLv > level) {
      overLevelSlots.push(slot);
      continue;
    }
    activeEquipment[slot] = item;

    const eff = getEffectiveItemStats(item);
    if (slot === 'weapon') {
      weaponMinDmg = eff.minDmg || 5;
      weaponMaxDmg = eff.maxDmg || 9;
      weaponSpeed = eff.weaponSpeed || 1.15;
    }

    for (const [key, val] of Object.entries(eff)) {
      if (typeof val !== 'number' || Number.isNaN(val)) continue;
      if (key === 'minDmg' || key === 'maxDmg' || key === 'avgDmg' || key === 'weaponSpeed' || key === 'attackSpeed') {
        continue;
      }
      if (key === 'moveSpeed') {
        sum.moveSpeedPct += val;
      } else if (key in sum) {
        sum[key] += val;
      }
    }

    if (item.uniqueEffect?.id) {
      uniqueEffects[item.uniqueEffect.id] = {
        id: item.uniqueEffect.id,
        name: item.uniqueEffect.name,
        description: item.uniqueEffect.description,
        params: { ...(item.uniqueEffect.params || {}) },
        sourceName: item.name,
      };
    }
  }

  // 3. Active Set Bonuses (only counting level-eligible equipped pieces)
  const { counts: setCounts, activeBonuses: activeSets } = computeSetCounts(activeEquipment);
  for (const bonus of activeSets) {
    applyBonusMap(bonus.stats);
    if (bonus.effectId) {
      uniqueEffects[bonus.effectId] = {
        id: bonus.effectId,
        name: `${bonus.setName} (${bonus.requiredCount})`,
        description: bonus.description,
        params: { setId: bonus.setId, pieceCount: bonus.pieceCount },
        sourceName: bonus.setName,
      };
    }
  }

  // 4. Passive Skills
  const skillLevels = player.skillLevels || {};
  for (const skill of cls.skills) {
    if (skill.type !== 'passive' || typeof skill.passiveBonuses !== 'function') continue;
    const rank = skillLevels[skill.id] || 0;
    if (rank > 0) {
      applyBonusMap(skill.passiveBonuses(rank));
    }
  }

  // 5. Active Buffs (skills, shrines, unique proc buffs)
  for (const buff of player.buffs || []) {
    if (!buff) continue;
    if (buff.remaining !== undefined && buff.remaining <= 0) continue;
    const stacks = buff.stacks || 1;
    if (buff.stats) {
      for (const [key, val] of Object.entries(buff.stats)) {
        if (typeof val !== 'number') continue;
        applyBonusMap({ [key]: val * stacks });
      }
    }
    // Also support flat buff properties directly
    const directKeys = [
      'dmgPct',
      'pctPhysDmg',
      'pctSpellDmg',
      'armorPct',
      'attackSpeed',
      'attackSpeedPct',
      'moveSpeed',
      'moveSpeedPct',
      'critChance',
      'critDmg',
      'allRes',
      'dmgReduction',
      'magicFind',
      'goldFind',
      'lifeSteal',
      'hpRegenPct',
      'mpRegenPct',
    ];
    for (const k of directKeys) {
      if (typeof buff[k] === 'number') {
        applyBonusMap({ [k]: buff[k] * stacks });
      }
    }
  }

  // 6. Combine core attributes with allStats
  const totalStats = {
    str: Math.round(sum.str + sum.allStats),
    dex: Math.round(sum.dex + sum.allStats),
    vit: Math.round(sum.vit + sum.allStats),
    eng: Math.round(sum.eng + sum.allStats),
  };

  // 7. Vitals (rebalanced so survivability demands gear + dodging)
  const maxHp = Math.max(
    40,
    Math.round((levelHp + totalStats.vit * 11 + sum.maxHp) * (1 + sum.maxHpPct / 100))
  );
  const maxMp = Math.max(
    30,
    Math.round((levelMp + totalStats.eng * 9 + sum.maxMp) * (1 + sum.maxMpPct / 100))
  );
  const hpRegen = +(
    1.2 +
    totalStats.vit * 0.25 +
    sum.hpRegen +
    maxHp * (sum.hpRegenPct / 100)
  ).toFixed(1);
  const mpRegen = +(
    (2.6 + totalStats.eng * 0.35 + sum.mpRegen) *
    (1 + sum.mpRegenPct / 100)
  ).toFixed(1);

  // 8. Offense (rebalanced so Lv 30 heroes don't trivialize Lv 50+ zones)
  const rawMin = weaponMinDmg + sum.flatMinDmg;
  const rawMax = Math.max(rawMin + 2, weaponMaxDmg + sum.flatMaxDmg + totalStats.str * 0.9);

  let primaryMult = 1 + sum.globalDmgPct / 100;
  if (cls.attackStyle === 'melee') {
    primaryMult = 1 + (totalStats.str * 1.5 + sum.pctPhysDmg + sum.globalDmgPct) / 100;
  } else if (cls.attackStyle === 'ranged') {
    primaryMult = 1 + (totalStats.dex * 1.4 + sum.pctPhysDmg + sum.globalDmgPct) / 100;
  } else {
    primaryMult = 1 + (totalStats.eng * 1.6 + sum.pctSpellDmg + sum.globalDmgPct) / 100;
  }

  const minDmg = Math.max(1, Math.round(rawMin * primaryMult));
  const maxDmg = Math.max(minDmg + 1, Math.round(rawMax * primaryMult));

  const elemBonusAvg = sum.flatFireDmg + sum.flatColdDmg + sum.flatLightningDmg;
  const spellPower = Math.max(
    1,
    Math.round(
      (((weaponMinDmg + weaponMaxDmg) / 2 + sum.flatMinDmg * 0.5 + sum.flatMaxDmg * 0.5 + elemBonusAvg * 0.65) *
        (1 + (totalStats.eng * 1.6 + sum.pctSpellDmg + sum.globalDmgPct) / 100))
    )
  );

  const attackSpeed = +clamp(
    weaponSpeed * (1 + (totalStats.dex * 0.35 + sum.attackSpeedPct) / 100),
    0.55,
    3.2
  ).toFixed(2);

  const critChance = +clamp(5 + totalStats.dex * 0.30 + sum.critChance, 5, 65).toFixed(1);
  const critDmg = Math.round(150 + sum.critDmg);

  const avgHit = (minDmg + maxDmg) / 2 + elemBonusAvg * (1 + (totalStats.eng * 0.9 + sum.globalDmgPct) / 100);
  const critMult = 1 + (critChance / 100) * ((critDmg - 100) / 100);
  const dps = Math.round(avgHit * attackSpeed * critMult);

  // 9. Defense (tighter caps + attacker-level armor scaling handled in combatSystem)
  const armor = Math.max(0, Math.round((totalStats.str * 2.4 + sum.armor) * (1 + sum.armorPct / 100)));
  const armorDr = (armor / (armor + 180 + level * 32)) * 100;
  const vitDr = Math.min(12, totalStats.vit * 0.05);
  const damageReductionPct = +clamp(armorDr + sum.dmgReduction + vitDr, 0, 65).toFixed(1);
  const allRes = +clamp(sum.allRes, 0, 68).toFixed(1);
  const dodge = +clamp(totalStats.dex * 0.25 + sum.dodge, 0, 40).toFixed(1);
  const blockChance = +clamp(sum.blockChance, 0, 40).toFixed(1);

  // 10. Utility & Economy
  const lifeSteal = +clamp(sum.lifeSteal, 0, 18).toFixed(1);
  const manaSteal = +clamp(sum.manaSteal, 0, 18).toFixed(1);
  const lifeOnKill = Math.round(sum.lifeOnKill);
  const moveSpeedPct = Math.round(sum.moveSpeedPct);
  const moveSpeed = Math.round(cls.baseSpeed * clamp(1 + moveSpeedPct / 100, 0.5, 2.0));
  const magicFind = Math.round(paragonMf + sum.magicFind);
  const goldFind = Math.round(sum.goldFind);
  const xpBonus = Math.round(sum.xpBonus);
  const cdr = +clamp(sum.cdr, 0, 35).toFixed(1);
  const levelTier = getLevelTierInfo(level);

  player.derived = {
    totalStats,
    maxHp,
    maxMp,
    hpRegen,
    mpRegen,
    minDmg,
    maxDmg,
    weaponSpeed,
    attackSpeed,
    attackSpeedPct: Math.round(totalStats.dex * 0.35 + sum.attackSpeedPct),
    dps,
    spellPower,
    critChance,
    critDmg,
    armor,
    flatDmgReduction: +clamp(sum.dmgReduction + vitDr, 0, 35).toFixed(1),
    damageReductionPct,
    allRes,
    dodge,
    blockChance,
    lifeSteal,
    manaSteal,
    lifeOnKill,
    moveSpeed,
    moveSpeedPct,
    magicFind,
    paragonMf: +paragonMf.toFixed(1),
    goldFind,
    xpBonus,
    cdr,
    pctPhysDmg: Math.round(sum.pctPhysDmg),
    pctSpellDmg: Math.round(sum.pctSpellDmg),
    globalDmgPct: Math.round(sum.globalDmgPct),
    flatFireDmg: Math.round(sum.flatFireDmg),
    flatColdDmg: Math.round(sum.flatColdDmg),
    flatLightningDmg: Math.round(sum.flatLightningDmg),
    uniqueEffects,
    activeSets,
    setCounts,
    overLevelSlots,
    levelTier,
  };

  // Clamp current vitals to newly computed caps
  player.hp = clamp(player.hp ?? maxHp, 0, maxHp);
  player.mp = clamp(player.mp ?? maxMp, 0, maxMp);

  return player.derived;
}

/**
 * Grants XP (with xpBonus applied) and handles multi-level ups with exact soft-cap diminishing rewards.
 */
export function grantXp(player, amount) {
  const baseAmt = Math.max(0, amount || 0);
  if (baseAmt <= 0) {
    return {
      xpAdded: 0,
      leveledUp: false,
      newLevel: player.level,
      levelsGained: 0,
      statPointsGained: 0,
      skillPointsGained: 0,
      tierChanged: false,
      tierInfo: getLevelTierInfo(player.level),
    };
  }

  const xpBonus = player.derived?.xpBonus || 0;
  const xpAdded = Math.max(1, Math.round(baseAmt * (1 + xpBonus / 100)));
  const prevTier = getLevelTierInfo(player.level).tier;

  player.xp = (player.xp || 0) + xpAdded;

  let levelsGained = 0;
  let statPointsGained = 0;
  let skillPointsGained = 0;

  while (player.xp >= getXpToNextLevel(player.level)) {
    player.xp -= getXpToNextLevel(player.level);
    player.level += 1;
    levelsGained += 1;

    const ti = getLevelTierInfo(player.level);
    player.statPoints = (player.statPoints || 0) + ti.statPointsPerLevel;
    statPointsGained += ti.statPointsPerLevel;

    if (ti.skillPointOnLevel) {
      player.skillPoints = (player.skillPoints || 0) + 1;
      skillPointsGained += 1;
    }
  }

  const tierInfo = getLevelTierInfo(player.level);
  const tierChanged = tierInfo.tier !== prevTier;

  if (levelsGained > 0) {
    recomputeDerivedStats(player);
    player.hp = player.derived.maxHp;
    player.mp = player.derived.maxMp;
  }

  return {
    xpAdded,
    leveledUp: levelsGained > 0,
    newLevel: player.level,
    levelsGained,
    statPointsGained,
    skillPointsGained,
    tierChanged,
    tierInfo,
  };
}

/**
 * Allocates unspent attribute points into `str`, `dex`, `vit`, or `eng`.
 */
export function allocateStat(player, statKey, amount = 1) {
  if (!STAT_KEYS.includes(statKey)) {
    return { ok: false, spent: 0, reason: '无效属性' };
  }
  const available = player.statPoints || 0;
  if (available <= 0) {
    return { ok: false, spent: 0, reason: '没有可用属性点' };
  }

  const spend = clamp(Math.floor(amount), 1, available);
  player.baseStats[statKey] = (player.baseStats[statKey] || 0) + spend;
  player.statPoints -= spend;
  recomputeDerivedStats(player);

  return { ok: true, spent: spend, statKey };
}

/**
 * Spends 1 skill point to raise a class skill rank (up to maxLevel).
 */
export function upgradeSkill(player, skillId) {
  if ((player.skillPoints || 0) <= 0) {
    return { ok: false, reason: '没有可用技能点' };
  }
  const skill = getClassSkill(player.classId, skillId);
  if (!skill) {
    return { ok: false, reason: '未找到该技能' };
  }

  const curRank = player.skillLevels?.[skillId] || 0;
  if (curRank >= skill.maxLevel) {
    return { ok: false, reason: '该技能已满级' };
  }

  player.skillLevels[skillId] = curRank + 1;
  player.skillPoints -= 1;
  recomputeDerivedStats(player);

  return { ok: true, skill, newLevel: player.skillLevels[skillId] };
}

/**
 * Computes gold cost to reset skills.
 */
export function getResetSkillsCost(player) {
  return Math.max(60, (player.level || 1) * 45);
}

/**
 * Resets all invested skill points for gold, preserving rank 1 on all 4 active skills.
 */
export function resetSkills(player) {
  const cls = CLASSES[player.classId] || CLASSES[CLASS_ID.BERSERKER];
  let refunded = 0;

  for (const sk of cls.skills) {
    const baseline = sk.type === 'active' ? 1 : 0;
    const cur = player.skillLevels?.[sk.id] || 0;
    if (cur > baseline) {
      refunded += cur - baseline;
    }
  }

  if (refunded <= 0) {
    return { ok: false, cost: 0, refundedPoints: 0, reason: '尚未分配可重置的技能点' };
  }

  const cost = getResetSkillsCost(player);
  if ((player.currencies?.gold || 0) < cost) {
    return { ok: false, cost, refundedPoints: 0, reason: `金币不足（需要 ${cost} 金币）` };
  }

  player.currencies.gold -= cost;
  for (const sk of cls.skills) {
    player.skillLevels[sk.id] = sk.type === 'active' ? 1 : 0;
  }
  player.skillPoints = (player.skillPoints || 0) + refunded;
  recomputeDerivedStats(player);

  return { ok: true, cost, refundedPoints: refunded };
}

/**
 * Equips an item from `player.backpack[backpackIndex]` into its matching equipment slot,
 * swapping any previously equipped item back into the backpack.
 */
export function equipItemFromBackpack(player, backpackIndex) {
  const backpack = player.backpack || [];
  if (backpackIndex < 0 || backpackIndex >= backpack.length) {
    return { ok: false, reason: '无效背包格位' };
  }

  const item = backpack[backpackIndex];
  if (!item || !EQUIP_SLOTS.includes(item.slot)) {
    return { ok: false, reason: '该物品无法装备' };
  }

  const gate = canEquipItem(player, item);
  if (!gate.ok) {
    return { ok: false, reqLevel: gate.reqLevel, reason: gate.reason };
  }

  const prevEquipped = player.equipment[item.slot] || null;
  player.equipment[item.slot] = item;

  if (prevEquipped) {
    backpack[backpackIndex] = prevEquipped;
  } else {
    backpack.splice(backpackIndex, 1);
  }

  recomputeDerivedStats(player);
  return { ok: true, equipped: item, unequipped: prevEquipped };
}

/**
 * Unequips an item from `slot` into `player.backpack` if there is space.
 */
export function unequipSlot(player, slot) {
  if (!EQUIP_SLOTS.includes(slot)) {
    return { ok: false, reason: '无效装备栏位' };
  }
  const item = player.equipment?.[slot];
  if (!item) {
    return { ok: false, reason: '该栏位未穿戴装备' };
  }
  if ((player.backpack?.length || 0) >= getBackpackCapacity(player)) {
    return { ok: false, reason: '背包已满，请先清理、扩容或存入储物箱' };
  }

  player.equipment[slot] = null;
  player.backpack.push(item);
  recomputeDerivedStats(player);

  return { ok: true, item };
}

/**
 * Sorts `player.backpack` by Rarity (Unique -> Common), Slot order, then PowerScore descending.
 */
export function sortBackpack(player) {
  if (!Array.isArray(player.backpack)) return [];
  player.backpack.sort((a, b) => {
    const rDiff = (RARITY_SORT_ORDER[b.rarity] || 0) - (RARITY_SORT_ORDER[a.rarity] || 0);
    if (rDiff !== 0) return rDiff;

    const sDiff = (SLOT_SORT_ORDER[a.slot] ?? 99) - (SLOT_SORT_ORDER[b.slot] ?? 99);
    if (sDiff !== 0) return sDiff;

    const pA = a.powerScore || computeItemPowerScore(a);
    const pB = b.powerScore || computeItemPowerScore(b);
    return pB - pA;
  });
  return player.backpack;
}
