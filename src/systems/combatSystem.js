// Tactical ARPG Combat Engine for 《灰烬圣所：暗影地牢》 (Ashen Sanctum)
// Handles player movement/dash/whirlwind, all 12 class skills, all 24 Uniques & 3 Sets,
// enemy AI / elite affixes / 4 multi-ability Bosses, damage resolution, destructibles,
// chests, shrines, ground loot & magnet auto-pickup, and interactive NPC/portal triggers.

import {
  TILE_SIZE,
  ZONE_TYPE,
  CLASS_ID,
  RARITY,
  RARITY_INFO,
  DAMAGE_TYPE,
  DAMAGE_COLORS,
  ELITE_TIER,
  getBackpackCapacity,
} from '../core/constants.js';
import {
  nextId,
  clamp,
  dist,
  angleBetween,
  randFloat,
  randInt,
  chance,
  formatNumber,
} from '../core/utils.js';
import { CLASSES } from '../data/classes.js';
import { MONSTERS } from '../data/monsters.js';
import { DIFFICULTY_TIERS } from '../data/dungeons.js';
import { generateItem, rollMonsterDrops } from './lootSystem.js';
import { recomputeDerivedStats, grantXp } from './characterSystem.js';
import {
  spawnMonsterEntity,
  revealFog,
  isTileWalkable,
  resolveCircleTileCollision,
  SHRINE_DEFS,
} from './dungeonGen.js';
import { recordBountyEvent, MAX_POTION_STACK } from './questSystem.js';

const PLAYER_RADIUS = 11;
const MAX_ACTIVE_MONSTERS = 90;
const MAGNET_RADIUS = 75;
const MAGNET_COLLECT_RADIUS = 24;
const AUTO_PICKUP_ITEM_RADIUS = 56;
const TARGET_DECAY_SECONDS = 5.0;

// ============================================================================
// Internal Runtime State Initialization & Buff Helpers
// ============================================================================

function ensurePlayerRuntime(player) {
  if (!player) return;
  if (typeof player.animTime !== 'number') player.animTime = 0;
  if (typeof player.isMoving !== 'boolean') player.isMoving = false;
  if (typeof player.attackCooldown !== 'number') player.attackCooldown = 0;
  if (typeof player.invulnTimer !== 'number') player.invulnTimer = 0;
  if (typeof player.hitFlashTimer !== 'number') player.hitFlashTimer = 0;
  if (typeof player.facingAngle !== 'number') player.facingAngle = 0;
  if (typeof player.shield !== 'number') player.shield = 0;
  if (typeof player.skillCastCount !== 'number') player.skillCastCount = 0;
  if (typeof player.emberTrailTimer !== 'number') player.emberTrailTimer = 0;
  if (typeof player.manaShieldTimer !== 'number') player.manaShieldTimer = 0;
  if (typeof player.lightningRetaliateCd !== 'number') player.lightningRetaliateCd = 0;
  if (typeof player.bloodNovaCd !== 'number') player.bloodNovaCd = 0;
  if (typeof player.frostAuraTimer !== 'number') player.frostAuraTimer = 0;
  if (typeof player.attackAnimTimer !== 'number') player.attackAnimTimer = 0;
  if (!player.cooldowns) player.cooldowns = {};
  if (!player.potionCooldowns) player.potionCooldowns = { hp: 0, mp: 0 };
  if (!Array.isArray(player.buffs)) player.buffs = [];
  if (!player.statuses) player.statuses = {};
  if (!player.derived || !player.derived.maxHp) recomputeDerivedStats(player);
}

function notifyHud(state) {
  state?.callbacks?.onHudDirty?.();
}

function notifyBanner(state, text, color = '#facc15') {
  state?.callbacks?.onBanner?.(text, color);
}

function notifyBountyCompletions(state, completedList) {
  if (!completedList || completedList.length === 0) return;
  for (const b of completedList) {
    notifyBanner(state, `悬赏完成：${b.title}（返回营地领取奖励）`, '#facc15');
  }
  state.sound?.playLevelUp?.();
  notifyHud(state);
}

function triggerBounty(state, eventType, amount = 1, meta = {}) {
  if (!state?.bounties) return;
  const done = recordBountyEvent(state.bounties, eventType, amount, meta);
  if (done.length > 0) notifyBountyCompletions(state, done);
}

function addOrRefreshBuff(player, buffSpec) {
  if (!player || !buffSpec || !buffSpec.id) return;
  if (!Array.isArray(player.buffs)) player.buffs = [];

  const existing = player.buffs.find((b) => b.id === buffSpec.id);
  if (existing) {
    existing.duration = buffSpec.duration;
    existing.remaining = buffSpec.duration;
    if (buffSpec.maxStacks) {
      existing.stacks = Math.min(buffSpec.maxStacks, (existing.stacks || 1) + (buffSpec.addStacks || 1));
    }
    if (buffSpec.stats) existing.stats = { ...buffSpec.stats };
    if (buffSpec.meta) existing.meta = { ...(existing.meta || {}), ...buffSpec.meta };
  } else {
    player.buffs.push({
      id: buffSpec.id,
      name: buffSpec.name || buffSpec.id,
      color: buffSpec.color || '#facc15',
      icon: buffSpec.icon || null,
      duration: buffSpec.duration,
      remaining: buffSpec.duration,
      stacks: buffSpec.stacks || 1,
      maxStacks: buffSpec.maxStacks || 1,
      stats: buffSpec.stats ? { ...buffSpec.stats } : {},
      meta: buffSpec.meta ? { ...buffSpec.meta } : {},
    });
  }
  recomputeDerivedStats(player);
}

function removeBuff(player, buffId) {
  if (!player?.buffs) return false;
  const idx = player.buffs.findIndex((b) => b.id === buffId);
  if (idx === -1) return false;
  player.buffs.splice(idx, 1);
  recomputeDerivedStats(player);
  return true;
}

function getBuff(player, buffId) {
  return player?.buffs?.find((b) => b.id === buffId && b.remaining > 0) || null;
}

function getEffectiveCooldown(player, baseCd) {
  const cdr = clamp(player?.derived?.cdr || 0, 0, 50);
  return Math.max(0.4, +(baseCd * (1 - cdr / 100)).toFixed(2));
}

function findSafeDestination(map, fromX, fromY, targetX, targetY, maxDist, radius = PLAYER_RADIUS) {
  const dx = targetX - fromX;
  const dy = targetY - fromY;
  const d = Math.hypot(dx, dy);
  const clampedDist = Math.min(d, maxDist);
  const ang = d > 0.001 ? Math.atan2(dy, dx) : 0;

  // Step backward from desired point to find guaranteed walkable tile
  const steps = Math.max(8, Math.ceil(clampedDist / 12));
  for (let i = steps; i >= 1; i--) {
    const frac = i / steps;
    const cx = fromX + Math.cos(ang) * clampedDist * frac;
    const cy = fromY + Math.sin(ang) * clampedDist * frac;
    const tx = Math.floor(cx / TILE_SIZE);
    const ty = Math.floor(cy / TILE_SIZE);
    if (isTileWalkable(map, tx, ty)) {
      const resolved = resolveCircleTileCollision(map, cx, cy, radius);
      const rtx = Math.floor(resolved.x / TILE_SIZE);
      const rty = Math.floor(resolved.y / TILE_SIZE);
      if (isTileWalkable(map, rtx, rty)) {
        return { x: resolved.x, y: resolved.y };
      }
    }
  }
  return { x: fromX, y: fromY };
}

function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function getPrimaryDamageRoll(player, useSpellPower = false) {
  const d = player.derived || {};
  if (useSpellPower) {
    const sp = d.spellPower || 12;
    return randFloat(sp * 0.88, sp * 1.14);
  }
  const minD = d.minDmg || 6;
  const maxD = d.maxDmg || 12;
  return randFloat(minD, maxD);
}

function getElementalBonus(player, skillDamageType) {
  const d = player.derived || {};
  const fire = d.flatFireDmg || 0;
  const cold = d.flatColdDmg || 0;
  const light = d.flatLightningDmg || 0;
  const engMult = 1 + ((d.totalStats?.eng || 0) * 1.2 + (d.globalDmgPct || 0)) / 100;
  const totalElem = (fire + cold + light) * engMult;
  // Elemental skills get full elemental scaling; physical attacks get 80% of flat elemental bonuses
  return skillDamageType === DAMAGE_TYPE.PHYSICAL ? totalElem * 0.8 : totalElem;
}

function healPlayer(state, amount, { fromLeech = false, silent = false } = {}) {
  const player = state.player;
  if (!player || player.dead || amount <= 0) return 0;
  const maxHp = player.derived?.maxHp || 100;
  const before = player.hp;
  const targetHp = before + amount;

  if (targetHp <= maxHp) {
    player.hp = targetHp;
  } else {
    player.hp = maxHp;
    // Unique: Bloodfist Grips (life_leech_overheal) turns leech/kill overheal into shield
    if (fromLeech) {
      const overheal = targetHp - maxHp;
      const uniq = player.derived?.uniqueEffects?.life_leech_overheal;
      if (uniq && overheal > 0) {
        const cap = maxHp * (uniq.params?.maxShieldPct || 0.2);
        player.shield = Math.min(cap, (player.shield || 0) + overheal);
      }
    }
  }

  const actual = Math.round(player.hp - before);
  if (!silent && actual >= 5) {
    state.vfx?.spawnFloatingText(player.x, player.y - 22, `+${actual}`, DAMAGE_COLORS.heal, { size: 12 });
  }
  return actual;
}

// ============================================================================
// Ground Loot Spawning & Pickup
// ============================================================================

function findDropSpot(map, x, y, spread = 26) {
  for (let i = 0; i < 8; i++) {
    const ang = randFloat(0, Math.PI * 2);
    const r = randFloat(8, spread);
    const nx = x + Math.cos(ang) * r;
    const ny = y + Math.sin(ang) * r;
    if (isTileWalkable(map, Math.floor(nx / TILE_SIZE), Math.floor(ny / TILE_SIZE))) {
      return { x: nx, y: ny };
    }
  }
  return { x, y };
}

export function spawnGroundLoot(state, x, y, lootSpec) {
  const map = state?.map;
  if (!map) return null;
  if (!Array.isArray(map.loots)) map.loots = [];

  const pos = findDropSpot(map, x, y, lootSpec.spread || 28);
  const entry = {
    id: nextId('loot'),
    kind: lootSpec.kind,
    x: pos.x,
    y: pos.y,
    amount: lootSpec.amount || 1,
    item: lootSpec.item || null,
    rarity: lootSpec.rarity || RARITY.COMMON,
    color: lootSpec.color || '#f8fafc',
    label: lootSpec.label || '战利品',
    beamColor: lootSpec.beamColor || null,
    age: 0,
  };

  map.loots.push(entry);

  if (entry.beamColor) {
    state.vfx?.spawnBeam(pos.x, pos.y, entry.beamColor, { duration: 1.35 });
  }
  return entry;
}

function spawnDropBundle(state, x, y, bundle, spread = 32) {
  if (!bundle) return;
  let highestRaritySound = null;
  const rarityRank = {
    [RARITY.COMMON]: 1,
    [RARITY.MAGIC]: 2,
    [RARITY.RARE]: 3,
    [RARITY.SET]: 4,
    [RARITY.UNIQUE]: 5,
  };

  if (bundle.gold > 0) {
    // Split huge boss gold into 2-4 piles for extra Diablo feel!
    const piles = bundle.gold >= 160 ? randInt(3, 4) : bundle.gold >= 60 ? 2 : 1;
    const perPile = Math.max(1, Math.round(bundle.gold / piles));
    for (let i = 0; i < piles; i++) {
      spawnGroundLoot(state, x, y, {
        kind: 'gold',
        amount: perPile,
        color: '#facc15',
        label: `${perPile} 金币`,
        spread,
      });
    }
  }

  for (const item of bundle.items || []) {
    const info = RARITY_INFO[item.rarity] || RARITY_INFO[RARITY.COMMON];
    spawnGroundLoot(state, x, y, {
      kind: 'item',
      item,
      rarity: item.rarity,
      color: info.color,
      label: item.name,
      beamColor: info.beamColor,
      spread: spread + 10,
    });
    if (!highestRaritySound || rarityRank[item.rarity] > rarityRank[highestRaritySound]) {
      highestRaritySound = item.rarity;
    }
    if (state.stats) {
      state.stats.itemsFound = (state.stats.itemsFound || 0) + 1;
    }
    if (item.rarity === RARITY.UNIQUE) {
      notifyBanner(state, `暗金装备掉落：${item.name}！`, info.color);
    } else if (item.rarity === RARITY.SET) {
      notifyBanner(state, `套装装备掉落：${item.name}！`, info.color);
    }
  }

  if (bundle.potions?.hp > 0) {
    for (let i = 0; i < bundle.potions.hp; i++) {
      spawnGroundLoot(state, x, y, {
        kind: 'potion_hp',
        amount: 1,
        color: '#f87171',
        label: '生命药水',
        spread,
      });
    }
  }

  if (bundle.potions?.mp > 0) {
    for (let i = 0; i < bundle.potions.mp; i++) {
      spawnGroundLoot(state, x, y, {
        kind: 'potion_mp',
        amount: 1,
        color: '#60a5fa',
        label: '法力药水',
        spread,
      });
    }
  }

  if (bundle.waystones > 0) {
    for (let i = 0; i < bundle.waystones; i++) {
      spawnGroundLoot(state, x, y, {
        kind: 'waystone',
        amount: 1,
        color: '#a78bfa',
        label: '暗影符石',
        beamColor: '#a78bfa',
        spread: spread + 6,
      });
    }
  }

  if (bundle.dust > 0) {
    spawnGroundLoot(state, x, y, {
      kind: 'dust',
      amount: bundle.dust,
      color: '#38bdf8',
      label: `${bundle.dust} 秘境粉尘`,
      spread: spread + 4,
    });
  }

  if (bundle.abyssSeals > 0) {
    for (let i = 0; i < bundle.abyssSeals; i++) {
      spawnGroundLoot(state, x, y, {
        kind: 'abyss_seal',
        amount: 1,
        color: '#e879f9',
        label: '深渊印记',
        beamColor: '#e879f9',
        spread: spread + 8,
      });
      notifyBanner(state, '获得珍稀门票：深渊印记！', '#e879f9');
    }
  }

  if (highestRaritySound) {
    state.sound?.playLootDrop?.(highestRaritySound);
  } else if (bundle.waystones > 0 || bundle.abyssSeals > 0) {
    state.sound?.playLootDrop?.(RARITY.RARE);
  }
}

function collectLootEntry(state, idx) {
  const map = state.map;
  const player = state.player;
  const loot = map?.loots?.[idx];
  if (!loot || !player) return { ok: false, reason: '无效掉落物' };

  if (loot.kind === 'gold') {
    player.currencies.gold = (player.currencies.gold || 0) + (loot.amount || 1);
    map.loots.splice(idx, 1);
    state.sound?.playPickup?.('gold');
    state.vfx?.spawnFloatingText(player.x, player.y - 24, `+${loot.amount} 金币`, '#facc15', { size: 11 });
    notifyHud(state);
    return { ok: true, kind: 'gold' };
  }

  if (loot.kind === 'dust') {
    player.currencies.dust = (player.currencies.dust || 0) + (loot.amount || 1);
    map.loots.splice(idx, 1);
    state.sound?.playPickup?.('gold');
    state.vfx?.spawnFloatingText(player.x, player.y - 24, `+${loot.amount} 秘境粉尘`, '#38bdf8', { size: 11 });
    notifyHud(state);
    return { ok: true, kind: 'dust' };
  }

  if (loot.kind === 'potion_hp' || loot.kind === 'potion_mp') {
    const pKey = loot.kind === 'potion_hp' ? 'hp' : 'mp';
    const cur = player.potions[pKey] || 0;
    if (cur >= MAX_POTION_STACK) {
      return { ok: false, reason: '药水已满' };
    }
    player.potions[pKey] = Math.min(MAX_POTION_STACK, cur + (loot.amount || 1));
    map.loots.splice(idx, 1);
    state.sound?.playPickup?.('potion');
    state.vfx?.spawnFloatingText(
      player.x,
      player.y - 24,
      pKey === 'hp' ? '+1 生命药水' : '+1 法力药水',
      pKey === 'hp' ? '#f87171' : '#60a5fa',
      { size: 11 }
    );
    notifyHud(state);
    return { ok: true, kind: loot.kind };
  }

  if (loot.kind === 'waystone') {
    player.currencies.waystones = (player.currencies.waystones || 0) + (loot.amount || 1);
    map.loots.splice(idx, 1);
    state.sound?.playPickup?.('waystone');
    state.vfx?.spawnFloatingText(player.x, player.y - 24, `+${loot.amount} 暗影符石`, '#c084fc', { size: 12 });
    notifyHud(state);
    return { ok: true, kind: 'waystone' };
  }

  if (loot.kind === 'abyss_seal') {
    player.currencies.abyssSeals = (player.currencies.abyssSeals || 0) + (loot.amount || 1);
    map.loots.splice(idx, 1);
    state.sound?.playPickup?.('abyss_seal');
    state.vfx?.spawnFloatingText(player.x, player.y - 24, `+${loot.amount} 深渊印记`, '#e879f9', { size: 13, isCrit: true });
    notifyHud(state);
    return { ok: true, kind: 'abyss_seal' };
  }

  if (loot.kind === 'item' && loot.item) {
    // Auto-salvage Common / Magic gear directly into Gold + Arcane Dust!
    const salvageMode = state.settings?.autoSalvageMode || 'off';
    const shouldAutoSalvage =
      (salvageMode === 'common' && loot.item.rarity === RARITY.COMMON) ||
      (salvageMode === 'magic' && (loot.item.rarity === RARITY.COMMON || loot.item.rarity === RARITY.MAGIC));

    if (shouldAutoSalvage) {
      const rInfo = RARITY_INFO[loot.item.rarity] || RARITY_INFO[RARITY.COMMON];
      const goldGain = Math.max(2, Math.round((loot.item.sellPrice || 8) * 0.45));
      const dustGain = rInfo.dustYield || 1;
      player.currencies.gold = (player.currencies.gold || 0) + goldGain;
      player.currencies.dust = (player.currencies.dust || 0) + dustGain;
      map.loots.splice(idx, 1);
      state.sound?.playPickup?.('gold');
      state.vfx?.spawnFloatingText(
        player.x,
        player.y - 24,
        `自动分解 +${goldGain}金 +${dustGain}尘`,
        '#7dd3fc',
        { size: 11 }
      );
      notifyHud(state);
      return { ok: true, kind: 'auto_salvage', gold: goldGain, dust: dustGain };
    }

    if ((player.backpack?.length || 0) >= getBackpackCapacity(player)) {
      state.vfx?.spawnFloatingText(player.x, player.y - 28, '背包已满', '#f87171', { size: 13 });
      notifyBanner(state, '背包已满！请清理、扩容或返回营地拆解/存放装备。', '#f87171');
      return { ok: false, reason: '背包已满' };
    }

    player.backpack.push(loot.item);
    map.loots.splice(idx, 1);
    state.sound?.playPickup?.('item');
    const col = RARITY_INFO[loot.item.rarity]?.color || '#f8fafc';
    state.vfx?.spawnFloatingText(player.x, player.y - 26, `获得 ${loot.item.name}`, col, { size: 12 });

    if (
      loot.item.rarity === RARITY.RARE ||
      loot.item.rarity === RARITY.SET ||
      loot.item.rarity === RARITY.UNIQUE
    ) {
      triggerBounty(state, 'collect_rare', 1, { rarity: loot.item.rarity });
    }

    notifyHud(state);
    return { ok: true, kind: 'item', item: loot.item };
  }

  return { ok: false, reason: '未知掉落物' };
}

/**
 * Picks up a specific ground loot entry by ID (used when clicking a ground loot label).
 */
export function pickupLootById(state, lootId) {
  const map = state?.map;
  const player = state?.player;
  if (!map?.loots || !player || player.dead) return { ok: false, reason: '无法拾取' };

  const idx = map.loots.findIndex((l) => l.id === lootId);
  if (idx === -1) return { ok: false, reason: '物品已不存在' };

  const loot = map.loots[idx];
  if (dist(player.x, player.y, loot.x, loot.y) > 260) {
    state.vfx?.spawnFloatingText(player.x, player.y - 26, '距离过远，请靠近拾取', '#94a3b8', { size: 12 });
    return { ok: false, reason: '距离过远' };
  }

  return collectLootEntry(state, idx);
}

// ============================================================================
// Destructible Props, Chests, Shrines & Interactables
// ============================================================================

function breakDestructibleProp(state, prop) {
  if (!prop || prop.broken || prop.kind !== 'destructible') return;
  prop.broken = true;
  prop.hp = 0;

  const preset = prop.propType === 'urn' || prop.propType === 'bone_pile' ? 'sparks' : 'wood';
  state.vfx?.spawnBurst(prop.x, prop.y, { preset, count: 10, radius: 6 });
  state.sound?.playHit?.(false);

  const player = state.player;
  const map = state.map;
  const lv = map?.monsterLevel || player?.level || 1;
  const mf = player?.derived?.magicFind || 0;
  const gf = player?.derived?.goldFind || 0;

  if (chance(0.45)) {
    const gold = Math.max(4, Math.round(randInt(6, 16) * (1 + lv * 0.14) * (1 + gf / 100)));
    spawnGroundLoot(state, prop.x, prop.y, {
      kind: 'gold',
      amount: gold,
      color: '#facc15',
      label: `${gold} 金币`,
      spread: 20,
    });
  }
  if (chance(0.14)) {
    const isHp = chance(0.6);
    spawnGroundLoot(state, prop.x, prop.y, {
      kind: isHp ? 'potion_hp' : 'potion_mp',
      amount: 1,
      color: isHp ? '#f87171' : '#60a5fa',
      label: isHp ? '生命药水' : '法力药水',
      spread: 22,
    });
  }
  if (chance(0.08 + mf * 0.00025)) {
    const item = generateItem({
      ilvl: lv,
      source: 'normal',
      magicFind: mf,
      classHint: player?.classId,
    });
    const info = RARITY_INFO[item.rarity] || RARITY_INFO[RARITY.COMMON];
    spawnGroundLoot(state, prop.x, prop.y, {
      kind: 'item',
      item,
      rarity: item.rarity,
      color: info.color,
      label: item.name,
      beamColor: info.beamColor,
      spread: 24,
    });
    state.sound?.playLootDrop?.(item.rarity);
  }

  triggerBounty(state, 'break_props', 1);
}

function damagePropsInCircle(state, cx, cy, radius) {
  const props = state?.map?.props;
  if (!props) return;
  for (const p of props) {
    if (p.kind !== 'destructible' || p.broken) continue;
    if (dist(cx, cy, p.x, p.y) <= radius + (p.radius || 13)) {
      breakDestructibleProp(state, p);
    }
  }
}

function damagePropsInArc(state, ox, oy, angle, range, arcWidth) {
  const props = state?.map?.props;
  if (!props) return;
  const halfArc = arcWidth * 0.5;
  for (const p of props) {
    if (p.kind !== 'destructible' || p.broken) continue;
    const d = dist(ox, oy, p.x, p.y);
    if (d > range + (p.radius || 13)) continue;
    if (d <= 22 || Math.abs(angleDiff(angleBetween(ox, oy, p.x, p.y), angle)) <= halfArc) {
      breakDestructibleProp(state, p);
    }
  }
}

function openChestProp(state, prop) {
  if (!prop || prop.opened) return;
  prop.opened = true;

  const player = state.player;
  const map = state.map;
  const lv = map?.monsterLevel || player?.level || 1;
  const tierNum = map?.tierInfo?.tier || 1;
  const mf = (player?.derived?.magicFind || 0) + (map?.dungeonDef?.mfBonus || 0) + (map?.tierInfo?.mfBonus || 0);
  const gf = player?.derived?.goldFind || 0;
  const isGold = Boolean(prop.isGold);

  state.vfx?.spawnBurst(prop.x, prop.y, { preset: 'gold', count: isGold ? 24 : 14, radius: 10 });
  state.vfx?.spawnRing(prop.x, prop.y, isGold ? 72 : 52, isGold ? '#facc15' : '#fbbf24', 0.45);
  state.sound?.playPickup?.('gold');

  const goldAmt = Math.round(
    randInt(isGold ? 55 : 22, isGold ? 110 : 48) * (1 + lv * 0.18) * (1 + (tierNum - 1) * 0.25) * (1 + gf / 100)
  );
  const itemCount = isGold ? randInt(1, 2) : (chance(0.75) ? 1 : 0);
  const items = [];
  for (let i = 0; i < itemCount; i++) {
    items.push(
      generateItem({
        ilvl: lv + (isGold ? 2 : 0),
        source: isGold ? 'chest_gold' : 'chest',
        magicFind: mf + (isGold ? 20 : 0),
        classHint: player?.classId,
      })
    );
  }

  let waystones = isGold && chance(0.45) ? 1 : !isGold && chance(0.15) ? 1 : 0;

  // Unique: Harlequin Crest (greed_fortune) bonus on chest open
  const greedUniq = player?.derived?.uniqueEffects?.greed_fortune;
  if (greedUniq && chance(greedUniq.params?.extraLootChance || 0.35)) {
    if (chance(0.5)) {
      waystones += 1;
    } else {
      items.push(
        generateItem({
          ilvl: lv + 1,
          source: isGold ? 'chest_gold' : 'chest',
          magicFind: mf,
          classHint: player?.classId,
        })
      );
    }
  }

  const potions = {
    hp: chance(isGold ? 0.65 : 0.3) ? 1 : 0,
    mp: chance(isGold ? 0.55 : 0.25) ? 1 : 0,
  };

  spawnDropBundle(state, prop.x, prop.y, { gold: goldAmt, items, potions, waystones, abyssSeals: 0 }, 38);
  triggerBounty(state, 'open_chests', 1);
  notifyHud(state);
}

function activateShrineProp(state, prop) {
  if (!prop || prop.used) return;
  prop.used = true;

  const player = state.player;
  const def = SHRINE_DEFS[prop.shrineType] || {
    shrineType: prop.shrineType,
    name: prop.name || '圣坛',
    description: prop.description || '',
    color: prop.color || '#facc15',
    duration: prop.duration || 25,
    healFull: Boolean(prop.healFull),
    stats: prop.stats || {},
  };

  addOrRefreshBuff(player, {
    id: def.shrineType,
    name: def.name,
    color: def.color,
    duration: def.duration,
    stats: def.stats,
  });

  if (def.healFull) {
    player.hp = player.derived.maxHp;
    player.mp = player.derived.maxMp;
    player.statuses = {};
  }

  state.vfx?.spawnRing(prop.x, prop.y, 110, def.color, 0.55, { fillColor: `${def.color}22` });
  state.vfx?.spawnBurst(prop.x, prop.y, { color: def.color, count: 24, speed: 120 });
  state.sound?.playLevelUp?.();
  notifyBanner(state, `激活 ${def.name}：${def.description}`, def.color);
  notifyHud(state);
}

/**
 * Returns the highest-priority interactable near the player for HUD `[F]` prompts.
 */
export function getNearestInteractable(state, maxDist = 96) {
  const map = state?.map;
  const player = state?.player;
  if (!map || !player || player.dead) return null;

  let best = null;
  let bestScore = Infinity;

  const consider = (type, obj, label, color, priorityBias = 0) => {
    const d = dist(player.x, player.y, obj.x, obj.y);
    const limit = Math.min(maxDist, obj.interactRadius || maxDist);
    if (d <= limit && d + priorityBias < bestScore) {
      bestScore = d + priorityBias;
      best = { type, obj, label, color, dist: d };
    }
  };

  for (const npc of map.npcs || []) {
    consider('npc', npc, `[F] ${npc.name}`, npc.color || '#facc15', -20);
  }
  for (const portal of map.portals || []) {
    const isAltar = portal.isAltar || portal.type === 'return_altar';
    const promptTxt = isAltar
      ? `[F] ${portal.label || '圣光回城祭坛'}`
      : `[F] ${portal.label || '进入传送门'}`;
    consider(isAltar ? 'return_altar' : 'portal', portal, promptTxt, portal.color || (isAltar ? '#fde047' : '#60a5fa'), isAltar ? -18 : -10);
  }
  for (const wp of map.waypoints || []) {
    consider('waypoint', wp, `[F] 地牢传送阵：${wp.name}`, '#38bdf8', -6);
  }
  for (const prop of map.props || []) {
    if (prop.kind === 'chest' && !prop.opened) {
      consider('chest', prop, `[F] 开启 ${prop.name}`, prop.isGold ? '#facc15' : '#fbbf24', 0);
    } else if (prop.kind === 'shrine' && !prop.used) {
      consider('shrine', prop, `[F] 激活 ${prop.name}`, prop.color || '#38bdf8', 0);
    }
  }
  for (const loot of map.loots || []) {
    if (dist(player.x, player.y, loot.x, loot.y) <= Math.min(maxDist, 92)) {
      consider('loot', loot, `[F] 拾取 ${loot.label}`, loot.color || '#f8fafc', 12);
    }
  }

  return best;
}

/**
 * Triggered by `[F]` or interacting with nearby NPC / Portal / Chest / Shrine / Loot.
 */
export function interactNearby(state) {
  const player = state?.player;
  const map = state?.map;
  if (!player || !map || player.dead) return false;

  const target = getNearestInteractable(state, 96);
  if (!target) return false;

  if (target.type === 'npc') {
    const npc = target.obj;
    if (npc.type === 'fountain' || npc.id === 'npc_fountain') {
      player.hp = player.derived.maxHp;
      player.mp = player.derived.maxMp;
      player.statuses = {};
      state.vfx?.spawnRing(player.x, player.y, 92, '#38bdf8', 0.55, { fillColor: 'rgba(56,189,248,0.16)' });
      state.vfx?.spawnBurst(player.x, player.y, { color: '#67e8f9', count: 22, speed: 95 });
      state.sound?.playPotion?.();
      notifyBanner(state, '圣愈圣泉恢复了你的全部生命与法力！', '#38bdf8');
      notifyHud(state);
      return true;
    }
    state.sound?.playUiClick?.();
    state.callbacks?.onOpenNpc?.(npc.type);
    return true;
  }

  if (target.type === 'return_altar') {
    state.sound?.playUiClick?.();
    if (state.callbacks?.onOpenAltar) {
      state.callbacks.onOpenAltar(target.obj);
    } else {
      state.callbacks?.onEnterPortal?.(target.obj);
    }
    return true;
  }

  if (target.type === 'waypoint') {
    const wp = target.obj;
    if (!wp.activated) {
      wp.activated = true;
      state.sound?.playWaypoint?.();
      state.vfx?.spawnRing(wp.x, wp.y, 76, '#38bdf8', 0.55, { fillColor: 'rgba(56,189,248,0.18)' });
      state.vfx?.spawnBurst(wp.x, wp.y, { color: '#67e8f9', count: 18, speed: 95 });
      notifyBanner(state, `✦ 已激活地牢传送阵：${wp.name}`, '#38bdf8');
      notifyHud(state);
    } else {
      state.sound?.playUiClick?.();
    }
    state.callbacks?.onOpenWaypoints?.(wp);
    return true;
  }

  if (target.type === 'portal') {
    state.sound?.playPortal?.();
    state.callbacks?.onEnterPortal?.(target.obj);
    return true;
  }

  if (target.type === 'chest') {
    openChestProp(state, target.obj);
    return true;
  }

  if (target.type === 'shrine') {
    activateShrineProp(state, target.obj);
    return true;
  }

  if (target.type === 'loot') {
    const idx = map.loots.findIndex((l) => l.id === target.obj.id);
    if (idx !== -1) {
      return collectLootEntry(state, idx).ok;
    }
  }

  return false;
}

// ============================================================================
// Damage Resolution & Unique/Set Combat Procs
// ============================================================================

function findNearestEnemy(map, x, y, maxRange, excludeIds = null) {
  let best = null;
  let bestD = maxRange;
  for (const m of map?.monsters || []) {
    if (m.dead) continue;
    if (excludeIds && excludeIds.has(m.id)) continue;
    const d = dist(x, y, m.x, m.y);
    if (d <= bestD) {
      bestD = d;
      best = m;
    }
  }
  return best;
}

function applyMonsterStatus(monster, statusKey, spec) {
  if (!monster || monster.dead) return;
  if (!monster.statuses) monster.statuses = {};

  // Bosses have 50% crowd-control duration reduction so they stay dangerous
  const ccMult = monster.isBoss && (statusKey === 'stun' || statusKey === 'freeze') ? 0.45 : 1.0;
  const dur = (spec.duration || 1.5) * ccMult;
  if (dur <= 0.1) return;

  const existing = monster.statuses[statusKey];
  if (existing) {
    existing.remaining = Math.max(existing.remaining, dur);
    if (spec.dps) existing.dps = Math.max(existing.dps || 0, spec.dps);
  } else {
    monster.statuses[statusKey] = {
      remaining: dur,
      dps: spec.dps || 0,
      tickTimer: 0.45,
      damageType: spec.damageType || DAMAGE_TYPE.PHYSICAL,
    };
  }
}

function spawnChainLightningArc(state, startX, startY, firstTarget, baseDmg, bounces, bounceRange, { isSkill = true, fromUnique = false } = {}) {
  const map = state.map;
  if (!map || !firstTarget || firstTarget.dead) return;

  const hitSet = new Set();
  let prevX = startX;
  let prevY = startY;
  let current = firstTarget;

  for (let b = 0; b < bounces && current; b++) {
    hitSet.add(current.id);
    state.vfx?.spawnLightning(prevX, prevY, current.x, current.y, {
      color: fromUnique ? '#7dd3fc' : '#fde047',
      lineWidth: b === 0 ? 3.5 : 2.5,
      duration: 0.24,
    });
    state.vfx?.spawnBurst(current.x, current.y, { preset: 'sparks', count: 7, radius: 5 });

    // Gentle falloff of 6% per bounce
    const bounceDmg = baseDmg * Math.pow(0.94, b);
    dealDamageToMonster(state, current, {
      rawDamage: bounceDmg,
      damageType: DAMAGE_TYPE.LIGHTNING,
      isSkill,
      canProcUnique: !fromUnique,
      knockback: 16,
      sourceX: prevX,
      sourceY: prevY,
    });

    prevX = current.x;
    prevY = current.y;

    // Prefer unhit target; if none left, jump to nearest other alive enemy
    let next = findNearestEnemy(map, prevX, prevY, bounceRange, hitSet);
    if (!next) {
      const onlySelf = new Set([current.id]);
      next = findNearestEnemy(map, prevX, prevY, bounceRange, onlySelf);
    }
    current = next;
  }
}

function triggerLightningRetaliate(state) {
  const player = state.player;
  const uniq = player?.derived?.uniqueEffects?.lightning_retaliate;
  if (!uniq || (player.lightningRetaliateCd || 0) > 0) return;

  const target = findNearestEnemy(state.map, player.x, player.y, uniq.params?.range || 180);
  if (!target) return;

  player.lightningRetaliateCd = uniq.params?.cooldown || 1.2;
  const dmg = getPrimaryDamageRoll(player, player.classId === CLASS_ID.ARCANIST) * (uniq.params?.dmgMult || 1.2);
  state.vfx?.spawnLightning(target.x, target.y - 120, target.x, target.y, {
    color: '#fde047',
    lineWidth: 4,
    duration: 0.26,
  });
  state.vfx?.spawnRing(target.x, target.y, 44, '#fde047', 0.25);
  state.sound?.playCast?.('lightning');
  dealDamageToMonster(state, target, {
    rawDamage: dmg,
    damageType: DAMAGE_TYPE.LIGHTNING,
    isSkill: true,
    canProcUnique: false,
  });
}

function triggerAstralMeteor(state, x, y) {
  const player = state.player;
  const dmg = (player.derived?.spellPower || 20) * 1.45;
  state.vfx?.spawnRing(x, y, 88, '#c084fc', 0.45, { fillColor: 'rgba(192, 132, 252, 0.22)' });
  state.vfx?.spawnBurst(x, y, { preset: 'arcane', count: 18, radius: 14 });
  state.vfx?.spawnBurst(x, y, { preset: 'fire', count: 12, radius: 10 });
  state.vfx?.addShake(5, 0.18);
  state.sound?.playCast?.('fire');

  for (const m of state.map?.monsters || []) {
    if (m.dead) continue;
    if (dist(x, y, m.x, m.y) <= 88 + m.radius) {
      dealDamageToMonster(state, m, {
        rawDamage: dmg,
        damageType: DAMAGE_TYPE.ARCANE,
        isSkill: true,
        canProcUnique: false,
      });
    }
  }
}

function handleMonsterDeath(state, monster, { wasCrit = false, wasFrozen = false } = {}) {
  if (!monster || monster.dead) return;
  monster.dead = true;
  monster.hp = 0;

  const map = state.map;
  const player = state.player;
  const derived = player.derived || {};
  const uniqueEffects = derived.uniqueEffects || {};

  if (map) map.killedCount = (map.killedCount || 0) + 1;
  if (state.stats) {
    state.stats.kills = (state.stats.kills || 0) + 1;
    if (monster.eliteTier === ELITE_TIER.CHAMPION || monster.eliteTier === ELITE_TIER.RARE) {
      state.stats.eliteKills = (state.stats.eliteKills || 0) + 1;
    }
    if (monster.isBoss) {
      state.stats.bossKills = (state.stats.bossKills || 0) + 1;
    }
  }

  // Death VFX & Audio
  const burstPreset =
    monster.biome === 'plague'
      ? 'ichor'
      : monster.biome === 'abyss'
        ? 'arcane'
        : monster.biome === 'ember'
          ? 'fire'
          : 'blood';
  state.vfx?.spawnBurst(monster.x, monster.y, {
    preset: burstPreset,
    count: monster.isBoss ? 48 : monster.eliteTier !== ELITE_TIER.NORMAL ? 20 : 12,
    radius: monster.radius * 0.6,
  });
  state.sound?.playEnemyDeath?.();

  // Life on Kill
  if ((derived.lifeOnKill || 0) > 0) {
    healPlayer(state, derived.lifeOnKill, { fromLeech: true, silent: true });
  }

  // Elite Death Affixes (Fire Enchanted / Cold Enchanted)
  if (monster.affixTags?.includes('death_explosion')) {
    state.hazards.push({
      id: nextId('haz'),
      fromPlayer: false,
      kind: 'death_fire_nova',
      x: monster.x,
      y: monster.y,
      radius: 82,
      delay: 0.7,
      timer: 0,
      duration: 0.75,
      tickTimer: 0,
      dmg: Math.round(monster.dmg * 1.45),
      damageType: DAMAGE_TYPE.FIRE,
      color: '#fb923c',
      triggered: false,
      ownerId: monster.id,
    });
    state.vfx?.spawnTelegraph(monster.x, monster.y, 82, 0.7, '#fb923c');
  }
  if (monster.affixTags?.includes('death_frost_nova')) {
    state.hazards.push({
      id: nextId('haz'),
      fromPlayer: false,
      kind: 'death_frost_nova',
      x: monster.x,
      y: monster.y,
      radius: 92,
      delay: 0.7,
      timer: 0,
      duration: 0.75,
      tickTimer: 0,
      dmg: Math.round(monster.dmg * 1.2),
      damageType: DAMAGE_TYPE.COLD,
      color: '#67e8f9',
      triggered: false,
      ownerId: monster.id,
      freezeDuration: 1.4,
    });
    state.vfx?.spawnTelegraph(monster.x, monster.y, 92, 0.7, '#67e8f9');
  }

  // Unique On-Kill Effects
  // 1. Venomfang Dirk: Poison Nova on kill
  if (uniqueEffects.poison_nova_on_kill) {
    const p = uniqueEffects.poison_nova_on_kill.params || {};
    const r = p.radius || 115;
    const novaDmg = getPrimaryDamageRoll(player, false) * (p.dmgMult || 1.1);
    state.vfx?.spawnRing(monster.x, monster.y, r, '#4ade80', 0.42, { fillColor: 'rgba(74,222,128,0.16)' });
    state.vfx?.spawnBurst(monster.x, monster.y, { preset: 'poison', count: 16, radius: 12 });
    for (const other of map?.monsters || []) {
      if (other.dead || other.id === monster.id) continue;
      if (dist(monster.x, monster.y, other.x, other.y) <= r + other.radius) {
        dealDamageToMonster(state, other, {
          rawDamage: novaDmg,
          damageType: DAMAGE_TYPE.POISON,
          isSkill: true,
          canProcUnique: false,
          onHitStatus: { key: 'chill', duration: p.slowDuration || 2.5 },
        });
      }
    }
  }

  // 2. Frostbite Spire: Frost Shatter on frozen/chilled kill
  if (uniqueEffects.frost_shatter_bonus && wasFrozen) {
    const p = uniqueEffects.frost_shatter_bonus.params || {};
    const r = p.shatterRadius || 95;
    const sDmg = (derived.spellPower || 20) * (p.shatterMult || 0.9);
    state.vfx?.spawnRing(monster.x, monster.y, r, '#67e8f9', 0.35, { fillColor: 'rgba(103,232,249,0.2)' });
    state.vfx?.spawnBurst(monster.x, monster.y, { preset: 'frost', count: 18, radius: 10 });
    state.sound?.playCast?.('cold');
    for (const other of map?.monsters || []) {
      if (other.dead || other.id === monster.id) continue;
      if (dist(monster.x, monster.y, other.x, other.y) <= r + other.radius) {
        dealDamageToMonster(state, other, {
          rawDamage: sDmg,
          damageType: DAMAGE_TYPE.COLD,
          isSkill: true,
          canProcUnique: false,
        });
      }
    }
  }

  // 3. Grimoire of Ash: Corpse Explosion
  if (uniqueEffects.corpse_explosion) {
    const p = uniqueEffects.corpse_explosion.params || {};
    if (chance(p.chance || 0.5)) {
      const r = p.radius || 110;
      const ceDmg = Math.max(15, Math.round(monster.maxHp * (p.hpPct || 0.28)));
      state.vfx?.spawnRing(monster.x, monster.y, r, '#ff7838', 0.4, { fillColor: 'rgba(255,120,56,0.2)' });
      state.vfx?.spawnBurst(monster.x, monster.y, { preset: 'fire', count: 22, radius: 12 });
      state.sound?.playCast?.('fire');
      for (const other of map?.monsters || []) {
        if (other.dead || other.id === monster.id) continue;
        if (dist(monster.x, monster.y, other.x, other.y) <= r + other.radius) {
          dealDamageToMonster(state, other, {
            rawDamage: ceDmg,
            damageType: DAMAGE_TYPE.FIRE,
            isSkill: true,
            canProcUnique: false,
          });
        }
      }
    }
  }

  // 4. Deadman's Quiver: Cooldown reduction on Elite/Boss or Crit kill
  if (uniqueEffects.cooldown_reset_kill && (wasCrit || monster.eliteTier !== ELITE_TIER.NORMAL)) {
    const red = uniqueEffects.cooldown_reset_kill.params?.cdrSeconds || 1.5;
    for (const key of Object.keys(player.cooldowns)) {
      player.cooldowns[key] = Math.max(0, player.cooldowns[key] - red);
    }
  }

  // 5. Eye of Nyxar: Soul Harvest stacking buff
  if (uniqueEffects.soul_harvest) {
    const p = uniqueEffects.soul_harvest.params || {};
    addOrRefreshBuff(player, {
      id: 'soul_harvest',
      name: '深渊噬魂',
      color: '#c084fc',
      duration: p.duration || 12.0,
      maxStacks: p.maxStacks || 15,
      addStacks: 1,
      stats: {
        dmgPct: Math.round((p.dmgPerStack || 0.03) * 100),
        magicFind: p.mfPerStack || 2,
      },
    });
  }

  // Experience & Level-Up (scaled by Dungeon Category XP multiplier: 2.4x in XP Dungeons!)
  const catXpMult = map?.categoryInfo?.bonuses?.xpMult || 1.0;
  const xpRes = grantXp(player, Math.max(1, Math.round((monster.xp || 10) * catXpMult)));
  if (xpRes.leveledUp) {
    state.sound?.playLevelUp?.();
    state.vfx?.spawnLevelUp(player.x, player.y, { target: player });
    const ptsText = `+${xpRes.statPointsGained} 属性点${xpRes.skillPointsGained > 0 ? `，+${xpRes.skillPointsGained} 技能点` : ''}`;
    notifyBanner(state, `等级提升！Lv.${xpRes.newLevel}（${ptsText}）`, '#fde047');
    if (xpRes.tierChanged) {
      notifyBanner(state, `步入 ${xpRes.tierInfo.label}：${xpRes.tierInfo.summary}`, xpRes.tierInfo.color);
    }
    state.callbacks?.onSave?.();
  }

  // Roll & Spawn Loot Drops
  const dungeonCtx = {
    dungeonDef: map?.dungeonDef,
    tierInfo: map?.tierInfo,
    categoryInfo: map?.categoryInfo,
    modifiers: map?.modifiers || [],
    classHint: player.classId,
  };
  const dropBundle = rollMonsterDrops(monster, dungeonCtx, derived);
  spawnDropBundle(state, monster.x, monster.y, dropBundle, monster.isBoss ? 52 : 28);

  // Bounty Events
  triggerBounty(state, 'kill_monsters', 1);
  if (map?.zoneType === ZONE_TYPE.OUTSKIRTS) {
    triggerBounty(state, 'slay_in_outskirts', 1);
  }
  const isEliteKill = monster.eliteTier === ELITE_TIER.CHAMPION || monster.eliteTier === ELITE_TIER.RARE;
  if (isEliteKill) {
    triggerBounty(state, 'kill_elites', 1);
  }

  // Outskirts Main Quest Trial Progress -> spawns Return-to-Town Altar on completion!
  if (map?.mainQuest && map.mainQuest.kind === 'outskirts_trial' && !map.mainQuest.completed) {
    const mq = map.mainQuest;
    mq.killProgress = Math.min(mq.killTarget, (mq.killProgress || 0) + 1);
    if (isEliteKill) {
      mq.eliteProgress = Math.min(mq.eliteTarget, (mq.eliteProgress || 0) + 1);
    }
    if (mq.killProgress >= mq.killTarget && mq.eliteProgress >= mq.eliteTarget) {
      spawnMainQuestReturnAltar(state, monster.x, monster.y, '荒野主线试炼已完成！');
    }
    notifyHud(state);
  }

  // Boss Victory Celebration & Main Quest Return Altar!
  if (monster.isBoss && map && !map.bossDefeated) {
    map.bossDefeated = true;
    state.vfx?.triggerHitstop(0.075);
    state.vfx?.addShake(13, 0.55);
    state.vfx?.spawnRing(monster.x, monster.y, 185, '#facc15', 0.85, { fillColor: 'rgba(250,204,21,0.2)' });
    state.vfx?.spawnBurst(monster.x, monster.y, { preset: 'levelup', count: 44, radius: 22 });

    if (state.stats) {
      state.stats.dungeonsCleared = (state.stats.dungeonsCleared || 0) + 1;
    }

    triggerBounty(state, 'kill_boss', 1);
    triggerBounty(state, 'clear_dungeon', 1);

    // Unlock next difficulty tier!
    const clearedTier = map.tierInfo?.tier || 1;
    const prevUnlocked = Math.max(state.highestTierUnlocked || 1, state.maxUnlockedTier || 1);
    let tierUnlockMsg = '';
    if (clearedTier >= prevUnlocked && prevUnlocked < DIFFICULTY_TIERS.length) {
      const nextTier = clearedTier + 1;
      state.highestTierUnlocked = nextTier;
      state.maxUnlockedTier = nextTier;
      const nextTierDef = DIFFICULTY_TIERS[nextTier - 1];
      tierUnlockMsg = ` · 已解锁新难度【${nextTierDef?.name || nextTier}】`;
    }

    spawnMainQuestReturnAltar(
      state,
      monster.x,
      monster.y,
      `秘境主线完成！击溃【${monster.name}】${tierUnlockMsg}`
    );
    state.callbacks?.onSave?.();
  }

  // Clear Target HUD if this was the targeted monster
  if (state.targetMonster && state.targetMonster.id === monster.id) {
    state.targetMonsterTimer = 0.6;
  }

  notifyHud(state);
}

/**
 * Deals damage from the player to a monster with crits, elemental scaling,
 * unique/set effects, status effects, lifesteal, hit flash, and floating combat text.
 */
export function dealDamageToMonster(state, monster, opts = {}) {
  const player = state.player;
  if (!monster || monster.dead || !player) return 0;

  const derived = player.derived || {};
  const uniqueEffects = derived.uniqueEffects || {};
  const dmgType = opts.damageType || DAMAGE_TYPE.PHYSICAL;
  const canProcUnique = opts.canProcUnique !== false;
  const isSkill = Boolean(opts.isSkill);

  let dmg = Math.max(1, opts.rawDamage || 1);

  // Add flat elemental bonus on attacks/skills (not on DoT ticks)
  if (!opts.isDot) {
    dmg += getElementalBonus(player, dmgType) * (opts.elemScale ?? 0.6);
  }

  // Monster status checks
  const isChilledOrFrozen = Boolean(monster.statuses?.chill || monster.statuses?.freeze);

  // Unique: Doombringer (boss_slayer) +35% vs Elite/Boss, guaranteed crit below 30% HP
  let forcedCrit = Boolean(opts.forcedCrit);
  if (uniqueEffects.boss_slayer) {
    const p = uniqueEffects.boss_slayer.params || {};
    if (monster.eliteTier !== ELITE_TIER.NORMAL) {
      dmg *= 1 + (p.eliteBossMult || 0.35);
    }
    if (monster.hp / monster.maxHp <= (p.executeThreshold || 0.3)) {
      forcedCrit = true;
    }
  }

  // Unique: Frostbite Spire (frost_shatter_bonus) +45% vs chilled/frozen
  if (uniqueEffects.frost_shatter_bonus && isChilledOrFrozen) {
    dmg *= 1 + (uniqueEffects.frost_shatter_bonus.params?.chilledDmgBonus || 0.45);
  }

  // Buff: Shadow Clone Crit (next attack guaranteed crit + bonus crit dmg)
  let extraCritDmg = 0;
  const shadowCritBuff = !opts.isDot ? getBuff(player, 'shadow_clone_crit') : null;
  if (shadowCritBuff) {
    forcedCrit = true;
    extraCritDmg += shadowCritBuff.meta?.bonusCritDmg || 40;
    removeBuff(player, 'shadow_clone_crit');
  }

  // Crit Roll
  const critChance = (derived.critChance || 5) / 100;
  const isCrit = !opts.isDot && (forcedCrit || chance(critChance));
  if (isCrit) {
    const critMult = ((derived.critDmg || 150) + extraCritDmg) / 100;
    dmg *= critMult;
  }

  // Monster Damage Reduction (e.g., Shielded elite affix) + Level-Gap Suppression!
  let monDr = monster.dmgReduction || 0;
  if (monster.shieldActiveTimer > 0) {
    monDr = Math.min(0.7, monDr + 0.4);
  }
  dmg *= 1 - monDr;

  // Cross-level difficulty penalty: attacking monsters far above player level deals glancing reduced damage!
  const levelGap = Math.max(0, (monster.level || 1) - (player.level || 1) - 2);
  const levelSuppressMult = levelGap > 0 ? clamp(1 - levelGap * 0.045, 0.22, 1.0) : 1.0;
  dmg *= levelSuppressMult;

  // Final rounded damage
  const finalDmg = Math.max(1, Math.round(dmg));
  const wasFrozen = Boolean(monster.statuses?.freeze || monster.statuses?.chill);

  // Unique: Dracul's Claws (execute_low_hp) executes non-boss below 20% HP
  let executed = false;
  if (
    canProcUnique &&
    !opts.isDot &&
    !monster.isBoss &&
    uniqueEffects.execute_low_hp &&
    (monster.hp - finalDmg) / monster.maxHp <= (uniqueEffects.execute_low_hp.params?.threshold || 0.2)
  ) {
    executed = true;
    monster.hp = 0;
    const healAmt = (derived.maxHp || 100) * (uniqueEffects.execute_low_hp.params?.healPct || 0.1);
    healPlayer(state, healAmt, { fromLeech: true });
    state.vfx?.spawnFloatingText(monster.x, monster.y - monster.radius - 18, '斩杀!', '#ef4444', {
      isCrit: true,
      size: 15,
    });
  } else {
    monster.hp = Math.max(0, monster.hp - finalDmg);
  }

  monster.flashTimer = 0.11;
  monster.aiState = 'aggro';

  if (state.stats) {
    state.stats.totalDamageDealt = (state.stats.totalDamageDealt || 0) + finalDmg;
  }

  // Update Target Monster for Top HUD bar (prioritize Boss/Elite, or any hit monster)
  if (
    !state.targetMonster ||
    state.targetMonster.dead ||
    monster.isBoss ||
    monster.eliteTier !== ELITE_TIER.NORMAL ||
    state.targetMonster.eliteTier === ELITE_TIER.NORMAL
  ) {
    state.targetMonster = monster;
    state.targetMonsterTimer = TARGET_DECAY_SECONDS;
  }

  // Knockback
  if (opts.knockback && !monster.isBoss) {
    const kbResist = monster.eliteTier !== ELITE_TIER.NORMAL ? 0.55 : 1.0;
    const srcX = opts.sourceX ?? player.x;
    const srcY = opts.sourceY ?? player.y;
    const ang = angleBetween(srcX, srcY, monster.x, monster.y);
    const kbDist = opts.knockback * kbResist;
    const res = resolveCircleTileCollision(
      state.map,
      monster.x + Math.cos(ang) * kbDist,
      monster.y + Math.sin(ang) * kbDist,
      monster.radius
    );
    monster.x = res.x;
    monster.y = res.y;
  }

  // Apply explicit on-hit status
  if (opts.onHitStatus && !monster.dead && monster.hp > 0) {
    applyMonsterStatus(monster, opts.onHitStatus.key, opts.onHitStatus);
  }

  // Unique: Frostburn Gauntlets (frost_armor_aura) 25% chance to freeze on any hit
  if (canProcUnique && !opts.isDot && uniqueEffects.frost_armor_aura && monster.hp > 0) {
    const p = uniqueEffects.frost_armor_aura.params || {};
    if (chance(p.freezeChance || 0.25)) {
      applyMonsterStatus(monster, 'freeze', { duration: p.freezeDuration || 1.5 });
    }
  }

  // Lifesteal & Manasteal (Diablo II Hell-style effectiveness reduction + per-hit cap to prevent AFK face-tanking!)
  if (!opts.isDot) {
    if ((derived.lifeSteal || 0) > 0) {
      const targetLeechEff = monster.isBoss ? 0.25 : monster.eliteTier !== ELITE_TIER.NORMAL ? 0.45 : 0.72;
      const rawLeech = finalDmg * (derived.lifeSteal / 100) * targetLeechEff * levelSuppressMult;
      const cappedLeech = Math.min(rawLeech, (derived.maxHp || 100) * 0.045);
      if (cappedLeech >= 1) {
        healPlayer(state, cappedLeech, { fromLeech: true, silent: true });
      }
    }
    if ((derived.manaSteal || 0) > 0) {
      const rawMana = finalDmg * (derived.manaSteal / 100) * 0.65;
      player.mp = Math.min(derived.maxMp, player.mp + Math.min(rawMana, (derived.maxMp || 60) * 0.08));
    }
  }

  // Floating Damage Text & Visceral Impact VFX
  const textColor = isCrit ? DAMAGE_COLORS.crit : DAMAGE_COLORS[dmgType] || '#f8fafc';
  const label = isCrit ? `暴击 ${formatNumber(finalDmg)}!` : formatNumber(finalDmg);
  state.vfx?.spawnFloatingText(
    monster.x + randFloat(-8, 8),
    monster.y - monster.radius - 8,
    label,
    textColor,
    {
      isCrit,
      size: isCrit ? 19 : opts.isDot ? 11 : 15,
    }
  );

  if (!opts.isDot) {
    // Squash-and-stretch hit jolt on monster
    monster.hitScaleTimer = isCrit ? 0.17 : 0.12;
    const hitAng =
      typeof opts.sourceX === 'number' && typeof opts.sourceY === 'number'
        ? angleBetween(opts.sourceX, opts.sourceY, monster.x, monster.y)
        : randFloat(0, Math.PI * 2);

    const impactPreset =
      dmgType === DAMAGE_TYPE.FIRE
        ? 'fire'
        : dmgType === DAMAGE_TYPE.COLD
          ? 'frost'
          : dmgType === DAMAGE_TYPE.LIGHTNING
            ? 'sparks'
            : dmgType === DAMAGE_TYPE.POISON
              ? 'poison'
              : dmgType === DAMAGE_TYPE.ARCANE
                ? 'arcane'
                : 'blood';
    state.vfx?.spawnBurst(monster.x, monster.y, {
      preset: impactPreset,
      count: isCrit ? 16 : 9,
      radius: 5,
      angle: hitAng,
      spread: 1.5,
    });
    // Crisp cross-slash impact flash + punch ring right on the hit point!
    state.vfx?.spawnHitCross?.(monster.x, monster.y - 4, hitAng + randFloat(-0.35, 0.35), textColor, isCrit);
    state.vfx?.spawnRing(monster.x, monster.y, isCrit ? 34 : 20, isCrit ? '#fde047' : textColor, isCrit ? 0.22 : 0.15, {
      lineWidth: isCrit ? 3 : 2,
    });
    state.sound?.playHit?.(isCrit);

    // Visceral micro-hitstop + camera punch on every direct blow!
    if (isCrit) {
      state.vfx?.addShake(monster.isBoss ? 6.5 : 4.8, 0.15);
      state.vfx?.triggerHitstop(monster.isBoss ? 0.042 : 0.035);
    } else {
      state.vfx?.addShake(opts.isSkill ? 3.0 : 2.1, 0.08);
      if (!monster.isBoss || opts.isSkill) {
        state.vfx?.triggerHitstop(0.016);
      }
    }
  }

  // Unique On-Hit & On-Crit Procs
  if (canProcUnique && !opts.isDot) {
    // Bloodfang Helm: Vampiric Frenzy stack on hit
    if (uniqueEffects.vampiric_frenzy) {
      const p = uniqueEffects.vampiric_frenzy.params || {};
      addOrRefreshBuff(player, {
        id: 'vampiric_frenzy',
        name: '嗜血狂潮',
        color: '#ef4444',
        duration: p.duration || 4.0,
        maxStacks: p.maxStacks || 8,
        addStacks: 1,
        stats: {
          attackSpeed: p.aspdPerStack || 4,
          lifeSteal: p.leechPerStack || 1,
        },
      });
    }

    // Thunderfury Edge: Chain Lightning proc on hit
    if (uniqueEffects.chain_proc_on_hit && monster.hp > 0) {
      const p = uniqueEffects.chain_proc_on_hit.params || {};
      if (chance(p.chance || 0.28)) {
        const procDmg = getPrimaryDamageRoll(player, false) * (p.dmgMult || 0.75);
        spawnChainLightningArc(
          state,
          player.x,
          player.y,
          monster,
          procDmg,
          p.bounces || 4,
          p.range || 170,
          { isSkill: true, fromUnique: true }
        );
      }
    }

    // Crimson Reaver: Blood Nova on crit
    if (isCrit && uniqueEffects.blood_nova_on_crit && (player.bloodNovaCd || 0) <= 0) {
      const p = uniqueEffects.blood_nova_on_crit.params || {};
      if (chance(p.chance || 0.35)) {
        player.bloodNovaCd = p.cooldown || 0.8;
        const r = p.radius || 105;
        const bDmg = getPrimaryDamageRoll(player, false) * (p.dmgMult || 0.85);
        state.vfx?.spawnRing(monster.x, monster.y, r, '#dc2626', 0.38, { fillColor: 'rgba(220,38,38,0.18)' });
        state.vfx?.spawnBurst(monster.x, monster.y, { preset: 'blood', count: 16, radius: 10 });
        healPlayer(state, (derived.maxHp || 100) * (p.healPct || 0.04), { fromLeech: true });
        for (const other of state.map?.monsters || []) {
          if (other.dead || other.id === monster.id) continue;
          if (dist(monster.x, monster.y, other.x, other.y) <= r + other.radius) {
            dealDamageToMonster(state, other, {
              rawDamage: bDmg,
              damageType: DAMAGE_TYPE.PHYSICAL,
              isSkill: true,
              canProcUnique: false,
            });
          }
        }
      }
    }

    // Band of Stormlord: Lightning Retaliate on crit
    if (isCrit && uniqueEffects.lightning_retaliate) {
      triggerLightningRetaliate(state);
    }

    // Set 3-Piece: Astral Sage (Spell Crits call down Astral Meteor)
    if (isCrit && isSkill && uniqueEffects.set_astral_sage_3pc && (dmgType !== DAMAGE_TYPE.PHYSICAL || player.classId === CLASS_ID.ARCANIST)) {
      triggerAstralMeteor(state, monster.x, monster.y);
    }
  }

  // Check Death
  if (monster.hp <= 0 && !monster.dead) {
    handleMonsterDeath(state, monster, { wasCrit: isCrit || executed, wasFrozen });
  }

  return finalDmg;
}

/**
 * Deals incoming enemy damage to the player with invuln, dodge, block, armor/res,
 * shield absorption, mana-shield unique, thorns/lightning retaliation, and death check.
 */
function dealDamageToPlayer(state, rawDmg, damageType = DAMAGE_TYPE.PHYSICAL, attacker = null) {
  const player = state.player;
  if (!player || player.dead) return 0;
  if (state.map?.zoneType === ZONE_TYPE.TOWN) return 0;
  if ((player.invulnTimer || 0) > 0) return 0;

  const derived = player.derived || {};
  const uniqueEffects = derived.uniqueEffects || {};

  // 1. Dodge Roll
  if (chance((derived.dodge || 0) / 100)) {
    state.vfx?.spawnFloatingText(player.x, player.y - 24, '闪避', DAMAGE_COLORS.dodge, { size: 12 });
    // Unique: Shroud of Shadows (shadow_clone_crit) next attack guaranteed crit
    if (uniqueEffects.shadow_clone_crit) {
      const p = uniqueEffects.shadow_clone_crit.params || {};
      addOrRefreshBuff(player, {
        id: 'shadow_clone_crit',
        name: '幻影反击',
        color: '#a855f7',
        duration: p.buffDuration || 4.0,
        stats: {},
        meta: { bonusCritDmg: p.bonusCritDmg || 40 },
      });
    }
    return 0;
  }

  // 2. Block Roll (reduces damage by 50%)
  let dmg = Math.max(1, rawDmg);
  let blocked = false;
  if ((derived.blockChance || 0) > 0 && chance(derived.blockChance / 100)) {
    blocked = true;
    dmg *= 0.5;
    state.vfx?.spawnFloatingText(player.x, player.y - 28, '格挡', '#93c5fd', { size: 12 });
  }

  // 3. Mitigation (Attacker-level armor penetration + over-level crushing damage!)
  const attackerLv = attacker?.level || state.map?.monsterLevel || player.level || 1;
  const overLvGap = Math.max(0, attackerLv - (player.level || 1) - 2);
  if (overLvGap > 0) {
    // Monsters far above player level deal heavy crushing damage so under-leveled face-tanking is lethal!
    dmg *= 1 + Math.min(1.45, overLvGap * 0.08);
  }

  const armor = derived.armor || 0;
  const vsAttackerArmorDr = (armor / (armor + 180 + attackerLv * 38)) * 100;
  const effDrPct = clamp(vsAttackerArmorDr + (derived.flatDmgReduction || 0), 0, 65) / 100;
  const resPct = (derived.allRes || 0) / 100;
  if (damageType === DAMAGE_TYPE.PHYSICAL) {
    dmg *= 1 - effDrPct;
  } else {
    dmg *= (1 - resPct) * (1 - effDrPct * 0.30);
  }

  // Player cursed status increases damage taken by 20%
  if (player.statuses?.cursed) {
    dmg *= 1.2;
  }

  let remaining = Math.max(1, Math.round(dmg));

  // 4. Unique: Robe of Starlight (mana_shield_surge) absorbs 30% with MP
  if (uniqueEffects.mana_shield_surge && player.mp > 0) {
    const absorbPct = uniqueEffects.mana_shield_surge.params?.manaAbsorbPct || 0.3;
    const mpAbsorb = Math.min(player.mp, Math.round(remaining * absorbPct));
    if (mpAbsorb > 0) {
      player.mp -= mpAbsorb;
      remaining = Math.max(0, remaining - mpAbsorb);
    }
  }

  // 5. Absorb with player.shield first
  if (remaining > 0 && (player.shield || 0) > 0) {
    const absorbed = Math.min(player.shield, remaining);
    player.shield -= absorbed;
    remaining -= absorbed;
  }

  // 6. Apply HP damage
  if (remaining > 0) {
    player.hp = Math.max(0, player.hp - remaining);
    player.hitFlashTimer = 0.14;
    state.vfx?.spawnFloatingText(player.x, player.y - 20, `-${remaining}`, DAMAGE_COLORS.enemyHit, {
      size: remaining > (derived.maxHp || 100) * 0.16 ? 15 : 13,
    });
    state.vfx?.spawnBurst(player.x, player.y, { preset: 'blood', count: 7, radius: 5 });
    state.vfx?.addShake(blocked ? 2.5 : 5.5, 0.16);
    state.sound?.playPlayerHurt?.();
  }

  // 7. Attacker Elite Affix On-Hit Effects
  if (attacker && !attacker.dead) {
    if (attacker.affixTags?.includes('vampiric') && remaining > 0) {
      const heal = Math.max(3, Math.round(remaining * (attacker.lifeSteal || 0.3)));
      attacker.hp = Math.min(attacker.maxHp, attacker.hp + heal);
      state.vfx?.spawnFloatingText(attacker.x, attacker.y - attacker.radius - 8, `+${heal}`, '#f43f5e', { size: 11 });
    }
    if (attacker.affixTags?.includes('chill_on_hit')) {
      player.statuses.chill = { remaining: 2.0 };
    }
    if (attacker.affixTags?.includes('apply_curse')) {
      player.statuses.cursed = { remaining: 4.0 };
      state.vfx?.spawnFloatingText(player.x, player.y - 32, '受到诅咒!', '#a3e635', { size: 11 });
    }
  }

  // 8. Unique Defensive Retaliations
  // Stormshield Bulwark: Thorns Retaliate
  if (uniqueEffects.thorns_retaliate && attacker && !attacker.dead) {
    const p = uniqueEffects.thorns_retaliate.params || {};
    const thornsDmg = Math.max(10, Math.round((derived.armor || 20) * (p.armorReflectMult || 2.2)));
    state.vfx?.spawnLightning(player.x, player.y, attacker.x, attacker.y, { color: '#60a5fa', duration: 0.18 });
    dealDamageToMonster(state, attacker, {
      rawDamage: thornsDmg,
      damageType: DAMAGE_TYPE.LIGHTNING,
      isSkill: false,
      canProcUnique: false,
      onHitStatus: chance(p.stunChance || 0.25) ? { key: 'stun', duration: p.stunDuration || 1.2 } : null,
    });
  }

  // Band of Stormlord: Lightning Retaliate on hurt
  if (uniqueEffects.lightning_retaliate) {
    triggerLightningRetaliate(state);
  }

  // 9. Check Player Death
  if (player.hp <= 0) {
    player.hp = 0;
    player.dead = true;
    player.dashState = null;
    player.whirlwindState = null;
    state.vfx?.spawnBurst(player.x, player.y, { preset: 'blood', count: 28, radius: 10 });
    state.vfx?.addShake(10, 0.4);
    state.callbacks?.onPlayerDeath?.();
  }

  notifyHud(state);
  return remaining;
}

// ============================================================================
// Player Primary Attack, 12 Active Class Skills & Potions
// ============================================================================

function spawnPlayerProjectile(state, spec) {
  if (!Array.isArray(state.projectiles)) state.projectiles = [];
  const proj = {
    id: nextId('proj'),
    fromPlayer: true,
    x: spec.x,
    y: spec.y,
    vx: Math.cos(spec.angle) * spec.speed,
    vy: Math.sin(spec.angle) * spec.speed,
    radius: spec.radius || 6,
    dmg: spec.dmg,
    damageType: spec.damageType || DAMAGE_TYPE.PHYSICAL,
    color: spec.color || '#f8fafc',
    life: spec.life || 1.2,
    maxLife: spec.life || 1.2,
    pierce: spec.pierce || 0,
    hitIds: new Set(),
    onHitStatus: spec.onHitStatus || null,
    aoeRadius: spec.aoeRadius || 0,
    spriteType: spec.spriteType || 'arrow',
    knockback: spec.knockback || 12,
    isSkill: Boolean(spec.isSkill),
    manaOnHit: spec.manaOnHit || 0,
    homing: Boolean(spec.homing),
    speed: spec.speed,
    elemScale: spec.elemScale ?? 0.6,
  };
  state.projectiles.push(proj);
  return proj;
}

function maybeProcDoubleProjectile(state, originX, originY, angle, baseDmg, damageType, isSkill) {
  const player = state.player;
  const uniq = player?.derived?.uniqueEffects?.double_projectile;
  if (!uniq) return;
  const p = uniq.params || {};
  if (!chance(p.chance || 0.4)) return;

  spawnPlayerProjectile(state, {
    x: originX,
    y: originY,
    angle: angle + randFloat(-0.14, 0.14),
    speed: 540,
    radius: 6,
    dmg: baseDmg * 0.85,
    damageType,
    color: '#67e8f9',
    life: 1.1,
    pierce: 0,
    spriteType: 'arrow',
    knockback: p.knockback || 45,
    isSkill,
    homing: true,
  });
}

function spawnNightHunterShadowArrow(state, angle, baseDmg) {
  const player = state.player;
  spawnPlayerProjectile(state, {
    x: player.x,
    y: player.y,
    angle: angle + randFloat(-0.22, 0.22),
    speed: 520,
    radius: 7,
    dmg: baseDmg * 1.1,
    damageType: DAMAGE_TYPE.ARCANE,
    color: '#c084fc',
    life: 1.3,
    pierce: 1,
    spriteType: 'arcane_bolt',
    knockback: 22,
    isSkill: true,
    homing: true,
  });
}

function triggerAshenWrathShockwave(state, x, y, mult = 0.8) {
  const player = state.player;
  const r = 104;
  const dmg = getPrimaryDamageRoll(player, false) * mult;
  state.vfx?.spawnRing(x, y, r, '#ff7838', 0.36, { fillColor: 'rgba(255,120,56,0.16)' });
  state.vfx?.spawnBurst(x, y, { preset: 'fire', count: 12, radius: 14 });
  for (const m of state.map?.monsters || []) {
    if (m.dead) continue;
    if (dist(x, y, m.x, m.y) <= r + m.radius) {
      dealDamageToMonster(state, m, {
        rawDamage: dmg,
        damageType: DAMAGE_TYPE.FIRE,
        isSkill: true,
        canProcUnique: false,
      });
    }
  }
}

/**
 * Fires the player's class primary attack toward `aimAngle`.
 */
export function usePrimaryAttack(state, aimAngle) {
  const player = state?.player;
  const map = state?.map;
  if (!player || !map || player.dead) return false;
  ensurePlayerRuntime(player);

  if (player.attackCooldown > 0) return false;
  if (player.dashState) return false;
  if (player.whirlwindState) return false;

  const aspd = player.derived?.attackSpeed || 1.1;
  player.attackCooldown = Math.max(0.16, 1 / aspd);
  player.attackAnimTimer = 0.22;
  player.attackAnimDuration = 0.22;
  player.attackAnimAngle = aimAngle;
  player.attackAnimKind = player.classId;
  player.swingSide = -(player.swingSide || 1);
  player.facingAngle = aimAngle;
  player.facingLeft = Math.cos(aimAngle) < 0;

  if (player.classId === CLASS_ID.BERSERKER) {
    // Wide melee cleave arc + crisp forward lunge & ground hitbox flash
    const range = 68;
    const arc = 2.0; // ~115 deg
    const lunge = resolveCircleTileCollision(
      map,
      player.x + Math.cos(aimAngle) * 8,
      player.y + Math.sin(aimAngle) * 8,
      PLAYER_RADIUS
    );
    player.x = lunge.x;
    player.y = lunge.y;

    state.vfx?.spawnSlash(player.x, player.y, aimAngle, {
      radius: range - 8,
      arc,
      color: '#ffffff',
      colorSecondary: '#ef4444',
      lineWidth: 10,
      duration: 0.20,
    });
    state.vfx?.addShake(1.6, 0.06);
    state.sound?.playSwing?.(false);

    const halfArc = arc * 0.5;
    for (const m of map.monsters || []) {
      if (m.dead) continue;
      const d = dist(player.x, player.y, m.x, m.y);
      if (d > range + m.radius) continue;
      if (d <= 26 || Math.abs(angleDiff(angleBetween(player.x, player.y, m.x, m.y), aimAngle)) <= halfArc) {
        dealDamageToMonster(state, m, {
          rawDamage: getPrimaryDamageRoll(player, false),
          damageType: DAMAGE_TYPE.PHYSICAL,
          isSkill: false,
          knockback: 30,
          sourceX: player.x,
          sourceY: player.y,
        });
      }
    }
    damagePropsInArc(state, player.x, player.y, aimAngle, range, arc);
    return true;
  }

  if (player.classId === CLASS_ID.RANGER) {
    const baseDmg = getPrimaryDamageRoll(player, false);
    const ox = player.x + Math.cos(aimAngle) * 14;
    const oy = player.y + Math.sin(aimAngle) * 14;
    spawnPlayerProjectile(state, {
      x: ox,
      y: oy,
      angle: aimAngle,
      speed: 560,
      radius: 6,
      dmg: baseDmg,
      damageType: DAMAGE_TYPE.PHYSICAL,
      color: '#fef08a',
      life: 1.05,
      pierce: 0,
      spriteType: 'arrow',
      knockback: 20,
      isSkill: false,
    });
    maybeProcDoubleProjectile(state, ox, oy, aimAngle, baseDmg, DAMAGE_TYPE.PHYSICAL, false);
    state.vfx?.spawnBurst(ox, oy, { preset: 'sparks', count: 5, angle: aimAngle, spread: 0.55 });
    state.vfx?.addShake(1.0, 0.05);
    state.sound?.playArrow?.();
    return true;
  }

  // Arcanist: glowing arcane bolt with slight splash & mana recovery on hit
  const baseDmg = getPrimaryDamageRoll(player, true) * 0.92;
  const ox = player.x + Math.cos(aimAngle) * 15;
  const oy = player.y + Math.sin(aimAngle) * 15;
  spawnPlayerProjectile(state, {
    x: ox,
    y: oy,
    angle: aimAngle,
    speed: 460,
    radius: 7,
    dmg: baseDmg,
    damageType: DAMAGE_TYPE.ARCANE,
    color: '#c084fc',
    life: 1.1,
    pierce: 0,
    aoeRadius: 38,
    spriteType: 'arcane_bolt',
    knockback: 14,
    isSkill: false,
    manaOnHit: 5,
  });
  maybeProcDoubleProjectile(state, ox, oy, aimAngle, baseDmg, DAMAGE_TYPE.ARCANE, false);
  state.vfx?.spawnBurst(ox, oy, { preset: 'arcane', count: 6, angle: aimAngle, spread: 0.65 });
  state.vfx?.addShake(1.1, 0.05);
  state.sound?.playCast?.('arcane');
  return true;
}

/**
 * Triggers active class skill by slot index (0..3 or 1..4 — accepts 0-based `0,1,2,3` cleanly!).
 * If caller passes slot 1..4 via skill.slot, we support both: 0..3 indexes activeSkills[slotIndex].
 */
export function useClassSkill(state, slotIndex, aimX, aimY) {
  const player = state?.player;
  const map = state?.map;
  if (!player || !map || player.dead) return false;
  ensurePlayerRuntime(player);

  const cls = CLASSES[player.classId];
  if (!cls) return false;
  const activeSkills = cls.skills.filter((s) => s.type === 'active');
  const skill = activeSkills[slotIndex];
  if (!skill) return false;

  const rank = player.skillLevels?.[skill.id] || 0;
  if (rank <= 0) return false;

  if ((player.cooldowns[skill.id] || 0) > 0) return false;
  if (player.dashState) return false;

  const manaCost = skill.manaCost || 0;
  if (player.mp < manaCost) {
    state.vfx?.spawnFloatingText(player.x, player.y - 26, '法力不足', '#60a5fa', { size: 12 });
    return false;
  }

  const targetX = typeof aimX === 'number' ? aimX : player.x + Math.cos(player.facingAngle) * 120;
  const targetY = typeof aimY === 'number' ? aimY : player.y + Math.sin(player.facingAngle) * 120;
  const aimAngle = angleBetween(player.x, player.y, targetX, targetY);
  player.facingAngle = aimAngle;
  player.facingLeft = Math.cos(aimAngle) < 0;

  // Check Arcane Echo (Stone of Jordan) bonus on next skill cast
  let skillDmgBoost = 1.0;
  const echoBuff = getBuff(player, 'arcane_echo');
  if (echoBuff) {
    skillDmgBoost += echoBuff.meta?.nextSkillBonus || 0.3;
    removeBuff(player, 'arcane_echo');
  }

  // Pay Mana & Check Arcane Echo proc
  const uniqueEffects = player.derived?.uniqueEffects || {};
  let refundedMana = false;
  if (uniqueEffects.arcane_echo && chance(uniqueEffects.arcane_echo.params?.chance || 0.25)) {
    refundedMana = true;
    addOrRefreshBuff(player, {
      id: 'arcane_echo',
      name: '魔力回响',
      color: '#60a5fa',
      duration: 6.0,
      stats: {},
      meta: { nextSkillBonus: uniqueEffects.arcane_echo.params?.nextSkillBonus || 0.3 },
    });
    state.vfx?.spawnFloatingText(player.x, player.y - 30, '魔力回响!', '#60a5fa', { size: 12 });
  }
  if (!refundedMana) {
    player.mp = Math.max(0, player.mp - manaCost);
  }

  // Compute skill cooldown (some skills reduce CD per rank)
  let rawCd = skill.cooldown || 2.0;
  if (skill.id === 'shadow_dash') {
    rawCd = Math.max(5.5, skill.cooldown - 0.3 * (rank - 1));
  } else if (skill.id === 'arcane_blink') {
    rawCd = Math.max(6.8, skill.cooldown - 0.35 * (rank - 1));
  }
  player.cooldowns[skill.id] = getEffectiveCooldown(player, rawCd);
  player.attackAnimTimer = 0.22;

  const mult = (skill.baseMult + skill.multPerLevel * (rank - 1)) * skillDmgBoost;

  // ==================== BERSERKER SKILLS ====================
  if (skill.id === 'cleave') {
    const range = skill.range || 86;
    const arc = skill.arcAngle || 2.1;
    const halfArc = arc * 0.5;
    const bleedDps = getPrimaryDamageRoll(player, false) * (skill.bleedDpsMult + 0.04 * (rank - 1));

    state.vfx?.spawnSlash(player.x, player.y, aimAngle, {
      radius: 72,
      arc,
      color: '#fecaca',
      colorSecondary: '#dc2626',
      lineWidth: 10,
      duration: 0.26,
    });
    state.vfx?.addShake(4.5, 0.16);
    state.sound?.playSwing?.(true);

    for (const m of map.monsters || []) {
      if (m.dead) continue;
      const d = dist(player.x, player.y, m.x, m.y);
      if (d > range + m.radius) continue;
      if (d <= 28 || Math.abs(angleDiff(angleBetween(player.x, player.y, m.x, m.y), aimAngle)) <= halfArc) {
        dealDamageToMonster(state, m, {
          rawDamage: getPrimaryDamageRoll(player, false) * mult,
          damageType: DAMAGE_TYPE.PHYSICAL,
          isSkill: true,
          knockback: 42,
          sourceX: player.x,
          sourceY: player.y,
          onHitStatus: {
            key: 'bleed',
            duration: skill.bleedDuration || 3.0,
            dps: bleedDps,
            damageType: DAMAGE_TYPE.PHYSICAL,
          },
        });
      }
    }
    damagePropsInArc(state, player.x, player.y, aimAngle, range, arc);

    if (uniqueEffects.set_ashen_wrath_3pc) {
      triggerAshenWrathShockwave(
        state,
        player.x + Math.cos(aimAngle) * 34,
        player.y + Math.sin(aimAngle) * 34,
        0.95
      );
    }
  } else if (skill.id === 'whirlwind') {
    const dur = (skill.duration || 2.2) + 0.12 * (rank - 1);
    player.whirlwindState = {
      remaining: dur,
      duration: dur,
      tickTimer: 0.01,
      tickInterval: 0.16,
      radius: skill.radius || 78,
      dmgMult: mult,
      moveSpeedMult: 0.85,
      tickCount: 0,
    };
    state.vfx?.spawnSlash(player.x, player.y, 0, {
      whirlwind: true,
      target: player,
      radius: skill.radius || 78,
      duration: Math.min(0.45, dur),
      color: '#f8fafc',
      colorSecondary: '#ef4444',
    });
    state.sound?.playSwing?.(true);
  } else if (skill.id === 'leap_slam') {
    const dest = findSafeDestination(map, player.x, player.y, targetX, targetY, skill.maxDistance || 230);
    const travelTime = 0.28;
    player.invulnTimer = Math.max(player.invulnTimer, travelTime + 0.1);
    player.dashState = {
      kind: 'leap',
      startX: player.x,
      startY: player.y,
      targetX: dest.x,
      targetY: dest.y,
      elapsed: 0,
      duration: travelTime,
      zHeight: 0,
      onComplete: () => {
        const radius = skill.impactRadius || 96;
        const stunDur = (skill.stunDuration || 1.6) + 0.12 * (rank - 1);
        state.vfx?.spawnRing(player.x, player.y, radius, '#f97316', 0.44, { fillColor: 'rgba(249,115,22,0.2)' });
        state.vfx?.spawnBurst(player.x, player.y, { preset: 'wood', count: 18, radius: 14 });
        state.vfx?.spawnBurst(player.x, player.y, { preset: 'sparks', count: 14, radius: 10 });
        state.vfx?.addShake(9, 0.3);
        state.sound?.playCast?.('physical');

        for (const m of map.monsters || []) {
          if (m.dead) continue;
          if (dist(player.x, player.y, m.x, m.y) <= radius + m.radius) {
            dealDamageToMonster(state, m, {
              rawDamage: getPrimaryDamageRoll(player, false) * mult,
              damageType: DAMAGE_TYPE.PHYSICAL,
              isSkill: true,
              knockback: 38,
              sourceX: player.x,
              sourceY: player.y,
              onHitStatus: { key: 'stun', duration: stunDur },
            });
          }
        }
        damagePropsInCircle(state, player.x, player.y, radius);
      },
    };
    state.sound?.playSwing?.(true);
  } else if (skill.id === 'battle_cry') {
    const healPct = (skill.healPct || 0.10) + 0.01 * (rank - 1);
    const dmgPct = Math.round(mult * 100);
    const armorPct = Math.round(((skill.armorPctBonus || 0.20) + 0.025 * (rank - 1)) * 100);
    const aspdPct = Math.round(((skill.attackSpeedBonus || 0.10) + 0.015 * (rank - 1)) * 100);

    addOrRefreshBuff(player, {
      id: 'battle_cry',
      name: '不屈战吼',
      color: '#f59e0b',
      duration: skill.duration || 6.0,
      stats: { dmgPct, armorPct, attackSpeed: aspdPct },
    });
    healPlayer(state, (player.derived?.maxHp || 100) * healPct);
    state.vfx?.spawnRing(player.x, player.y, 128, '#f59e0b', 0.5, { fillColor: 'rgba(245,158,11,0.16)' });
    state.vfx?.spawnBurst(player.x, player.y, { preset: 'gold', count: 20, radius: 14 });
    state.vfx?.addShake(5.5, 0.2);
    state.sound?.playCast?.('physical');

    // Slight stagger knockback on nearby foes
    for (const m of map.monsters || []) {
      if (m.dead || m.isBoss) continue;
      if (dist(player.x, player.y, m.x, m.y) <= 120) {
        const ang = angleBetween(player.x, player.y, m.x, m.y);
        const res = resolveCircleTileCollision(map, m.x + Math.cos(ang) * 28, m.y + Math.sin(ang) * 28, m.radius);
        m.x = res.x;
        m.y = res.y;
      }
    }
  }

  // ==================== RANGER SKILLS ====================
  else if (skill.id === 'multishot') {
    const count = skill.getArrowCount ? skill.getArrowCount(rank) : 3 + Math.floor(rank / 2);
    const spread = skill.spreadAngle || 0.58;
    const speed = skill.projectileSpeed || 470;
    const ox = player.x + Math.cos(aimAngle) * 12;
    const oy = player.y + Math.sin(aimAngle) * 12;

    for (let i = 0; i < count; i++) {
      const frac = count === 1 ? 0 : i / (count - 1) - 0.5;
      const ang = aimAngle + frac * spread;
      const dmg = getPrimaryDamageRoll(player, false) * mult;
      spawnPlayerProjectile(state, {
        x: ox,
        y: oy,
        angle: ang,
        speed,
        radius: 6,
        dmg,
        damageType: DAMAGE_TYPE.PHYSICAL,
        color: '#fef08a',
        life: 1.0,
        pierce: rank >= 4 ? 1 : 0,
        spriteType: 'arrow',
        knockback: 16,
        isSkill: true,
      });
    }

    maybeProcDoubleProjectile(state, ox, oy, aimAngle, getPrimaryDamageRoll(player, false) * mult, DAMAGE_TYPE.PHYSICAL, true);
    if (uniqueEffects.set_night_hunter_3pc) {
      spawnNightHunterShadowArrow(state, aimAngle, getPrimaryDamageRoll(player, false) * mult);
    }
    state.sound?.playArrow?.();
  } else if (skill.id === 'piercing_arrow') {
    const ox = player.x + Math.cos(aimAngle) * 14;
    const oy = player.y + Math.sin(aimAngle) * 14;
    const dmg = getPrimaryDamageRoll(player, false) * mult;

    spawnPlayerProjectile(state, {
      x: ox,
      y: oy,
      angle: aimAngle,
      speed: skill.projectileSpeed || 620,
      radius: 9,
      dmg,
      damageType: DAMAGE_TYPE.COLD,
      color: '#67e8f9',
      life: 1.25,
      pierce: 99,
      spriteType: 'piercing_arrow',
      knockback: 28,
      isSkill: true,
      onHitStatus: { key: 'chill', duration: skill.chillDuration || 2.5 },
    });

    maybeProcDoubleProjectile(state, ox, oy, aimAngle, dmg * 0.75, DAMAGE_TYPE.COLD, true);
    if (uniqueEffects.set_night_hunter_3pc) {
      spawnNightHunterShadowArrow(state, aimAngle, dmg * 0.85);
    }
    state.vfx?.spawnBurst(ox, oy, { preset: 'frost', count: 8, angle: aimAngle, spread: 0.7 });
    state.sound?.playCast?.('cold');
    state.sound?.playArrow?.();
  } else if (skill.id === 'frost_trap') {
    const dest = findSafeDestination(map, player.x, player.y, targetX, targetY, 200, 10);
    const freezeDur = (skill.freezeDuration || 2.0) + 0.15 * (rank - 1);
    state.hazards.push({
      id: nextId('trap'),
      fromPlayer: true,
      kind: 'frost_trap',
      x: dest.x,
      y: dest.y,
      radius: skill.triggerRadius || 54,
      blastRadius: skill.blastRadius || 112,
      delay: 0.25,
      timer: 0,
      duration: skill.trapLifetime || 12.0,
      tickTimer: 0,
      dmg: getPrimaryDamageRoll(player, false) * mult,
      damageType: DAMAGE_TYPE.COLD,
      color: '#67e8f9',
      triggered: false,
      freezeDuration: freezeDur,
      ownerId: 'player',
    });
    state.vfx?.spawnRing(dest.x, dest.y, 28, '#67e8f9', 0.35);
    state.vfx?.spawnBurst(dest.x, dest.y, { preset: 'frost', count: 10, radius: 8 });
    state.sound?.playCast?.('cold');
  } else if (skill.id === 'shadow_dash') {
    const dest = findSafeDestination(map, player.x, player.y, targetX, targetY, skill.dashDistance || 175);
    const travelTime = 0.17;
    player.invulnTimer = Math.max(player.invulnTimer, skill.invulnDuration || 0.35);
    player.dashState = {
      kind: 'dash',
      startX: player.x,
      startY: player.y,
      targetX: dest.x,
      targetY: dest.y,
      elapsed: 0,
      duration: travelTime,
      zHeight: 0,
      onComplete: () => {
        state.vfx?.spawnBurst(player.x, player.y, { preset: 'arcane', count: 12, radius: 8 });
      },
    };
    addOrRefreshBuff(player, {
      id: 'shadow_dash',
      name: '暗影疾驰',
      color: '#22c55e',
      duration: skill.buffDuration || 3.0,
      stats: {
        moveSpeed: Math.round(mult * 100),
        critChance: (skill.critBonus || 8) + (rank - 1),
      },
    });
    state.vfx?.spawnBurst(player.x, player.y, { preset: 'arcane', count: 14, radius: 10 });
    state.sound?.playSwing?.(false);
  }

  // ==================== ARCANIST SKILLS ====================
  else if (skill.id === 'void_orb') {
    const ox = player.x + Math.cos(aimAngle) * 14;
    const oy = player.y + Math.sin(aimAngle) * 14;
    const dmg = getPrimaryDamageRoll(player, true) * mult;
    spawnPlayerProjectile(state, {
      x: ox,
      y: oy,
      angle: aimAngle,
      speed: skill.projectileSpeed || 390,
      radius: 12,
      dmg,
      damageType: DAMAGE_TYPE.FIRE,
      color: '#ff7838',
      life: 1.05,
      pierce: 0,
      aoeRadius: skill.blastRadius || 88,
      spriteType: 'void_orb',
      knockback: 26,
      isSkill: true,
    });
    state.vfx?.spawnBurst(ox, oy, { preset: 'fire', count: 8, angle: aimAngle, spread: 0.8 });
    state.sound?.playCast?.('fire');
  } else if (skill.id === 'chain_lightning') {
    const bounces = skill.getBounceCount ? skill.getBounceCount(rank) : 3 + Math.floor(rank / 2);
    const bounceRange = skill.bounceRange || 185;
    const baseDmg = getPrimaryDamageRoll(player, true) * mult;

    // Prioritize closest enemy near cursor, fallback to closest enemy near player
    let firstTarget = findNearestEnemy(map, targetX, targetY, 210);
    if (!firstTarget) {
      firstTarget = findNearestEnemy(map, player.x, player.y, 320);
    }

    state.sound?.playCast?.('lightning');
    if (firstTarget) {
      spawnChainLightningArc(state, player.x, player.y, firstTarget, baseDmg, bounces, bounceRange, {
        isSkill: true,
        fromUnique: false,
      });
    } else {
      const endX = player.x + Math.cos(aimAngle) * 190;
      const endY = player.y + Math.sin(aimAngle) * 190;
      state.vfx?.spawnLightning(player.x, player.y, endX, endY, { color: '#fde047', duration: 0.24 });
      state.vfx?.spawnBurst(endX, endY, { preset: 'sparks', count: 10 });
    }
  } else if (skill.id === 'frost_nova') {
    const radius = skill.radius || 138;
    const freezeDur = (skill.freezeDuration || 2.4) + 0.16 * (rank - 1);
    const shatterBonus = skill.shatterBonus || 0.25;

    state.vfx?.spawnRing(player.x, player.y, radius, '#67e8f9', 0.48, { fillColor: 'rgba(103,232,249,0.22)' });
    state.vfx?.spawnBurst(player.x, player.y, { preset: 'frost', count: 28, radius: 18 });
    state.vfx?.addShake(5.5, 0.2);
    state.sound?.playCast?.('cold');

    for (const m of map.monsters || []) {
      if (m.dead) continue;
      if (dist(player.x, player.y, m.x, m.y) <= radius + m.radius) {
        const alreadyCold = Boolean(m.statuses?.freeze || m.statuses?.chill);
        const dmg = getPrimaryDamageRoll(player, true) * mult * (alreadyCold ? 1 + shatterBonus : 1);
        dealDamageToMonster(state, m, {
          rawDamage: dmg,
          damageType: DAMAGE_TYPE.COLD,
          isSkill: true,
          knockback: 22,
          sourceX: player.x,
          sourceY: player.y,
          onHitStatus: { key: 'freeze', duration: freezeDur },
        });
      }
    }
    damagePropsInCircle(state, player.x, player.y, radius);
  } else if (skill.id === 'arcane_blink') {
    const oldX = player.x;
    const oldY = player.y;
    const dest = findSafeDestination(map, oldX, oldY, targetX, targetY, skill.maxDistance || 235);
    const blastR = skill.blastRadius || 92;
    const shieldPct = (skill.shieldHpPct || 0.22) + 0.025 * (rank - 1);

    const explodeAt = (ex, ey) => {
      state.vfx?.spawnRing(ex, ey, blastR, '#c084fc', 0.42, { fillColor: 'rgba(192,132,252,0.2)' });
      state.vfx?.spawnBurst(ex, ey, { preset: 'arcane', count: 18, radius: 12 });
      for (const m of map.monsters || []) {
        if (m.dead) continue;
        if (dist(ex, ey, m.x, m.y) <= blastR + m.radius) {
          dealDamageToMonster(state, m, {
            rawDamage: getPrimaryDamageRoll(player, true) * mult * 0.65,
            damageType: DAMAGE_TYPE.ARCANE,
            isSkill: true,
            knockback: 24,
            sourceX: ex,
            sourceY: ey,
          });
        }
      }
      damagePropsInCircle(state, ex, ey, blastR * 0.85);
    };

    explodeAt(oldX, oldY);
    player.x = dest.x;
    player.y = dest.y;
    player.invulnTimer = Math.max(player.invulnTimer, 0.22);
    player.shield = Math.max(player.shield || 0, Math.round((player.derived?.maxHp || 100) * shieldPct));
    addOrRefreshBuff(player, {
      id: 'arcane_shield_buff',
      name: '秘法护盾',
      color: '#c084fc',
      duration: skill.shieldDuration || 4.5,
      stats: { allRes: 10 },
    });
    explodeAt(dest.x, dest.y);
    revealFog(map, player.x, player.y, 8);
    state.sound?.playPortal?.();
  }

  // Unique: Shadowstep Boots (dash_haste) on Slot 4 skill
  if (slotIndex === 3 && uniqueEffects.dash_haste) {
    const p = uniqueEffects.dash_haste.params || {};
    addOrRefreshBuff(player, {
      id: 'dash_haste',
      name: '影步疾行',
      color: '#38bdf8',
      duration: p.duration || 3.5,
      stats: {
        moveSpeed: p.moveSpeedBonus || 30,
        attackSpeed: p.aspdBonus || 20,
      },
    });
  }

  // Unique: Crown of the Abyss (abyssal_nova_cast) every 3 active skill casts
  player.skillCastCount = (player.skillCastCount || 0) + 1;
  if (uniqueEffects.abyssal_nova_cast) {
    const p = uniqueEffects.abyssal_nova_cast.params || {};
    if (player.skillCastCount % (p.castsRequired || 3) === 0) {
      const r = p.radius || 135;
      const dmg = getPrimaryDamageRoll(player, true) * (p.dmgMult || 1.4);
      state.vfx?.spawnRing(player.x, player.y, r, '#a855f7', 0.45, { fillColor: 'rgba(168,85,247,0.2)' });
      state.vfx?.spawnBurst(player.x, player.y, { preset: 'arcane', count: 22, radius: 14 });
      state.sound?.playCast?.('arcane');
      for (const m of map.monsters || []) {
        if (m.dead) continue;
        if (dist(player.x, player.y, m.x, m.y) <= r + m.radius) {
          dealDamageToMonster(state, m, {
            rawDamage: dmg,
            damageType: DAMAGE_TYPE.ARCANE,
            isSkill: true,
            canProcUnique: false,
          });
        }
      }
    }
  }

  notifyHud(state);
  return true;
}

/**
 * Drinks an HP or MP potion (`kind === 'hp' | 'mp'`).
 */
export function usePotion(state, kind = 'hp') {
  const player = state?.player;
  if (!player || player.dead || (kind !== 'hp' && kind !== 'mp')) return false;
  ensurePlayerRuntime(player);

  if ((player.potionCooldowns[kind] || 0) > 0) return false;
  if ((player.potions?.[kind] || 0) <= 0) {
    state.vfx?.spawnFloatingText(
      player.x,
      player.y - 26,
      kind === 'hp' ? '生命药水不足' : '法力药水不足',
      '#94a3b8',
      { size: 12 }
    );
    return false;
  }

  const maxHp = player.derived?.maxHp || 100;
  const maxMp = player.derived?.maxMp || 80;

  if (kind === 'hp' && player.hp >= maxHp - 0.5) {
    state.vfx?.spawnFloatingText(player.x, player.y - 24, '生命值已满', '#94a3b8', { size: 11 });
    return false;
  }
  if (kind === 'mp' && player.mp >= maxMp - 0.5) {
    state.vfx?.spawnFloatingText(player.x, player.y - 24, '法力值已满', '#94a3b8', { size: 11 });
    return false;
  }

  player.potions[kind] -= 1;
  player.potionCooldowns[kind] = 0.6;

  if (kind === 'hp') {
    const amt = Math.round(maxHp * 0.45);
    player.hp = Math.min(maxHp, player.hp + amt);
    state.vfx?.spawnFloatingText(player.x, player.y - 24, `+${amt} 生命`, DAMAGE_COLORS.heal, { size: 13 });
    state.vfx?.spawnBurst(player.x, player.y, { color: '#4ade80', count: 14, radius: 10 });
  } else {
    const amt = Math.round(maxMp * 0.48);
    player.mp = Math.min(maxMp, player.mp + amt);
    state.vfx?.spawnFloatingText(player.x, player.y - 24, `+${amt} 法力`, DAMAGE_COLORS.mana, { size: 13 });
    state.vfx?.spawnBurst(player.x, player.y, { color: '#60a5fa', count: 14, radius: 10 });
  }

  // Unique: Mara's Kaleidoscope (healing_flask_surge)
  const maraUniq = player.derived?.uniqueEffects?.healing_flask_surge;
  if (maraUniq) {
    const p = maraUniq.params || {};
    const extraMp = Math.round(maxMp * (p.manaPct || 0.35));
    player.mp = Math.min(maxMp, player.mp + extraMp);
    addOrRefreshBuff(player, {
      id: 'healing_flask_surge',
      name: '万象生息',
      color: '#4ade80',
      duration: p.buffDuration || 5.0,
      stats: {
        dmgPct: Math.round((p.dmgBonus || 0.2) * 100),
        allRes: 20,
      },
    });
  }

  state.sound?.playPotion?.();
  notifyHud(state);
  return true;
}

// ============================================================================
// Enemy Projectiles, Hazards & Boss Abilities
// ============================================================================

function spawnEnemyProjectile(state, monster, angle, speed, dmg, damageType, color, radius = 6, life = 1.6) {
  if (!Array.isArray(state.projectiles)) state.projectiles = [];
  const finalSpeed = speed * (monster.projSpeedMult || 1);
  state.projectiles.push({
    id: nextId('eproj'),
    fromPlayer: false,
    ownerId: monster.id,
    ownerRef: monster,
    x: monster.x + Math.cos(angle) * (monster.radius + 4),
    y: monster.y + Math.sin(angle) * (monster.radius + 4),
    vx: Math.cos(angle) * finalSpeed,
    vy: Math.sin(angle) * finalSpeed,
    radius,
    dmg: Math.max(1, Math.round(dmg)),
    damageType: damageType || monster.damageType || DAMAGE_TYPE.PHYSICAL,
    color: color || monster.projectileColor || '#f87171',
    life,
    maxLife: life,
    pierce: 0,
    hitIds: new Set(),
    aoeRadius: 0,
    spriteType: 'enemy_orb',
  });
}

function summonMinionsNear(state, summoner, summonDefId, count, maxAllowed) {
  const map = state.map;
  if (!map || map.monsters.length >= MAX_ACTIVE_MONSTERS) return;
  const def = MONSTERS[summonDefId];
  if (!def) return;

  // Prune dead summons
  summoner.summonIds = (summoner.summonIds || []).filter((id) => {
    const m = map.monsters.find((ent) => ent.id === id);
    return m && !m.dead;
  });

  const canSpawn = Math.max(0, Math.min(count, maxAllowed - summoner.summonIds.length));
  for (let i = 0; i < canSpawn; i++) {
    const ang = randFloat(0, Math.PI * 2);
    const r = randFloat(summoner.radius + 26, summoner.radius + 64);
    const sx = summoner.x + Math.cos(ang) * r;
    const sy = summoner.y + Math.sin(ang) * r;
    if (!isTileWalkable(map, Math.floor(sx / TILE_SIZE), Math.floor(sy / TILE_SIZE))) continue;

    const minion = spawnMonsterEntity(
      def,
      sx,
      sy,
      Math.max(1, summoner.level - 1),
      ELITE_TIER.NORMAL,
      map.tierInfo,
      map.modifiers
    );
    if (minion) {
      minion.aiState = 'aggro';
      // Summoned minions grant reduced XP/loot so farming summons isn't an exploit
      minion.xp = Math.round(minion.xp * 0.25);
      minion.gold = Math.round(minion.gold * 0.25);
      map.monsters.push(minion);
      summoner.summonIds.push(minion.id);
      state.vfx?.spawnRing(sx, sy, 32, '#c084fc', 0.35);
      state.vfx?.spawnBurst(sx, sy, { preset: 'arcane', count: 10, radius: 6 });
    }
  }
}

function executeBossAbility(state, boss, ab, aimAngle, targetX, targetY) {
  const dmg = Math.round(boss.dmg * (ab.damageMult || 1.4));
  const col = ab.color || '#ef4444';

  if (ab.type === 'shockwave') {
    const r = ab.radius || 150;
    state.vfx?.spawnRing(boss.x, boss.y, r, col, 0.48, { fillColor: `${col}33`, lineWidth: 4 });
    state.vfx?.spawnBurst(boss.x, boss.y, { color: col, count: 26, speed: 150, radius: 14 });
    state.vfx?.addShake(8, 0.28);
    state.sound?.playCast?.('physical');
    if (dist(boss.x, boss.y, state.player.x, state.player.y) <= r + PLAYER_RADIUS) {
      dealDamageToPlayer(state, dmg, ab.damageType, boss);
    }
  } else if (ab.type === 'nova') {
    const r = ab.radius || 155;
    const projCount = ab.projectileCount || 12;
    state.vfx?.spawnRing(boss.x, boss.y, r, col, 0.45, { fillColor: `${col}26` });
    state.vfx?.spawnBurst(boss.x, boss.y, { color: col, count: 24, speed: 140 });
    state.sound?.playCast?.(ab.damageType === DAMAGE_TYPE.POISON ? 'poison' : 'fire');
    if (dist(boss.x, boss.y, state.player.x, state.player.y) <= r * 0.65 + PLAYER_RADIUS) {
      dealDamageToPlayer(state, dmg, ab.damageType, boss);
    }
    for (let i = 0; i < projCount; i++) {
      const ang = (i / projCount) * Math.PI * 2 + aimAngle;
      spawnEnemyProjectile(state, boss, ang, 235, dmg * 0.72, ab.damageType, col, 7, 1.9);
    }
  } else if (ab.type === 'barrage') {
    const count = ab.projectileCount || 8;
    const spread = Math.min(1.8, 0.9 + count * 0.06);
    state.sound?.playCast?.(ab.damageType === DAMAGE_TYPE.LIGHTNING ? 'lightning' : 'cold');
    for (let i = 0; i < count; i++) {
      const frac = count === 1 ? 0 : i / (count - 1) - 0.5;
      spawnEnemyProjectile(state, boss, aimAngle + frac * spread, 275, dmg * 0.78, ab.damageType, col, 7, 1.8);
    }
  } else if (ab.type === 'charge') {
    boss.bossChargeState = {
      angle: aimAngle,
      speed: 440,
      remaining: (ab.range || 260) / 440,
      dmg,
      damageType: ab.damageType,
      color: col,
      hitPlayer: false,
    };
    state.sound?.playBossRoar?.();
  } else if (ab.type === 'summon') {
    state.sound?.playCast?.('arcane');
    summonMinionsNear(state, boss, ab.summonId || 'skeleton', ab.summonCount || 3, 5);
  }
}

// ============================================================================
// Main CombatSystem Class
// ============================================================================

export class CombatSystem {
  constructor() {
    this._fogTimer = 0;
  }

  /**
   * Advances all combat simulation by `dt` seconds.
   */
  update(state, input = {}, dt = 0.016) {
    if (!state || !state.player || !state.map) return;
    const safeDt = clamp(dt, 0, 0.05);
    const player = state.player;
    const map = state.map;

    ensurePlayerRuntime(player);
    if (!Array.isArray(state.projectiles)) state.projectiles = [];
    if (!Array.isArray(state.hazards)) state.hazards = [];

    // Respect brief hitstop freeze frames for crisp impact feel (VFX still updates in main loop)
    if (state.vfx?.isHitstopped?.()) {
      return;
    }

    // Target monster HUD hover & decay
    if (typeof input.aimX === 'number' && typeof input.aimY === 'number') {
      for (const m of map.monsters || []) {
        if (!m.dead && dist(input.aimX, input.aimY, m.x, m.y) <= m.radius + 14) {
          state.targetMonster = m;
          state.targetMonsterTimer = Math.max(state.targetMonsterTimer || 0, 1.6);
          break;
        }
      }
    }
    if (state.targetMonster) {
      state.targetMonsterTimer = Math.max(0, (state.targetMonsterTimer || 0) - safeDt);
      if (state.targetMonsterTimer <= 0) {
        state.targetMonster = null;
      }
    }

    // 1. Update Player Timers, Buffs, Regen, Movement, Whirlwind & Dash
    this._updatePlayer(state, input, safeDt);

    // 2. Optional hold-to-attack if input provides primaryHeld
    if (!player.dead && input.primaryHeld && player.attackCooldown <= 0 && !player.dashState && !player.whirlwindState) {
      const aimAngle =
        typeof input.aimAngle === 'number'
          ? input.aimAngle
          : typeof input.aimX === 'number' && typeof input.aimY === 'number'
            ? angleBetween(player.x, player.y, input.aimX, input.aimY)
            : player.facingAngle;
      usePrimaryAttack(state, aimAngle);
    }

    // 3. Update Projectiles
    this._updateProjectiles(state, safeDt);

    // 4. Update Ground Hazards & Traps
    this._updateHazards(state, safeDt);

    // 5. Update Monsters (AI, Bosses, Elite Affixes, Status DoTs, Separation)
    this._updateMonsters(state, safeDt);

    // 6. Update Ground Loot Magnet & Auto-Pickup
    this._updateLootAutoPickup(state, safeDt);

    // 7. Auto-activate nearby Dungeon Waypoints when player approaches
    this._updateWaypoints(state);
  }

  _updateWaypoints(state) {
    const map = state.map;
    const player = state.player;
    if (!map?.waypoints || !player || player.dead) return;
    for (const wp of map.waypoints) {
      if (wp.activated) continue;
      if (dist(player.x, player.y, wp.x, wp.y) <= 92) {
        wp.activated = true;
        state.sound?.playWaypoint?.();
        state.vfx?.spawnRing(wp.x, wp.y, 78, '#38bdf8', 0.55, { fillColor: 'rgba(56,189,248,0.18)' });
        state.vfx?.spawnBurst(wp.x, wp.y, { color: '#67e8f9', count: 20, speed: 95 });
        notifyBanner(state, `✦ 已激活地牢传送阵：${wp.name}（按 [N] 可快速传送）`, '#38bdf8');
        notifyHud(state);
      }
    }
  }

  _updatePlayer(state, input, dt) {
    const player = state.player;
    const map = state.map;
    const derived = player.derived || {};
    const uniqueEffects = derived.uniqueEffects || {};

    if (player.dead) {
      player.isMoving = false;
      return;
    }

    // Timers
    if (player.attackCooldown > 0) player.attackCooldown = Math.max(0, player.attackCooldown - dt);
    if (player.attackAnimTimer > 0) player.attackAnimTimer = Math.max(0, player.attackAnimTimer - dt);
    if (player.invulnTimer > 0) player.invulnTimer = Math.max(0, player.invulnTimer - dt);
    if (player.hitFlashTimer > 0) player.hitFlashTimer = Math.max(0, player.hitFlashTimer - dt);
    if (player.lightningRetaliateCd > 0) player.lightningRetaliateCd = Math.max(0, player.lightningRetaliateCd - dt);
    if (player.bloodNovaCd > 0) player.bloodNovaCd = Math.max(0, player.bloodNovaCd - dt);

    // Skill & Potion Cooldowns
    for (const k of Object.keys(player.cooldowns)) {
      if (player.cooldowns[k] > 0) {
        player.cooldowns[k] = Math.max(0, player.cooldowns[k] - dt);
      }
    }
    for (const pk of ['hp', 'mp']) {
      if ((player.potionCooldowns[pk] || 0) > 0) {
        player.potionCooldowns[pk] = Math.max(0, player.potionCooldowns[pk] - dt);
      }
    }

    // Buff expiry & stat recompute
    let buffExpired = false;
    for (let i = player.buffs.length - 1; i >= 0; i--) {
      const b = player.buffs[i];
      b.remaining -= dt;
      if (b.remaining <= 0) {
        if (b.id === 'arcane_shield_buff') {
          player.shield = Math.max(0, player.shield * 0.5);
        }
        player.buffs.splice(i, 1);
        buffExpired = true;
      }
    }
    if (buffExpired) {
      recomputeDerivedStats(player);
      notifyHud(state);
    }

    // Player Statuses (chill, cursed)
    for (const sk of Object.keys(player.statuses)) {
      const st = player.statuses[sk];
      if (!st) continue;
      st.remaining -= dt;
      if (st.remaining <= 0) delete player.statuses[sk];
    }

    // Unique: Tyrael's Aegis (berserk_low_hp) automatic low-HP sacred fury buff
    if (uniqueEffects.berserk_low_hp) {
      const p = uniqueEffects.berserk_low_hp.params || {};
      const low = player.hp / (derived.maxHp || 100) <= (p.hpThreshold || 0.45);
      const hasBuff = Boolean(getBuff(player, 'tyraels_berserk'));
      if (low && !hasBuff) {
        addOrRefreshBuff(player, {
          id: 'tyraels_berserk',
          name: '不屈圣怒',
          color: '#fbbf24',
          duration: 3.0,
          stats: {
            dmgPct: Math.round((p.dmgBonus || 0.35) * 100),
            dmgReduction: p.drBonus || 25,
            hpRegenPct: Math.round((p.regenPct || 0.04) * 100),
          },
        });
      } else if (low && hasBuff) {
        getBuff(player, 'tyraels_berserk').remaining = 2.0;
      }
    }

    // Unique: Robe of Starlight periodic shield
    if (uniqueEffects.mana_shield_surge) {
      const p = uniqueEffects.mana_shield_surge.params || {};
      player.manaShieldTimer -= dt;
      if (player.manaShieldTimer <= 0) {
        player.manaShieldTimer = p.interval || 10.0;
        const shieldAmt = Math.round((derived.maxHp || 100) * (p.shieldPct || 0.2));
        player.shield = Math.max(player.shield || 0, shieldAmt);
        state.vfx?.spawnRing(player.x, player.y, 48, '#a855f7', 0.35);
      }
    }

    // Unique: Frostburn Gauntlets passive chill aura
    if (uniqueEffects.frost_armor_aura && map.zoneType !== ZONE_TYPE.TOWN) {
      player.frostAuraTimer -= dt;
      if (player.frostAuraTimer <= 0) {
        player.frostAuraTimer = 0.5;
        const auraR = uniqueEffects.frost_armor_aura.params?.auraRadius || 110;
        for (const m of map.monsters || []) {
          if (!m.dead && dist(player.x, player.y, m.x, m.y) <= auraR) {
            applyMonsterStatus(m, 'chill', { duration: 1.0 });
          }
        }
      }
    }

    // Passive HP & MP Regeneration (5x boost in Town near Fountain!)
    let regenMult = 1.0;
    if (map.zoneType === ZONE_TYPE.TOWN) {
      const fountain = (map.npcs || []).find((n) => n.type === 'fountain' || n.id === 'npc_fountain');
      regenMult = fountain && dist(player.x, player.y, fountain.x, fountain.y) <= 185 ? 5.0 : 2.2;
    }
    if (player.hp < derived.maxHp) {
      player.hp = Math.min(derived.maxHp, player.hp + (derived.hpRegen || 2) * regenMult * dt);
    }
    if (player.mp < derived.maxMp) {
      player.mp = Math.min(derived.maxMp, player.mp + (derived.mpRegen || 3) * regenMult * dt);
    }

    // Active Dash / Leap Motion
    if (player.dashState) {
      const ds = player.dashState;
      ds.elapsed += dt;
      const t = clamp(ds.elapsed / ds.duration, 0, 1);
      // Smooth ease-out curve
      const ease = 1 - (1 - t) * (1 - t);
      const nx = ds.startX + (ds.targetX - ds.startX) * ease;
      const ny = ds.startY + (ds.targetY - ds.startY) * ease;
      const res = resolveCircleTileCollision(map, nx, ny, PLAYER_RADIUS);
      player.x = res.x;
      player.y = res.y;
      player.isMoving = true;
      player.animTime += dt * 1.6;
      if (ds.kind === 'leap') {
        ds.zHeight = Math.sin(t * Math.PI) * 34;
      }

      if (t >= 1) {
        const doneCb = ds.onComplete;
        player.dashState = null;
        if (doneCb) doneCb();
        revealFog(map, player.x, player.y, 8);
      }
      return;
    }

    // Movement Input
    let mx = input.moveX || 0;
    let my = input.moveY || 0;
    const mag = Math.hypot(mx, my);
    if (mag > 0.001) {
      mx /= mag;
      my /= mag;
    }

    let speed = derived.moveSpeed || 156;
    if (player.statuses?.chill) speed *= 0.72;
    if (player.whirlwindState) speed *= player.whirlwindState.moveSpeedMult || 0.85;

    player.vx = mx * speed;
    player.vy = my * speed;
    player.isMoving = mag > 0.05;

    if (player.isMoving) {
      const nx = player.x + player.vx * dt;
      const ny = player.y + player.vy * dt;
      const res = resolveCircleTileCollision(map, nx, ny, PLAYER_RADIUS);
      player.x = res.x;
      player.y = res.y;
      player.animTime += dt;

      if (player.attackAnimTimer <= 0 && Math.abs(mx) > 0.1) {
        player.facingLeft = mx < 0;
      }

      // Reveal fog as player explores
      this._fogTimer -= dt;
      if (this._fogTimer <= 0) {
        this._fogTimer = 0.12;
        revealFog(map, player.x, player.y, 8);
      }

      // Unique: Emberwalk Greaves (ember_trail) drops fire hazard while moving in combat zones
      if (uniqueEffects.ember_trail && map.zoneType !== ZONE_TYPE.TOWN) {
        const p = uniqueEffects.ember_trail.params || {};
        player.emberTrailTimer -= dt;
        if (player.emberTrailTimer <= 0) {
          player.emberTrailTimer = p.interval || 0.45;
          state.hazards.push({
            id: nextId('ember'),
            fromPlayer: true,
            kind: 'ember_trail',
            x: player.x,
            y: player.y,
            radius: p.radius || 44,
            delay: 0,
            timer: 0,
            duration: 2.2,
            tickTimer: 0.05,
            tickInterval: 0.45,
            dmg: Math.max(6, Math.round(getPrimaryDamageRoll(player, false) * (p.dmgMult || 0.55))),
            damageType: DAMAGE_TYPE.FIRE,
            color: '#fb923c',
            triggered: true,
            ownerId: 'player',
          });
          state.vfx?.spawnBurst(player.x, player.y, { preset: 'fire', count: 4, radius: 6 });
        }
      }
    }

    // Active Whirlwind Channel
    if (player.whirlwindState) {
      const ww = player.whirlwindState;
      ww.remaining -= dt;
      ww.tickTimer -= dt;
      player.animTime += dt * 2.5;

      if (ww.tickTimer <= 0) {
        ww.tickTimer = ww.tickInterval;
        ww.tickCount += 1;

        state.vfx?.spawnSlash(player.x, player.y, ww.tickCount * 1.4, {
          whirlwind: true,
          target: player,
          radius: ww.radius,
          duration: 0.24,
          color: '#f8fafc',
          colorSecondary: '#ef4444',
        });
        state.sound?.playSwing?.(false);

        for (const m of map.monsters || []) {
          if (m.dead) continue;
          if (dist(player.x, player.y, m.x, m.y) <= ww.radius + m.radius) {
            dealDamageToMonster(state, m, {
              rawDamage: getPrimaryDamageRoll(player, false) * ww.dmgMult,
              damageType: DAMAGE_TYPE.PHYSICAL,
              isSkill: true,
              knockback: 14,
              sourceX: player.x,
              sourceY: player.y,
            });
          }
        }
        damagePropsInCircle(state, player.x, player.y, ww.radius);

        // Set 3-Piece: Ashen Wrath fiery shockwave every 2nd whirlwind tick
        if (uniqueEffects.set_ashen_wrath_3pc && ww.tickCount % 2 === 0) {
          triggerAshenWrathShockwave(state, player.x, player.y, 0.72);
        }
      }

      if (ww.remaining <= 0) {
        player.whirlwindState = null;
      }
    }
  }

  _updateProjectiles(state, dt) {
    const map = state.map;
    const player = state.player;
    const projs = state.projectiles;

    for (let i = projs.length - 1; i >= 0; i--) {
      const p = projs[i];
      p.life -= dt;

      // Gentle homing steering for Windforce / Night Hunter arrows
      if (p.homing && p.fromPlayer) {
        const target = findNearestEnemy(map, p.x, p.y, 210, p.hitIds);
        if (target) {
          const desired = angleBetween(p.x, p.y, target.x, target.y);
          const curAng = Math.atan2(p.vy, p.vx);
          const diff = angleDiff(desired, curAng);
          const turn = clamp(diff, -5.5 * dt, 5.5 * dt);
          const spd = p.speed || Math.hypot(p.vx, p.vy);
          p.vx = Math.cos(curAng + turn) * spd;
          p.vy = Math.sin(curAng + turn) * spd;
        }
      }

      p.x += p.vx * dt;
      p.y += p.vy * dt;

      const hitWall = !isTileWalkable(map, Math.floor(p.x / TILE_SIZE), Math.floor(p.y / TILE_SIZE));
      let expired = p.life <= 0 || hitWall;

      if (p.fromPlayer) {
        // Check destructible props
        for (const prop of map.props || []) {
          if (prop.kind !== 'destructible' || prop.broken) continue;
          if (dist(p.x, p.y, prop.x, prop.y) <= p.radius + (prop.radius || 13)) {
            breakDestructibleProp(state, prop);
            if (p.pierce <= 0 && !p.aoeRadius) {
              expired = true;
              break;
            }
          }
        }

        // Check enemy hits
        if (!expired) {
          for (const m of map.monsters || []) {
            if (m.dead || p.hitIds.has(m.id)) continue;
            if (dist(p.x, p.y, m.x, m.y) <= p.radius + m.radius) {
              p.hitIds.add(m.id);

              if (p.aoeRadius > 0) {
                this._detonatePlayerProjectileAoE(state, p);
                expired = true;
                break;
              }

              dealDamageToMonster(state, m, {
                rawDamage: p.dmg,
                damageType: p.damageType,
                isSkill: p.isSkill,
                knockback: p.knockback,
                sourceX: p.x - p.vx * 0.05,
                sourceY: p.y - p.vy * 0.05,
                onHitStatus: p.onHitStatus,
                elemScale: p.elemScale,
              });

              if (p.manaOnHit > 0) {
                player.mp = Math.min(player.derived.maxMp, player.mp + p.manaOnHit);
              }

              if (p.pierce > 0) {
                p.pierce -= 1;
              } else {
                expired = true;
                break;
              }
            }
          }
        }

        // Detonate AoE projectiles (like Void Orb) on wall impact or max-range timeout
        if (expired && p.aoeRadius > 0 && p.hitIds.size === 0) {
          this._detonatePlayerProjectileAoE(state, p);
        }
      } else {
        // Enemy projectile vs Player
        if (!expired && !player.dead && dist(p.x, p.y, player.x, player.y) <= p.radius + PLAYER_RADIUS) {
          dealDamageToPlayer(state, p.dmg, p.damageType, p.ownerRef || null);
          state.vfx?.spawnBurst(p.x, p.y, { color: p.color, count: 6, radius: 4 });
          expired = true;
        }
      }

      if (expired) {
        if (hitWall && !p.aoeRadius) {
          state.vfx?.spawnBurst(p.x, p.y, { color: p.color, count: 4, speed: 60, radius: 2 });
        }
        projs.splice(i, 1);
      }
    }
  }

  _detonatePlayerProjectileAoE(state, p) {
    const r = p.aoeRadius;
    const isVoidOrb = p.spriteType === 'void_orb';
    const preset = p.damageType === DAMAGE_TYPE.FIRE ? 'fire' : p.damageType === DAMAGE_TYPE.COLD ? 'frost' : 'arcane';

    state.vfx?.spawnRing(p.x, p.y, r, p.color, isVoidOrb ? 0.42 : 0.28, {
      fillColor: isVoidOrb ? 'rgba(255,120,56,0.22)' : 'rgba(192,132,252,0.16)',
    });
    state.vfx?.spawnBurst(p.x, p.y, { preset, count: isVoidOrb ? 22 : 10, radius: 8 });
    if (isVoidOrb) {
      state.vfx?.addShake(5.5, 0.18);
      state.sound?.playCast?.('fire');
    }

    let hitAny = false;
    for (const m of state.map?.monsters || []) {
      if (m.dead) continue;
      if (dist(p.x, p.y, m.x, m.y) <= r + m.radius) {
        hitAny = true;
        dealDamageToMonster(state, m, {
          rawDamage: p.dmg,
          damageType: p.damageType,
          isSkill: p.isSkill,
          knockback: p.knockback,
          sourceX: p.x,
          sourceY: p.y,
          onHitStatus: p.onHitStatus,
        });
      }
    }
    if (hitAny && p.manaOnHit > 0) {
      state.player.mp = Math.min(state.player.derived.maxMp, state.player.mp + p.manaOnHit);
    }
    damagePropsInCircle(state, p.x, p.y, r * 0.85);
  }

  _updateHazards(state, dt) {
    const map = state.map;
    const player = state.player;
    const hazards = state.hazards;

    for (let i = hazards.length - 1; i >= 0; i--) {
      const h = hazards[i];
      h.timer += dt;

      // Player Frost Trap
      if (h.kind === 'frost_trap') {
        if (h.timer >= h.delay && !h.triggered) {
          let enemyInTrigger = false;
          for (const m of map.monsters || []) {
            if (!m.dead && dist(h.x, h.y, m.x, m.y) <= h.radius + m.radius) {
              enemyInTrigger = true;
              break;
            }
          }
          if (enemyInTrigger) {
            h.triggered = true;
            const br = h.blastRadius || 112;
            state.vfx?.spawnRing(h.x, h.y, br, '#67e8f9', 0.45, { fillColor: 'rgba(103,232,249,0.22)' });
            state.vfx?.spawnBurst(h.x, h.y, { preset: 'frost', count: 24, radius: 12 });
            state.vfx?.addShake(4.5, 0.16);
            state.sound?.playCast?.('cold');

            for (const m of map.monsters || []) {
              if (!m.dead && dist(h.x, h.y, m.x, m.y) <= br + m.radius) {
                dealDamageToMonster(state, m, {
                  rawDamage: h.dmg,
                  damageType: DAMAGE_TYPE.COLD,
                  isSkill: true,
                  onHitStatus: { key: 'freeze', duration: h.freezeDuration || 2.2 },
                });
              }
            }
            damagePropsInCircle(state, h.x, h.y, br * 0.8);
            hazards.splice(i, 1);
            continue;
          }
        }
        if (h.timer >= h.duration) {
          hazards.splice(i, 1);
        }
        continue;
      }

      // Player Ember Trail (Unique Boots)
      if (h.kind === 'ember_trail') {
        h.tickTimer -= dt;
        if (h.tickTimer <= 0) {
          h.tickTimer = h.tickInterval || 0.45;
          for (const m of map.monsters || []) {
            if (!m.dead && dist(h.x, h.y, m.x, m.y) <= h.radius + m.radius) {
              dealDamageToMonster(state, m, {
                rawDamage: h.dmg,
                damageType: DAMAGE_TYPE.FIRE,
                isSkill: true,
                isDot: true,
                canProcUnique: false,
              });
            }
          }
        }
        if (h.timer >= h.duration) hazards.splice(i, 1);
        continue;
      }

      // Enemy Telegraphed Explosions (Caster Ground Blast / Elite Death Novas)
      if (!h.fromPlayer) {
        if (!h.triggered && h.timer >= h.delay) {
          h.triggered = true;
          const col = h.color || '#ef4444';
          state.vfx?.spawnRing(h.x, h.y, h.radius, col, 0.38, { fillColor: `${col}2c` });
          state.vfx?.spawnBurst(h.x, h.y, { color: col, count: 16, radius: 10 });
          state.sound?.playCast?.(h.damageType === DAMAGE_TYPE.COLD ? 'cold' : 'fire');

          if (!player.dead && dist(h.x, h.y, player.x, player.y) <= h.radius + PLAYER_RADIUS) {
            dealDamageToPlayer(state, h.dmg, h.damageType, null);
            if (h.freezeDuration) {
              player.statuses.chill = { remaining: h.freezeDuration };
            }
          }
        }
        if (h.timer >= h.duration) {
          hazards.splice(i, 1);
        }
      }
    }
  }

  _updateMonsters(state, dt) {
    const map = state.map;
    const player = state.player;
    const monsters = map.monsters || [];
    if (monsters.length === 0) return;

    const alive = [];
    for (let i = 0; i < monsters.length; i++) {
      const m = monsters[i];
      if (!m.dead) alive.push(m);
    }

    for (let idx = 0; idx < alive.length; idx++) {
      const m = alive[idx];
      m.animTimer = (m.animTimer || 0) + dt;
      if (m.flashTimer > 0) m.flashTimer = Math.max(0, m.flashTimer - dt);
      if (m.hitScaleTimer > 0) m.hitScaleTimer = Math.max(0, m.hitScaleTimer - dt);
      if (m.attackTimer > 0) m.attackTimer = Math.max(0, m.attackTimer - dt);
      if (m.chargeTimer > 0) m.chargeTimer = Math.max(0, m.chargeTimer - dt);

      // Process Status Effects (DoTs & CC)
      let stunned = false;
      let frozen = false;
      let chilled = false;

      if (m.statuses) {
        for (const sk of Object.keys(m.statuses)) {
          const st = m.statuses[sk];
          if (!st) continue;
          st.remaining -= dt;

          if (sk === 'stun') stunned = true;
          if (sk === 'freeze') frozen = true;
          if (sk === 'chill' || sk === 'slow') chilled = true;

          if ((sk === 'bleed' || sk === 'burn' || sk === 'poison') && st.dps > 0) {
            st.tickTimer = (st.tickTimer ?? 0.45) - dt;
            if (st.tickTimer <= 0) {
              st.tickTimer = 0.5;
              dealDamageToMonster(state, m, {
                rawDamage: st.dps * 0.5,
                damageType: st.damageType || DAMAGE_TYPE.PHYSICAL,
                isDot: true,
                canProcUnique: false,
              });
              if (m.dead) break;
            }
          }

          if (st.remaining <= 0) delete m.statuses[sk];
        }
      }
      if (m.dead) continue;

      // Elite Shielded Affix Cycle
      if (m.affixTags?.includes('shielded')) {
        if ((m.shieldActiveTimer || 0) > 0) {
          m.shieldActiveTimer = Math.max(0, m.shieldActiveTimer - dt);
        } else {
          m.shieldCooldown = (m.shieldCooldown || 4) - dt;
          if (m.shieldCooldown <= 0 && m.aiState === 'aggro') {
            m.shieldActiveTimer = 3.8;
            m.shieldCooldown = 9.0;
            state.vfx?.spawnRing(m.x, m.y, m.radius + 16, '#facc15', 0.35);
          }
        }
      }

      // Elite Berserker Enrage below 40% HP
      const enraged = Boolean(m.affixTags?.includes('enrage_low_hp') && m.hp / m.maxHp <= 0.4);
      m.dmg = Math.round((m.baseDmg || m.dmg) * (enraged ? 1.35 : 1.0));
      let effSpeed = (m.baseSpeed || m.speed) * (enraged ? 1.3 : 1.0);
      if (chilled) effSpeed *= 0.6;

      // Stunned or Frozen: halt movement & attacks
      if (stunned || frozen) {
        m.vx = 0;
        m.vy = 0;
        continue;
      }

      const dToPlayer = dist(m.x, m.y, player.x, player.y);
      const angToPlayer = angleBetween(m.x, m.y, player.x, player.y);

      // Check Aggro Acquisition
      if (m.aiState !== 'aggro' && !player.dead && dToPlayer <= (m.aggroRange || 275)) {
        m.aiState = 'aggro';
        if (m.isBoss) {
          state.sound?.playBossRoar?.();
          notifyBanner(state, `首领苏醒：${m.name}${m.title ? ` · ${m.title}` : ''}`, '#f87171');
          state.targetMonster = m;
          state.targetMonsterTimer = 8.0;
        }
      }

      // Idle Wandering when unaggroed or player dead
      if (m.aiState !== 'aggro' || player.dead) {
        m.wanderTimer = (m.wanderTimer || 0) - dt;
        if (m.wanderTimer <= 0) {
          m.wanderTimer = randFloat(1.6, 3.4);
          if (chance(0.55)) {
            const ang = randFloat(0, Math.PI * 2);
            m.wanderVx = Math.cos(ang) * effSpeed * 0.32;
            m.wanderVy = Math.sin(ang) * effSpeed * 0.32;
          } else {
            m.wanderVx = 0;
            m.wanderVy = 0;
          }
        }
        if (Math.hypot(m.wanderVx || 0, m.wanderVy || 0) > 1) {
          const nx = m.x + m.wanderVx * dt;
          const ny = m.y + m.wanderVy * dt;
          if (dist(nx, ny, m.spawnX, m.spawnY) < 75) {
            const res = resolveCircleTileCollision(map, nx, ny, m.radius);
            m.x = res.x;
            m.y = res.y;
            m.facingLeft = m.wanderVx < 0;
          }
        }
        continue;
      }

      m.facingLeft = Math.cos(angToPlayer) < 0;

      // Elite Arcane Pulse Affix
      if (m.affixTags?.includes('arcane_pulse') && dToPlayer < 320) {
        m.arcanePulseTimer = (m.arcanePulseTimer ?? 3.5) - dt;
        if (m.arcanePulseTimer <= 0) {
          m.arcanePulseTimer = 4.6;
          state.vfx?.spawnRing(m.x, m.y, 46, '#c084fc', 0.3);
          for (let k = 0; k < 6; k++) {
            const a = (k / 6) * Math.PI * 2 + m.animTimer;
            spawnEnemyProjectile(state, m, a, 190, m.dmg * 0.72, DAMAGE_TYPE.ARCANE, '#c084fc', 6, 1.5);
          }
        }
      }

      // Boss Ongoing Charge Execution
      if (m.bossChargeState) {
        const bc = m.bossChargeState;
        bc.remaining -= dt;
        const nx = m.x + Math.cos(bc.angle) * bc.speed * dt;
        const ny = m.y + Math.sin(bc.angle) * bc.speed * dt;
        const res = resolveCircleTileCollision(map, nx, ny, m.radius);
        m.x = res.x;
        m.y = res.y;
        state.vfx?.spawnBurst(m.x, m.y, { color: bc.color, count: 2, speed: 50 });

        if (!bc.hitPlayer && dist(m.x, m.y, player.x, player.y) <= m.radius + PLAYER_RADIUS + 8) {
          bc.hitPlayer = true;
          dealDamageToPlayer(state, bc.dmg, bc.damageType, m);
        }
        if (bc.remaining <= 0 || res.collided) {
          state.vfx?.spawnRing(m.x, m.y, 84, bc.color, 0.32);
          state.vfx?.addShake(6, 0.2);
          m.bossChargeState = null;
        }
        continue;
      }

      // Boss Telegraphed Ability Windup
      if (m.activeTelegraph) {
        const tg = m.activeTelegraph;
        tg.remaining -= dt;
        if (tg.remaining <= 0) {
          const ab = tg.ability;
          m.activeTelegraph = null;
          executeBossAbility(state, m, ab, tg.angle, tg.targetX, tg.targetY);
        }
        continue;
      }

      // Boss Ability Cooldown Selection
      if (m.aiType === 'boss' && Array.isArray(m.bossAbilities) && m.bossAbilities.length > 0 && dToPlayer < 420) {
        let triggeredAbility = null;
        for (const ab of m.bossAbilities) {
          m.abilityTimers[ab.id] = (m.abilityTimers[ab.id] ?? ab.cooldown) - dt;
          if (!triggeredAbility && m.abilityTimers[ab.id] <= 0) {
            triggeredAbility = ab;
          }
        }
        if (triggeredAbility) {
          const ab = triggeredAbility;
          m.abilityTimers[ab.id] = ab.cooldown * (chilled ? 1.2 : 1.0);
          const tgDur = ab.telegraphDuration || 0.85;
          m.activeTelegraph = {
            ability: ab,
            remaining: tgDur,
            angle: angToPlayer,
            targetX: player.x,
            targetY: player.y,
          };

          if (ab.type === 'shockwave' || ab.type === 'nova') {
            state.vfx?.spawnTelegraph(m.x, m.y, ab.radius || 150, tgDur, ab.color || '#ef4444');
          } else if (ab.type === 'barrage') {
            state.vfx?.spawnTelegraph(m.x, m.y, {
              shape: 'cone',
              radius: 175,
              angle: angToPlayer,
              arc: 1.25,
              duration: tgDur,
              color: ab.color || '#67e8f9',
            });
          } else if (ab.type === 'charge') {
            state.vfx?.spawnTelegraph(m.x, m.y, {
              shape: 'line',
              length: ab.range || 260,
              width: m.radius * 2,
              angle: angToPlayer,
              duration: tgDur,
              color: ab.color || '#ef4444',
            });
          } else if (ab.type === 'summon') {
            state.vfx?.spawnTelegraph(m.x, m.y, 75, tgDur, ab.color || '#c084fc');
          }
          continue;
        }
      }

      // Charger Rush Windup / Dash
      if (m.chargerDash) {
        const cd = m.chargerDash;
        if (cd.windup > 0) {
          cd.windup -= dt;
          continue;
        }
        cd.remaining -= dt;
        const nx = m.x + Math.cos(cd.angle) * effSpeed * 2.55 * dt;
        const ny = m.y + Math.sin(cd.angle) * effSpeed * 2.55 * dt;
        const res = resolveCircleTileCollision(map, nx, ny, m.radius);
        m.x = res.x;
        m.y = res.y;
        if (!cd.hitPlayer && dist(m.x, m.y, player.x, player.y) <= m.radius + PLAYER_RADIUS + 4) {
          cd.hitPlayer = true;
          dealDamageToPlayer(state, Math.round(m.dmg * 1.25), m.damageType, m);
        }
        if (cd.remaining <= 0 || res.collided) {
          m.chargerDash = null;
          m.chargeTimer = 4.2;
        }
        continue;
      }

      if (m.aiType === 'charger' && m.chargeTimer <= 0 && dToPlayer >= 95 && dToPlayer <= 215) {
        m.chargerDash = {
          windup: 0.42,
          remaining: 0.4,
          angle: angToPlayer,
          hitPlayer: false,
        };
        state.vfx?.spawnTelegraph(m.x, m.y, {
          shape: 'line',
          length: Math.min(200, dToPlayer + 24),
          width: m.radius * 1.7,
          angle: angToPlayer,
          duration: 0.42,
          color: '#f97316',
        });
        continue;
      }

      // Summoner Minion Spawning
      if (m.aiType === 'summoner' && m.summonId) {
        m.summonTimer = (m.summonTimer ?? 3.0) - dt;
        if (m.summonTimer <= 0 && dToPlayer < 320) {
          m.summonTimer = m.summonCooldown || 8.0;
          summonMinionsNear(state, m, m.summonId, 1, m.maxSummons || 2);
        }
      }

      // Compute Steering Velocity (Approach / Kite + Pack Separation)
      let moveX = 0;
      let moveY = 0;
      const isRangedAi = m.aiType === 'ranged' || m.aiType === 'caster' || m.aiType === 'summoner' || (m.aiType === 'boss' && m.attackRange > 110);

      if (isRangedAi) {
        if (dToPlayer > m.attackRange * 0.9) {
          moveX = Math.cos(angToPlayer);
          moveY = Math.sin(angToPlayer);
        } else if (dToPlayer < 90 && !m.isBoss) {
          moveX = -Math.cos(angToPlayer) * 0.72;
          moveY = -Math.sin(angToPlayer) * 0.72;
        }
      } else {
        if (dToPlayer > m.attackRange + PLAYER_RADIUS - 4) {
          moveX = Math.cos(angToPlayer);
          moveY = Math.sin(angToPlayer);
        }
      }

      // Smooth Separation Steering so packs surround naturally without stacking
      let sepX = 0;
      let sepY = 0;
      for (let j = 0; j < alive.length; j++) {
        if (j === idx) continue;
        const other = alive[j];
        const minSep = m.radius + other.radius + 6;
        const dx = m.x - other.x;
        const dy = m.y - other.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > 0.001 && d2 < minSep * minSep) {
          const d = Math.sqrt(d2);
          const push = (minSep - d) / minSep;
          sepX += (dx / d) * push;
          sepY += (dy / d) * push;
        }
      }

      let fx = moveX + sepX * 1.15;
      let fy = moveY + sepY * 1.15;
      const fMag = Math.hypot(fx, fy);
      if (fMag > 0.05) {
        const scale = Math.min(1, fMag);
        fx = (fx / fMag) * scale;
        fy = (fy / fMag) * scale;
        const res = resolveCircleTileCollision(map, m.x + fx * effSpeed * dt, m.y + fy * effSpeed * dt, m.radius);
        m.x = res.x;
        m.y = res.y;
      }

      // Basic Attack Execution
      if (m.attackTimer <= 0 && dToPlayer <= m.attackRange + PLAYER_RADIUS + 6) {
        m.attackTimer = m.attackCooldown * (chilled ? 1.35 : 1.0);
        const atkDmgType =
          m.affixes?.find((a) => a.bonusDamageType)?.bonusDamageType || m.damageType || DAMAGE_TYPE.PHYSICAL;

        if (isRangedAi) {
          // Casters occasionally drop a telegraphed ground hazard under the player
          if (m.aiType === 'caster' && chance(0.32)) {
            const hzCol = m.projectileColor || '#4ade80';
            state.hazards.push({
              id: nextId('chaz'),
              fromPlayer: false,
              kind: 'caster_blast',
              x: player.x,
              y: player.y,
              radius: 48,
              delay: 0.78,
              timer: 0,
              duration: 0.85,
              tickTimer: 0,
              dmg: Math.round(m.dmg * 1.15),
              damageType: atkDmgType,
              color: hzCol,
              triggered: false,
              ownerId: m.id,
            });
            state.vfx?.spawnTelegraph(player.x, player.y, 48, 0.78, hzCol);
          } else {
            spawnEnemyProjectile(state, m, angToPlayer, 255, m.dmg, atkDmgType, m.projectileColor, 6, 1.65);
          }
        } else {
          // Melee strike
          state.vfx?.spawnSlash(m.x, m.y, angToPlayer, {
            radius: m.radius + 18,
            arc: 1.3,
            color: '#fca5a5',
            colorSecondary: '#ef4444',
            lineWidth: 4,
            duration: 0.14,
          });
          dealDamageToPlayer(state, m.dmg, atkDmgType, m);
        }
      }
    }

    // Periodically compact dead monsters (keep Boss/corpses cleaned quickly so arrays stay tight)
    for (let i = monsters.length - 1; i >= 0; i--) {
      if (monsters[i].dead) {
        monsters.splice(i, 1);
      }
    }
  }

  _updateLootAutoPickup(state, dt) {
    const map = state.map;
    const player = state.player;
    const loots = map?.loots;
    if (!loots || loots.length === 0 || player.dead) return;

    const autoPickupGear = Boolean(state.settings?.autoPickup);

    for (let i = loots.length - 1; i >= 0; i--) {
      const l = loots[i];
      l.age = (l.age || 0) + dt;

      const d = dist(player.x, player.y, l.x, l.y);
      const isCurrencyOrConsumable =
        l.kind === 'gold' ||
        l.kind === 'dust' ||
        l.kind === 'waystone' ||
        l.kind === 'abyss_seal' ||
        (l.kind === 'potion_hp' && (player.potions?.hp || 0) < MAX_POTION_STACK) ||
        (l.kind === 'potion_mp' && (player.potions?.mp || 0) < MAX_POTION_STACK);

      if (isCurrencyOrConsumable && d <= MAGNET_RADIUS) {
        if (d <= MAGNET_COLLECT_RADIUS) {
          collectLootEntry(state, i);
          continue;
        }
        // Smooth magnet pull toward player
        const ang = angleBetween(l.x, l.y, player.x, player.y);
        const pullSpeed = 240 + (MAGNET_RADIUS - d) * 3.5;
        l.x += Math.cos(ang) * pullSpeed * dt;
        l.y += Math.sin(ang) * pullSpeed * dt;
        continue;
      }

      // Optional auto-pickup for gear items (also vacuums white/blue items when auto-salvage is on, even if bag is full!)
      const salvageMode = state.settings?.autoSalvageMode || 'off';
      const willAutoSalvage =
        l.kind === 'item' &&
        l.item &&
        ((salvageMode === 'common' && l.item.rarity === RARITY.COMMON) ||
          (salvageMode === 'magic' && (l.item.rarity === RARITY.COMMON || l.item.rarity === RARITY.MAGIC)));

      if (
        l.kind === 'item' &&
        l.age >= 0.45 &&
        d <= AUTO_PICKUP_ITEM_RADIUS &&
        (willAutoSalvage || (autoPickupGear && (player.backpack?.length || 0) < getBackpackCapacity(player)))
      ) {
        collectLootEntry(state, i);
      }
    }
  }
}

// ============================================================================
// Dungeon Internal Waypoint Teleport & Main Quest Return Altar
// ============================================================================

export function spawnMainQuestReturnAltar(state, nearX, nearY, headline = '主线任务已完成！') {
  const map = state?.map;
  if (!map) return null;
  if (map.mainQuest) {
    map.mainQuest.completed = true;
    map.mainQuest.progress = map.mainQuest.target || 1;
    map.mainQuest.altarSpawned = true;
  }

  // Avoid spawning duplicate altars
  const existing = (map.portals || []).find((p) => p.isAltar || p.type === 'return_altar');
  if (existing) return existing;

  const altarPos = findDropSpot(map, nearX, nearY - 46, 26);
  const altar = {
    id: nextId('altar_return'),
    type: 'return_altar',
    isAltar: true,
    targetZone: 'town',
    label: '圣光回城祭坛 · 领取秘匣并返回圣所',
    x: altarPos.x,
    y: altarPos.y,
    radius: 32,
    interactRadius: 72,
    color: '#fde047',
  };
  map.portals = map.portals || [];
  map.portals.push(altar);

  // Also add an activated Waypoint right next to the Altar so player can fast-travel back to it!
  map.waypoints = map.waypoints || [];
  map.waypoints.push({
    id: nextId('wp_altar'),
    name: '圣光回城祭坛',
    roomKind: 'altar',
    x: altarPos.x,
    y: altarPos.y + 30,
    radius: 20,
    activated: true,
    isAltarWaypoint: true,
  });

  state.vfx?.spawnBeam?.(altarPos.x, altarPos.y, '#fde047', { height: 220, width: 28, duration: 2.2 });
  state.vfx?.spawnRing?.(altarPos.x, altarPos.y, 150, '#fde047', 0.8, { fillColor: 'rgba(250,204,21,0.22)' });
  state.vfx?.spawnBurst?.(altarPos.x, altarPos.y, { preset: 'levelup', count: 36, radius: 18 });
  state.sound?.playAltarDescend?.();

  notifyBanner(
    state,
    `✦ ${headline}【圣光回城祭坛】已降临！靠近按 [F] 或点击祭坛领取秘匣并回城`,
    '#fde047'
  );
  notifyHud(state);
  return altar;
}

export function teleportToWaypoint(state, waypointId) {
  const map = state?.map;
  const player = state?.player;
  if (!map?.waypoints || !player || player.dead) return { ok: false, reason: '当前无法传送' };
  const wp = map.waypoints.find((w) => w.id === waypointId);
  if (!wp) return { ok: false, reason: '未找到目标传送阵' };
  if (!wp.activated) return { ok: false, reason: '该传送阵尚未探索激活' };

  // Departure VFX
  state.vfx?.spawnRing?.(player.x, player.y, 56, '#38bdf8', 0.35, { fillColor: 'rgba(56,189,248,0.18)' });
  state.vfx?.spawnBurst?.(player.x, player.y, { color: '#67e8f9', count: 16, speed: 90 });

  const safePos = resolveCircleTileCollision(map, wp.x, wp.y + 12, PLAYER_RADIUS);
  player.x = safePos.x;
  player.y = safePos.y;
  player.vx = 0;
  player.vy = 0;
  player.dashState = null;

  revealFog(map, player.x, player.y, 8);
  state.vfx?.spawnRing?.(player.x, player.y, 72, '#38bdf8', 0.45, { fillColor: 'rgba(56,189,248,0.22)' });
  state.vfx?.spawnBurst?.(player.x, player.y, { color: '#bae6fd', count: 22, speed: 105 });
  state.sound?.playPortal?.();
  notifyBanner(state, `✦ 已传送至【${wp.name}】`, '#38bdf8');
  notifyHud(state);
  return { ok: true, waypoint: wp };
}

export function claimReturnAltarReward(state) {
  const map = state?.map;
  const player = state?.player;
  if (!map || !player || !map.mainQuest || !map.mainQuest.completed) {
    return { ok: false, reason: '主线尚未完成' };
  }
  if (map.mainQuest.altarClaimed) {
    return { ok: false, alreadyClaimed: true, reason: '本次秘匣奖励已领取' };
  }

  map.mainQuest.altarClaimed = true;
  const tier = map.tierInfo?.tier || 1;
  const lv = map.monsterLevel || player.level || 1;
  const mf = player.derived?.magicFind || 0;
  const catId = map.dungeonCategory || 'gear';

  const baseGold = Math.round((90 + lv * 20) * (1 + (tier - 1) * 0.35));
  const gold = catId === 'material' ? Math.round(baseGold * 2.2) : baseGold;
  const dust = catId === 'material' ? Math.round((28 + lv * 3.2) * (1 + (tier - 1) * 0.45)) : Math.round(8 + lv * 0.8);
  const waystones =
    catId === 'material'
      ? Math.max(2, Math.min(5, Math.ceil(tier / 2) + 1))
      : map.zoneType === ZONE_TYPE.DUNGEON
        ? Math.max(1, Math.min(3, Math.ceil(tier / 2)))
        : 1;
  const seals =
    catId === 'material' && (tier >= 2 || map.zoneType === ZONE_TYPE.DUNGEON)
      ? Math.max(1, Math.floor(tier / 2))
      : map.zoneType === ZONE_TYPE.DUNGEON && tier >= 2
        ? 1
        : 0;

  let bonusXp = 0;
  if (catId === 'xp') {
    bonusXp = Math.round((160 + lv * 55) * (1 + (tier - 1) * 0.45));
    grantXp(player, bonusXp);
  }

  player.currencies.gold = (player.currencies.gold || 0) + gold;
  player.currencies.dust = (player.currencies.dust || 0) + dust;
  player.currencies.waystones = (player.currencies.waystones || 0) + waystones;
  if (seals > 0) player.currencies.abyssSeals = (player.currencies.abyssSeals || 0) + seals;

  // Full heal at the sacred altar
  player.hp = player.derived?.maxHp || player.hp;
  player.mp = player.derived?.maxMp || player.mp;
  player.statuses = {};

  // Bonus gear cache (stronger MF in Gear Dungeons)
  const bonusItem = generateItem({
    ilvl: lv + 1,
    magicFind: mf + (catId === 'gear' ? 95 : 25),
    source: map.zoneType === ZONE_TYPE.DUNGEON ? 'boss' : 'chest_gold',
    classHint: player.classId,
  });
  let itemAddedToBag = false;
  if (bonusItem) {
    if ((player.backpack?.length || 0) < getBackpackCapacity(player)) {
      player.backpack.push(bonusItem);
      itemAddedToBag = true;
    } else {
      spawnGroundLoot(state, player.x, player.y + 18, {
        kind: 'item',
        item: bonusItem,
        rarity: bonusItem.rarity,
        label: bonusItem.name,
        color: RARITY_INFO[bonusItem.rarity]?.color || '#ffd84d',
        icon: bonusItem.icon,
      });
    }
  }

  state.vfx?.spawnLevelUp?.(player.x, player.y, { target: player, color: '#fde047', duration: 1.1 });
  state.sound?.playLevelUp?.();
  state.callbacks?.onSave?.();
  notifyHud(state);

  return { ok: true, gold, dust, waystones, seals, bonusXp, bonusItem, itemAddedToBag };
}
