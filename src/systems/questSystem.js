// Repeatable bounties, dungeon access & resource crafting, blacksmith forge, salvaging, gambling, and potion shop

import {
  RARITY,
  RARITY_INFO,
  EQUIP_SLOTS,
  BACKPACK_EXPANSIONS,
  STASH_EXPANSIONS,
  getBackpackCapacity,
  getStashCapacity,
} from '../core/constants.js';
import {
  nextId,
  clamp,
  randInt,
  pickRandom,
  shuffle,
} from '../core/utils.js';
import { BOUNTY_TEMPLATES, GUIDE_STEPS } from '../data/dungeons.js';
import {
  MAX_UPGRADE_LEVEL,
  generateItem,
  upgradeItem,
  reforgeItemAffixes,
} from './lootSystem.js';
import { grantXp, recomputeDerivedStats } from './characterSystem.js';

export const BOUNTY_REFRESH_COST = 80;
export const MAX_POTION_STACK = 20;

export const POTION_PRICES = {
  hp: 35,
  mp: 35,
};

export const CRAFT_RECIPES = [
  {
    id: 'buy_waystone',
    name: '凝炼暗影符石',
    description: '将秘境粉尘与金币注入符文核心，铸成一枚暗影符石。',
    cost: { gold: 250, dust: 10 },
    yield: { waystones: 1 },
  },
  {
    id: 'dust_to_waystone',
    name: '粉尘化符',
    description: '纯粹以秘境粉尘重塑一枚暗影符石，无需花费金币。',
    cost: { dust: 25 },
    yield: { waystones: 1 },
  },
  {
    id: 'forge_seal',
    name: '锻造深渊印记',
    description: '融合三枚暗影符石与魔金，开启终焉级虚空深渊秘境。',
    cost: { waystones: 3, gold: 300 },
    yield: { abyssSeals: 1 },
  },
];

export const CRAFT_RECIPES_BY_ID = Object.fromEntries(CRAFT_RECIPES.map((r) => [r.id, r]));

function computeBountyTier(playerLevel = 1) {
  return clamp(Math.floor((Math.max(1, playerLevel) - 1) / 5) + 1, 1, 8);
}

function buildBountyInstance(template, playerLevel = 1) {
  const tier = computeBountyTier(playerLevel);
  const target = template.baseTarget + template.targetPerTier * (tier - 1);
  const rewards = template.rewards(tier);
  return {
    id: nextId('bounty'),
    templateId: template.id,
    title: template.title,
    description: template.description(target),
    type: template.type,
    tier,
    target,
    progress: 0,
    completed: false,
    claimed: false,
    rewards,
  };
}

/**
 * Generates 3 distinct active repeatable bounties scaled to playerLevel.
 */
export function initBounties(playerLevel = 1) {
  const pool = shuffle(BOUNTY_TEMPLATES);
  const chosen = [];

  // For brand-new characters, guarantee one accessible early hunting bounty right away
  if (playerLevel <= 3) {
    const starter =
      BOUNTY_TEMPLATES.find((t) => t.type === 'slay_in_outskirts') ||
      BOUNTY_TEMPLATES.find((t) => t.type === 'kill_monsters');
    if (starter) chosen.push(starter);
  }

  for (const tpl of pool) {
    if (chosen.length >= 3) break;
    if (chosen.some((c) => c.id === tpl.id)) continue;
    chosen.push(tpl);
  }

  return chosen.map((tpl) => buildBountyInstance(tpl, playerLevel));
}

/**
 * Records a gameplay event against active bounties and returns any newly completed bounties.
 */
export function recordBountyEvent(bounties, eventType, amount = 1, meta = {}) {
  if (!Array.isArray(bounties) || !eventType || amount <= 0) return [];
  const newlyCompleted = [];

  for (const b of bounties) {
    if (!b || b.claimed || b.completed) continue;
    if (b.type !== eventType) continue;

    // Optional meta filtering (e.g. rarity check for collect_rare if caller passes meta.rarity)
    if (eventType === 'collect_rare' && meta.rarity) {
      if (meta.rarity === RARITY.COMMON || meta.rarity === RARITY.MAGIC) continue;
    }

    b.progress = Math.min(b.target, (b.progress || 0) + amount);
    if (b.progress >= b.target) {
      b.completed = true;
      newlyCompleted.push(b);
    }
  }

  return newlyCompleted;
}

/**
 * Claims a completed bounty, awards currencies, XP, and optional bonus loot,
 * and immediately replaces that slot with a fresh repeatable bounty.
 */
export function claimBountyReward(state, bountyId) {
  const player = state?.player;
  const bounties = state?.bounties;
  if (!player || !Array.isArray(bounties)) {
    return { ok: false, reason: '无效状态' };
  }

  const idx = bounties.findIndex((b) => b && b.id === bountyId);
  if (idx === -1) return { ok: false, reason: '未找到该悬赏任务' };

  const bounty = bounties[idx];
  if (bounty.claimed) return { ok: false, reason: '该悬赏已领取' };
  if (!bounty.completed && (bounty.progress || 0) < bounty.target) {
    return { ok: false, reason: '悬赏尚未完成' };
  }

  bounty.claimed = true;
  const r = bounty.rewards || {};

  player.currencies.gold = (player.currencies.gold || 0) + (r.gold || 0);
  player.currencies.dust = (player.currencies.dust || 0) + (r.dust || 0);
  player.currencies.waystones = (player.currencies.waystones || 0) + (r.waystones || 0);
  player.currencies.abyssSeals = (player.currencies.abyssSeals || 0) + (r.abyssSeals || 0);

  const xpResult = r.xp > 0 ? grantXp(player, r.xp) : null;

  const bonusItems = [];
  const droppedItems = [];
  const bonusCount = r.bonusLoot || 0;
  for (let i = 0; i < bonusCount; i++) {
    const item = generateItem({
      ilvl: Math.max(1, player.level + 1),
      source: 'bounty',
      magicFind: player.derived?.magicFind || 0,
      classHint: player.classId,
    });
    bonusItems.push(item);
    if ((player.backpack?.length || 0) < getBackpackCapacity(player)) {
      player.backpack.push(item);
    } else {
      droppedItems.push(item);
    }
  }

  // Track bounty stats if state.stats exists
  if (state.stats) {
    state.stats.bountiesCompleted = (state.stats.bountiesCompleted || 0) + 1;
  }

  // Immediately replace claimed bounty with a fresh non-duplicate repeatable bounty
  const activeTemplateIds = new Set(bounties.map((b) => b.templateId));
  let candidates = BOUNTY_TEMPLATES.filter((t) => !activeTemplateIds.has(t.id));
  if (candidates.length === 0) {
    candidates = BOUNTY_TEMPLATES.filter((t) => t.id !== bounty.templateId);
  }
  const replacementBounty = buildBountyInstance(pickRandom(candidates) || BOUNTY_TEMPLATES[0], player.level);
  bounties[idx] = replacementBounty;

  return {
    ok: true,
    bounty,
    rewards: r,
    xpResult,
    bonusItems,
    droppedItems,
    replacementBounty,
  };
}

/**
 * Refreshes unclaimed bounties (80 gold, or free if `free === true` or all current bounties are claimed).
 */
export function refreshBounties(state, free = false) {
  const player = state?.player;
  if (!player) return { ok: false, reason: '无效角色状态' };

  const current = state.bounties || [];
  const allClaimed = current.length === 0 || current.every((b) => b.claimed);
  const cost = free || allClaimed ? 0 : BOUNTY_REFRESH_COST;

  if ((player.currencies?.gold || 0) < cost) {
    return { ok: false, cost, reason: `金币不足（刷新需要 ${cost} 金币）` };
  }

  player.currencies.gold -= cost;
  state.bounties = initBounties(player.level);

  return { ok: true, cost, bounties: state.bounties };
}

/**
 * Computes total currency cost to enter a dungeon at a specific difficulty tier.
 */
export function getDungeonEntryCost(dungeonDef, tierInfo = null) {
  if (!dungeonDef || dungeonDef.isOpenField) {
    return { waystones: 0, abyssSeals: 0 };
  }
  const baseWs = dungeonDef.cost?.waystones || 0;
  const baseSeals = dungeonDef.cost?.abyssSeals || 0;
  const extraWs = tierInfo?.extraCostWaystones || 0;

  return {
    waystones: baseWs + extraWs,
    abyssSeals: baseSeals,
  };
}

/**
 * Checks if player has enough Waystones & Abyss Seals to open the selected dungeon & tier.
 */
export function canOpenDungeon(player, dungeonDef, tierInfo = null) {
  const cost = getDungeonEntryCost(dungeonDef, tierInfo);
  const wsHave = player?.currencies?.waystones || 0;
  const sealHave = player?.currencies?.abyssSeals || 0;
  const missing = {};

  if (wsHave < cost.waystones) missing.waystones = cost.waystones - wsHave;
  if (sealHave < cost.abyssSeals) missing.abyssSeals = cost.abyssSeals - sealHave;

  const ok = Object.keys(missing).length === 0;
  let reason = '';
  if (!ok) {
    const parts = [];
    if (missing.waystones) parts.push(`暗影符石不足 (缺 ${missing.waystones})`);
    if (missing.abyssSeals) parts.push(`深渊印记不足 (缺 ${missing.abyssSeals})`);
    reason = parts.join('，');
  }

  return { ok, cost, missing, reason };
}

/**
 * Checks & deducts dungeon entry cost from `player.currencies`.
 */
export function payDungeonCost(player, dungeonDef, tierInfo = null) {
  const check = canOpenDungeon(player, dungeonDef, tierInfo);
  if (!check.ok) {
    return { ok: false, cost: check.cost, reason: check.reason };
  }

  player.currencies.waystones = (player.currencies.waystones || 0) - check.cost.waystones;
  player.currencies.abyssSeals = (player.currencies.abyssSeals || 0) - check.cost.abyssSeals;

  return { ok: true, cost: check.cost };
}

/**
 * Crafts dungeon keys / resources at the Obelisk so players can always sustain & escalate dungeons.
 */
export function craftDungeonResource(player, recipeId) {
  const recipe = CRAFT_RECIPES_BY_ID[recipeId];
  if (!recipe || !player?.currencies) {
    return { ok: false, reason: '未知合成配方' };
  }

  for (const [key, need] of Object.entries(recipe.cost)) {
    if ((player.currencies[key] || 0) < need) {
      const labelMap = {
        gold: '金币',
        dust: '秘境粉尘',
        waystones: '暗影符石',
        abyssSeals: '深渊印记',
      };
      return {
        ok: false,
        recipe,
        reason: `${labelMap[key] || key}不足（需要 ${need}）`,
      };
    }
  }

  for (const [key, need] of Object.entries(recipe.cost)) {
    player.currencies[key] -= need;
  }
  for (const [key, gain] of Object.entries(recipe.yield)) {
    player.currencies[key] = (player.currencies[key] || 0) + gain;
  }

  return { ok: true, recipe, cost: recipe.cost, yield: recipe.yield };
}

function isItemEquipped(player, item) {
  if (!player?.equipment || !item) return false;
  return EQUIP_SLOTS.some((slot) => player.equipment[slot] === item || player.equipment[slot]?.id === item.id);
}

/**
 * Salvages a single backpack item into Arcane Dust + partial Gold.
 */
export function salvageItem(player, backpackIndex) {
  const backpack = player?.backpack;
  if (!Array.isArray(backpack) || backpackIndex < 0 || backpackIndex >= backpack.length) {
    return { ok: false, reason: '无效背包物品' };
  }

  const [item] = backpack.splice(backpackIndex, 1);
  const info = RARITY_INFO[item.rarity] || RARITY_INFO[RARITY.COMMON];
  const dustGained = info.dustYield + (item.upgradeLevel || 0) * 2;
  const goldGained = Math.max(4, Math.round((item.sellPrice || 10) * 0.45));

  player.currencies.dust = (player.currencies.dust || 0) + dustGained;
  player.currencies.gold = (player.currencies.gold || 0) + goldGained;

  return { ok: true, item, dustGained, goldGained };
}

/**
 * One-click batch salvage for all backpack items whose rarity is in `maxRarityList`.
 */
export function salvageByRarity(player, maxRarityList = [RARITY.COMMON, RARITY.MAGIC]) {
  const backpack = player?.backpack;
  if (!Array.isArray(backpack) || backpack.length === 0) {
    return { ok: false, count: 0, dustGained: 0, goldGained: 0, reason: '背包中没有可拆解的装备' };
  }

  const raritySet = new Set(maxRarityList);
  let count = 0;
  let dustGained = 0;
  let goldGained = 0;

  const remaining = [];
  for (const item of backpack) {
    if (item && raritySet.has(item.rarity)) {
      const info = RARITY_INFO[item.rarity] || RARITY_INFO[RARITY.COMMON];
      dustGained += info.dustYield + (item.upgradeLevel || 0) * 2;
      goldGained += Math.max(4, Math.round((item.sellPrice || 10) * 0.45));
      count += 1;
    } else {
      remaining.push(item);
    }
  }

  if (count === 0) {
    return { ok: false, count: 0, dustGained: 0, goldGained: 0, reason: '没有符合条件的装备可拆解' };
  }

  player.backpack = remaining;
  player.currencies.dust = (player.currencies.dust || 0) + dustGained;
  player.currencies.gold = (player.currencies.gold || 0) + goldGained;

  return { ok: true, count, dustGained, goldGained };
}

/**
 * Calculates Gold + Dust cost to upgrade an item to its next +level (up to +5).
 */
export function getUpgradeCost(item) {
  if (!item) return { gold: 0, dust: 0 };
  const cur = item.upgradeLevel || 0;
  const nextLv = cur + 1;
  const rarityMult =
    item.rarity === RARITY.UNIQUE
      ? 2.0
      : item.rarity === RARITY.SET
        ? 1.75
        : item.rarity === RARITY.RARE
          ? 1.35
          : 1.0;

  const gold = Math.round((55 + (item.ilvl || 1) * 14) * nextLv * rarityMult);
  const dust = Math.round((4 + Math.floor((item.ilvl || 1) / 4)) * nextLv * (rarityMult * 0.85));
  return { gold, dust };
}

/**
 * Blacksmith gear upgrade (+1 to +5) costing Gold + Arcane Dust.
 */
export function upgradeGearItem(player, item) {
  if (!player || !item) return { ok: false, reason: '请选择要强化的装备' };
  const cur = item.upgradeLevel || 0;
  if (cur >= MAX_UPGRADE_LEVEL) {
    return { ok: false, reason: `该装备已强化至最高等级 (+${MAX_UPGRADE_LEVEL})` };
  }

  const cost = getUpgradeCost(item);
  if ((player.currencies.gold || 0) < cost.gold) {
    return { ok: false, cost, reason: `金币不足（需要 ${cost.gold} 金币）` };
  }
  if ((player.currencies.dust || 0) < cost.dust) {
    return { ok: false, cost, reason: `秘境粉尘不足（需要 ${cost.dust} 粉尘）` };
  }

  player.currencies.gold -= cost.gold;
  player.currencies.dust -= cost.dust;

  const res = upgradeItem(item);
  if (!res.ok) return res;

  if (isItemEquipped(player, item)) {
    recomputeDerivedStats(player);
  }

  return { ok: true, item, upgradeLevel: item.upgradeLevel, cost };
}

/**
 * Calculates Gold + Dust cost to reforge affixes on a Magic or Rare item.
 */
export function getReforgeCost(item) {
  if (!item) return { gold: 0, dust: 0 };
  const isRare = item.rarity === RARITY.RARE;
  const gold = Math.round((isRare ? 90 : 45) + (item.ilvl || 1) * (isRare ? 12 : 7));
  const dust = Math.round((isRare ? 8 : 4) + Math.floor((item.ilvl || 1) / 4));
  return { gold, dust };
}

/**
 * Blacksmith affix reforging on Magic/Rare gear costing Gold + Arcane Dust.
 */
export function reforgeGearItem(player, item) {
  if (!player || !item) return { ok: false, reason: '请选择要重铸的装备' };
  if (item.rarity !== RARITY.MAGIC && item.rarity !== RARITY.RARE) {
    return { ok: false, reason: '仅魔法与稀有装备可进行词缀重铸' };
  }

  const cost = getReforgeCost(item);
  if ((player.currencies.gold || 0) < cost.gold) {
    return { ok: false, cost, reason: `金币不足（需要 ${cost.gold} 金币）` };
  }
  if ((player.currencies.dust || 0) < cost.dust) {
    return { ok: false, cost, reason: `秘境粉尘不足（需要 ${cost.dust} 粉尘）` };
  }

  player.currencies.gold -= cost.gold;
  player.currencies.dust -= cost.dust;

  const res = reforgeItemAffixes(item);
  if (!res.ok) return res;

  if (isItemEquipped(player, item)) {
    recomputeDerivedStats(player);
  }

  return { ok: true, item, cost };
}

/**
 * Calculates Diablo II-style Gambler gold cost for a given slot & player level.
 */
export function getGambleCost(playerLevel = 1, slot = 'weapon') {
  const lv = Math.max(1, playerLevel);
  const slotMult =
    slot === 'weapon'
      ? 1.25
      : slot === 'amulet' || slot === 'ring'
        ? 1.15
        : slot === 'chest'
          ? 1.1
          : 1.0;
  return Math.round((75 + lv * 26 + Math.pow(lv, 1.25) * 4) * slotMult);
}

/**
 * Classic Diablo II Gambler! Spends Gold to roll a mystery Magic/Rare/Set/Unique item for `slot`.
 */
export function gambleItem(player, slot = 'weapon') {
  if (!player) return { ok: false, reason: '无效角色' };
  const resolvedSlot = EQUIP_SLOTS.includes(slot) ? slot : 'weapon';

  if ((player.backpack?.length || 0) >= getBackpackCapacity(player)) {
    return { ok: false, reason: '背包已满，无法继续赌博' };
  }

  const cost = getGambleCost(player.level, resolvedSlot);
  if ((player.currencies.gold || 0) < cost) {
    return { ok: false, cost, reason: `金币不足（需要 ${cost} 金币）` };
  }

  player.currencies.gold -= cost;

  const ilvl = Math.max(1, player.level + randInt(-1, 2));
  const item = generateItem({
    ilvl,
    slot: resolvedSlot,
    source: 'gamble',
    magicFind: Math.round((player.derived?.magicFind || 0) * 0.5),
    classHint: player.classId,
  });

  player.backpack.push(item);

  return { ok: true, item, cost };
}

/**
 * Purchases HP or MP potions for Gold.
 */
export function buyPotion(player, kind = 'hp', qty = 1) {
  if (!player || (kind !== 'hp' && kind !== 'mp')) {
    return { ok: false, reason: '无效药水类型' };
  }

  const amount = clamp(Math.floor(qty), 1, MAX_POTION_STACK);
  const current = player.potions?.[kind] || 0;
  if (current >= MAX_POTION_STACK) {
    return { ok: false, reason: `该药水已达携带上限 (${MAX_POTION_STACK})` };
  }

  const actualQty = Math.min(amount, MAX_POTION_STACK - current);
  const unitPrice = POTION_PRICES[kind] || 35;
  const cost = unitPrice * actualQty;

  if ((player.currencies?.gold || 0) < cost) {
    return { ok: false, cost, reason: `金币不足（需要 ${cost} 金币）` };
  }

  player.currencies.gold -= cost;
  player.potions[kind] = current + actualQty;

  return { ok: true, kind, qty: actualQty, cost, total: player.potions[kind] };
}

// ============================================================================
// Progressive Backpack & Stash Expansion System (Fixed Incremental Costs)
// ============================================================================

export function getNextExpansionSpec(state, target = 'backpack') {
  const player = state?.player;
  const isStash = target === 'stash';
  const tiers = isStash ? STASH_EXPANSIONS : BACKPACK_EXPANSIONS;
  const currentLevel = Math.max(0, isStash ? (player?.stashLevel || 0) : (player?.backpackLevel || 0));
  const currentCap = isStash ? getStashCapacity(player) : getBackpackCapacity(player);
  const maxCap = currentCap + tiers.slice(currentLevel).reduce((s, t) => s + t.addSlots, 0);

  if (currentLevel >= tiers.length) {
    return {
      target,
      maxed: true,
      currentLevel,
      maxLevel: tiers.length,
      currentCap,
      maxCap,
      canExpand: false,
      checks: [],
    };
  }

  const next = tiers[currentLevel];
  const cur = player?.currencies || {};
  const checks = [];
  if (next.cost.gold > 0) {
    checks.push({
      key: 'gold',
      label: `金币 ${(cur.gold || 0).toLocaleString('en-US')} / ${next.cost.gold.toLocaleString('en-US')}`,
      met: (cur.gold || 0) >= next.cost.gold,
    });
  }
  if (next.cost.dust > 0) {
    checks.push({
      key: 'dust',
      label: `秘境粉尘 ${(cur.dust || 0).toLocaleString('en-US')} / ${next.cost.dust.toLocaleString('en-US')}`,
      met: (cur.dust || 0) >= next.cost.dust,
    });
  }
  if (next.cost.waystones > 0) {
    checks.push({
      key: 'waystones',
      label: `暗影符石 ${cur.waystones || 0} / ${next.cost.waystones}`,
      met: (cur.waystones || 0) >= next.cost.waystones,
    });
  }
  if (next.cost.abyssSeals > 0) {
    checks.push({
      key: 'abyssSeals',
      label: `深渊印记 ${cur.abyssSeals || 0} / ${next.cost.abyssSeals}`,
      met: (cur.abyssSeals || 0) >= next.cost.abyssSeals,
    });
  }

  return {
    target,
    maxed: false,
    currentLevel,
    maxLevel: tiers.length,
    nextLevel: next.level,
    currentCap,
    nextCap: currentCap + next.addSlots,
    maxCap,
    addSlots: next.addSlots,
    cost: next.cost,
    checks,
    canExpand: checks.every((c) => c.met),
  };
}

export function expandStorage(state, target = 'backpack') {
  const player = state?.player;
  if (!player) return { ok: false, reason: '无效角色' };
  const spec = getNextExpansionSpec(state, target);
  if (spec.maxed) return { ok: false, reason: '空间已扩建至最高上限！' };
  if (!spec.canExpand) {
    const firstMissing = spec.checks.find((c) => !c.met);
    return { ok: false, reason: `材料不足：${firstMissing?.label || '请前往材料秘境收集'}` };
  }

  const cur = player.currencies;
  cur.gold = Math.max(0, (cur.gold || 0) - (spec.cost.gold || 0));
  cur.dust = Math.max(0, (cur.dust || 0) - (spec.cost.dust || 0));
  cur.waystones = Math.max(0, (cur.waystones || 0) - (spec.cost.waystones || 0));
  cur.abyssSeals = Math.max(0, (cur.abyssSeals || 0) - (spec.cost.abyssSeals || 0));

  if (target === 'stash') {
    player.stashLevel = (player.stashLevel || 0) + 1;
  } else {
    player.backpackLevel = (player.backpackLevel || 0) + 1;
  }

  return {
    ok: true,
    target,
    newCapacity: spec.nextCap,
    addSlots: spec.addSlots,
  };
}

// ============================================================================
// Onboarding Guide Milestone Evaluation & Claiming
// ============================================================================

export function evaluateGuideSteps(state) {
  const player = state?.player;
  const stats = state?.stats || {};
  const guide = state?.guide || { claimedIds: [], flags: {} };
  const claimedSet = new Set(guide.claimedIds || []);
  const flags = guide.flags || {};

  const isDone = (id) => {
    if (claimedSet.has(id)) return true;
    if (!player) return false;
    if (id === 'enter_wilds') {
      return Boolean(flags.enteredField || (stats.kills || stats.totalKills || 0) > 0 || (player.level || 1) >= 2);
    }
    if (id === 'level_and_allocate') {
      return (player.level || 1) >= 2 && Boolean(flags.allocatedStat || (player.statPoints || 0) === 0);
    }
    if (id === 'claim_bounty') {
      return (stats.bountiesCompleted || 0) >= 1 || Boolean(flags.claimedBounty);
    }
    if (id === 'clear_first_dungeon') {
      return (stats.dungeonsCleared || 0) >= 1;
    }
    if (id === 'auto_salvage_or_forge') {
      return (
        Boolean(flags.usedForge) ||
        (state.settings?.autoSalvageMode && state.settings.autoSalvageMode !== 'off')
      );
    }
    if (id === 'try_three_types') {
      return (player.level || 1) >= 10;
    }
    return false;
  };

  return GUIDE_STEPS.map((s) => ({
    ...s,
    completed: isDone(s.id),
    claimed: claimedSet.has(s.id),
  }));
}

export function claimGuideStep(state, stepId) {
  const player = state?.player;
  if (!player) return { ok: false };
  state.guide = state.guide || { claimedIds: [], flags: {}, collapsed: false };
  const steps = evaluateGuideSteps(state);
  const target = steps.find((s) => s.id === stepId);
  if (!target || !target.completed || target.claimed) {
    return { ok: false, reason: '该指引目标尚未达成或已领取' };
  }

  state.guide.claimedIds.push(stepId);
  const r = target.rewards || {};
  if (r.gold) player.currencies.gold = (player.currencies.gold || 0) + r.gold;
  if (r.dust) player.currencies.dust = (player.currencies.dust || 0) + r.dust;
  if (r.waystones) player.currencies.waystones = (player.currencies.waystones || 0) + r.waystones;
  if (r.abyssSeals) player.currencies.abyssSeals = (player.currencies.abyssSeals || 0) + r.abyssSeals;
  if (r.hpPot) player.potions.hp = Math.min(MAX_POTION_STACK, (player.potions.hp || 0) + r.hpPot);

  return { ok: true, step: target };
}
