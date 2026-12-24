// Mobile-native combat assist for 《灰烬圣所：暗影地牢》 (Mobile ARPG)
// Provides smart target locking, tap-vs-drag skill aiming coordinates,
// and tactical Auto-Battle AI (kiting, skill rotation, wall-safe dashes, auto-potions).

import {
  TILE_SIZE,
  ZONE_TYPE,
  CLASS_ID,
  ELITE_TIER,
} from '../core/constants.js';
import { clamp, dist, angleBetween } from '../core/utils.js';
import { CLASSES } from '../data/classes.js';
import { usePrimaryAttack, useClassSkill, usePotion } from './combatSystem.js';
import { isTileWalkable } from './dungeonGen.js';

const LOCK_RANGE_MELEE = 250;
const LOCK_RANGE_RANGED = 410;
const AUTO_SEARCH_RANGE = 560;
const OPTIMAL_KITE_DIST = 180;
const DEFAULT_SKILL_RANGE = 160;

export const SKILL_CAST_RANGES = {
  // Berserker
  cleave: 95,
  whirlwind: 90,
  leap_slam: 230,
  battle_cry: 128,
  // Ranger
  multishot: 260,
  piercing_arrow: 300,
  frost_trap: 200,
  shadow_dash: 170,
  // Arcanist
  void_orb: 280,
  chain_lightning: 260,
  frost_nova: 138,
  arcane_blink: 230,
};

function getActiveSkillBySlot(player, slotIdx) {
  const cls = CLASSES[player?.classId];
  if (!cls) return null;
  const activeSkills = cls.skills.filter((s) => s.type === 'active');
  return activeSkills[slotIdx] || null;
}

export function getSkillCastRange(skillId) {
  return SKILL_CAST_RANGES[skillId] ?? DEFAULT_SKILL_RANGE;
}

function isMonsterExplored(map, monster) {
  if (!map?.explored) return true;
  if (monster.aiState === 'aggro') return true;
  const tx = Math.floor(monster.x / TILE_SIZE);
  const ty = Math.floor(monster.y / TILE_SIZE);
  return Boolean(map.explored[ty]?.[tx]);
}

function isRangedClass(classId) {
  return classId === CLASS_ID.RANGER || classId === CLASS_ID.ARCANIST;
}

function isWorldPointWalkable(map, wx, wy) {
  const tx = Math.floor(wx / TILE_SIZE);
  const ty = Math.floor(wy / TILE_SIZE);
  return isTileWalkable(map, tx, ty);
}

/**
 * Checks that a dash/blink/leap along `angle` for `distance` lands on a walkable tile
 * and doesn't immediately slam into a wall right in front of the player.
 */
function hasClearDashPath(map, fromX, fromY, angle, distance) {
  if (!map || distance <= 16) return false;
  const steps = Math.max(4, Math.ceil(distance / 28));
  let walkableSteps = 0;
  for (let i = 1; i <= steps; i++) {
    const frac = i / steps;
    const cx = fromX + Math.cos(angle) * distance * frac;
    const cy = fromY + Math.sin(angle) * distance * frac;
    if (isWorldPointWalkable(map, cx, cy)) {
      walkableSteps += 1;
    } else if (i <= 2) {
      // Blocked right in front of the player -> wasteful wall dash
      return false;
    }
  }
  const endX = fromX + Math.cos(angle) * distance;
  const endY = fromY + Math.sin(angle) * distance;
  return isWorldPointWalkable(map, endX, endY) && walkableSteps >= Math.ceil(steps * 0.7);
}

/**
 * Nudges a desired unit movement vector around immediate wall corners so Auto-Battle
 * glides smoothly through corridors and past dungeon ruins.
 */
function steerAroundWalls(map, x, y, dirX, dirY) {
  const mag = Math.hypot(dirX, dirY);
  if (mag < 0.01) return { moveX: 0, moveY: 0 };

  const baseAngle = Math.atan2(dirY, dirX);
  const probeDist = 26;

  if (isWorldPointWalkable(map, x + Math.cos(baseAngle) * probeDist, y + Math.sin(baseAngle) * probeDist)) {
    return { moveX: Math.cos(baseAngle), moveY: Math.sin(baseAngle) };
  }

  const offsets = [0.55, -0.55, 1.05, -1.05, 1.55, -1.55];
  for (const offset of offsets) {
    const testAng = baseAngle + offset;
    if (isWorldPointWalkable(map, x + Math.cos(testAng) * probeDist, y + Math.sin(testAng) * probeDist)) {
      return { moveX: Math.cos(testAng), moveY: Math.sin(testAng) };
    }
  }

  return { moveX: Math.cos(baseAngle), moveY: Math.sin(baseAngle) };
}

/**
 * Picks the best living, explored monster within class lock range
 * (250px for Berserker, 410px for Ranger/Arcanist).
 * Prefers closest enemy with slight stickiness for `state.lockedMonster`
 * and slight priority for Elites/Bosses in melee range.
 *
 * @returns {{ monster: Object, x: number, y: number, angle: number, dist: number } | null}
 */
export function findSmartTarget(state) {
  const player = state?.player;
  const map = state?.map;
  if (!player || !map || player.dead || map.zoneType === ZONE_TYPE.TOWN) {
    if (state) state.lockedMonster = null;
    return null;
  }

  const monsters = map.monsters;
  if (!Array.isArray(monsters) || monsters.length === 0) {
    state.lockedMonster = null;
    return null;
  }

  const ranged = isRangedClass(player.classId);
  const lockRange = ranged ? LOCK_RANGE_RANGED : LOCK_RANGE_MELEE;
  const priorityMeleeRange = ranged ? 185 : 145;
  const prevLockedId = state.lockedMonster && !state.lockedMonster.dead ? state.lockedMonster.id : null;

  let bestMonster = null;
  let bestDist = Infinity;
  let bestScore = Infinity;

  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i];
    if (!m || m.dead) continue;

    const d = dist(player.x, player.y, m.x, m.y);
    if (d > lockRange) continue;
    if (!isMonsterExplored(map, m)) continue;

    let score = d;

    // Stickiness bonus keeps the lock reticle stable between similarly distant foes
    if (prevLockedId && m.id === prevLockedId) {
      score -= 38;
    }

    // Priority bonus for dangerous Elites & Bosses in close/melee range
    if (d <= priorityMeleeRange) {
      if (m.isBoss) {
        score -= 45;
      } else if (m.eliteTier === ELITE_TIER.RARE || m.eliteTier === ELITE_TIER.CHAMPION) {
        score -= 28;
      }
    }

    if (score < bestScore) {
      bestScore = score;
      bestDist = d;
      bestMonster = m;
    }
  }

  state.lockedMonster = bestMonster;

  if (!bestMonster) return null;

  return {
    monster: bestMonster,
    x: bestMonster.x,
    y: bestMonster.y,
    angle: angleBetween(player.x, player.y, bestMonster.x, bestMonster.y),
    dist: bestDist,
  };
}

/**
 * Computes the world-space aim target `(x, y)` for a skill cast or aiming reticle preview.
 * - While dragging (`dragInfo?.isDragging`): projects `(angle, distFrac)` onto the skill's cast range.
 * - On quick tap (`!dragInfo?.isDragging`): locks onto `findSmartTarget(state)`, or falls back to `player.facingAngle`.
 *
 * @returns {{ x: number, y: number, angle: number, range: number, skillId: string | null, targetMonster: Object | null }}
 */
export function getSkillAimPoint(state, slotIdx, dragInfo = null) {
  const player = state?.player;
  if (!player) {
    return { x: 0, y: 0, angle: 0, range: DEFAULT_SKILL_RANGE, skillId: null, targetMonster: null };
  }

  const skill = getActiveSkillBySlot(player, slotIdx);
  const skillId = skill?.id || null;
  const maxRange = getSkillCastRange(skillId);

  if (dragInfo && dragInfo.isDragging) {
    const angle = typeof dragInfo.angle === 'number' ? dragInfo.angle : (player.facingAngle || 0);
    const frac = clamp(typeof dragInfo.distFrac === 'number' ? dragInfo.distFrac : 0.65, 0, 1);
    const castDist = Math.max(24, maxRange * frac);
    return {
      x: player.x + Math.cos(angle) * castDist,
      y: player.y + Math.sin(angle) * castDist,
      angle,
      range: maxRange,
      skillId,
      targetMonster: null,
    };
  }

  const smart = findSmartTarget(state);
  if (smart) {
    const castDist = Math.min(smart.dist, maxRange);
    return {
      x: player.x + Math.cos(smart.angle) * castDist,
      y: player.y + Math.sin(smart.angle) * castDist,
      angle: smart.angle,
      range: maxRange,
      skillId,
      targetMonster: smart.monster,
    };
  }

  const fallbackAngle = typeof player.facingAngle === 'number' ? player.facingAngle : 0;
  const fallbackDist = maxRange * 0.75;
  return {
    x: player.x + Math.cos(fallbackAngle) * fallbackDist,
    y: player.y + Math.sin(fallbackAngle) * fallbackDist,
    angle: fallbackAngle,
    range: maxRange,
    skillId,
    targetMonster: null,
  };
}

function findAutoPursuitTarget(state) {
  const smart = findSmartTarget(state);
  if (smart) return smart;

  const player = state.player;
  const map = state.map;
  let best = null;
  let bestScore = Infinity;
  let bestDist = Infinity;

  for (const m of map.monsters || []) {
    if (!m || m.dead) continue;
    const d = dist(player.x, player.y, m.x, m.y);
    if (d > AUTO_SEARCH_RANGE) continue;

    // Prefer already-explored or aggroed enemies over unexplored ones behind walls
    const score = d + (isMonsterExplored(map, m) ? 0 : 90);
    if (score < bestScore) {
      bestScore = score;
      bestDist = d;
      best = m;
    }
  }

  if (!best) return null;
  return {
    monster: best,
    x: best.x,
    y: best.y,
    angle: angleBetween(player.x, player.y, best.x, best.y),
    dist: bestDist,
  };
}

function countMonstersWithin(map, x, y, radius) {
  let count = 0;
  for (const m of map?.monsters || []) {
    if (!m || m.dead) continue;
    if (dist(x, y, m.x, m.y) <= radius) count += 1;
  }
  return count;
}

function isSkillReady(player, skill) {
  if (!skill) return false;
  const rank = player.skillLevels?.[skill.id] || 0;
  if (rank <= 0) return false;
  if ((player.cooldowns?.[skill.id] || 0) > 0) return false;
  if (player.mp < (skill.manaCost || 0)) return false;
  return true;
}

function tryAutoCastSkill(state, target) {
  const player = state.player;
  const map = state.map;
  const cls = CLASSES[player.classId];
  if (!cls) return false;

  const activeSkills = cls.skills.filter((s) => s.type === 'active');
  const maxHp = player.derived?.maxHp || 100;
  const hpFrac = player.hp / maxHp;
  const d = target.dist;
  const ang = target.angle;
  const awayAng = ang + Math.PI;
  const nearbyCount = countMonstersWithin(map, player.x, player.y, 130);

  if (player.classId === CLASS_ID.BERSERKER) {
    // Slot 3: Battle Cry (sustain + burst when engaged)
    if (
      isSkillReady(player, activeSkills[3]) &&
      d <= 220 &&
      (hpFrac < 0.78 || nearbyCount >= 2 || target.monster.eliteTier !== ELITE_TIER.NORMAL)
    ) {
      return useClassSkill(state, 3, target.x, target.y);
    }

    // Slot 2: Leap Slam (gap-closer when landing near enemy is safe)
    if (
      isSkillReady(player, activeSkills[2]) &&
      d >= 105 &&
      d <= 225 &&
      hasClearDashPath(map, player.x, player.y, ang, Math.min(d, 220))
    ) {
      return useClassSkill(state, 2, target.x, target.y);
    }

    // Slot 1: Whirlwind (spin into close enemies)
    if (isSkillReady(player, activeSkills[1]) && d <= 96) {
      return useClassSkill(state, 1, target.x, target.y);
    }

    // Slot 0: Cleave (high-DPS melee arc)
    if (isSkillReady(player, activeSkills[0]) && d <= 88) {
      return useClassSkill(state, 0, target.x, target.y);
    }
    return false;
  }

  if (player.classId === CLASS_ID.RANGER) {
    // Slot 3: Shadow Dash (only disengage away from close threat if retreat path is clear!)
    if (isSkillReady(player, activeSkills[3]) && d < 92) {
      const dashDist = 155;
      if (hasClearDashPath(map, player.x, player.y, awayAng, dashDist)) {
        const rx = player.x + Math.cos(awayAng) * dashDist;
        const ry = player.y + Math.sin(awayAng) * dashDist;
        return useClassSkill(state, 3, rx, ry);
      }
      // Try perpendicular escape if backed against a wall
      for (const side of [Math.PI * 0.5, -Math.PI * 0.5]) {
        const sideAng = ang + side;
        if (hasClearDashPath(map, player.x, player.y, sideAng, dashDist)) {
          return useClassSkill(
            state,
            3,
            player.x + Math.cos(sideAng) * dashDist,
            player.y + Math.sin(sideAng) * dashDist
          );
        }
      }
    }

    // Slot 2: Frost Trap (place under approaching enemy)
    if (isSkillReady(player, activeSkills[2]) && d <= 195 && isWorldPointWalkable(map, target.x, target.y)) {
      return useClassSkill(state, 2, target.x, target.y);
    }

    // Slot 1: Piercing Arrow
    if (isSkillReady(player, activeSkills[1]) && d <= 360) {
      return useClassSkill(state, 1, target.x, target.y);
    }

    // Slot 0: Multishot
    if (isSkillReady(player, activeSkills[0]) && d <= 330) {
      return useClassSkill(state, 0, target.x, target.y);
    }
    return false;
  }

  // Arcanist
  // Slot 2: Frost Nova (instant self-peel & freeze when enemies close in)
  if (isSkillReady(player, activeSkills[2]) && d <= 132) {
    return useClassSkill(state, 2, player.x, player.y);
  }

  // Slot 3: Arcane Blink (only blink away from danger when destination is clear!)
  if (isSkillReady(player, activeSkills[3]) && (d < 96 || (hpFrac < 0.55 && d < 145))) {
    const blinkDist = 185;
    const candidates = [awayAng, ang + Math.PI * 0.55, ang - Math.PI * 0.55];
    for (const cAng of candidates) {
      if (hasClearDashPath(map, player.x, player.y, cAng, blinkDist)) {
        return useClassSkill(
          state,
          3,
          player.x + Math.cos(cAng) * blinkDist,
          player.y + Math.sin(cAng) * blinkDist
        );
      }
    }
  }

  // Slot 1: Chain Lightning
  if (isSkillReady(player, activeSkills[1]) && d <= 320) {
    return useClassSkill(state, 1, target.x, target.y);
  }

  // Slot 0: Void Orb
  if (isSkillReady(player, activeSkills[0]) && d <= 340) {
    return useClassSkill(state, 0, target.x, target.y);
  }

  return false;
}

/**
 * Runs tactical Auto-Battle steering, combat, skill rotation, and auto-potions.
 * Only active when `state.autoBattleEnabled` is true outside Town and player is not manually moving.
 *
 * @param {Object} state
 * @param {boolean} manualMoveActive
 * @param {number} dt
 * @returns {{ moveX: number, moveY: number }}
 */
export function updateAutoBattle(state, manualMoveActive = false, dt = 0.016) {
  if (
    !state?.autoBattleEnabled ||
    !state.player ||
    !state.map ||
    state.map.zoneType === ZONE_TYPE.TOWN ||
    state.player.dead ||
    manualMoveActive
  ) {
    return { moveX: 0, moveY: 0 };
  }

  const player = state.player;
  const map = state.map;
  const safeDt = clamp(dt || 0.016, 0, 0.1);

  // Decrement gentle skill pacing timer so skills weave cleanly with attacks
  state._autoBattleSkillCd = Math.max(0, (state._autoBattleSkillCd || 0) - safeDt);

  // 1. Auto-Potions (HP < 45%, MP < 22%)
  const maxHp = player.derived?.maxHp || 100;
  const maxMp = player.derived?.maxMp || 80;
  if (
    player.hp / maxHp < 0.45 &&
    (player.potions?.hp || 0) > 0 &&
    (player.potionCooldowns?.hp || 0) <= 0
  ) {
    usePotion(state, 'hp');
  }
  if (
    player.mp / maxMp < 0.22 &&
    (player.potions?.mp || 0) > 0 &&
    (player.potionCooldowns?.mp || 0) <= 0
  ) {
    usePotion(state, 'mp');
  }

  // 2. Acquire combat or pursuit target (within 560px)
  const target = findAutoPursuitTarget(state);
  if (!target) {
    return { moveX: 0, moveY: 0 };
  }

  const ranged = isRangedClass(player.classId);
  const d = target.dist;
  const ang = target.angle;

  // 3. Compute optimal movement/kiting steering vector
  let rawMoveX = 0;
  let rawMoveY = 0;

  if (ranged) {
    // Maintain ~180px optimal kiting sweet spot for Ranger & Arcanist
    const kiteCloseThreshold = OPTIMAL_KITE_DIST - 45; // 135px
    const kiteFarThreshold = OPTIMAL_KITE_DIST + 45;   // 225px
    if (d > kiteFarThreshold) {
      rawMoveX = Math.cos(ang);
      rawMoveY = Math.sin(ang);
    } else if (d < kiteCloseThreshold) {
      // Backpedal away from enemy; strafe smoothly if wall is behind
      const awayAng = ang + Math.PI;
      if (isWorldPointWalkable(map, player.x + Math.cos(awayAng) * 28, player.y + Math.sin(awayAng) * 28)) {
        rawMoveX = Math.cos(awayAng);
        rawMoveY = Math.sin(awayAng);
      } else {
        const strafeLeft = ang + Math.PI * 0.5;
        const strafeRight = ang - Math.PI * 0.5;
        if (isWorldPointWalkable(map, player.x + Math.cos(strafeLeft) * 28, player.y + Math.sin(strafeLeft) * 28)) {
          rawMoveX = Math.cos(strafeLeft);
          rawMoveY = Math.sin(strafeLeft);
        } else {
          rawMoveX = Math.cos(strafeRight);
          rawMoveY = Math.sin(strafeRight);
        }
      }
    }
  } else {
    // Berserker: close into melee range, or weave closely during Whirlwind
    if (player.whirlwindState) {
      const orbitAng = d > 34 ? ang : ang + Math.PI * 0.45;
      rawMoveX = Math.cos(orbitAng);
      rawMoveY = Math.sin(orbitAng);
    } else if (d > 48) {
      rawMoveX = Math.cos(ang);
      rawMoveY = Math.sin(ang);
    }
  }

  const steering = steerAroundWalls(map, player.x, player.y, rawMoveX, rawMoveY);

  // 4. Cast skills & primary attacks when not locked in dash/whirlwind
  if (!player.dashState && !player.whirlwindState) {
    let castSkill = false;
    if (state._autoBattleSkillCd <= 0) {
      castSkill = tryAutoCastSkill(state, target);
      if (castSkill) {
        state._autoBattleSkillCd = 0.35;
      }
    }

    const attackRange = ranged ? 360 : 74;
    if (!castSkill && d <= attackRange && (player.attackCooldown || 0) <= 0) {
      usePrimaryAttack(state, ang);
    }
  }

  return steering;
}
