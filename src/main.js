// Mobile-First Entry Point & Main Loop for 《灰烬圣所：暗影地牢 (手机触屏版)》

import {
  GAME_STATE,
  ZONE_TYPE,
  RARITY_INFO,
  DUNGEON_CATEGORY,
  getBackpackCapacity,
  getStashCapacity,
} from './core/constants.js';
import { clamp, angleBetween, dist } from './core/utils.js';
import {
  listSaveSlots,
  saveGameState,
  loadGameState,
  deleteSaveSlot,
  exportSaveJson,
  importSaveJson,
} from './core/saveSystem.js';
import { DUNGEONS_BY_ID, DIFFICULTY_TIERS } from './data/dungeons.js';
import {
  createNewCharacter,
  recomputeDerivedStats,
  allocateStat,
  upgradeSkill,
  resetSkills,
  equipItemFromBackpack,
  unequipSlot,
  sortBackpack,
} from './systems/characterSystem.js';
import {
  createTownMap,
  generateOutskirtsMap,
  generateDungeonMap,
  revealFog,
} from './systems/dungeonGen.js';
import {
  initBounties,
  claimBountyReward,
  refreshBounties,
  canOpenDungeon,
  payDungeonCost,
  craftDungeonResource,
  salvageItem,
  salvageByRarity,
  upgradeGearItem,
  reforgeGearItem,
  gambleItem,
  buyPotion,
  expandStorage,
  claimGuideStep,
} from './systems/questSystem.js';
import {
  CombatSystem,
  usePrimaryAttack,
  useClassSkill,
  usePotion,
  interactNearby,
  getNearestInteractable,
  pickupLootById,
  teleportToWaypoint,
  claimReturnAltarReward,
} from './systems/combatSystem.js';
import {
  findSmartTarget,
  getSkillAimPoint,
  updateAutoBattle,
} from './systems/mobileAssist.js';
import {
  loadDisplaySettings,
  saveDisplaySettings,
  getDefaultDisplaySettings,
  getVisibleViewportSize,
  computeDisplayMetrics,
} from './systems/displayConfig.js';
import { TouchController } from './input/touchController.js';
import { initSpriteAtlas } from './rendering/pixelArt.js';
import { VfxManager } from './rendering/vfx.js';
import { WorldRenderer } from './rendering/renderer.js';
import { soundEngine } from './audio/soundEngine.js';
import { MobileUIManager } from './ui/mobileUiManager.js';

const gameRoot = document.getElementById('game-root');
const canvas = document.getElementById('game-canvas');
const minimapCanvas = document.getElementById('minimap-canvas');

initSpriteAtlas();

const vfx = new VfxManager();
const renderer = new WorldRenderer(canvas, minimapCanvas);
const combat = new CombatSystem();

let displaySettings = loadDisplaySettings();
let currentDisplayMetrics = null;

function applyDisplayLayout(nextPartial = null, persist = false, announce = false) {
  if (nextPartial) {
    displaySettings = saveDisplaySettings({ ...displaySettings, ...nextPartial });
  } else if (persist) {
    displaySettings = saveDisplaySettings(displaySettings);
  }

  const { viewportW, viewportH } = getVisibleViewportSize();
  const metrics = computeDisplayMetrics(viewportW, viewportH, displaySettings);
  currentDisplayMetrics = metrics;

  if (gameRoot) {
    if (metrics.isLetterboxed) {
      gameRoot.classList.add('letterboxed');
      gameRoot.style.inset = 'auto';
      gameRoot.style.left = `${metrics.offsetX}px`;
      gameRoot.style.top = `${metrics.offsetY}px`;
      gameRoot.style.width = `${metrics.stageW}px`;
      gameRoot.style.height = `${metrics.stageH}px`;
    } else {
      gameRoot.classList.remove('letterboxed');
      gameRoot.style.inset = '0';
      gameRoot.style.left = '';
      gameRoot.style.top = '';
      gameRoot.style.width = `${metrics.stageW}px`;
      gameRoot.style.height = `${metrics.stageH}px`;
    }
    gameRoot.style.setProperty('--hud-scale', String(metrics.hudScale));
    gameRoot.style.setProperty('--pad-scale', String(metrics.padScale));
    gameRoot.style.setProperty('--joy-size', `${metrics.joySize}px`);
    gameRoot.style.setProperty('--knob-size', `${metrics.knobSize}px`);
  }

  renderer.setZoom(metrics.cameraZoom);
  renderer.resize();

  if (touch) {
    touch.maxRadius = metrics.joyMaxRadius;
  }
  if (ui) {
    ui.syncDisplayUi(metrics);
    if (announce) {
      ui.showBanner(`显示方案：${metrics.preset.name} · ${metrics.fit.name}`, 1.6);
    }
  }
  return metrics;
}

const state = {
  phase: GAME_STATE.TITLE,
  slotIndex: 0,
  lastSavedAt: 0,
  player: null,
  map: null,
  zone: null,
  projectiles: [],
  hazards: [],
  bounties: [],
  stats: {
    kills: 0,
    eliteKills: 0,
    bossKills: 0,
    dungeonsCleared: 0,
    itemsFound: 0,
    totalDamageDealt: 0,
  },
  guide: {
    claimedIds: [],
    flags: {},
    collapsed: false,
  },
  highestTierUnlocked: 1,
  maxUnlockedTier: 1,
  settings: {
    muted: false,
    volume: 0.45,
    autoPickup: true,
    autoSalvageMode: 'off',
  },
  autoBattleEnabled: false,
  vfx,
  sound: soundEngine,
  targetMonster: null,
  targetMonsterTimer: 0,
  lockedMonster: null,
  hoveredEntity: null,
  hoveredLootId: null,
  hoveredSkillIndex: null,
  aimWorldX: 0,
  aimWorldY: 0,
  skillDragAimX: null,
  skillDragAimY: null,
  dragAimCancelled: false,
  lastAltarReward: null,
  callbacks: {},
};

// Keyboard fallback for desktop testing alongside full mobile multi-touch
const keys = new Set();
const input = {
  moveX: 0,
  moveY: 0,
};

let autoSaveTimer = 0;
let fpsFrames = 0;
let fpsAccum = 0;
let currentFps = 60;
let lastExplorationPct = 0;
let hudTickAccum = 0;

function persistGame(showFeedback = false) {
  if (!state.player) return false;
  state.highestTierUnlocked = Math.max(state.highestTierUnlocked || 1, state.maxUnlockedTier || 1);
  state.maxUnlockedTier = state.highestTierUnlocked;
  const res = saveGameState(state, state.slotIndex);
  if (res.ok) {
    state.lastSavedAt = res.savedAt;
    if (showFeedback) {
      soundEngine.playUiClick();
      const t = new Date(res.savedAt);
      const hh = String(t.getHours()).padStart(2, '0');
      const mm = String(t.getMinutes()).padStart(2, '0');
      const ss = String(t.getSeconds()).padStart(2, '0');
      ui.showBanner(`已保存到本地栏位 ${state.slotIndex + 1} (${hh}:${mm}:${ss})`, 2.0);
      ui.flashSavedButton();
    }
  }
  return res.ok;
}

function returnToCharacterSelect() {
  if (state.player) persistGame(false);
  touch.resetAll();
  keys.clear();
  state.autoBattleEnabled = false;
  ui.setAutoBattleActive(false);
  state.phase = GAME_STATE.TITLE;
  soundEngine.playUiClick();
  ui.showTitleScreen(listSaveSlots());
}

function enterZone(mapObj, bannerText) {
  state.map = mapObj;
  const subParts = [];
  if (mapObj.zoneType === ZONE_TYPE.TOWN) {
    subParts.push('安全区 · 恢复与整备');
    state.autoBattleEnabled = false;
    ui.setAutoBattleActive(false);
  } else {
    state.guide = state.guide || { claimedIds: [], flags: {}, collapsed: false };
    state.guide.flags = state.guide.flags || {};
    state.guide.flags.enteredField = true;
    subParts.push(`Lv.${mapObj.monsterLevel || state.player.level}`);
    if (mapObj.categoryInfo) subParts.push(mapObj.categoryInfo.badge);
  }
  state.zone = {
    id: mapObj.id,
    name: mapObj.name || mapObj.dungeonDef?.name || '灰烬圣所',
    type: mapObj.zoneType,
    tier: mapObj.tierInfo?.tier || 0,
    tierInfo: mapObj.tierInfo || null,
    subtitle: subParts.join(' · '),
    modifiers: mapObj.modifiers || [],
    monsterLevel: mapObj.monsterLevel || state.player.level,
  };
  state.projectiles = [];
  state.hazards = [];
  state.targetMonster = null;
  state.targetMonsterTimer = 0;
  state.lockedMonster = null;
  state.hoveredEntity = null;
  state.hoveredLootId = null;
  state.hoveredSkillIndex = null;
  state.skillDragAimX = null;
  state.skillDragAimY = null;
  state.dragAimCancelled = false;
  state.lastAltarReward = null;
  touch.resetAll();
  vfx.clear();

  state.player.x = mapObj.spawnPos.x;
  state.player.y = mapObj.spawnPos.y;
  state.player.vx = 0;
  state.player.vy = 0;
  state.player.dashState = null;
  state.player.whirlwindTimer = 0;

  if (mapObj.zoneType === ZONE_TYPE.TOWN) {
    state.player.hp = state.player.derived.maxHp;
    state.player.mp = state.player.derived.maxMp;
  }

  revealFog(mapObj, state.player.x, state.player.y, 8);
  soundEngine.playPortal();
  soundEngine.setAmbientZone(mapObj.zoneType);
  if (bannerText) ui.showBanner(bannerText, 2.6);
  ui.updateHud(state, currentFps, lastExplorationPct);
  persistGame(false);
}

function enterTown(bannerText = '灰烬营地 · 安全整备区') {
  enterZone(createTownMap(), bannerText);
}

function enterOutskirts(category = DUNGEON_CATEGORY.XP) {
  const map = generateOutskirtsMap(state.player.level, category);
  enterZone(map, `${map.name} · 怪物等级 Lv.${map.monsterLevel}`);
}

function enterDungeonById(dungeonId, tierNumber = 1, selectedModifiers = null, category = DUNGEON_CATEGORY.GEAR) {
  const dungeonDef = DUNGEONS_BY_ID[dungeonId];
  if (!dungeonDef) return;

  if (dungeonDef.isOpenField || dungeonId === 'outskirts') {
    ui.closeModal();
    enterOutskirts(category);
    return;
  }

  const tierIdx = clamp((tierNumber || 1) - 1, 0, DIFFICULTY_TIERS.length - 1);
  const tierInfo = DIFFICULTY_TIERS[tierIdx];

  if (!canOpenDungeon(state.player, dungeonDef, tierInfo)) {
    ui.showBanner('开启秘境所需的符石或深渊印记不足！', 2.4);
    soundEngine.playUiClick();
    return;
  }

  if (!payDungeonCost(state.player, dungeonDef, tierInfo)) {
    ui.showBanner('资源扣除失败，请检查符石数量。', 2.2);
    return;
  }

  const mods = Array.isArray(selectedModifiers) ? selectedModifiers : [];
  const dMap = generateDungeonMap(dungeonDef, tierInfo, mods, state.player.level, category);
  ui.closeModal();
  enterZone(dMap, `${dMap.name} · ${tierInfo.name} (Lv.${dMap.monsterLevel})`);
}

function startNewRun(classId, heroName, slotIndex = 0) {
  soundEngine.unlock();
  const cleanName = (heroName || '').trim() || '灰烬行者';
  const player = createNewCharacter(classId, cleanName);
  state.slotIndex = Number.isInteger(slotIndex) ? slotIndex : 0;
  state.player = player;
  state.bounties = initBounties(player.level);
  state.stats = {
    kills: 0,
    eliteKills: 0,
    bossKills: 0,
    dungeonsCleared: 0,
    itemsFound: 0,
    totalDamageDealt: 0,
  };
  state.guide = { claimedIds: [], flags: {}, collapsed: false };
  state.highestTierUnlocked = 1;
  state.maxUnlockedTier = 1;
  state.phase = GAME_STATE.PLAYING;

  ui.hideTitleScreen();
  ui.hideDeathScreen();
  enterTown(`欢迎来到灰烬圣所，${player.name}！左手滑屏移动，右手普攻/拖拽施放技能`);
  persistGame(false);
}

function loadSavedSlot(slotIndex = 0) {
  soundEngine.unlock();
  const saved = loadGameState(slotIndex);
  if (!saved || !saved.player) {
    ui.showBanner(`栏位 ${slotIndex + 1} 暂无存档。`, 2.0);
    return;
  }
  state.slotIndex = saved.slotIndex ?? slotIndex;
  state.lastSavedAt = saved.savedAt || Date.now();
  const fresh = createNewCharacter(saved.player.classId, saved.player.name);
  Object.assign(fresh, saved.player);
  fresh.dead = false;
  fresh.cooldowns = {};
  fresh.potionCooldowns = { hp: 0, mp: 0 };
  fresh.buffs = [];
  fresh.statuses = {};
  fresh.dashState = null;
  fresh.whirlwindTimer = 0;
  recomputeDerivedStats(fresh);
  fresh.hp = fresh.derived.maxHp;
  fresh.mp = fresh.derived.maxMp;

  state.player = fresh;
  state.bounties = Array.isArray(saved.bounties) && saved.bounties.length > 0
    ? saved.bounties
    : initBounties(fresh.level);
  state.stats = Object.assign(
    { kills: 0, eliteKills: 0, bossKills: 0, dungeonsCleared: 0, itemsFound: 0, totalDamageDealt: 0 },
    saved.stats || {}
  );
  state.guide = Object.assign({ claimedIds: [], flags: {}, collapsed: false }, saved.guide || {});
  state.highestTierUnlocked = saved.highestTierUnlocked || 1;
  state.maxUnlockedTier = state.highestTierUnlocked;
  state.settings = Object.assign(
    { muted: false, volume: 0.45, autoPickup: true, autoSalvageMode: 'off' },
    saved.settings || {}
  );
  soundEngine.setMuted(!!state.settings.muted);
  soundEngine.setVolume(state.settings.volume ?? 0.45);
  ui.updateSoundIcon(soundEngine.isMuted());

  state.phase = GAME_STATE.PLAYING;
  ui.hideTitleScreen();
  ui.hideDeathScreen();
  enterTown(`欢迎归来，${fresh.name} (Lv.${fresh.level} · 栏位 ${state.slotIndex + 1})`);
}

function handleNpcOpen(npcType) {
  touch.resetAll();
  soundEngine.playUiClick();
  if (npcType === 'blacksmith') ui.openPanel('blacksmith', state);
  else if (npcType === 'bounty') ui.openPanel('bounties', state);
  else if (npcType === 'dungeon_material') ui.openDungeonCategory(DUNGEON_CATEGORY.MATERIAL, state);
  else if (npcType === 'dungeon_gear') ui.openDungeonCategory(DUNGEON_CATEGORY.GEAR, state);
  else if (npcType === 'dungeon_xp') ui.openDungeonCategory(DUNGEON_CATEGORY.XP, state);
  else if (npcType === 'obelisk') ui.openPanel('dungeon', state);
  else if (npcType === 'stash') ui.openPanel('stash', state);
}

function handlePortalEnter(portal) {
  if (!portal) return;
  if (portal.isAltar || portal.type === 'return_altar') {
    touch.resetAll();
    ui.openPanel('altar', state);
    return;
  }
  if (portal.targetZone === 'town' || portal.type === 'town') {
    enterTown('已返回灰烬营地');
  } else if (portal.targetZone === 'outskirts' || portal.type === 'outskirts') {
    enterOutskirts(DUNGEON_CATEGORY.XP);
  } else {
    ui.openPanel('dungeon', state);
  }
}

function resolveItemTarget(source, key) {
  if (!state.player) return null;
  if (source === 'equipment' || source === 'equipped') return state.player.equipment?.[key] || null;
  if (source === 'backpack') return state.player.backpack?.[Number(key)] || null;
  return null;
}

function performSmartPrimaryAttack() {
  if (state.phase !== GAME_STATE.PLAYING || ui.isAnyOverlayOpen() || !state.player || state.player.dead) return;
  const locked = findSmartTarget(state);
  state.lockedMonster = locked ? locked.monster : null;
  const aimAngle = locked
    ? locked.angle
    : (typeof state.player.facingAngle === 'number' ? state.player.facingAngle : (state.player.facingLeft ? Math.PI : 0));
  usePrimaryAttack(state, aimAngle);
}

// Combat callbacks
state.callbacks = {
  onBanner: (text) => ui.showBanner(text, 2.4),
  onOpenNpc: (npcType) => handleNpcOpen(npcType),
  onOpenWaypoints: () => {
    touch.resetAll();
    ui.openPanel('waypoints', state);
  },
  onOpenAltar: () => {
    touch.resetAll();
    ui.openPanel('altar', state);
  },
  onEnterPortal: (portal) => handlePortalEnter(portal),
  onPlayerDeath: () => {
    touch.resetAll();
    state.autoBattleEnabled = false;
    ui.setAutoBattleActive(false);
    state.phase = GAME_STATE.DEAD;
    keys.clear();
    ui.closeModal();
    ui.showDeathScreen(state);
    persistGame(false);
  },
  onHudDirty: () => {
    ui.updateHud(state, currentFps, lastExplorationPct);
    if (ui.isModalOpen()) ui.refreshActiveModal(state);
  },
  onSave: () => persistGame(false),
};

// Mobile UI Manager
const ui = new MobileUIManager({
  onStartNew: (classId, heroName, slotIndex) => startNewRun(classId, heroName, slotIndex),
  onLoadSlot: (slotIndex) => loadSavedSlot(slotIndex),
  onDeleteSlot: (slotIndex) => {
    deleteSaveSlot(slotIndex);
    ui.renderTitleScreen(listSaveSlots());
  },
  onManualSave: () => persistGame(true),
  onReturnToTitle: () => returnToCharacterSelect(),
  onRespawn: () => {
    if (!state.player) return;
    state.phase = GAME_STATE.PLAYING;
    state.player.dead = false;
    state.player.statuses = {};
    state.player.buffs = [];
    state.player.cooldowns = {};
    state.player.potionCooldowns = { hp: 0, mp: 0 };
    state.player.dashState = null;
    state.player.whirlwindTimer = 0;
    state.player.invulnTimer = 0.6;
    recomputeDerivedStats(state.player);
    state.player.hp = state.player.derived.maxHp;
    state.player.mp = state.player.derived.maxMp;
    ui.hideDeathScreen();
    enterTown('你在灰烬圣所重塑了身躯 · 状态已完全恢复');
  },
  onAllocateStat: (statKey, amount) => {
    if (!state.player) return;
    const spent = allocateStat(state.player, statKey, amount);
    if (spent && spent.ok !== false) {
      state.guide = state.guide || { claimedIds: [], flags: {}, collapsed: false };
      state.guide.flags = state.guide.flags || {};
      state.guide.flags.allocatedStat = true;
      soundEngine.playUiClick();
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    }
  },
  onUpgradeSkill: (skillId) => {
    if (!state.player) return;
    const res = upgradeSkill(state.player, skillId);
    if (res && res.ok !== false) {
      soundEngine.playCraft();
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    }
  },
  onResetSkills: () => {
    if (!state.player) return;
    const res = resetSkills(state.player);
    if (res && res.ok) {
      soundEngine.playCraft();
      ui.showBanner('技能点已重置！', 2.0);
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    } else {
      ui.showBanner(res?.reason || '金币不足或无可重置技能点', 2.0);
    }
  },
  onEquipItem: (bagIdx) => {
    if (!state.player) return;
    const res = equipItemFromBackpack(state.player, bagIdx);
    if (res && res.ok) {
      soundEngine.playPickup('equip');
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    } else if (res && res.reason) {
      soundEngine.playUiClick();
      ui.showBanner(res.reason, 2.4);
    }
  },
  onUnequipSlot: (slot) => {
    if (!state.player) return;
    const res = unequipSlot(state.player, slot);
    if (res && res.ok) {
      soundEngine.playPickup('equip');
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    } else {
      ui.showBanner(res?.reason || '背包已满！', 2.0);
    }
  },
  onSortBag: () => {
    if (!state.player) return;
    sortBackpack(state.player);
    soundEngine.playUiClick();
    ui.refreshActiveModal(state);
    persistGame(false);
  },
  onSalvageItem: (bagIdx) => {
    if (!state.player) return;
    const res = salvageItem(state.player, bagIdx);
    if (res && res.ok) {
      soundEngine.playCraft();
      ui.showBanner(`分解获得 +${res.gold} 金币，+${res.dust} 粉尘`, 1.8);
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    }
  },
  onSalvageBulk: (rarities) => {
    if (!state.player) return;
    const res = salvageByRarity(state.player, rarities);
    if (res && res.count > 0) {
      soundEngine.playCraft();
      ui.showBanner(`批量分解 ${res.count} 件：+${res.gold} 金币，+${res.dust} 粉尘`, 2.2);
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    } else {
      ui.showBanner('背包中没有符合条件的装备可分解。', 1.8);
    }
  },
  onUpgradeItem: (source, key) => {
    const item = resolveItemTarget(source, key);
    if (!item) return;
    const res = upgradeGearItem(state.player, item);
    if (res && res.ok) {
      state.guide = state.guide || { claimedIds: [], flags: {}, collapsed: false };
      state.guide.flags = state.guide.flags || {};
      state.guide.flags.usedForge = true;
      soundEngine.playCraft();
      ui.showBanner(`强化成功！${item.name} +${item.upgradeLevel}`, 2.0);
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    } else {
      ui.showBanner(res?.reason || '材料不足或已满级', 2.0);
    }
  },
  onReforgeItem: (source, key) => {
    const item = resolveItemTarget(source, key);
    if (!item) return;
    const res = reforgeGearItem(state.player, item);
    if (res && res.ok) {
      state.guide = state.guide || { claimedIds: [], flags: {}, collapsed: false };
      state.guide.flags = state.guide.flags || {};
      state.guide.flags.usedForge = true;
      soundEngine.playCraft();
      ui.showBanner(`词条重铸完成：${item.name}`, 2.0);
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    } else {
      ui.showBanner(res?.reason || '无法重铸或材料不足', 2.0);
    }
  },
  onGamble: (slot) => {
    if (!state.player) return { ok: false };
    const res = gambleItem(state.player, slot);
    if (res && res.ok && res.item) {
      soundEngine.playLootDrop(res.item.rarity);
      const rName = RARITY_INFO[res.item.rarity]?.name || '';
      ui.showBanner(`黑市赌博获得【${rName}】${res.item.name}！`, 2.2);
      ui.updateHud(state, currentFps, lastExplorationPct);
      persistGame(false);
    } else {
      soundEngine.playUiClick();
      ui.showBanner(res?.reason || '金币不足或背包已满', 2.0);
    }
    return res;
  },
  onBuyPotion: (kind, qty) => {
    if (!state.player) return;
    const res = buyPotion(state.player, kind, qty);
    if (res && res.ok) {
      soundEngine.playPickup('gold');
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    } else {
      ui.showBanner(res?.reason || '金币不足或药水已满', 1.8);
    }
  },
  onDepositStash: (bagIdx) => {
    if (!state.player) return;
    if ((state.player.stash?.length || 0) >= getStashCapacity(state.player)) {
      ui.showBanner('储物箱已满！可在下方消耗材料扩建储物箱。', 2.0);
      return;
    }
    const [item] = state.player.backpack.splice(bagIdx, 1);
    if (item) {
      state.player.stash.push(item);
      soundEngine.playPickup('equip');
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    }
  },
  onWithdrawStash: (stashIdx) => {
    if (!state.player) return;
    if ((state.player.backpack?.length || 0) >= getBackpackCapacity(state.player)) {
      ui.showBanner('背包已满，请先清理或扩建空间！', 2.0);
      return;
    }
    const [item] = state.player.stash.splice(stashIdx, 1);
    if (item) {
      state.player.backpack.push(item);
      soundEngine.playPickup('equip');
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    }
  },
  onClaimBounty: (bountyId) => {
    const res = claimBountyReward(state, bountyId);
    if (res && res.ok) {
      state.guide = state.guide || { claimedIds: [], flags: {}, collapsed: false };
      state.guide.flags = state.guide.flags || {};
      state.guide.flags.claimedBounty = true;
      soundEngine.playLevelUp();
      ui.showBanner('悬赏交付成功！已刷新新契约', 2.2);
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    }
  },
  onRefreshBounties: () => {
    const res = refreshBounties(state, false);
    if (res && res.ok) {
      soundEngine.playUiClick();
      ui.showBanner('已刷新新的悬赏契约！', 1.8);
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    } else {
      ui.showBanner(res?.reason || '金币不足', 1.8);
    }
  },
  onClaimGuideStep: (stepId) => {
    const res = claimGuideStep(state, stepId);
    if (res && res.ok) {
      soundEngine.playLevelUp();
      ui.showBanner(`✦ 指引达成【${res.step.title}】！获得 ${res.step.rewardText}`, 2.5);
      ui.updateHud(state, currentFps, lastExplorationPct);
      persistGame(false);
    }
  },
  onToggleGuideCollapse: () => {
    state.guide = state.guide || { claimedIds: [], flags: {}, collapsed: false };
    state.guide.collapsed = !state.guide.collapsed;
    ui.updateHud(state, currentFps, lastExplorationPct);
    persistGame(false);
  },
  onEnterDungeon: (dungeonId, tierNumber, mods, category) => {
    enterDungeonById(dungeonId, tierNumber, mods, category);
  },
  onCraftResource: (recipeId) => {
    if (!state.player) return;
    const res = craftDungeonResource(state.player, recipeId);
    if (res && res.ok) {
      soundEngine.playCraft();
      ui.showBanner(`炼金成功：${res.recipe?.name || '获得秘境资源'}`, 2.0);
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    } else {
      ui.showBanner(res?.reason || '合成材料不足', 2.0);
    }
  },
  onTogglePortal: () => {
    if (state.phase !== GAME_STATE.PLAYING || !state.map) return;
    touch.resetAll();
    if (state.map.zoneType === ZONE_TYPE.TOWN) {
      ui.openPanel('dungeon', state);
    } else {
      enterTown('通过回城卷轴返回灰烬营地');
    }
  },
  onTeleportWaypoint: (wpId) => {
    if (state.phase !== GAME_STATE.PLAYING) return;
    teleportToWaypoint(state, wpId);
  },
  onClaimAltarReward: () => {
    if (state.phase !== GAME_STATE.PLAYING) return;
    const res = claimReturnAltarReward(state);
    if (res && res.ok) state.lastAltarReward = res;
  },
  onAltarReturnTown: () => {
    if (state.phase !== GAME_STATE.PLAYING) return;
    enterTown('通过圣光回城祭坛凯旋返回灰烬营地！');
  },
  onToggleAutoBattle: () => {
    if (state.phase !== GAME_STATE.PLAYING) return;
    if (state.map?.zoneType === ZONE_TYPE.TOWN) {
      ui.showBanner('进入野外或秘境后即可开启自动战斗辅助', 2.0);
      return;
    }
    state.autoBattleEnabled = !state.autoBattleEnabled;
    ui.setAutoBattleActive(state.autoBattleEnabled);
    soundEngine.playUiClick();
    ui.showBanner(state.autoBattleEnabled ? '✦ 自动战斗已开启（滑动摇杆随时接管）' : '自动战斗已关闭', 1.8);
  },
  onToggleMute: () => {
    soundEngine.unlock();
    const muted = soundEngine.toggleMute();
    state.settings.muted = muted;
    ui.updateSoundIcon(muted);
    persistGame(false);
  },
  onExportSave: () => {
    persistGame(false);
    return exportSaveJson(state.slotIndex);
  },
  onImportSave: (jsonStr) => {
    const ok = importSaveJson(jsonStr, state.slotIndex);
    if (ok) {
      ui.closeModal();
      loadSavedSlot(state.slotIndex);
      ui.showBanner(`存档已导入至栏位 ${state.slotIndex + 1}！`, 2.2);
    } else {
      ui.showBanner('存档 JSON 格式无效，导入失败。', 2.2);
    }
    return ok;
  },
  onToggleAutoPickup: () => {
    state.settings.autoPickup = !state.settings.autoPickup;
    soundEngine.playUiClick();
    ui.showBanner(`自动拾取装备：${state.settings.autoPickup ? '已开启' : '已关闭'}`, 1.8);
    ui.refreshActiveModal(state);
    persistGame(false);
  },
  onCycleAutoSalvage: () => {
    const order = ['off', 'common', 'magic'];
    const cur = state.settings.autoSalvageMode || 'off';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    state.settings.autoSalvageMode = next;
    soundEngine.playUiClick();
    const msg =
      next === 'magic'
        ? '自动分解已开启：白装 + 蓝装'
        : next === 'common'
          ? '自动分解已开启：仅白装'
          : '自动分解已关闭';
    ui.showBanner(msg, 2.0);
    ui.refreshActiveModal(state);
    persistGame(false);
  },
  onExpandStorage: (target) => {
    if (!state.player) return;
    const res = expandStorage(state, target);
    if (res && res.ok) {
      soundEngine.playLevelUp();
      const label = target === 'stash' ? '储物箱' : '随身背包';
      ui.showBanner(`★ ${label}扩建成功！容量提升至 ${res.newCapacity} 格`, 2.4);
      ui.updateHud(state, currentFps, lastExplorationPct);
      ui.refreshActiveModal(state);
      persistGame(false);
    } else {
      soundEngine.playUiClick();
      ui.showBanner(res?.reason || '扩建材料不足', 2.2);
    }
  },
  onChangeDisplaySettings: (partial) => {
    soundEngine.playUiClick();
    applyDisplayLayout(partial, true, Boolean(partial?.presetId || partial?.fitMode));
  },
  onResetDisplaySettings: () => {
    soundEngine.playUiClick();
    applyDisplayLayout(getDefaultDisplaySettings(), true, true);
  },
  getDisplayMetrics: () => currentDisplayMetrics || applyDisplayLayout(),
});

// Dual-Thumb Mobile Touch Controller
const touch = new TouchController({
  onUnlockAudio: () => soundEngine.unlock(),
  onAttackStart: () => {
    performSmartPrimaryAttack();
  },
  onAttackEnd: () => {},
  onSkillTap: (slotIdx) => {
    state.hoveredSkillIndex = null;
    state.skillDragAimX = null;
    state.skillDragAimY = null;
    state.dragAimCancelled = false;
    if (state.phase !== GAME_STATE.PLAYING || ui.isAnyOverlayOpen()) return;
    const aim = getSkillAimPoint(state, slotIdx, null);
    useClassSkill(state, slotIdx, aim.x, aim.y);
  },
  onSkillDragStart: (slotIdx) => {
    if (state.phase !== GAME_STATE.PLAYING || ui.isAnyOverlayOpen()) return;
    state.hoveredSkillIndex = slotIdx + 1;
    state.dragAimCancelled = false;
  },
  onSkillDragMove: (slotIdx, dragInfo) => {
    if (state.phase !== GAME_STATE.PLAYING || ui.isAnyOverlayOpen()) return;
    state.hoveredSkillIndex = slotIdx + 1;
    state.dragAimCancelled = Boolean(dragInfo.cancelled);
    const aim = getSkillAimPoint(state, slotIdx, dragInfo);
    state.skillDragAimX = aim.x;
    state.skillDragAimY = aim.y;
  },
  onSkillDragRelease: (slotIdx, dragInfo) => {
    state.hoveredSkillIndex = null;
    state.skillDragAimX = null;
    state.skillDragAimY = null;
    state.dragAimCancelled = false;
    if (state.phase !== GAME_STATE.PLAYING || ui.isAnyOverlayOpen()) return;
    if (dragInfo && dragInfo.cancelled) {
      soundEngine.playUiClick();
      return;
    }
    const aim = getSkillAimPoint(state, slotIdx, dragInfo);
    useClassSkill(state, slotIdx, aim.x, aim.y);
  },
  onInteract: () => {
    if (state.phase !== GAME_STATE.PLAYING || ui.isAnyOverlayOpen()) return;
    interactNearby(state);
  },
  onPotion: (kind) => {
    if (state.phase !== GAME_STATE.PLAYING || ui.isAnyOverlayOpen()) return;
    usePotion(state, kind);
  },
});

// Direct tap on canvas for Town NPCs, Portals, Waypoints, or Ground Loot labels!
canvas.addEventListener('pointerdown', (e) => {
  if (state.phase !== GAME_STATE.PLAYING || ui.isAnyOverlayOpen()) return;
  soundEngine.unlock();
  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;

  // 1) Tap ground loot nameplate
  const lootHit = renderer.hitTestLootLabel(sx, sy);
  if (lootHit) {
    pickupLootById(state, lootHit.lootId);
    return;
  }

  // 2) Tap Town NPC / Portal / Return Altar / Waypoint / Chest / Shrine
  const entHit = renderer.hitTestEntity(state, sx, sy);
  if (entHit && (entHit.kind === 'npc' || entHit.kind === 'portal' || entHit.kind === 'waypoint' || entHit.kind === 'prop')) {
    const d = dist(state.player.x, state.player.y, entHit.entity.x, entHit.entity.y);
    if (entHit.kind === 'npc' && d <= 260) {
      if (entHit.entity.type === 'fountain' || entHit.entity.id === 'npc_fountain') {
        state.player.hp = state.player.derived.maxHp;
        state.player.mp = state.player.derived.maxMp;
        soundEngine.playPotion();
        ui.showBanner('圣愈圣泉恢复了全部生命与法力！', 2.0);
      } else {
        handleNpcOpen(entHit.entity.type);
      }
      return;
    }
    if (entHit.kind === 'waypoint' && d <= 260) {
      if (!entHit.entity.activated && d <= 130) {
        entHit.entity.activated = true;
        soundEngine.playWaypoint();
      }
      touch.resetAll();
      ui.openPanel('waypoints', state);
      return;
    }
    if (entHit.kind === 'portal' && d <= 240) {
      handlePortalEnter(entHit.entity);
      return;
    }
    if (entHit.kind === 'prop' && !entHit.entity.destructible && d <= 160) {
      interactNearby(state);
      return;
    }
  }
});

// Dismiss portrait hint
document.getElementById('btn-dismiss-portrait')?.addEventListener('click', () => {
  document.getElementById('portrait-tip')?.classList.add('dismissed');
});

// Desktop keyboard convenience fallback (works great if played on tablet keyboard or laptop!)
window.addEventListener('keydown', (e) => {
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  const keyLower = (e.key || '').toLowerCase();
  if ((e.ctrlKey || e.metaKey) && keyLower === 's') {
    if (state.phase === GAME_STATE.PLAYING) {
      e.preventDefault();
      persistGame(true);
    }
    return;
  }
  if (e.code === 'Escape') {
    if (ui.isItemSheetOpen()) ui.closeItemSheet();
    else if (ui.isModalOpen()) ui.closeModal();
    return;
  }
  if (state.phase !== GAME_STATE.PLAYING) return;
  if (keyLower === 'c') { ui.togglePanel('character', state); return; }
  if (keyLower === 'i') { ui.togglePanel('inventory', state); return; }
  if (keyLower === 'k') { ui.togglePanel('skills', state); return; }
  if (keyLower === 'b') { ui.togglePanel('bounties', state); return; }
  if (keyLower === 'n' && state.map?.waypoints?.length > 0 && state.map?.zoneType !== ZONE_TYPE.TOWN) {
    ui.togglePanel('waypoints', state);
    return;
  }
  if (ui.isAnyOverlayOpen()) return;
  if (keyLower === 'w' || keyLower === 'a' || keyLower === 's' || keyLower === 'd' ||
      e.code === 'ArrowUp' || e.code === 'ArrowDown' || e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
    keys.add(e.code);
    keys.add(keyLower);
  } else if (keyLower === 'f') {
    interactNearby(state);
  } else if (keyLower === 'h') {
    usePotion(state, 'hp');
  } else if (keyLower === 'g') {
    usePotion(state, 'mp');
  } else if (keyLower === 'j' || e.code === 'Space') {
    e.preventDefault();
    performSmartPrimaryAttack();
  } else if (keyLower === '1' || keyLower === '2' || keyLower === '3' || keyLower === '4') {
    const idx = Number(keyLower) - 1;
    const aim = getSkillAimPoint(state, idx, null);
    useClassSkill(state, idx, aim.x, aim.y);
  }
});

window.addEventListener('keyup', (e) => {
  keys.delete(e.code);
  keys.delete((e.key || '').toLowerCase());
});

let displayResizeRaf = 0;
function scheduleDisplaySync() {
  if (displayResizeRaf) return;
  displayResizeRaf = requestAnimationFrame(() => {
    displayResizeRaf = 0;
    applyDisplayLayout();
  });
}

window.addEventListener('resize', scheduleDisplaySync);
window.addEventListener('orientationchange', () => {
  scheduleDisplaySync();
  setTimeout(scheduleDisplaySync, 140);
  setTimeout(scheduleDisplaySync, 360);
});
window.visualViewport?.addEventListener('resize', scheduleDisplaySync);

// Prevent accidental iOS Safari pinch-zoom gestures on the game stage
document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
document.addEventListener('gesturechange', (e) => e.preventDefault(), { passive: false });

window.addEventListener('beforeunload', () => {
  if (state.phase === GAME_STATE.PLAYING && state.player) persistGame(false);
});

// Main 60 FPS Animation Loop
let lastTs = performance.now();

function frame(now) {
  requestAnimationFrame(frame);
  const rawDt = (now - lastTs) / 1000;
  lastTs = now;
  const dt = Math.min(rawDt, 0.05);

  fpsFrames += 1;
  fpsAccum += rawDt;
  if (fpsAccum >= 0.5) {
    currentFps = Math.round(fpsFrames / fpsAccum);
    fpsFrames = 0;
    fpsAccum = 0;
  }

  if (state.phase === GAME_STATE.PLAYING && state.player && state.map) {
    const overlayOpen = ui.isAnyOverlayOpen();

    // 1. Combine Virtual Joystick + Keyboard fallback
    let mx = 0;
    let my = 0;
    let manualMoving = false;
    if (!overlayOpen) {
      const jv = touch.getMoveVector();
      if (jv.active) {
        mx = jv.x;
        my = jv.y;
        manualMoving = true;
      } else {
        if (keys.has('w') || keys.has('ArrowUp')) my -= 1;
        if (keys.has('s') || keys.has('ArrowDown')) my += 1;
        if (keys.has('a') || keys.has('ArrowLeft')) mx -= 1;
        if (keys.has('d') || keys.has('ArrowRight')) mx += 1;
        if (mx !== 0 || my !== 0) manualMoving = true;
      }
    }

    // 2. Smart Target Lock (always keeps mobile attack arc & auto-aim crisp!)
    const smart = state.map.zoneType !== ZONE_TYPE.TOWN ? findSmartTarget(state) : null;
    state.lockedMonster = smart ? smart.monster : null;
    if (smart) {
      state.aimWorldX = smart.x;
      state.aimWorldY = smart.y;
    } else if (manualMoving) {
      const ang = Math.atan2(my, mx);
      state.aimWorldX = state.player.x + Math.cos(ang) * 110;
      state.aimWorldY = state.player.y + Math.sin(ang) * 110;
    } else {
      const ang = typeof state.player.facingAngle === 'number' ? state.player.facingAngle : 0;
      state.aimWorldX = state.player.x + Math.cos(ang) * 110;
      state.aimWorldY = state.player.y + Math.sin(ang) * 110;
    }

    // 3. Optional Auto-Battle steering (yields immediately when player moves joystick!)
    if (!overlayOpen && state.autoBattleEnabled && !manualMoving && state.map.zoneType !== ZONE_TYPE.TOWN) {
      const autoVec = updateAutoBattle(state, manualMoving, dt);
      mx = autoVec.moveX;
      my = autoVec.moveY;
    }

    input.moveX = mx;
    input.moveY = my;

    // 4. Continuous Primary Attack while holding Right-Thumb Attack Button
    if (!overlayOpen && touch.isAttackHeld()) {
      performSmartPrimaryAttack();
    }

    // 5. Update VFX & Combat
    vfx.update(dt);
    const pausedByModal = overlayOpen && state.map.zoneType === ZONE_TYPE.TOWN;
    if (!vfx.isHitstopped() && !pausedByModal) {
      combat.update(state, input, dt);
    }

    // 6. Render Pixel World & Minimap
    renderer.render(state, now / 1000);
    lastExplorationPct = renderer.renderMinimap(state);

    // 7. Update Contextual Interact Button & HUD (~20Hz)
    if (!overlayOpen) {
      const near = getNearestInteractable(state, 108);
      ui.setInteractPrompt(near);
    } else {
      ui.setInteractPrompt(null);
    }

    hudTickAccum += dt;
    if (hudTickAccum >= 0.05) {
      hudTickAccum = 0;
      ui.updateHud(state, currentFps, lastExplorationPct);
    }

    autoSaveTimer += dt;
    if (autoSaveTimer >= 20) {
      autoSaveTimer = 0;
      persistGame(false);
    }
  }
}

ui.showTitleScreen(listSaveSlots());
applyDisplayLayout();
requestAnimationFrame(frame);

window.__ASHEN_MOBILE__ = {
  state,
  ui,
  touch,
  renderer,
  applyDisplayLayout,
  enterTown,
  enterOutskirts,
  enterDungeonById,
  persistGame,
};
