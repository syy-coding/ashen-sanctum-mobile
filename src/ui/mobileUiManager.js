// Touch-First Mobile DOM UI Manager for 《灰烬圣所：暗影地牢 (手机版)》
// Owns Mobile Title Screen & 4-Slot Roster, Compact Live Touch HUD, Right-Thumb Pad State,
// Tap-to-Inspect Bottom/Modal Item Sheet (zero hover tooltips!), and 10 Full-Screen Touch Modals.

import {
  CLASS_ID,
  EQUIP_SLOTS,
  SLOT_NAMES,
  STAT_KEYS,
  STAT_NAMES,
  STAT_DESCRIPTIONS,
  RARITY,
  RARITY_INFO,
  SOFT_CAP_LEVEL,
  PARAGON_TIER2_LEVEL,
  ZONE_TYPE,
  ELITE_TIER,
  CURRENCY_NAMES,
  DUNGEON_CATEGORY,
  DUNGEON_CATEGORY_INFO,
  getBackpackCapacity,
  getStashCapacity,
  getLevelTierInfo,
  getXpToNextLevel,
} from '../core/constants.js';
import { clamp, formatNumber, shuffle } from '../core/utils.js';
import { CLASSES, CLASS_LIST } from '../data/classes.js';
import { ITEM_SETS } from '../data/items.js';
import {
  DUNGEONS,
  DUNGEONS_BY_ID,
  DIFFICULTY_TIERS,
  DUNGEON_MODIFIERS,
} from '../data/dungeons.js';
import { MONSTERS, ELITE_AFFIXES_BY_ID } from '../data/monsters.js';
import {
  MAX_UPGRADE_LEVEL,
  UPGRADE_BONUS_PER_LEVEL,
  getEffectiveItemStats,
  computeItemPowerScore,
  computeSetCounts,
  compareItems,
  getItemReqLevel,
} from '../systems/lootSystem.js';
import { getResetSkillsCost } from '../systems/characterSystem.js';
import { DISPLAY_PRESETS, FIT_MODES } from '../systems/displayConfig.js';
import {
  BOUNTY_REFRESH_COST,
  MAX_POTION_STACK,
  POTION_PRICES,
  CRAFT_RECIPES,
  canOpenDungeon,
  getDungeonEntryCost,
  getNextExpansionSpec,
  evaluateGuideSteps,
  getUpgradeCost,
  getReforgeCost,
  getGambleCost,
} from '../systems/questSystem.js';
import { getEntitySprite, getIconDataUrl } from '../rendering/pixelArt.js';

const SKILL_GLYPHS = {
  basic_melee: '⚔',
  basic_ranged: '🏹',
  basic_magic: '✦',
  cleave: '🪓',
  whirlwind: '🌀',
  leap_slam: '☄',
  battle_cry: '🔥',
  weapon_mastery: '⚔',
  iron_skin: '🛡',
  multishot: '➶',
  piercing_arrow: '❄',
  frost_trap: '❖',
  shadow_dash: '💨',
  deadeye: '◎',
  windwalker: '🍃',
  void_orb: '🔥',
  chain_lightning: '⚡',
  frost_nova: '❄',
  arcane_blink: '✧',
  arcane_power: '✦',
  mana_barrier: '◈',
};

const DAMAGE_TYPE_META = {
  physical: { label: '物理', color: '#e2e8f0' },
  fire: { label: '火焰', color: '#fb923c' },
  cold: { label: '寒冰', color: '#67e8f9' },
  lightning: { label: '闪电', color: '#fde047' },
  poison: { label: '毒素', color: '#86efac' },
  arcane: { label: '奥术', color: '#d8b4fe' },
};

const SLOT_DEFAULT_ICON = {
  weapon: 'sword',
  offhand: 'shield',
  helmet: 'helmet',
  chest: 'chest',
  gloves: 'gloves',
  boots: 'boots',
  amulet: 'amulet',
  ring: 'ring',
};

const BASE_STAT_LABELS = {
  armor: (v) => `护甲值: ${v}`,
  blockChance: (v) => `格挡率: ${v}%`,
  maxHp: (v) => `基础生命: +${v}`,
  maxMp: (v) => `基础法力: +${v}`,
  allRes: (v) => `全元素抗性: +${v}%`,
  allStats: (v) => `全属性: +${v}`,
  dodge: (v) => `闪避率: +${v}%`,
  moveSpeed: (v) => `移动速度: +${v}%`,
  attackSpeed: (v) => `攻击速度: +${v}%`,
  critChance: (v) => `暴击率: +${v}%`,
  critDmg: (v) => `暴击伤害: +${v}%`,
  pctSpellDmg: (v) => `法术伤害: +${v}%`,
  pctPhysDmg: (v) => `物理伤害: +${v}%`,
  dmgReduction: (v) => `伤害减免: +${v}%`,
  lifeSteal: (v) => `生命偷取: +${v}%`,
  mpRegen: (v) => `法力回复: +${v}/秒`,
  cdr: (v) => `冷却缩减: +${v}%`,
  flatMinDmg: (v) => `最小攻击力: +${v}`,
  flatMaxDmg: (v) => `最大攻击力: +${v}`,
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateTime(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return '';
  }
}

function computeSalvageYield(item) {
  const rInfo = RARITY_INFO[item?.rarity] || RARITY_INFO[RARITY.COMMON];
  const dust = (rInfo.dustYield || 1) + (item?.upgradeLevel || 0) * 2;
  const gold = Math.max(4, Math.round((item?.sellPrice || 10) * 0.45));
  return { dust, gold };
}

function formatShortInteractLabel(interactObjOrStr) {
  if (!interactObjOrStr) return null;

  if (typeof interactObjOrStr === 'string') {
    let txt = interactObjOrStr
      .replace(/^按\s*\[?F\]?\s*/i, '')
      .replace(/^\[F\]\s*/i, '')
      .trim();
    if (!txt) return null;

    if (txt.includes('圣光回城祭坛') || txt.includes('回城祭坛')) return { icon: '✦', label: '圣光祭坛' };
    if (txt.includes('黄金宝箱')) return { icon: '📦', label: '黄金宝箱' };
    if (txt.includes('宝箱')) return { icon: '📦', label: '开宝箱' };
    if (txt.includes('传送阵')) return { icon: '◈', label: '传送阵' };
    if (txt.includes('圣坛') || txt.includes('祭坛')) return { icon: '✦', label: '激活圣坛' };
    if (txt.includes('荒野') || txt.includes('传送门') || txt.includes('返回灰烬圣所')) {
      return { icon: '🌀', label: txt.includes('返回') ? '回圣所' : '传送门' };
    }
    if (txt.includes('拾取')) return { icon: '💎', label: '拾取装备' };

    const npcMatch = txt.match(/与\s*(.+?)\s*(?:交谈|对话)/);
    if (npcMatch) {
      const fullNpc = npcMatch[1];
      const shortNpc = fullNpc.includes('·') ? fullNpc.split('·').pop() : fullNpc.slice(0, 4);
      return { icon: '💬', label: `对话·${shortNpc}` };
    }

    if (txt.length > 7) txt = txt.slice(0, 7);
    return { icon: '✦', label: txt };
  }

  const obj = interactObjOrStr;
  const cleanText = (s) => String(s || '')
    .replace(/^按\s*\[?F\]?\s*/i, '')
    .replace(/^\[F\]\s*/i, '')
    .trim();

  if (obj.shortLabel) {
    return { icon: obj.icon || '✦', label: cleanText(obj.shortLabel) };
  }
  const kind = obj.kind || obj.type || '';
  const name = cleanText(obj.name || obj.label || '');

  if (kind === 'npc') {
    const shortNpc = name.includes('·') ? name.split('·').pop() : (name || 'NPC').slice(0, 4);
    return { icon: '💬', label: `对话·${shortNpc}` };
  }
  if (kind === 'chest') {
    return { icon: '📦', label: obj.isGold || obj.gold ? '黄金宝箱' : '开宝箱' };
  }
  if (kind === 'altar' || kind === 'return_altar') {
    return { icon: '✦', label: '圣光祭坛' };
  }
  if (kind === 'waypoint') {
    return { icon: '◈', label: '传送阵' };
  }
  if (kind === 'shrine') {
    return { icon: '✧', label: '激活圣坛' };
  }
  if (kind === 'loot' || kind === 'item' || kind === 'ground_item') {
    return { icon: '💎', label: '拾取装备' };
  }
  if (kind === 'portal') {
    if (name.includes('返回') || name.includes('回城') || name.includes('圣所')) {
      return { icon: '🌀', label: '回圣所' };
    }
    if (name.includes('荒野')) {
      return { icon: '🌀', label: '前往荒野' };
    }
    const stripped = name.replace(/^前往[：:]\s*/, '').replace(/（.*?）|\(.*?\)/g, '').trim();
    return { icon: '🌀', label: stripped ? stripped.slice(0, 5) : '传送门' };
  }
  if (kind === 'stash') {
    return { icon: '🗄', label: '储物箱' };
  }
  if (kind === 'bounty_board' || kind === 'bounty') {
    return { icon: '📜', label: '悬赏板' };
  }
  if (kind === 'obelisk') {
    return { icon: '◈', label: '秘境石碑' };
  }

  if (name) {
    return formatShortInteractLabel(name);
  }
  return { icon: '✦', label: '交互' };
}

export class MobileUIManager {
  constructor(actions = {}) {
    this.actions = actions;
    this.selectedClassId = CLASS_ID.BERSERKER;
    this.activePanel = null;
    this.lastState = null;

    // Tap-to-inspect bottom/modal item sheet state
    this._itemSheetOpen = false;
    this._itemSheetItem = null;
    this._itemSheetContext = null;

    // Panel sub-states
    this.blacksmithTab = 'upgrade';
    this.selectedForgeTarget = null; // { source: 'equipped' | 'backpack', key: string | number }
    this.lastGambleResult = null;
    this.selectedDungeonId = null;
    this.selectedDungeonCategory = DUNGEON_CATEGORY.GEAR;
    this.selectedTier = 1;
    this.rolledModifiers = [];
    this.pendingDeleteSlot = null;
    this.overwriteConfirmPending = false;
    this.targetCreateSlot = 0;
    this.lastRosterSlots = [];
    this.saveTransferMode = null; // 'export' | 'import' | null
    this.saveExportText = '';
    this.drawerOpen = false;

    // HUD diff caches to keep 60 FPS silky smooth on mobile WebViews
    this._drawnAvatarClassId = null;
    this._builtSkillClassId = null;
    this._touchSkillEls = [];
    this._lastZoneModSig = '';
    this._lastBuffSig = '';
    this._lastBossAffixSig = '';
    this._lastGuideSig = '';
    this._lastMainQuestSig = '';
    this._lastInteractSig = '';
    this._bannerTimer = null;
    this._maxPotionCd = { hp: 2.5, mp: 2.5 };

    this._cacheDom();
    this._bindStaticListeners();
  }

  _cacheDom() {
    const byId = (id) => document.getElementById(id);
    this.dom = {
      // Title screen & 4-slot roster
      titleScreen: byId('title-screen'),
      rosterGrid: byId('roster-grid'),
      createSlotIndicator: byId('create-slot-indicator'),
      classSelectGrid: byId('class-select-grid'),
      heroNameInput: byId('hero-name-input'),
      btnStartNew: byId('btn-start-new'),

      // HUD root
      hudLayer: byId('hud-layer'),

      // Top-Left Mobile Unit Frame
      unitAvatar: byId('unit-avatar'),
      unitLevel: byId('unit-level'),
      unitHpFill: byId('unit-hp-fill'),
      unitHpText: byId('unit-hp-text'),
      unitMpFill: byId('unit-mp-fill'),
      unitMpText: byId('unit-mp-text'),
      zoneName: byId('hud-zone-name'),
      zoneTier: byId('hud-zone-tier'),
      dungeonMods: byId('hud-dungeon-mods'),
      curGold: byId('cur-gold'),
      curDust: byId('cur-dust'),
      curWaystones: byId('cur-waystones'),
      curSeals: byId('cur-seals'),
      hudBuffs: byId('hud-buffs'),
      guidePill: byId('hud-guide-pill'),

      // Slim XP Bar
      xpBarFill: byId('xp-bar-fill'),
      xpBarText: byId('xp-bar-text'),

      // Top-Center Boss / Elite Bar
      bossBar: byId('hud-boss-bar'),
      bossName: byId('boss-name'),
      bossTitle: byId('boss-title'),
      bossAffixes: byId('boss-affixes'),
      bossHpFill: byId('boss-hp-fill'),
      bossHpText: byId('boss-hp-text'),

      // Top-Right Tactical Cluster
      minimapBox: byId('minimap-box'),
      minimapCanvas: byId('minimap-canvas'),
      minimapProgress: byId('minimap-progress'),
      btnOpenWaypoints: byId('btn-open-waypoints'),
      hudMainQuest: byId('hud-main-quest'),
      btnAutoBattle: byId('btn-auto-battle'),
      btnMenuDrawer: byId('btn-menu-drawer'),
      quickMenuStrip: byId('quick-menu-strip'),
      badgeDrawerDot: byId('badge-drawer-dot'),

      // Quick Strip Buttons & Badges
      panelBtns: Array.from(document.querySelectorAll('[data-panel]')),
      badgeStatPts: byId('badge-stat-pts'),
      badgeSkillPts: byId('badge-skill-pts'),
      badgeBountyReady: byId('badge-bounty-ready'),
      badgeBagCount: byId('badge-bag-count'),
      btnPortalTown: byId('btn-portal-town'),
      btnPortalLabel: byId('btn-portal-label'),
      btnSaveNow: byId('btn-save-now'),
      btnSwitchChar: byId('btn-switch-char'),
      btnSound: byId('btn-sound'),
      btnDisplaySettings: byId('btn-display-settings'),
      btnFullscreen: byId('btn-fullscreen'),
      btnHelp: byId('btn-help'),
      titleDisplayBar: byId('title-display-bar'),

      // Center Notifications
      banner: byId('hud-banner'),

      // Right-Thumb Touch Controls (state-updated here; input handled by TouchControls)
      touchSkills: [
        byId('touch-skill-0'),
        byId('touch-skill-1'),
        byId('touch-skill-2'),
        byId('touch-skill-3'),
      ],
      btnTouchAttack: byId('btn-touch-attack'),
      btnTouchHp: byId('btn-touch-hp'),
      btnTouchMp: byId('btn-touch-mp'),
      potHpCount: byId('pot-hp-count'),
      potMpCount: byId('pot-mp-count'),
      potHpCd: byId('pot-hp-cd'),
      potMpCd: byId('pot-mp-cd'),
      btnTouchInteract: byId('btn-touch-interact'),

      // Full-screen Modal
      modalBackdrop: byId('modal-backdrop'),
      modalWindow: byId('modal-window'),
      modalTitle: byId('modal-title'),
      modalSubtitle: byId('modal-subtitle'),
      modalClose: byId('modal-close'),
      modalBody: byId('modal-body'),

      // Tap-to-Inspect Item Sheet
      itemSheetBackdrop: byId('item-sheet-backdrop'),
      itemSheet: byId('item-sheet'),

      // Death Overlay
      deathScreen: byId('death-screen'),
      deathDetail: byId('death-detail'),
      btnRespawn: byId('btn-respawn'),
    };
  }

  _bindStaticListeners() {
    // Title screen start new hero in selected slot
    if (this.dom.btnStartNew) {
      this.dom.btnStartNew.addEventListener('click', () => {
        const raw = this.dom.heroNameInput ? this.dom.heroNameInput.value.trim() : '';
        const heroName = raw || '灰烬行者';
        const targetOccupied = Boolean(this.lastRosterSlots[this.targetCreateSlot]);
        if (targetOccupied && !this.overwriteConfirmPending) {
          this.overwriteConfirmPending = true;
          this.dom.btnStartNew.textContent = `确认覆盖【栏位 ${this.targetCreateSlot + 1}】?`;
          setTimeout(() => {
            if (this.overwriteConfirmPending && this.dom.btnStartNew?.isConnected) {
              this.overwriteConfirmPending = false;
              this._updateCreateSlotIndicator();
            }
          }, 3500);
          return;
        }
        this.overwriteConfirmPending = false;
        this.actions.onStartNew?.(this.selectedClassId, heroName, this.targetCreateSlot);
      });
    }

    if (this.dom.heroNameInput) {
      this.dom.heroNameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.dom.heroNameInput.blur();
          this.dom.btnStartNew?.click();
        }
      });
    }

    // Minimap tap to toggle expanded tactical view
    this.dom.minimapCanvas?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.dom.minimapBox?.classList.toggle('expanded');
    });

    // Waypoints shortcut
    this.dom.btnOpenWaypoints?.addEventListener('click', () => {
      this.openPanel('waypoints', this.lastState);
    });

    // Compact Main Quest badge tap
    this.dom.hudMainQuest?.addEventListener('click', () => {
      const mq = this.lastState?.map?.mainQuest;
      if (mq && mq.completed) {
        this.openPanel('waypoints', this.lastState);
      } else if (mq) {
        this.showBanner(mq.objectiveText || mq.title || '继续探索完成主线目标', 2.2);
      }
    });

    // Auto-Battle toggle
    this.dom.btnAutoBattle?.addEventListener('click', () => {
      this.actions.onToggleAutoBattle?.();
    });

    // Quick Menu Drawer toggle
    this.dom.btnMenuDrawer?.addEventListener('click', () => {
      this.setQuickMenuOpen(!this.drawerOpen);
    });

    // Panel shortcut buttons (character / inventory / skills / bounties)
    for (const btn of this.dom.panelBtns) {
      btn.addEventListener('click', () => {
        const panel = btn.dataset.panel;
        if (!panel) return;
        this.setQuickMenuOpen(false);
        if (this.activePanel === panel) {
          this.closeModal();
        } else {
          this.openPanel(panel, this.lastState);
        }
      });
    }

    this.dom.btnPortalTown?.addEventListener('click', () => {
      this.setQuickMenuOpen(false);
      this.actions.onTogglePortal?.();
    });

    this.dom.btnSaveNow?.addEventListener('click', () => {
      this.actions.onManualSave?.();
      this.flashSavedButton();
    });

    this.dom.btnSwitchChar?.addEventListener('click', () => {
      this.setQuickMenuOpen(false);
      this.actions.onReturnToTitle?.();
    });

    this.dom.btnSound?.addEventListener('click', () => {
      this.actions.onToggleMute?.();
    });

    this.dom.btnDisplaySettings?.addEventListener('click', () => {
      this.setQuickMenuOpen(false);
      if (this.activePanel === 'display') this.closeModal();
      else this.openPanel('display', this.lastState);
    });

    this.dom.btnFullscreen?.addEventListener('click', () => {
      this.setQuickMenuOpen(false);
      this.toggleFullscreen();
    });

    const syncFsBtn = () => this._updateFullscreenButton();
    document.addEventListener('fullscreenchange', syncFsBtn);
    document.addEventListener('webkitfullscreenchange', syncFsBtn);
    syncFsBtn();

    this.dom.btnHelp?.addEventListener('click', () => {
      this.setQuickMenuOpen(false);
      if (this.activePanel === 'help') this.closeModal();
      else this.openPanel('help', this.lastState);
    });

    // Modal closing (close button + backdrop tap)
    this.dom.modalClose?.addEventListener('click', () => this.closeModal());
    this.dom.modalBackdrop?.addEventListener('click', (e) => {
      if (e.target === this.dom.modalBackdrop) {
        this.closeModal();
      }
    });

    // Item sheet closing (backdrop tap)
    this.dom.itemSheetBackdrop?.addEventListener('click', (e) => {
      if (e.target === this.dom.itemSheetBackdrop) {
        this.closeItemSheet();
      }
    });

    // Death respawn
    this.dom.btnRespawn?.addEventListener('click', () => {
      this.actions.onRespawn?.();
    });
  }

  setQuickMenuOpen(open) {
    this.drawerOpen = Boolean(open);
    this.dom.quickMenuStrip?.classList.toggle('open', this.drawerOpen);
    this.dom.btnMenuDrawer?.classList.toggle('active', this.drawerOpen);
  }

  // ==========================================================================
  // 1. TITLE SCREEN & 4-SLOT CHARACTER ROSTER
  // ==========================================================================

  showTitleScreen(saveSlots = []) {
    this.closeItemSheet();
    this.closeModal();
    this.hideDeathScreen();
    this.setQuickMenuOpen(false);
    this.dom.hudLayer?.classList.add('hidden');
    this.dom.titleScreen?.classList.remove('hidden');
    this.renderTitleScreen(saveSlots);
  }

  hideTitleScreen() {
    this.dom.titleScreen?.classList.add('hidden');
    this.dom.hudLayer?.classList.remove('hidden');
  }

  flashSavedButton() {
    const btn = this.dom.btnSaveNow;
    if (!btn) return;
    btn.classList.add('saved-pulse');
    setTimeout(() => btn.classList.remove('saved-pulse'), 900);
  }

  _updateCreateSlotIndicator() {
    const occupied = Boolean(this.lastRosterSlots[this.targetCreateSlot]);
    if (this.dom.createSlotIndicator) {
      this.dom.createSlotIndicator.textContent = occupied
        ? `当前选中：栏位 ${this.targetCreateSlot + 1}（已有角色，点击两次确认覆盖）`
        : `将保存至：栏位 ${this.targetCreateSlot + 1}（空）`;
      this.dom.createSlotIndicator.style.color = occupied ? '#fca5a5' : '#fde68a';
      this.dom.createSlotIndicator.style.borderColor = occupied
        ? 'rgba(248,113,113,0.6)'
        : 'rgba(250,204,21,0.5)';
    }
    if (this.dom.btnStartNew && !this.overwriteConfirmPending) {
      this.dom.btnStartNew.textContent = occupied
        ? `覆盖栏位 ${this.targetCreateSlot + 1} 并启程`
        : `在栏位 ${this.targetCreateSlot + 1} 创建并启程`;
    }
  }

  renderTitleScreen(saveSlots = []) {
    const slots = Array.isArray(saveSlots) ? saveSlots : [null, null, null, null];
    this.lastRosterSlots = slots;
    this.pendingDeleteSlot = null;
    this.overwriteConfirmPending = false;

    const firstEmpty = slots.findIndex((s) => !s);
    if (firstEmpty >= 0) {
      if (slots[this.targetCreateSlot]) this.targetCreateSlot = firstEmpty;
    } else if (this.targetCreateSlot < 0 || this.targetCreateSlot >= slots.length) {
      this.targetCreateSlot = 0;
    }

    // 4-Slot Character Roster
    const rGrid = this.dom.rosterGrid;
    if (rGrid) {
      rGrid.innerHTML = '';
      slots.forEach((summary, idx) => {
        const card = document.createElement('div');
        const isTarget = idx === this.targetCreateSlot;

        if (summary && summary.classId) {
          const cls = CLASSES[summary.classId] || CLASSES[CLASS_ID.BERSERKER];
          const tierInfo = getLevelTierInfo(summary.level || 1);
          const savedTime = formatDateTime(summary.savedAt);
          card.className = `roster-card occupied${isTarget ? ' target-slot' : ''}`;
          card.innerHTML = `
            <div class="roster-hero-left">
              <canvas class="roster-avatar" width="44" height="44"></canvas>
              <div class="roster-meta">
                <div class="roster-slot-tag">栏位 ${idx + 1} · ${savedTime || '本地存档'}</div>
                <div class="roster-name-row">
                  <span class="roster-hero-name">${escapeHtml(summary.name || cls.name)}</span>
                  <span style="font-size:11px;color:${cls.color};font-weight:700;">${escapeHtml(cls.name)}</span>
                  <span class="roster-lv-pill" style="color:${tierInfo.color};border-color:${tierInfo.color}66;">Lv.${summary.level || 1}</span>
                </div>
                <div class="roster-stats-row">
                  <span>金币 <strong style="color:#facc15;">${formatNumber(summary.gold || 0)}</strong></span>
                  <span>秘境 <strong style="color:#c084fc;">${formatNumber(summary.dungeonsCleared || 0)}</strong></span>
                </div>
              </div>
            </div>
            <div class="roster-actions">
              <button class="primary-btn touch-btn-sm" data-play-slot="${idx}">进入游戏</button>
              <button class="btn danger-btn touch-btn-sm" data-del-slot="${idx}">删除</button>
            </div>
          `;

          const av = card.querySelector('.roster-avatar');
          if (av) {
            const ctx = av.getContext('2d');
            const sprite = getEntitySprite(cls.id, 0, false, false);
            if (ctx && sprite) {
              ctx.imageSmoothingEnabled = false;
              ctx.clearRect(0, 0, 44, 44);
              const scale = 2;
              const dw = sprite.width * scale;
              const dh = sprite.height * scale;
              ctx.drawImage(
                sprite,
                0,
                0,
                sprite.width,
                sprite.height,
                Math.floor((44 - dw) / 2),
                Math.floor((44 - dh) / 2),
                dw,
                dh
              );
            }
          }

          card.addEventListener('click', (e) => {
            if (e.target.closest('button')) return;
            this.targetCreateSlot = idx;
            this.overwriteConfirmPending = false;
            for (const el of rGrid.querySelectorAll('.roster-card')) {
              el.classList.remove('target-slot');
            }
            card.classList.add('target-slot');
            this._updateCreateSlotIndicator();
          });

          card.querySelector('[data-play-slot]')?.addEventListener('click', () => {
            this.actions.onLoadSlot?.(idx);
          });

          const delBtn = card.querySelector('[data-del-slot]');
          delBtn?.addEventListener('click', () => {
            if (this.pendingDeleteSlot !== idx) {
              this.pendingDeleteSlot = idx;
              delBtn.textContent = '确认删除?';
              setTimeout(() => {
                if (this.pendingDeleteSlot === idx && delBtn.isConnected) {
                  this.pendingDeleteSlot = null;
                  delBtn.textContent = '删除';
                }
              }, 3500);
              return;
            }
            this.pendingDeleteSlot = null;
            this.actions.onDeleteSlot?.(idx);
          });
        } else {
          card.className = `roster-card empty${isTarget ? ' target-slot' : ''}`;
          card.innerHTML = `
            <div style="text-align:center;width:100%;">
              <div style="font-size:13px;font-weight:700;color:${isTarget ? '#fde68a' : '#b8afc4'};">+ 空角色栏位 ${idx + 1}</div>
              <div style="font-size:11px;color:#857b94;margin-top:3px;">${isTarget ? '已选中 · 在下方选择职业创建角色' : '点击选中此栏位创建新角色'}</div>
            </div>
          `;
          card.addEventListener('click', () => {
            this.targetCreateSlot = idx;
            this.overwriteConfirmPending = false;
            this.renderTitleScreen(this.lastRosterSlots);
          });
        }
        rGrid.appendChild(card);
      });
    }

    this._updateCreateSlotIndicator();

    // 3 Class Cards
    const grid = this.dom.classSelectGrid;
    if (!grid) return;
    grid.innerHTML = '';

    for (const cls of CLASS_LIST) {
      const card = document.createElement('div');
      card.className = `class-card${cls.id === this.selectedClassId ? ' selected' : ''}`;
      card.dataset.classId = cls.id;

      const activeSkills = cls.skills.filter((s) => s.type === 'active');
      const skillChips = activeSkills
        .map(
          (s) =>
            `<span class="class-skill-chip">${escapeHtml(s.name)}</span>`
        )
        .join('');

      card.innerHTML = `
        <div class="class-card-top">
          <canvas class="class-preview-canvas" width="48" height="48"></canvas>
          <div>
            <div style="font-size:15px;font-weight:800;color:${cls.color};">${escapeHtml(cls.name)}</div>
            <div style="font-size:11px;color:#c9b88e;">${escapeHtml(cls.title)}</div>
          </div>
        </div>
        <div class="class-card-desc">${escapeHtml(cls.description)}</div>
        <div class="class-stat-strip">
          <div><span>力量</span><strong>${cls.baseStats.str}</strong></div>
          <div><span>敏捷</span><strong>${cls.baseStats.dex}</strong></div>
          <div><span>体力</span><strong>${cls.baseStats.vit}</strong></div>
          <div><span>精力</span><strong>${cls.baseStats.eng}</strong></div>
        </div>
        <div class="class-skills-row">${skillChips}</div>
      `;

      const previewCanvas = card.querySelector('.class-preview-canvas');
      if (previewCanvas) {
        const ctx = previewCanvas.getContext('2d');
        const sprite = getEntitySprite(cls.id, 0, false, false);
        if (ctx && sprite) {
          ctx.imageSmoothingEnabled = false;
          ctx.clearRect(0, 0, 48, 48);
          const scale = 3;
          const dw = sprite.width * scale;
          const dh = sprite.height * scale;
          ctx.drawImage(
            sprite,
            0,
            0,
            sprite.width,
            sprite.height,
            Math.floor((48 - dw) / 2),
            Math.floor((48 - dh) / 2),
            dw,
            dh
          );
        }
      }

      card.addEventListener('click', () => {
        this.selectedClassId = cls.id;
        for (const el of grid.querySelectorAll('.class-card')) {
          el.classList.toggle('selected', el.dataset.classId === cls.id);
        }
      });

      grid.appendChild(card);
    }
  }

  // ==========================================================================
  // 2. COMPACT MOBILE LIVE HUD & RIGHT-THUMB TOUCH PAD STATE
  // ==========================================================================

  _drawUnitAvatar(classId) {
    const canvas = this.dom.unitAvatar;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const sprite = getEntitySprite(classId, 0, false, false);
    if (!ctx || !sprite) return;
    this._drawnAvatarClassId = classId;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const scale = Math.max(1, Math.floor(Math.min(canvas.width / sprite.width, canvas.height / sprite.height)));
    const dw = sprite.width * scale;
    const dh = sprite.height * scale;
    ctx.drawImage(
      sprite,
      0,
      0,
      sprite.width,
      sprite.height,
      Math.floor((canvas.width - dw) / 2),
      Math.floor((canvas.height - dh) / 2),
      dw,
      dh
    );
  }

  _syncTouchSkillButtons(classId) {
    const cls = CLASSES[classId] || CLASSES[CLASS_ID.BERSERKER];
    this._builtSkillClassId = cls.id;
    this._touchSkillEls = [];

    // Update Basic Attack button icon
    if (this.dom.btnTouchAttack) {
      const basicGlyph =
        cls.attackStyle === 'melee'
          ? SKILL_GLYPHS.basic_melee
          : cls.attackStyle === 'ranged'
            ? SKILL_GLYPHS.basic_ranged
            : SKILL_GLYPHS.basic_magic;
      const glyphEl = this.dom.btnTouchAttack.querySelector('.attack-glyph, .skill-glyph');
      if (glyphEl) {
        glyphEl.textContent = basicGlyph;
      } else {
        this.dom.btnTouchAttack.innerHTML = `<span class="attack-glyph">${basicGlyph}</span><span class="attack-label">攻击</span>`;
      }
    }

    const activeSkills = cls.skills.filter((s) => s.type === 'active').slice(0, 4);
    for (let i = 0; i < 4; i++) {
      const btn = this.dom.touchSkills[i];
      const sk = activeSkills[i];
      if (!btn || !sk) continue;

      const glyph = SKILL_GLYPHS[sk.icon] || '✦';
      const shortName = sk.name.slice(0, 4);
      btn.innerHTML = `
        ${sk.manaCost > 0 ? `<span class="mana-cost">${sk.manaCost}</span>` : ''}
        <span class="skill-glyph">${glyph}</span>
        <span class="skill-mini-name">${escapeHtml(shortName)}</span>
        <div class="cd-overlay"></div>
        <span class="cd-timer"></span>
      `;
      btn.setAttribute('aria-label', sk.name);

      this._touchSkillEls.push({
        idx: i,
        skill: sk,
        btn,
        cdOverlay: btn.querySelector('.cd-overlay'),
        cdTimer: btn.querySelector('.cd-timer'),
      });
    }
  }

  updateHud(state, fps = 60, explorationPct = 0) {
    if (!state || !state.player) return;
    this.lastState = state;

    const player = state.player;
    const derived = player.derived || {};
    const maxHp = Math.max(1, derived.maxHp || 100);
    const maxMp = Math.max(1, derived.maxMp || 60);
    const level = player.level || 1;
    const tierInfo = getLevelTierInfo(level);

    // 1. Unit Frame Avatar & Level
    if (this._drawnAvatarClassId !== player.classId) {
      this._drawUnitAvatar(player.classId);
    }
    if (this.dom.unitLevel) {
      this.dom.unitLevel.textContent = level > SOFT_CAP_LEVEL ? `Lv.${level}✦` : `Lv.${level}`;
      this.dom.unitLevel.style.color = tierInfo.color;
    }

    // 2. Unit Frame HP & MP Bars
    const hpPct = clamp((player.hp / maxHp) * 100, 0, 100);
    const mpPct = clamp((player.mp / maxMp) * 100, 0, 100);
    if (this.dom.unitHpFill) this.dom.unitHpFill.style.width = `${hpPct.toFixed(1)}%`;
    if (this.dom.unitHpText) {
      const shieldTxt = player.shield > 1 ? ` +${Math.round(player.shield)}` : '';
      this.dom.unitHpText.textContent = `${Math.ceil(player.hp)}/${Math.round(maxHp)}${shieldTxt}`;
    }
    if (this.dom.unitMpFill) this.dom.unitMpFill.style.width = `${mpPct.toFixed(1)}%`;
    if (this.dom.unitMpText) {
      this.dom.unitMpText.textContent = `${Math.floor(player.mp)}/${Math.round(maxMp)}`;
    }

    // 3. Slim XP Bar
    const xpNeed = Math.max(1, getXpToNextLevel(level));
    const xpCur = Math.max(0, player.xp || 0);
    const xpPct = clamp((xpCur / xpNeed) * 100, 0, 100);
    const isParagon = level > SOFT_CAP_LEVEL;
    if (this.dom.xpBarFill) {
      this.dom.xpBarFill.style.width = `${xpPct.toFixed(1)}%`;
      this.dom.xpBarFill.classList.toggle('paragon', isParagon);
    }
    if (this.dom.xpBarText) {
      if (!isParagon) {
        this.dom.xpBarText.textContent = `Lv.${level} · ${formatNumber(xpCur)}/${formatNumber(xpNeed)} (${Math.floor(xpPct)}%)`;
      } else {
        const pLv = level - SOFT_CAP_LEVEL;
        const phase = level <= PARAGON_TIER2_LEVEL ? '递减I' : '递减II';
        this.dom.xpBarText.textContent = `Lv.${level} 巅峰+${pLv}(${phase}) · ${Math.floor(xpPct)}%`;
      }
    }

    // 4. Zone Name, Tier & Dungeon Modifiers
    const zone = state.zone || state.map || {};
    if (this.dom.zoneName) {
      this.dom.zoneName.textContent = zone.name || '灰烬圣所';
    }
    if (this.dom.zoneTier) {
      if (zone.type !== ZONE_TYPE.TOWN && (zone.tierInfo || zone.tier > 0)) {
        const tierObj = zone.tierInfo || DIFFICULTY_TIERS[(zone.tier || 1) - 1];
        this.dom.zoneTier.classList.remove('hidden');
        this.dom.zoneTier.textContent = tierObj ? tierObj.shortName || tierObj.name : `T${zone.tier}`;
        if (tierObj?.color) {
          this.dom.zoneTier.style.color = tierObj.color;
          this.dom.zoneTier.style.borderColor = tierObj.color;
        }
      } else {
        this.dom.zoneTier.classList.add('hidden');
      }
    }

    const mods = Array.isArray(zone.modifiers) ? zone.modifiers : [];
    const modSig = mods.map((m) => m.id || m.name).join('|');
    if (modSig !== this._lastZoneModSig && this.dom.dungeonMods) {
      this._lastZoneModSig = modSig;
      this.dom.dungeonMods.innerHTML = mods
        .map(
          (m) =>
            `<span class="mod-pill" style="border-color:${m.color || '#f87171'};color:${m.color || '#fca5a5'};">${escapeHtml(m.name)}</span>`
        )
        .join('');
    }

    // 5. Currencies
    const cur = player.currencies || {};
    if (this.dom.curGold) this.dom.curGold.textContent = formatNumber(cur.gold || 0);
    if (this.dom.curDust) this.dom.curDust.textContent = formatNumber(cur.dust || 0);
    if (this.dom.curWaystones) this.dom.curWaystones.textContent = formatNumber(cur.waystones || 0);
    if (this.dom.curSeals) this.dom.curSeals.textContent = formatNumber(cur.abyssSeals || 0);

    // 6. Active Buff Chips (diff-checked)
    const activeBuffs = (player.buffs || []).filter((b) => b && (b.remaining === undefined || b.remaining > 0.05));
    const buffSigParts = activeBuffs.map(
      (b) => `${b.id || b.name}:${b.stacks || 1}:${(b.remaining ?? 0).toFixed(1)}`
    );
    if (player.shield > 1) buffSigParts.push(`shield:${Math.round(player.shield)}`);
    const buffSig = buffSigParts.join('|');
    if (buffSig !== this._lastBuffSig && this.dom.hudBuffs) {
      this._lastBuffSig = buffSig;
      const chips = [];
      if (player.shield > 1) {
        chips.push(`<div class="buff-chip" style="border-color:#38bdf8;color:#bae6fd;">🛡 ${Math.round(player.shield)}</div>`);
      }
      for (const b of activeBuffs) {
        const stacks = b.stacks > 1 ? `×${b.stacks}` : '';
        const rem = b.remaining !== undefined ? ` ${b.remaining.toFixed(0)}s` : '';
        const col = b.color || '#fde68a';
        chips.push(
          `<div class="buff-chip" style="border-color:${col};color:${col};">${escapeHtml(b.name || b.id)}${stacks}${rem}</div>`
        );
      }
      this.dom.hudBuffs.innerHTML = chips.join('');
    }

    // 7. Collapsible Onboarding Guide Pill (`✦ 指引 X/6`)
    this._updateGuidePill(state);

    // 8. Top-Center Boss / Elite Bar
    const target = state.targetMonster;
    if (this.dom.bossBar) {
      if (target && !target.dead && target.hp > 0) {
        this.dom.bossBar.classList.remove('hidden');
        const isBoss = target.isBoss || target.eliteTier === ELITE_TIER.BOSS;
        const isRare = target.eliteTier === ELITE_TIER.RARE;
        const isChamp = target.eliteTier === ELITE_TIER.CHAMPION;

        if (this.dom.bossName) {
          this.dom.bossName.textContent = target.name || '未知敌人';
          this.dom.bossName.style.color = isBoss
            ? '#fb923c'
            : isRare
              ? '#fde047'
              : isChamp
                ? '#60a5fa'
                : '#f8fafc';
        }
        if (this.dom.bossTitle) {
          const lvPrefix = `Lv.${target.level || 1}`;
          if (target.title) this.dom.bossTitle.textContent = `${lvPrefix} · ${target.title}`;
          else if (isBoss) this.dom.bossTitle.textContent = `${lvPrefix} · 首领`;
          else if (isRare) this.dom.bossTitle.textContent = `${lvPrefix} · 稀有`;
          else if (isChamp) this.dom.bossTitle.textContent = `${lvPrefix} · 冠军`;
          else this.dom.bossTitle.textContent = lvPrefix;
        }

        const rawAffixes = Array.isArray(target.affixes) ? target.affixes : [];
        const affixSig = `${target.id || target.name}:${rawAffixes.length}`;
        if (affixSig !== this._lastBossAffixSig && this.dom.bossAffixes) {
          this._lastBossAffixSig = affixSig;
          this.dom.bossAffixes.innerHTML = rawAffixes
            .map((a) => {
              const def = typeof a === 'string' ? ELITE_AFFIXES_BY_ID[a] : a;
              if (!def) return '';
              return `<span class="affix-tag" style="color:${def.color || '#fca5a5'};">${escapeHtml(def.name)}</span>`;
            })
            .join('');
        }

        const tMax = Math.max(1, target.maxHp || 1);
        const tPct = clamp((target.hp / tMax) * 100, 0, 100);
        if (this.dom.bossHpFill) this.dom.bossHpFill.style.width = `${tPct.toFixed(1)}%`;
        if (this.dom.bossHpText) {
          this.dom.bossHpText.textContent = `${formatNumber(Math.ceil(target.hp))} / ${formatNumber(Math.ceil(tMax))}`;
        }
      } else {
        this.dom.bossBar.classList.add('hidden');
      }
    }

    // 9. Top-Right Tactical Cluster: Minimap, Waypoints, Main Quest, Auto-Battle
    if (this.dom.minimapProgress) {
      this.dom.minimapProgress.textContent = `探索 ${Math.round(clamp(explorationPct || 0, 0, 100))}%`;
    }

    const wps = state.map?.waypoints || [];
    if (this.dom.btnOpenWaypoints) {
      if (wps.length > 0 && zone.type !== ZONE_TYPE.TOWN) {
        const activeCount = wps.filter((w) => w.activated).length;
        this.dom.btnOpenWaypoints.classList.remove('hidden');
        this.dom.btnOpenWaypoints.textContent = `◈ 传送 ${activeCount}/${wps.length}`;
      } else {
        this.dom.btnOpenWaypoints.classList.add('hidden');
      }
    }

    const mq = state.map?.mainQuest;
    if (this.dom.hudMainQuest) {
      if (mq && zone.type !== ZONE_TYPE.TOWN) {
        this.dom.hudMainQuest.classList.remove('hidden');
        this.dom.hudMainQuest.classList.toggle('complete', Boolean(mq.completed));
        const mqSig = `${mq.completed ? 1 : 0}:${mq.altarClaimed ? 1 : 0}:${mq.killProgress || 0}/${mq.killTarget || 0}:${mq.eliteProgress || 0}/${mq.eliteTarget || 0}:${mq.objectiveText || ''}`;
        if (mqSig !== this._lastMainQuestSig) {
          this._lastMainQuestSig = mqSig;
          if (mq.completed) {
            this.dom.hudMainQuest.innerHTML = mq.altarClaimed
              ? `<span>✦ 主线已通关 · 可回城</span>`
              : `<span>✦ 祭坛已降临 · 点击传送</span>`;
          } else if (mq.kind === 'outskirts_trial') {
            this.dom.hudMainQuest.innerHTML = `<span>⚔ 魔物 ${mq.killProgress || 0}/${mq.killTarget} · 精英 ${mq.eliteProgress || 0}/${mq.eliteTarget}</span>`;
          } else {
            this.dom.hudMainQuest.innerHTML = `<span>⚔ ${escapeHtml(mq.objectiveText || mq.title || '击败首领')}</span>`;
          }
        }
      } else {
        this.dom.hudMainQuest.classList.add('hidden');
      }
    }

    // Auto-battle button state
    const isAuto = Boolean(state.autoBattle ?? state.settings?.autoBattle);
    this.setAutoBattleActive(isAuto);

    // 10. Right-Thumb Touch Skill Buttons & Basic Attack Pulse
    if (this._builtSkillClassId !== player.classId) {
      this._syncTouchSkillButtons(player.classId);
    }

    const cdrMult = 1 - clamp(derived.cdr || 0, 0, 35) / 100;
    for (const slot of this._touchSkillEls) {
      const sk = slot.skill;
      const rank = player.skillLevels?.[sk.id] || 1;
      const cdRem = Math.max(0, player.cooldowns?.[sk.id] || 0);
      let baseCd = sk.cooldown || 1;
      if (sk.id === 'shadow_dash') baseCd = Math.max(5.5, sk.cooldown - 0.3 * (rank - 1));
      if (sk.id === 'arcane_blink') baseCd = Math.max(6.8, sk.cooldown - 0.35 * (rank - 1));
      const effCd = Math.max(0.4, baseCd * cdrMult);

      slot.btn.classList.toggle('no-mana', (player.mp || 0) < (sk.manaCost || 0));
      const isChanneling =
        (sk.id === 'whirlwind' && (player.whirlwindTimer || 0) > 0) ||
        activeBuffs.some((b) => b.sourceSkill === sk.id || b.id === sk.id);
      slot.btn.classList.toggle('active-cast', isChanneling);

      if (slot.cdOverlay) {
        if (cdRem > 0.05) {
          slot.cdOverlay.style.height = `${clamp((cdRem / effCd) * 100, 0, 100).toFixed(1)}%`;
          if (slot.cdTimer) {
            slot.cdTimer.textContent = cdRem >= 1 ? String(Math.ceil(cdRem)) : cdRem.toFixed(1);
          }
        } else {
          slot.cdOverlay.style.height = '0%';
          if (slot.cdTimer) slot.cdTimer.textContent = '';
        }
      }
    }

    if (this.dom.btnTouchAttack) {
      const atkCd = Math.max(0, player.cooldowns?.basic || 0);
      this.dom.btnTouchAttack.classList.toggle('swinging', atkCd > 0.04);
    }

    // 11. Potions Count & Cooldowns
    const hpPots = player.potions?.hp || 0;
    const mpPots = player.potions?.mp || 0;
    if (this.dom.potHpCount) this.dom.potHpCount.textContent = String(hpPots);
    if (this.dom.potMpCount) this.dom.potMpCount.textContent = String(mpPots);
    this.dom.btnTouchHp?.classList.toggle('no-mana', hpPots <= 0);
    this.dom.btnTouchMp?.classList.toggle('no-mana', mpPots <= 0);

    for (const kind of ['hp', 'mp']) {
      const rem = Math.max(0, player.potionCooldowns?.[kind] || 0);
      if (rem > this._maxPotionCd[kind]) this._maxPotionCd[kind] = rem;
      const overlay = kind === 'hp' ? this.dom.potHpCd : this.dom.potMpCd;
      if (overlay) {
        if (rem > 0.05) {
          const pct = clamp((rem / Math.max(0.5, this._maxPotionCd[kind])) * 100, 0, 100);
          overlay.style.height = `${pct.toFixed(1)}%`;
          overlay.textContent = rem.toFixed(1);
        } else {
          overlay.style.height = '0%';
          overlay.textContent = '';
        }
      }
    }

    // 12. Notification Badges & Quick Strip Labels
    const statPts = player.statPoints || 0;
    if (this.dom.badgeStatPts) {
      this.dom.badgeStatPts.classList.toggle('hidden', statPts <= 0);
      this.dom.badgeStatPts.textContent = statPts > 99 ? '99+' : String(statPts);
    }

    const skillPts = player.skillPoints || 0;
    if (this.dom.badgeSkillPts) {
      this.dom.badgeSkillPts.classList.toggle('hidden', skillPts <= 0);
      this.dom.badgeSkillPts.textContent = String(skillPts);
    }

    const bounties = Array.isArray(state.bounties) ? state.bounties : [];
    const readyBounties = bounties.filter((b) => b && !b.claimed && (b.completed || (b.progress || 0) >= b.target)).length;
    if (this.dom.badgeBountyReady) {
      this.dom.badgeBountyReady.classList.toggle('hidden', readyBounties <= 0);
      this.dom.badgeBountyReady.textContent = String(readyBounties);
    }

    const bagLen = player.backpack?.length || 0;
    const bagCap = getBackpackCapacity(player);
    if (this.dom.badgeBagCount) {
      this.dom.badgeBagCount.textContent = String(bagLen);
      this.dom.badgeBagCount.style.color = bagLen >= bagCap ? '#f87171' : bagLen >= bagCap - 4 ? '#facc15' : '#cbd5e1';
    }

    if (this.dom.badgeDrawerDot) {
      const hasAnyAlert = statPts > 0 || skillPts > 0 || readyBounties > 0;
      this.dom.badgeDrawerDot.classList.toggle('hidden', !hasAnyAlert);
    }

    if (this.dom.btnPortalLabel) {
      this.dom.btnPortalLabel.textContent = zone.type === ZONE_TYPE.TOWN ? '地牢' : '回城';
    }

    if (this.dom.btnSound && state.settings) {
      this.dom.btnSound.textContent = state.settings.muted ? '🔇' : '🔊';
    }
  }

  _updateGuidePill(state) {
    const host = this.dom.guidePill;
    if (!host) return;
    const steps = evaluateGuideSteps(state);
    const claimedCount = steps.filter((s) => s.claimed).length;
    const nextStep = steps.find((s) => !s.claimed) || null;

    if (!nextStep) {
      host.classList.add('hidden');
      this._lastGuideSig = 'done';
      return;
    }

    host.classList.remove('hidden');
    // Default collapsed on mobile until player taps it (or ready to claim!)
    const collapsed = state.guide?.collapsed ?? true;
    const sig = `${nextStep.id}:${nextStep.completed ? 1 : 0}:${claimedCount}:${collapsed ? 1 : 0}`;
    if (sig === this._lastGuideSig) return;
    this._lastGuideSig = sig;

    host.classList.toggle('expanded', !collapsed);
    host.classList.toggle('ready', Boolean(nextStep.completed));

    host.innerHTML = `
      <button type="button" class="guide-pill-toggle${nextStep.completed ? ' ready' : ''}">
        <span>✦ 指引 ${claimedCount}/${steps.length}</span>
        ${nextStep.completed ? '<span class="guide-ready-dot">可领</span>' : `<span class="guide-chevron">${collapsed ? '▾' : '▴'}</span>`}
      </button>
      ${
        collapsed
          ? ''
          : `
        <div class="guide-expand-card">
          <div class="guide-step-title" style="color:${nextStep.completed ? '#4ade80' : '#fde68a'};">
            ${nextStep.step}. ${escapeHtml(nextStep.title)}
          </div>
          <div class="guide-step-hint">${escapeHtml(nextStep.hint)}</div>
          <div class="guide-step-footer">
            <span class="guide-reward-text">奖励：${escapeHtml(nextStep.rewardText)}</span>
            ${
              nextStep.completed
                ? `<button type="button" id="btn-claim-guide-step" class="primary-btn touch-btn-xs guide-claim-btn">领取奖励</button>`
                : `<span class="guide-status-tag">进行中</span>`
            }
          </div>
        </div>
      `
      }
    `;

    host.querySelector('.guide-pill-toggle')?.addEventListener('click', () => {
      if (this.actions.onToggleGuideCollapse) {
        this.actions.onToggleGuideCollapse();
      } else {
        state.guide = state.guide || { claimedIds: [], flags: {}, collapsed: true };
        state.guide.collapsed = !collapsed;
      }
      this._lastGuideSig = '';
      this._updateGuidePill(state);
    });

    host.querySelector('#btn-claim-guide-step')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.actions.onClaimGuideStep?.(nextStep.id);
      this._lastGuideSig = '';
      this._updateGuidePill(this.lastState || state);
    });
  }

  setAutoBattleActive(active) {
    const btn = this.dom.btnAutoBattle;
    if (!btn) return;
    const isOn = Boolean(active);
    btn.classList.toggle('active', isOn);
    btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    const lbl = btn.querySelector('.auto-label');
    if (lbl) {
      lbl.textContent = isOn ? '自动·开' : '自动';
    } else {
      btn.textContent = isOn ? '⚔ 自动' : '自动';
    }
  }

  setInteractPrompt(interactObjOrNull) {
    const btn = this.dom.btnTouchInteract;
    if (!btn) return;
    const formatted = formatShortInteractLabel(interactObjOrNull);
    const sig = formatted ? `${formatted.icon}:${formatted.label}` : 'none';
    if (sig === this._lastInteractSig) return;
    this._lastInteractSig = sig;

    if (formatted) {
      btn.classList.remove('hidden', 'inactive');
      btn.classList.add('active');
      btn.disabled = false;
      btn.innerHTML = `
        <span class="interact-icon">${formatted.icon}</span>
        <span class="interact-label">${escapeHtml(formatted.label)}</span>
      `;
    } else {
      btn.classList.remove('active');
      btn.classList.add('hidden', 'inactive');
      btn.disabled = true;
    }
  }

  openDungeonCategory(categoryId, state = this.lastState) {
    if (DUNGEON_CATEGORY_INFO[categoryId]) {
      this.selectedDungeonCategory = categoryId;
    }
    this.openPanel('dungeon', state);
  }

  updateSoundIcon(muted) {
    if (this.dom.btnSound) {
      this.dom.btnSound.textContent = muted ? '🔇' : '🔊';
    }
  }

  showBanner(text, duration = 2.6) {
    const el = this.dom.banner;
    if (!el || !text) return;
    if (this._bannerTimer) {
      clearTimeout(this._bannerTimer);
      this._bannerTimer = null;
    }
    el.textContent = text;
    el.classList.remove('hidden');
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
    this._bannerTimer = setTimeout(() => {
      el.classList.add('hidden');
      this._bannerTimer = null;
    }, Math.max(0.5, duration) * 1000);
  }

  showDeathScreen(state) {
    this.closeItemSheet();
    this.closeModal();
    if (this.dom.deathDetail && state?.player) {
      const zName = state.zone?.name || '暗影秘境';
      this.dom.deathDetail.textContent = `${state.player.name} 在「${zName}」力竭倒下。所有装备、背包战利品与等级进度均已完好保留。`;
    }
    this.dom.deathScreen?.classList.remove('hidden');
  }

  hideDeathScreen() {
    this.dom.deathScreen?.classList.add('hidden');
  }

  // ==========================================================================
  // 3. TAP-TO-INSPECT BOTTOM / MODAL ITEM SHEET (NO HOVER TOOLTIPS!)
  // ==========================================================================

  isItemSheetOpen() {
    return this._itemSheetOpen;
  }

  openItemSheet(item, context = {}) {
    if (!item || !this.dom.itemSheetBackdrop || !this.dom.itemSheet) return;

    const state = context.state || this.lastState;
    const player = state?.player;
    const playerLv = player?.level || 1;
    const equipment = player?.equipment || {};
    const { counts: setCounts } = computeSetCounts(equipment);
    const mode = context.mode || 'inspect';

    this._itemSheetOpen = true;
    this._itemSheetItem = item;
    this._itemSheetContext = { ...context, mode, state };

    const rInfo = RARITY_INFO[item.rarity] || RARITY_INFO[RARITY.COMMON];
    const eff = getEffectiveItemStats(item);
    const upgLv = item.upgradeLevel || 0;
    const upgMult = 1 + upgLv * UPGRADE_BONUS_PER_LEVEL;
    const score = item.powerScore || computeItemPowerScore(item);
    const reqLv = getItemReqLevel(item);
    const reqUnmet = reqLv > playerLv;
    const salvage = computeSalvageYield(item);

    // Base stats lines
    const baseLines = [];
    if (item.slot === 'weapon') {
      const avg = ((eff.minDmg || 0) + (eff.maxDmg || 0)) / 2;
      const wDps = (avg * (eff.weaponSpeed || 1.1)).toFixed(1);
      baseLines.push(`攻击力: ${eff.minDmg} - ${eff.maxDmg}`);
      baseLines.push(`基础攻速: ${eff.weaponSpeed || 1.1} 次/秒 · 秒伤 ${wDps}`);
    }
    for (const [k, rawVal] of Object.entries(item.baseStats || {})) {
      if (k === 'minDmg' || k === 'maxDmg' || (k === 'attackSpeed' && item.slot === 'weapon')) continue;
      const scaled =
        k === 'armor' ||
        k === 'maxHp' ||
        k === 'maxMp' ||
        k === 'flatMinDmg' ||
        k === 'flatMaxDmg' ||
        k === 'pctSpellDmg' ||
        k === 'pctPhysDmg'
          ? Math.round(rawVal * upgMult)
          : rawVal;
      const fmt = BASE_STAT_LABELS[k];
      baseLines.push(fmt ? fmt(scaled) : `${k}: +${scaled}`);
    }

    // Affixes
    const affixesHtml = (item.affixes || [])
      .map((a) => {
        const tierLabel =
          item.rarity === RARITY.UNIQUE
            ? '[传奇]'
            : item.rarity === RARITY.SET
              ? '[套装]'
              : `[T${a.tier || 1}]`;
        return `
          <div class="tt-affix">
            <span>${escapeHtml(a.label)}</span>
            <span class="tt-tier">${tierLabel}</span>
          </div>
        `;
      })
      .join('');

    // Set bonus checklist
    let setBoxHtml = '';
    if (item.setId && ITEM_SETS[item.setId]) {
      const setDef = ITEM_SETS[item.setId];
      const owned = setCounts?.[item.setId] || 0;
      const bonusHtml = Object.entries(setDef.bonuses)
        .map(([req, b]) => {
          const active = owned >= Number(req);
          return `<div style="color:${active ? '#4ade80' : '#8a8298'};">${active ? '✓ ' : '· '}${escapeHtml(b.description)}</div>`;
        })
        .join('');
      setBoxHtml = `
        <div class="tt-set-box">
          <div style="color:#4ade80;font-weight:700;margin-bottom:3px;">套装：${escapeHtml(setDef.name)} (${owned}/${setDef.pieces.length})</div>
          ${bonusHtml}
        </div>
      `;
    }

    // Unique Legendary Power box
    let uniqueBoxHtml = '';
    if (item.uniqueEffect) {
      uniqueBoxHtml = `
        <div class="tt-unique-box">
          <div style="font-weight:700;color:#ff9636;margin-bottom:3px;">★ 传奇特效 · ${escapeHtml(item.uniqueEffect.name)}</div>
          <div>${escapeHtml(item.uniqueEffect.description)}</div>
        </div>
      `;
    }

    // Lore
    const loreHtml = item.lore ? `<div class="tt-lore">${escapeHtml(item.lore)}</div>` : '';

    // Inline Green/Red Stat Comparison against currently equipped item
    let compareHtml = '';
    const equippedCounterpart = mode !== 'equipped' ? (equipment[item.slot] || null) : null;
    if (equippedCounterpart && equippedCounterpart.id !== item.id) {
      const eqInfo = RARITY_INFO[equippedCounterpart.rarity] || RARITY_INFO[RARITY.COMMON];
      const cmp = compareItems(item, equippedCounterpart);
      const pSign = cmp.powerDelta > 0 ? '+' : '';
      const pCls = cmp.powerDelta >= 0 ? 'delta-pos' : 'delta-neg';
      const diffLines = cmp.diffs
        .slice(0, 8)
        .map((d) => {
          const sign = d.delta > 0 ? '+' : '';
          const suffix = d.isPercent ? '%' : '';
          return `
            <div class="sheet-compare-row ${d.positive ? 'delta-pos' : 'delta-neg'}">
              <span>${escapeHtml(d.label)}</span>
              <strong>${sign}${d.delta}${suffix}</strong>
            </div>
          `;
        })
        .join('');

      compareHtml = `
        <div class="tt-compare">
          <div class="sheet-compare-head">
            <span>对比当前：<strong style="color:${eqInfo.color};">${escapeHtml(equippedCounterpart.name)}</strong></span>
            <span class="${pCls}" style="font-weight:800;">评分 ${pSign}${cmp.powerDelta}</span>
          </div>
          ${diffLines || '<div style="color:#9c92a8;font-size:12px;">核心属性相近</div>'}
        </div>
      `;
    } else if (mode !== 'equipped' && !equippedCounterpart) {
      compareHtml = `
        <div class="tt-compare">
          <div class="delta-pos" style="font-size:12px;font-weight:700;">✦ 当前【${SLOT_NAMES[item.slot] || item.slot}】栏位为空，穿戴立即获得全部属性！</div>
        </div>
      `;
    }

    // Big 44px+ thumb-friendly bottom actions by mode
    let actionsHtml = '';
    if (mode === 'backpack') {
      actionsHtml = `
        <button id="sheet-act-equip" class="primary-btn sheet-action-btn" ${reqUnmet ? 'disabled' : ''}>
          ${reqUnmet ? `⚠ 需 Lv.${reqLv} 穿戴` : '穿戴装备'}
        </button>
        <button id="sheet-act-salvage" class="btn danger-btn sheet-action-btn">
          分解 (+${salvage.dust}粉 / +${salvage.gold}金)
        </button>
        <button id="sheet-act-close" class="btn sheet-action-btn">关闭</button>
      `;
    } else if (mode === 'equipped') {
      actionsHtml = `
        <button id="sheet-act-unequip" class="primary-btn sheet-action-btn">卸下至背包</button>
        <button id="sheet-act-close" class="btn sheet-action-btn">关闭</button>
      `;
    } else if (mode === 'stash') {
      actionsHtml = `
        <button id="sheet-act-withdraw" class="primary-btn sheet-action-btn">取出到背包</button>
        <button id="sheet-act-close" class="btn sheet-action-btn">关闭</button>
      `;
    } else if (mode === 'deposit') {
      actionsHtml = `
        <button id="sheet-act-deposit" class="primary-btn sheet-action-btn">存入储物箱</button>
        <button id="sheet-act-close" class="btn sheet-action-btn">关闭</button>
      `;
    } else if (mode === 'gamble' || mode === 'altar') {
      const bagIdx = (player?.backpack || []).findIndex((b) => b && b.id === item.id);
      const canQuickEquip = bagIdx >= 0 && !reqUnmet;
      actionsHtml = `
        ${
          bagIdx >= 0
            ? `<button id="sheet-act-quick-equip" class="primary-btn sheet-action-btn" ${canQuickEquip ? '' : 'disabled'}>
                 ${reqUnmet ? `⚠ 需 Lv.${reqLv} 穿戴` : '立即穿戴'}
               </button>`
            : ''
        }
        <button id="sheet-act-close" class="btn sheet-action-btn">关闭</button>
      `;
    } else {
      actionsHtml = `<button id="sheet-act-close" class="btn sheet-action-btn">关闭</button>`;
    }

    this.dom.itemSheet.style.borderColor = reqUnmet ? '#ef4444' : rInfo.border;
    this.dom.itemSheet.innerHTML = `
      <div class="item-sheet-handle"></div>
      <div class="item-sheet-scroll">
        <div class="item-sheet-header" style="border-bottom-color:${rInfo.border}55;">
          <div class="item-icon-box sheet-item-icon" style="border-color:${reqUnmet ? '#ef4444' : rInfo.border};background:${rInfo.bg};">
            <img src="${getIconDataUrl(item.icon, rInfo.color)}" alt="" />
            ${upgLv > 0 ? `<span class="upgrade-badge">+${upgLv}</span>` : ''}
          </div>
          <div class="item-sheet-title-wrap">
            ${mode === 'equipped' ? `<div class="sheet-equipped-tag">当前已穿戴</div>` : ''}
            <div class="tt-name" style="color:${rInfo.color};">
              ${escapeHtml(item.name)}${upgLv > 0 ? ` <span style="color:#fde047;">+${upgLv}</span>` : ''}
            </div>
            <div class="tt-meta">
              <span>${rInfo.name} · ${SLOT_NAMES[item.slot] || item.slot} (${escapeHtml(item.baseName || '')})</span>
              <span>iLvl ${item.ilvl} · 评分 ${score}</span>
            </div>
            <div class="sheet-req-lv" style="color:${reqUnmet ? '#f87171' : '#a89fb6'};font-weight:${reqUnmet ? '700' : '400'};">
              ${reqUnmet ? `⚠ 需求等级 Lv.${reqLv}（当前 Lv.${playerLv}，无法装备）` : `需求等级 Lv.${reqLv}`}
            </div>
          </div>
        </div>

        ${baseLines.length > 0 ? `<div class="tt-base">${baseLines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}</div>` : ''}
        ${affixesHtml ? `<div class="sheet-affix-list">${affixesHtml}</div>` : ''}
        ${setBoxHtml}
        ${uniqueBoxHtml}
        ${loreHtml}
        ${compareHtml}

        <div class="sheet-value-line">
          <span>售价 ${formatNumber(item.sellPrice || 0)} 金币</span>
          <span>分解产出 +${salvage.dust} 粉尘 / +${salvage.gold} 金币</span>
        </div>
      </div>

      <div class="item-sheet-actions">
        ${actionsHtml}
      </div>
    `;

    this.dom.itemSheetBackdrop.classList.remove('hidden');

    // Bind bottom action buttons
    this.dom.itemSheet.querySelector('#sheet-act-close')?.addEventListener('click', () => {
      this.closeItemSheet();
    });

    this.dom.itemSheet.querySelector('#sheet-act-equip')?.addEventListener('click', () => {
      const idx = context.index;
      this.closeItemSheet();
      if (typeof idx === 'number') {
        this.actions.onEquipItem?.(idx);
        this.refreshActiveModal(this.lastState);
      }
    });

    this.dom.itemSheet.querySelector('#sheet-act-salvage')?.addEventListener('click', () => {
      const idx = context.index;
      this.closeItemSheet();
      if (typeof idx === 'number') {
        this.actions.onSalvageItem?.(idx);
        this.refreshActiveModal(this.lastState);
      }
    });

    this.dom.itemSheet.querySelector('#sheet-act-unequip')?.addEventListener('click', () => {
      const slot = context.slot || item.slot;
      this.closeItemSheet();
      if (slot) {
        this.actions.onUnequipSlot?.(slot);
        this.refreshActiveModal(this.lastState);
      }
    });

    this.dom.itemSheet.querySelector('#sheet-act-withdraw')?.addEventListener('click', () => {
      const idx = context.index;
      this.closeItemSheet();
      if (typeof idx === 'number') {
        this.actions.onWithdrawStash?.(idx);
        this.refreshActiveModal(this.lastState);
      }
    });

    this.dom.itemSheet.querySelector('#sheet-act-deposit')?.addEventListener('click', () => {
      const idx = context.index;
      this.closeItemSheet();
      if (typeof idx === 'number') {
        this.actions.onDepositStash?.(idx);
        this.refreshActiveModal(this.lastState);
      }
    });

    this.dom.itemSheet.querySelector('#sheet-act-quick-equip')?.addEventListener('click', () => {
      const bagIdx = (this.lastState?.player?.backpack || []).findIndex((b) => b && b.id === item.id);
      this.closeItemSheet();
      if (bagIdx >= 0) {
        this.actions.onEquipItem?.(bagIdx);
        this.refreshActiveModal(this.lastState);
      }
    });
  }

  closeItemSheet() {
    this._itemSheetOpen = false;
    this._itemSheetItem = null;
    this._itemSheetContext = null;
    this.dom.itemSheetBackdrop?.classList.add('hidden');
    if (this.dom.itemSheet) this.dom.itemSheet.innerHTML = '';
  }

  hideTooltip() {
    this.closeItemSheet();
  }

  // ==========================================================================
  // 4. MODAL SYSTEM (10 FULL-SCREEN TOUCH PANELS)
  // ==========================================================================

  isModalOpen() {
    return this.activePanel !== null;
  }

  getActivePanel() {
    return this.activePanel;
  }

  isAnyOverlayOpen() {
    if (this.activePanel !== null) return true;
    if (this._itemSheetOpen) return true;
    if (this.dom.titleScreen && !this.dom.titleScreen.classList.contains('hidden')) return true;
    if (this.dom.deathScreen && !this.dom.deathScreen.classList.contains('hidden')) return true;
    return false;
  }

  togglePanel(panelName, state = this.lastState) {
    if (this.activePanel === panelName) {
      this.closeModal();
    } else {
      this.openPanel(panelName, state);
    }
  }

  openPanel(panelName, state = this.lastState) {
    if (state) this.lastState = state;
    if (!this.lastState && panelName !== 'help' && panelName !== 'fullscreen_guide' && panelName !== 'display') return;

    this.activePanel = panelName;
    this.closeItemSheet();
    this.setQuickMenuOpen(false);
    this.saveTransferMode = null;

    if (panelName === 'dungeon' && this.lastState?.player) {
      const maxTier = Math.max(1, this.lastState.highestTierUnlocked || 1);
      if (!this.selectedDungeonId || !DUNGEONS_BY_ID[this.selectedDungeonId]) {
        const ws = this.lastState.player.currencies?.waystones || 0;
        this.selectedDungeonId = ws >= 1 ? 'crypt' : 'outskirts';
      }
      this.selectedTier = clamp(this.selectedTier || 1, 1, maxTier);
      this._ensureRolledModifiers();
    }

    this.dom.modalBackdrop?.classList.remove('hidden');
    this.refreshActiveModal(this.lastState);
  }

  closeModal() {
    this.activePanel = null;
    this.saveTransferMode = null;
    this.closeItemSheet();
    this.dom.modalBackdrop?.classList.add('hidden');
    if (this.dom.modalBody) this.dom.modalBody.innerHTML = '';
  }

  refreshActiveModal(state = this.lastState) {
    if (state) this.lastState = state;
    if (!this.activePanel) return;

    switch (this.activePanel) {
      case 'character':
        this._renderCharacterPanel(this.lastState);
        break;
      case 'inventory':
        this._renderInventoryPanel(this.lastState);
        break;
      case 'skills':
        this._renderSkillsPanel(this.lastState);
        break;
      case 'bounties':
        this._renderBountiesPanel(this.lastState);
        break;
      case 'waypoints':
        this._renderWaypointsPanel(this.lastState);
        break;
      case 'altar':
        this._renderAltarPanel(this.lastState);
        break;
      case 'dungeon':
        this._renderDungeonPanel(this.lastState);
        break;
      case 'blacksmith':
        this._renderBlacksmithPanel(this.lastState);
        break;
      case 'stash':
        this._renderStashPanel(this.lastState);
        break;
      case 'help':
        this._renderHelpPanel();
        break;
      case 'fullscreen_guide':
        this._renderFullscreenGuidePanel();
        break;
      case 'display':
        this._renderDisplayPanel();
        break;
      default:
        this.closeModal();
    }
  }

  syncDisplayUi(metrics) {
    if (!metrics) return;
    this.lastDisplayMetrics = metrics;
    this._renderTitleDisplayBar(metrics);
    if (this.activePanel === 'display') {
      this._renderDisplayPanel();
    }
  }

  _renderTitleDisplayBar(metrics) {
    const bar = this.dom.titleDisplayBar;
    if (!bar || !metrics) return;
    const activePresetId = metrics.cfg?.presetId || 'auto';
    const chipsHtml = DISPLAY_PRESETS.map((p) => {
      const active = p.id === activePresetId ? ' active' : '';
      return `<button type="button" class="title-preset-chip${active}" data-display-preset="${p.id}">${escapeHtml(p.name)}</button>`;
    }).join('');
    bar.innerHTML = `
      <span class="title-display-label">🖥 屏幕适配：</span>
      ${chipsHtml}
      <button type="button" class="title-preset-chip more-btn" data-open-display-modal="1">比例/微调…</button>
    `;
    bar.querySelectorAll('[data-display-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.getAttribute('data-display-preset');
        this.actions.onChangeDisplaySettings?.({ presetId: pid });
      });
    });
    bar.querySelector('[data-open-display-modal]')?.addEventListener('click', () => {
      this.openPanel('display', this.lastState);
    });
  }

  _renderDisplayPanel() {
    const metrics = this.lastDisplayMetrics || this.actions.getDisplayMetrics?.();
    this._setModalHeader('屏幕显示与视野适配', '自适应不同手机屏幕 · 可随时一键切换');
    if (!this.dom.modalBody || !metrics) return;

    const cfg = metrics.cfg;
    const orientText = metrics.isLandscape ? '横屏' : '竖屏';
    const zoomPct = Math.round((1 + (cfg.zoomOffset || 0)) * 100);
    const uiPct = Math.round((1 + (cfg.uiOffset || 0)) * 100);

    const presetsHtml = DISPLAY_PRESETS.map((p) => {
      const isAct = p.id === cfg.presetId;
      return `
        <button type="button" class="display-preset-card${isAct ? ' active' : ''}" data-preset-id="${p.id}">
          <div class="display-preset-head">
            <span class="display-preset-name">${isAct ? '✓ ' : ''}${escapeHtml(p.name)}</span>
            <span class="display-preset-badge">${escapeHtml(p.badge)}</span>
          </div>
          <div class="display-preset-desc">${escapeHtml(p.desc)}</div>
        </button>
      `;
    }).join('');

    const fitsHtml = FIT_MODES.map((m) => {
      const isAct = m.id === cfg.fitMode;
      return `
        <button type="button" class="fit-mode-btn${isAct ? ' active' : ''}" data-fit-mode="${m.id}">
          <span class="fit-mode-title">${isAct ? '✓ ' : ''}${escapeHtml(m.name)}</span>
          <span class="fit-mode-sub">${escapeHtml(m.desc)}</span>
        </button>
      `;
    }).join('');

    this.dom.modalBody.innerHTML = `
      <div class="display-live-bar">
        <span>当前视口：<strong>${metrics.stageW}×${metrics.stageH}</strong>（${orientText}）</span>
        <span>镜头 <strong>${metrics.cameraZoom.toFixed(2)}×</strong> · 视野约 <strong>${metrics.tilesX}×${metrics.tilesY} 格</strong> · 控件 <strong>${Math.round(metrics.padScale * 100)}%</strong></span>
      </div>

      <div class="panel-section">
        <div class="section-title">1. 默认显示方案（按机型与习惯一键切换）</div>
        <div class="display-preset-grid">${presetsHtml}</div>
      </div>

      <div class="panel-section">
        <div class="section-title">2. 画面比例适配</div>
        <div class="fit-mode-row">${fitsHtml}</div>
      </div>

      <div class="panel-section">
        <div class="section-title">3. 精细微调</div>
        <div class="display-tuner-row">
          <div>
            <div style="font-weight:700;">镜头视野缩放</div>
            <div style="font-size:11px;color:#a196b0;">调小看得更广，调大像素角色更近更清晰</div>
          </div>
          <div class="display-tuner-controls">
            <button type="button" class="display-step-btn" data-zoom-delta="-0.05">－</button>
            <span class="display-step-val">${zoomPct}%</span>
            <button type="button" class="display-step-btn" data-zoom-delta="0.05">＋</button>
          </div>
        </div>
        <div class="display-tuner-row">
          <div>
            <div style="font-weight:700;">HUD 与摇杆按键大小</div>
            <div style="font-size:11px;color:#a196b0;">同步微调顶部血条、小地图与技能轮盘尺寸</div>
          </div>
          <div class="display-tuner-controls">
            <button type="button" class="display-step-btn" data-ui-delta="-0.05">－</button>
            <span class="display-step-val">${uiPct}%</span>
            <button type="button" class="display-step-btn" data-ui-delta="0.05">＋</button>
          </div>
        </div>
        <div style="margin-top:10px;display:flex;justify-content:flex-end;">
          <button type="button" id="btn-reset-display" class="secondary-btn">恢复智能自适应默认</button>
        </div>
      </div>
    `;

    this.dom.modalBody.querySelectorAll('[data-preset-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const presetId = btn.getAttribute('data-preset-id');
        this.actions.onChangeDisplaySettings?.({ presetId, zoomOffset: 0, uiOffset: 0 });
      });
    });

    this.dom.modalBody.querySelectorAll('[data-fit-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fitMode = btn.getAttribute('data-fit-mode');
        this.actions.onChangeDisplaySettings?.({ fitMode });
      });
    });

    this.dom.modalBody.querySelectorAll('[data-zoom-delta]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = parseFloat(btn.getAttribute('data-zoom-delta') || '0');
        const next = Math.round(((cfg.zoomOffset || 0) + delta) * 100) / 100;
        this.actions.onChangeDisplaySettings?.({ zoomOffset: next });
      });
    });

    this.dom.modalBody.querySelectorAll('[data-ui-delta]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = parseFloat(btn.getAttribute('data-ui-delta') || '0');
        const next = Math.round(((cfg.uiOffset || 0) + delta) * 100) / 100;
        this.actions.onChangeDisplaySettings?.({ uiOffset: next });
      });
    });

    this.dom.modalBody.querySelector('#btn-reset-display')?.addEventListener('click', () => {
      this.actions.onResetDisplaySettings?.();
    });
  }

  _isStandaloneApp() {
    return Boolean(
      window.navigator.standalone === true ||
      window.matchMedia?.('(display-mode: fullscreen)')?.matches ||
      window.matchMedia?.('(display-mode: standalone)')?.matches
    );
  }

  _updateFullscreenButton() {
    const btn = this.dom.btnFullscreen;
    if (!btn) return;
    const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    if (isFs) {
      btn.textContent = '⛶ 退全屏';
    } else if (this._isStandaloneApp()) {
      btn.textContent = '⛶ 全屏中';
    } else {
      btn.textContent = '⛶ 全屏';
    }
  }

  async toggleFullscreen() {
    const doc = document;
    const root = document.documentElement;
    const isFs = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);

    if (isFs) {
      try {
        if (doc.exitFullscreen) await doc.exitFullscreen();
        else if (doc.webkitExitFullscreen) doc.webkitExitFullscreen();
      } catch (_) {}
      this._updateFullscreenButton();
      return;
    }

    const reqFs = root.requestFullscreen || root.webkitRequestFullscreen;
    if (reqFs) {
      try {
        await reqFs.call(root, { navigationUI: 'hide' });
        this._updateFullscreenButton();
        this.showBanner('已开启全屏模式', 1.6);
        return;
      } catch (_) {
        // Fall through to PWA full-screen guide if blocked (e.g. iOS Safari)
      }
    }

    if (this._isStandaloneApp()) {
      this.showBanner('当前已处于桌面全屏模式', 1.8);
      return;
    }

    this.openPanel('fullscreen_guide', this.lastState);
  }

  _renderFullscreenGuidePanel() {
    this._setModalHeader('手机全屏游玩指引', '隐藏浏览器地址栏与工具栏');
    if (!this.dom.modalBody) return;
    this.dom.modalBody.innerHTML = `
      <div class="panel-section">
        <div class="section-title">iPhone / iPad (Safari) — 添加到主屏幕</div>
        <div class="info-list" style="line-height:1.75;color:#ede6d6;">
          <div>由于 iOS 浏览器安全限制，Safari 标签页无法直接隐藏地址栏，但可以通过「主屏幕应用」实现无地址栏全屏：</div>
          <div>1. 点击 Safari 底部中间的 <strong>分享按钮（方框带向上箭头 ⎋）</strong></div>
          <div>2. 向下滑动菜单，点击 <strong>「添加到主屏幕」</strong> → 右上角点击 <strong>「添加」</strong></div>
          <div>3. 返回手机桌面，从刚生成的 <strong>《灰烬圣所》图标</strong> 打开，即可获得类似原生 App 的全屏体验！</div>
          <div style="color:#a196b0;font-size:12px;">提示：横屏游玩时状态栏也会自动隐藏，双摇杆视野最佳。</div>
        </div>
      </div>
      <div class="panel-section">
        <div class="section-title">Android (Chrome / Edge)</div>
        <div class="info-list" style="line-height:1.75;color:#ede6d6;">
          <div>1. 在浏览器右上角点击 <strong>⋮ → 添加到主屏幕 / 安装应用</strong>，从桌面图标启动即为全屏模式。</div>
          <div>2. 如支持全屏接口，也可以直接点击游戏右上角 <strong>「≡ 菜单 → ⛶ 全屏」</strong> 一键隐藏状态栏和地址栏。</div>
        </div>
      </div>
    `;
  }

  _setModalHeader(title, subtitle = '') {
    if (this.dom.modalTitle) this.dom.modalTitle.textContent = title;
    if (this.dom.modalSubtitle) this.dom.modalSubtitle.textContent = subtitle;
  }

  // ---------- PANEL 1: CHARACTER ----------
  _renderCharacterPanel(state) {
    const player = state.player;
    const derived = player.derived || {};
    const cls = CLASSES[player.classId] || CLASSES[CLASS_ID.BERSERKER];
    const level = player.level || 1;
    const tierInfo = getLevelTierInfo(level);
    const stats = state.stats || {};

    this._setModalHeader(
      '角色属性与软上限成长',
      `${player.name} · Lv.${level} ${cls.name} (${cls.title})`
    );

    const uniqueEntries = Object.values(derived.uniqueEffects || {});
    const totalStats = derived.totalStats || player.baseStats;

    const stagePill = (active, title, desc, color) => `
      <div class="stage-pill${active ? ' active' : ''}" style="border-color:${active ? color : '#342a42'};">
        <div style="font-size:11px;font-weight:700;color:${active ? color : '#8d829c'};">${active ? '▶ ' : ''}${title}</div>
        <div style="font-size:10px;color:#9c92a8;margin-top:2px;">${desc}</div>
      </div>
    `;

    const statRowsHtml = STAT_KEYS.map((k) => {
      const base = player.baseStats?.[k] || 0;
      const total = totalStats?.[k] ?? base;
      const gearBonus = total - base;
      const canSpend = (player.statPoints || 0) > 0;
      const bulkAmt = Math.min(5, player.statPoints || 0);
      return `
        <div class="stat-row">
          <div style="flex:1;padding-right:8px;">
            <div class="stat-name">${STAT_NAMES[k]} <span style="font-size:11px;color:#9c92a8;font-weight:400;">(基础 ${base}${gearBonus > 0 ? ` + 装备 ${gearBonus}` : ''})</span></div>
            <div class="stat-desc">${STAT_DESCRIPTIONS[k]}</div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            <span class="stat-val">${total}</span>
            <button class="btn touch-btn-sm" data-alloc-stat="${k}" data-alloc-amt="1" ${canSpend ? '' : 'disabled'}>+1</button>
            <button class="btn touch-btn-sm" data-alloc-stat="${k}" data-alloc-amt="${bulkAmt || 5}" ${canSpend ? '' : 'disabled'}>+${bulkAmt > 1 ? bulkAmt : 5}</button>
          </div>
        </div>
      `;
    }).join('');

    const uniqueHtml =
      uniqueEntries.length > 0
        ? uniqueEntries
            .map(
              (u) => `
            <div style="padding:8px 10px;margin-bottom:6px;background:rgba(249,115,22,0.1);border:1px solid rgba(249,115,22,0.4);border-radius:4px;">
              <div style="font-size:12.5px;font-weight:700;color:#fb923c;">★ ${escapeHtml(u.name)} <span style="font-size:10.5px;color:#b8afc4;font-weight:400;">(${escapeHtml(u.sourceName || '')})</span></div>
              <div style="font-size:11.5px;color:#e5d8c8;margin-top:2px;">${escapeHtml(u.description)}</div>
            </div>
          `
            )
            .join('')
        : `<div style="font-size:12px;color:#8c829b;padding:8px 0;">尚未激活暗金传奇特效或套装效果。前往暗影秘境击败精英与首领即可获取暗金与绿色套装！</div>`;

    const transferHtml =
      this.saveTransferMode === 'export'
        ? `
        <div style="margin-top:8px;">
          <div style="font-size:11px;color:#4ade80;margin-bottom:4px;">已生成存档 JSON（点击文本框全选复制备份）：</div>
          <textarea id="save-json-area" readonly style="width:100%;height:78px;background:#0a080f;color:#d6d0e0;border:1px solid #4e3f63;border-radius:4px;font-size:11px;padding:8px;user-select:text;">${escapeHtml(this.saveExportText)}</textarea>
        </div>
      `
        : this.saveTransferMode === 'import'
          ? `
        <div style="margin-top:8px;">
          <div style="font-size:11px;color:#facc15;margin-bottom:4px;">粘贴存档 JSON 字符串并确认导入：</div>
          <textarea id="save-json-area" placeholder="在此粘贴完整存档 JSON..." style="width:100%;height:78px;background:#0a080f;color:#d6d0e0;border:1px solid #4e3f63;border-radius:4px;font-size:11px;padding:8px;user-select:text;"></textarea>
          <div class="btn-row" style="margin-top:8px;">
            <button id="btn-confirm-import" class="primary-btn touch-btn-sm">确认导入并读取</button>
            <button id="btn-cancel-transfer" class="btn touch-btn-sm">取消</button>
          </div>
        </div>
      `
          : '';

    this.dom.modalBody.innerHTML = `
      <div class="softcap-banner">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
          <div>
            <span style="font-size:13.5px;font-weight:800;color:${tierInfo.color};">当前阶段：${tierInfo.label} (Lv.${level})</span>
            <span style="font-size:11.5px;color:#d6d0e0;margin-left:6px;">${tierInfo.summary}</span>
          </div>
          <div style="font-size:11.5px;color:#fde68a;font-weight:700;">
            巅峰掉宝加成: +${derived.paragonMf || 0}% MF
          </div>
        </div>
        <div class="stage-pills-row">
          ${stagePill(tierInfo.tier === 0, `Lv.1-${SOFT_CAP_LEVEL} 成长期`, '+5属性 · +1技能 · 100%成长', '#facc15')}
          ${stagePill(tierInfo.tier === 1, `Lv.${SOFT_CAP_LEVEL + 1}-${PARAGON_TIER2_LEVEL} 巅峰期(递减I)`, '+2属性 · 每3级+1技能 · 50%成长 · +1.5%MF', '#c084fc')}
          ${stagePill(tierInfo.tier === 2, `Lv.${PARAGON_TIER2_LEVEL + 1}+ 余烬期(递减II)`, '+1属性 · 25%生命法力 · +1%MF/级', '#fb923c')}
        </div>
      </div>

      <div class="panel-grid-2">
        <div class="panel-col">
          <div class="box-card">
            <div class="box-title">
              <span>核心属性</span>
              <span style="color:${(player.statPoints || 0) > 0 ? '#4ade80' : '#9c92a8'};">可用属性点: ${player.statPoints || 0}</span>
            </div>
            ${statRowsHtml}
          </div>

          <div class="box-card">
            <div class="box-title">
              <span>传奇暗金特效与套装激活</span>
              <span style="font-size:11px;color:#9c92a8;">已激活 ${uniqueEntries.length} 项</span>
            </div>
            ${uniqueHtml}
          </div>
        </div>

        <div class="panel-col">
          <div class="box-card">
            <div class="box-title">
              <span>综合战斗属性</span>
              <span style="color:#facc15;">预估秒伤 ${formatNumber(derived.dps || 0)} DPS</span>
            </div>
            <div class="derived-grid">
              <div class="derived-item"><span>攻击力区间</span><span>${formatNumber(derived.minDmg)} - ${formatNumber(derived.maxDmg)}</span></div>
              <div class="derived-item"><span>攻击速度</span><span>${derived.attackSpeed || 1} 次/秒 (+${derived.attackSpeedPct || 0}%)</span></div>
              <div class="derived-item"><span>法术强度</span><span>${formatNumber(derived.spellPower || 0)} (+${derived.pctSpellDmg || 0}%)</span></div>
              <div class="derived-item"><span>物理伤害加成</span><span>+${derived.pctPhysDmg || 0}%</span></div>
              <div class="derived-item"><span>暴击率</span><span style="color:#fde047;">${derived.critChance || 5}%</span></div>
              <div class="derived-item"><span>暴击伤害</span><span style="color:#fde047;">${derived.critDmg || 150}%</span></div>
              <div class="derived-item"><span>最大生命 / 回复</span><span style="color:#f87171;">${formatNumber(derived.maxHp)} (${derived.hpRegen || 0}/s)</span></div>
              <div class="derived-item"><span>最大法力 / 回复</span><span style="color:#60a5fa;">${formatNumber(derived.maxMp)} (${derived.mpRegen || 0}/s)</span></div>
              <div class="derived-item"><span>护甲 / 物理减伤</span><span>${formatNumber(derived.armor || 0)} (${derived.damageReductionPct || 0}%)</span></div>
              <div class="derived-item"><span>全元素抗性</span><span style="color:#67e8f9;">${derived.allRes || 0}%</span></div>
              <div class="derived-item"><span>闪避 / 格挡</span><span>${derived.dodge || 0}% / ${derived.blockChance || 0}%</span></div>
              <div class="derived-item"><span>生命 / 法力偷取</span><span>${derived.lifeSteal || 0}% / ${derived.manaSteal || 0}%</span></div>
              <div class="derived-item"><span>击杀回复生命</span><span>+${derived.lifeOnKill || 0}</span></div>
              <div class="derived-item"><span>移动速度</span><span>${derived.moveSpeed || 150} (${(derived.moveSpeedPct || 0) >= 0 ? '+' : ''}${derived.moveSpeedPct || 0}%)</span></div>
              <div class="derived-item"><span>掉宝率 (MF)</span><span style="color:#4ade80;">+${derived.magicFind || 0}%</span></div>
              <div class="derived-item"><span>金币 / 经验加成</span><span>+${derived.goldFind || 0}% / +${derived.xpBonus || 0}%</span></div>
              <div class="derived-item"><span>冷却缩减 (CDR)</span><span>${derived.cdr || 0}%</span></div>
              <div class="derived-item"><span>元素附加伤</span><span>火${derived.flatFireDmg || 0} 冰${derived.flatColdDmg || 0} 雷${derived.flatLightningDmg || 0}</span></div>
            </div>
          </div>

          <div class="box-card">
            <div class="box-title">
              <span>冒险生涯与本地存档（栏位 ${(state.slotIndex ?? 0) + 1}）</span>
              <span style="font-size:11px;color:#c084fc;">最高解锁阶层 ${state.highestTierUnlocked || 1}</span>
            </div>
            <div class="derived-grid" style="margin-bottom:10px;">
              <div class="derived-item"><span>总击杀怪物</span><span>${formatNumber(stats.totalKills || stats.kills || 0)}</span></div>
              <div class="derived-item"><span>击杀精英头目</span><span>${formatNumber(stats.elitesKilled || stats.eliteKills || 0)}</span></div>
              <div class="derived-item"><span>击败秘境首领</span><span>${formatNumber(stats.bossesKilled || stats.bossKills || 0)}</span></div>
              <div class="derived-item"><span>通关暗影秘境</span><span>${formatNumber(stats.dungeonsCleared || 0)}</span></div>
              <div class="derived-item"><span>完成悬赏任务</span><span>${formatNumber(stats.bountiesCompleted || 0)}</span></div>
              <div class="derived-item"><span>死亡次数</span><span>${formatNumber(stats.deaths || 0)}</span></div>
            </div>
            <div style="font-size:11px;color:#9c92a8;margin-bottom:8px;">
              自动存档已开启（升级、切图、打造、定时及切换后台自动保存）${state.lastSavedAt ? ` · 上次保存 ${formatDateTime(state.lastSavedAt)}` : ''}
            </div>
            <div class="btn-row">
              <button id="btn-char-save-now" class="primary-btn touch-btn-sm">💾 立即保存到栏位 ${(state.slotIndex ?? 0) + 1}</button>
              <button id="btn-char-switch-slot" class="btn touch-btn-sm">⇄ 切换角色栏位</button>
              <button id="btn-export-save" class="btn touch-btn-sm">导出 JSON</button>
              <button id="btn-import-save" class="btn touch-btn-sm">导入 JSON</button>
            </div>
            ${transferHtml}
          </div>
        </div>
      </div>
    `;

    for (const btn of this.dom.modalBody.querySelectorAll('[data-alloc-stat]')) {
      btn.addEventListener('click', () => {
        const statKey = btn.dataset.allocStat;
        const amt = Number(btn.dataset.allocAmt) || 1;
        this.actions.onAllocateStat?.(statKey, amt);
        this.refreshActiveModal(this.lastState);
      });
    }

    this.dom.modalBody.querySelector('#btn-char-save-now')?.addEventListener('click', () => {
      this.actions.onManualSave?.();
      this.flashSavedButton();
      this.refreshActiveModal(this.lastState);
    });

    this.dom.modalBody.querySelector('#btn-char-switch-slot')?.addEventListener('click', () => {
      this.actions.onReturnToTitle?.();
    });

    this.dom.modalBody.querySelector('#btn-export-save')?.addEventListener('click', () => {
      const json = this.actions.onExportSave?.();
      this.saveTransferMode = 'export';
      this.saveExportText = typeof json === 'string' && json ? json : '（当前尚无本地存档数据）';
      if (typeof json === 'string' && json && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(json).catch(() => {});
      }
      this.refreshActiveModal(this.lastState);
    });

    this.dom.modalBody.querySelector('#btn-import-save')?.addEventListener('click', () => {
      this.saveTransferMode = this.saveTransferMode === 'import' ? null : 'import';
      this.refreshActiveModal(this.lastState);
    });

    this.dom.modalBody.querySelector('#btn-confirm-import')?.addEventListener('click', () => {
      const area = this.dom.modalBody.querySelector('#save-json-area');
      const raw = area ? area.value.trim() : '';
      if (!raw) return;
      this.actions.onImportSave?.(raw);
      this.saveTransferMode = null;
      this.refreshActiveModal(this.lastState);
    });

    this.dom.modalBody.querySelector('#btn-cancel-transfer')?.addEventListener('click', () => {
      this.saveTransferMode = null;
      this.refreshActiveModal(this.lastState);
    });
  }

  _buildExpansionCardHtml(state, target) {
    const spec = getNextExpansionSpec(state, target);
    const title = target === 'stash' ? '储物箱扩建' : '随身背包扩建';
    if (spec.maxed) {
      return `
        <div class="box-card" style="margin-top:10px;border-color:#4ade80;">
          <div style="font-size:12.5px;color:#4ade80;font-weight:700;">★ ${title}已达最高上限（${spec.currentCap} 格）</div>
        </div>
      `;
    }
    const checksHtml = spec.checks
      .map(
        (c) =>
          `<div style="font-size:11.5px;color:${c.met ? '#4ade80' : '#f87171'};">${c.met ? '✓ ' : '· '}${escapeHtml(c.label)}</div>`
      )
      .join('');
    return `
      <div class="box-card" style="margin-top:10px;border-color:#6b4f2d;background:rgba(20,14,28,0.88);">
        <div class="box-title" style="margin-bottom:6px;">
          <span>${title} · 第 ${spec.nextLevel}/${spec.maxLevel} 阶（${spec.currentCap} → ${spec.nextCap} 格）</span>
          <span style="font-size:11px;color:#f59e0b;">材料秘境可高效收集</span>
        </div>
        <div class="expansion-checks-grid">
          ${checksHtml}
        </div>
        <button class="primary-btn touch-btn-sm" style="width:100%;" data-expand-storage="${target}" ${spec.canExpand ? '' : 'disabled'}>
          ${spec.canExpand ? `扩建空间 (+${spec.addSlots} 格)` : '扩建材料不足'}
        </button>
      </div>
    `;
  }

  // ---------- PANEL 2: INVENTORY (TAP-TO-INSPECT) ----------
  _renderInventoryPanel(state) {
    const player = state.player;
    const equipment = player.equipment || {};
    const backpack = player.backpack || [];
    const bagCap = getBackpackCapacity(player);
    const playerLv = player.level || 1;
    const overLevelSlots = player.derived?.overLevelSlots || [];
    const { counts: setCounts } = computeSetCounts(equipment);
    const autoPickup = state.settings?.autoPickup !== false;
    const autoSalvageMode = state.settings?.autoSalvageMode || 'off';
    const autoSalvageLabel =
      autoSalvageMode === 'magic' ? '自动分解: 白+蓝' : autoSalvageMode === 'common' ? '自动分解: 仅白' : '自动分解: 关';
    const autoSalvageColor =
      autoSalvageMode === 'magic' ? '#60a5fa' : autoSalvageMode === 'common' ? '#facc15' : '#cbd5e1';

    this._setModalHeader(
      '装备与背包',
      `金币 ${formatNumber(player.currencies?.gold || 0)} · 粉尘 ${formatNumber(player.currencies?.dust || 0)} · Lv.${playerLv} · 点击装备检视/穿戴/分解`
    );

    const equipSlotsHtml = EQUIP_SLOTS.map((slot) => {
      const item = equipment[slot];
      if (!item) {
        return `
          <div class="equip-slot empty" data-equip-slot="${slot}">
            <div class="item-icon-box" style="opacity:0.35;">
              <img src="${getIconDataUrl(SLOT_DEFAULT_ICON[slot] || 'sword')}" alt="" />
            </div>
            <div style="overflow:hidden;">
              <div style="font-size:10.5px;color:#8e839e;">${SLOT_NAMES[slot]}</div>
              <div style="font-size:11.5px;color:#5d536b;">空栏位</div>
            </div>
          </div>
        `;
      }
      const rInfo = RARITY_INFO[item.rarity] || RARITY_INFO[RARITY.COMMON];
      const reqLv = getItemReqLevel(item);
      const isSealed = reqLv > playerLv;
      const upgTag = item.upgradeLevel > 0 ? `<span class="upgrade-badge">+${item.upgradeLevel}</span>` : '';
      return `
        <div class="equip-slot" data-equip-slot="${slot}" style="border-color:${isSealed ? '#ef4444' : rInfo.border};background:${isSealed ? 'rgba(127,29,29,0.28)' : rInfo.bg};">
          <div class="item-icon-box" style="border-color:${isSealed ? '#ef4444' : rInfo.border};">
            <img src="${getIconDataUrl(item.icon, rInfo.color)}" alt="" />
            ${upgTag}
          </div>
          <div style="overflow:hidden;flex:1;">
            <div style="font-size:10px;color:${isSealed ? '#fca5a5' : '#a89db8'};">
              ${SLOT_NAMES[slot]} · ${isSealed ? `⚠ 需Lv.${reqLv}(封印)` : `需Lv.${reqLv}`}
            </div>
            <div style="font-size:12px;font-weight:700;color:${rInfo.color};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(item.name)}</div>
          </div>
        </div>
      `;
    }).join('');

    const equippedSetIds = Object.keys(setCounts);
    const setSummaryHtml =
      equippedSetIds.length > 0
        ? equippedSetIds
            .map((setId) => {
              const def = ITEM_SETS[setId];
              if (!def) return '';
              const cnt = setCounts[setId];
              const bonusLines = Object.entries(def.bonuses)
                .map(([req, b]) => {
                  const active = cnt >= Number(req);
                  return `<div style="font-size:11.5px;color:${active ? '#4ade80' : '#7b728a'};">${active ? '✓ ' : '· '}${escapeHtml(b.description)}</div>`;
                })
                .join('');
              return `
                <div style="margin-bottom:8px;">
                  <div style="font-size:12.5px;font-weight:700;color:#4ade80;">${escapeHtml(def.name)} (${cnt}/${def.pieces.length})</div>
                  ${bonusLines}
                </div>
              `;
            })
            .join('')
        : `<div style="font-size:11.5px;color:#8a8099;">尚未穿戴套装部件。三大传奇套装：<span style="color:#4ade80;">灰烬狂怒</span>、<span style="color:#4ade80;">夜影猎手</span>、<span style="color:#4ade80;">星界学者</span>。</div>`;

    const bagCellsHtml = [];
    for (let i = 0; i < bagCap; i++) {
      const item = backpack[i];
      if (!item) {
        bagCellsHtml.push(`<div class="bag-slot empty"></div>`);
        continue;
      }
      const rInfo = RARITY_INFO[item.rarity] || RARITY_INFO[RARITY.COMMON];
      const reqLv = getItemReqLevel(item);
      const locked = reqLv > playerLv;
      const upgTag = item.upgradeLevel > 0 ? `<span class="upgrade-badge">+${item.upgradeLevel}</span>` : '';
      bagCellsHtml.push(`
        <div class="bag-slot" data-bag-idx="${i}" style="border-color:${locked ? '#ef4444' : rInfo.border};background:${locked ? 'rgba(127,29,29,0.28)' : rInfo.bg};">
          <img src="${getIconDataUrl(item.icon, rInfo.color)}" style="${locked ? 'opacity:0.65;' : ''}" alt="" />
          <span class="ilvl-tag" style="color:${locked ? '#fca5a5' : 'rgba(255,255,255,0.78)'};">${locked ? '🔒' : 'L'}${reqLv}</span>
          ${upgTag}
        </div>
      `);
    }

    const overLevelWarning =
      overLevelSlots.length > 0
        ? `<div class="warn-banner">
            ⚠ 检测到 ${overLevelSlots.length} 件已穿戴装备的需求等级高于当前角色等级（Lv.${playerLv}），其属性与传奇特效已自动封印，请点击卸下换装或升级后解锁。
          </div>`
        : '';

    this.dom.modalBody.innerHTML = `
      ${overLevelWarning}
      <div class="panel-grid-inv">
        <div class="panel-col">
          <div class="box-card">
            <div class="box-title">
              <span>已穿戴装备</span>
              <span style="font-size:11px;color:#9c92a8;">点击查看或卸下</span>
            </div>
            <div class="equip-grid">${equipSlotsHtml}</div>
          </div>

          <div class="box-card">
            <div class="box-title"><span>套装效果进度</span></div>
            ${setSummaryHtml}
          </div>
        </div>

        <div class="panel-col">
          <div class="box-card">
            <div class="box-title" style="flex-wrap:wrap;gap:6px;">
              <span>随身背包 (${backpack.length} / ${bagCap})</span>
              <span style="font-size:11px;color:#fde68a;">点击任意装备对比/穿戴/分解</span>
            </div>
            <div class="btn-row" style="margin-bottom:10px;">
              <button id="btn-sort-bag" class="btn touch-btn-sm">整理</button>
              <button id="btn-salvage-common" class="btn touch-btn-sm">分解白装</button>
              <button id="btn-salvage-magic" class="btn touch-btn-sm">分解白/蓝</button>
              <button id="btn-toggle-autopickup" class="btn touch-btn-sm" style="border-color:${autoPickup ? '#4ade80' : '#64748b'};color:${autoPickup ? '#86efac' : '#cbd5e1'};">
                自动拾取: ${autoPickup ? '开' : '关'}
              </button>
              <button id="btn-cycle-autosalvage" class="btn touch-btn-sm" style="border-color:${autoSalvageColor};color:${autoSalvageColor};">
                ${autoSalvageLabel}
              </button>
            </div>
            <div class="bag-grid">${bagCellsHtml.join('')}</div>
          </div>
          ${this._buildExpansionCardHtml(state, 'backpack')}
        </div>
      </div>
    `;

    // Tap equipped item -> open Item Sheet
    for (const el of this.dom.modalBody.querySelectorAll('[data-equip-slot]')) {
      const slot = el.dataset.equipSlot;
      const item = equipment[slot];
      if (!item) continue;
      el.addEventListener('click', () => {
        this.openItemSheet(item, { mode: 'equipped', slot, state: this.lastState });
      });
    }

    // Tap backpack item -> open Item Sheet
    for (const el of this.dom.modalBody.querySelectorAll('[data-bag-idx]')) {
      const idx = Number(el.dataset.bagIdx);
      const item = backpack[idx];
      if (!item) continue;
      el.addEventListener('click', () => {
        this.openItemSheet(item, { mode: 'backpack', index: idx, state: this.lastState });
      });
    }

    // Toolbar buttons
    this.dom.modalBody.querySelector('#btn-sort-bag')?.addEventListener('click', () => {
      this.actions.onSortBag?.();
      this.refreshActiveModal(this.lastState);
    });
    this.dom.modalBody.querySelector('#btn-salvage-common')?.addEventListener('click', () => {
      this.actions.onSalvageBulk?.([RARITY.COMMON]);
      this.refreshActiveModal(this.lastState);
    });
    this.dom.modalBody.querySelector('#btn-salvage-magic')?.addEventListener('click', () => {
      this.actions.onSalvageBulk?.([RARITY.COMMON, RARITY.MAGIC]);
      this.refreshActiveModal(this.lastState);
    });
    this.dom.modalBody.querySelector('#btn-toggle-autopickup')?.addEventListener('click', () => {
      this.actions.onToggleAutoPickup?.();
      this.refreshActiveModal(this.lastState);
    });
    this.dom.modalBody.querySelector('#btn-cycle-autosalvage')?.addEventListener('click', () => {
      this.actions.onCycleAutoSalvage?.();
      this.refreshActiveModal(this.lastState);
    });
    this.dom.modalBody.querySelector('[data-expand-storage="backpack"]')?.addEventListener('click', () => {
      this.actions.onExpandStorage?.('backpack');
      this.refreshActiveModal(this.lastState);
    });
  }

  // ---------- PANEL 3: SKILLS ----------
  _renderSkillsPanel(state) {
    const player = state.player;
    const cls = CLASSES[player.classId] || CLASSES[CLASS_ID.BERSERKER];
    const derived = player.derived || {};
    const cdrMult = 1 - clamp(derived.cdr || 0, 0, 45) / 100;
    const resetCost = getResetSkillsCost(player);
    const hasInvested = cls.skills.some((sk) => {
      const base = sk.type === 'active' ? 1 : 0;
      return (player.skillLevels?.[sk.id] || 0) > base;
    });
    const canReset = hasInvested && (player.currencies?.gold || 0) >= resetCost;

    this._setModalHeader(
      '技能树与加点',
      `${cls.name} · 升级强化主动技能倍率并解锁被动精通`
    );

    const renderSkillCard = (sk, activeIdx = -1) => {
      const rank = player.skillLevels?.[sk.id] || 0;
      const isMax = rank >= sk.maxLevel;
      const canUpgrade = (player.skillPoints || 0) > 0 && !isMax;
      const glyph = SKILL_GLYPHS[sk.icon] || '✦';
      const dmgMeta = DAMAGE_TYPE_META[sk.damageType] || DAMAGE_TYPE_META.physical;
      const slotTag = sk.type === 'active' ? `技能 ${activeIdx + 1}` : '被动';

      let cdLabel = '';
      if (sk.type === 'active') {
        let baseCd = sk.cooldown || 0;
        if (sk.id === 'shadow_dash') baseCd = Math.max(5.5, sk.cooldown - 0.3 * Math.max(0, rank - 1));
        if (sk.id === 'arcane_blink') baseCd = Math.max(6.8, sk.cooldown - 0.35 * Math.max(0, rank - 1));
        const effCd = (baseCd * cdrMult).toFixed(1);
        cdLabel = `<span style="color:#93c5fd;">法力 ${sk.manaCost}</span> · <span style="color:#cbd5e1;">冷却 ${effCd}秒</span>`;
      } else {
        cdLabel = `<span style="color:#c084fc;">常驻被动效果</span>`;
      }

      const curDesc = rank > 0 ? sk.description(rank) : '尚未学习此被动技能，投入 1 点技能点即可激活。';
      const nextDesc = !isMax ? sk.description(rank + 1) : '';

      return `
        <div class="skill-card${sk.type === 'passive' ? ' passive' : ''}">
          <div class="skill-card-head">
            <div style="display:flex;align-items:center;gap:8px;min-width:0;">
              <span class="skill-card-glyph">${glyph}</span>
              <div style="min-width:0;">
                <div style="font-size:14px;font-weight:700;color:#fde68a;">
                  ${escapeHtml(sk.name)}
                  <span class="skill-slot-tag">${slotTag}</span>
                </div>
                <div style="font-size:11px;color:#9c92a8;margin-top:2px;">
                  <span style="color:${dmgMeta.color};">${dmgMeta.label}</span> · ${cdLabel}
                </div>
              </div>
            </div>
            <div style="text-align:right;flex-shrink:0;">
              <div style="font-size:12.5px;font-weight:700;color:${isMax ? '#facc15' : '#4ade80'};">Lv.${rank}/${sk.maxLevel}</div>
              <button class="btn touch-btn-sm" style="margin-top:4px;" data-upgrade-skill="${sk.id}" ${canUpgrade ? '' : 'disabled'}>
                ${isMax ? '已满级' : '+1 升级'}
              </button>
            </div>
          </div>
          <div style="font-size:12px;color:#e5deef;line-height:1.45;">${escapeHtml(curDesc)}</div>
          ${
            !isMax
              ? `<div class="skill-next-box"><strong>下一级 (Lv.${rank + 1})：</strong>${escapeHtml(nextDesc)}</div>`
              : ''
          }
        </div>
      `;
    };

    const actives = cls.skills.filter((s) => s.type === 'active');
    const passives = cls.skills.filter((s) => s.type === 'passive');

    this.dom.modalBody.innerHTML = `
      <div class="box-card" style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
        <div>
          <span style="font-size:14px;font-weight:700;color:${(player.skillPoints || 0) > 0 ? '#4ade80' : '#d6d0e0'};">
            可用技能点：${player.skillPoints || 0}
          </span>
          <div style="font-size:11px;color:#9c92a8;margin-top:2px;">
            Lv.1-${SOFT_CAP_LEVEL} 每级 +1 技能点；Lv.${SOFT_CAP_LEVEL + 1}-${PARAGON_TIER2_LEVEL} 每 3 级 +1 技能点
          </div>
        </div>
        <button id="btn-reset-skills" class="btn touch-btn-sm" ${canReset ? '' : 'disabled'}>
          重置技能 (${formatNumber(resetCost)} 金币)
        </button>
      </div>

      <div class="section-heading">主动技能 (4 槽位)</div>
      <div class="skill-cards-grid" style="margin-bottom:14px;">
        ${actives.map((sk, idx) => renderSkillCard(sk, idx)).join('')}
      </div>

      <div class="section-heading">被动精通 (2 槽位)</div>
      <div class="skill-cards-grid">
        ${passives.map((sk) => renderSkillCard(sk, -1)).join('')}
      </div>
    `;

    for (const btn of this.dom.modalBody.querySelectorAll('[data-upgrade-skill]')) {
      btn.addEventListener('click', () => {
        this.actions.onUpgradeSkill?.(btn.dataset.upgradeSkill);
        this.refreshActiveModal(this.lastState);
      });
    }

    this.dom.modalBody.querySelector('#btn-reset-skills')?.addEventListener('click', () => {
      this.actions.onResetSkills?.();
      this.refreshActiveModal(this.lastState);
    });
  }

  // ---------- PANEL 4: BOUNTIES ----------
  _renderBountiesPanel(state) {
    const player = state.player;
    const bounties = state.bounties || [];
    const allClaimed = bounties.length === 0 || bounties.every((b) => b.claimed);
    const refreshCost = allClaimed ? 0 : BOUNTY_REFRESH_COST;
    const canRefresh = (player.currencies?.gold || 0) >= refreshCost;

    this._setModalHeader(
      '悬赏告示板 · 可重复任务',
      '完成悬赏立即领取丰厚奖励并自动接取新悬赏 · 稳定产出暗影符石与深渊印记'
    );

    const cardsHtml = bounties
      .map((b) => {
        const pct = clamp(((b.progress || 0) / Math.max(1, b.target)) * 100, 0, 100);
        const ready = !b.claimed && (b.completed || (b.progress || 0) >= b.target);
        const r = b.rewards || {};
        const rewardPills = [];
        if (r.gold) rewardPills.push(`<span style="color:#facc15;">金币 +${formatNumber(r.gold)}</span>`);
        if (r.xp) rewardPills.push(`<span style="color:#e9d5ff;">经验 +${formatNumber(r.xp)}</span>`);
        if (r.waystones) rewardPills.push(`<span style="color:#c084fc;">暗影符石 +${r.waystones}</span>`);
        if (r.abyssSeals) rewardPills.push(`<span style="color:#fb7185;">深渊印记 +${r.abyssSeals}</span>`);
        if (r.dust) rewardPills.push(`<span style="color:#38bdf8;">秘境粉尘 +${r.dust}</span>`);
        if (r.bonusLoot) rewardPills.push(`<span style="color:#4ade80;">稀有装备宝箱 ×${r.bonusLoot}</span>`);

        return `
          <div class="bounty-card${ready ? ' complete' : ''}">
            <div style="flex:1;min-width:0;">
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:3px;flex-wrap:wrap;">
                <span style="font-size:14px;font-weight:700;color:${ready ? '#4ade80' : '#fde68a'};">${escapeHtml(b.title)}</span>
                <span style="font-size:10px;padding:1px 6px;border-radius:3px;background:rgba(255,255,255,0.08);color:#c4b5fd;">悬赏 T${b.tier || 1}</span>
              </div>
              <div style="font-size:12px;color:#d6d0e0;">${escapeHtml(b.description)}</div>
              <div style="display:flex;align-items:center;gap:10px;margin-top:6px;">
                <div class="progress-bar">
                  <div class="progress-bar-fill" style="width:${pct.toFixed(1)}%;${ready ? 'background:linear-gradient(90deg,#16a34a,#4ade80);' : ''}"></div>
                </div>
                <span style="font-size:11.5px;font-weight:700;color:${ready ? '#4ade80' : '#f8fafc'};flex-shrink:0;">${b.progress || 0} / ${b.target}</span>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:7px;font-size:11.5px;font-weight:600;">
                ${rewardPills.join('')}
              </div>
            </div>
            <div style="flex-shrink:0;">
              ${
                ready
                  ? `<button class="primary-btn touch-btn-sm bounty-claim-btn" data-claim-bounty="${b.id}">领取奖励</button>`
                  : `<button class="btn touch-btn-sm" disabled>进行中</button>`
              }
            </div>
          </div>
        `;
      })
      .join('');

    this.dom.modalBody.innerHTML = `
      <div class="box-card" style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
        <div style="font-size:12px;color:#c5bdd0;">
          已完成悬赏：<strong style="color:#fde68a;">${formatNumber(state.stats?.bountiesCompleted || 0)}</strong> 次 · 领取后自动刷新
        </div>
        <button id="btn-refresh-bounties" class="btn touch-btn-sm" ${canRefresh ? '' : 'disabled'}>
          刷新悬赏 (${refreshCost === 0 ? '免费' : `${refreshCost} 金`})
        </button>
      </div>
      ${cardsHtml || '<div style="color:#9c92a8;padding:16px;text-align:center;">暂无活跃悬赏。</div>'}
    `;

    for (const btn of this.dom.modalBody.querySelectorAll('[data-claim-bounty]')) {
      btn.addEventListener('click', () => {
        this.actions.onClaimBounty?.(btn.dataset.claimBounty);
        this.refreshActiveModal(this.lastState);
      });
    }

    this.dom.modalBody.querySelector('#btn-refresh-bounties')?.addEventListener('click', () => {
      this.actions.onRefreshBounties?.();
      this.refreshActiveModal(this.lastState);
    });
  }

  // ---------- PANEL 5: DUNGEON OBELISK ----------
  _ensureRolledModifiers(forceReroll = false) {
    const tierInfo = DIFFICULTY_TIERS[(this.selectedTier || 1) - 1] || DIFFICULTY_TIERS[0];
    const count = tierInfo.modifierCount || 0;
    if (count === 0) {
      this.rolledModifiers = [];
      return;
    }
    if (forceReroll || this.rolledModifiers.length !== count) {
      this.rolledModifiers = shuffle(DUNGEON_MODIFIERS).slice(0, count);
    }
  }

  _renderDungeonPanel(state) {
    const player = state.player;
    const playerLv = player.level || 1;
    const maxTier = clamp(state.highestTierUnlocked || 1, 1, DIFFICULTY_TIERS.length);
    this.selectedTier = clamp(this.selectedTier || 1, 1, maxTier);
    this._ensureRolledModifiers(false);

    const catInfo = DUNGEON_CATEGORY_INFO[this.selectedDungeonCategory] || DUNGEON_CATEGORY_INFO[DUNGEON_CATEGORY.GEAR];
    const catB = catInfo.bonuses || {};
    const dungeon = DUNGEONS_BY_ID[this.selectedDungeonId] || DUNGEONS[0];
    const tierInfo = DIFFICULTY_TIERS[this.selectedTier - 1] || DIFFICULTY_TIERS[0];
    const entryCheck = canOpenDungeon(player, dungeon, tierInfo);
    const entryCost = getDungeonEntryCost(dungeon, tierInfo);

    const modMf = this.rolledModifiers.reduce((acc, m) => acc + (m.mfBonus || 0), 0);
    const modXp = this.rolledModifiers.reduce((acc, m) => acc + (m.xpBonus || 0), 0);
    const totalMf = (dungeon.mfBonus || 0) + (tierInfo.mfBonus || 0) + (catB.mfBonus || 0) + (dungeon.isOpenField ? 0 : modMf);
    const totalXpPct = Math.round(
      ((1 + (dungeon.xpBonus || 0) / 100) * tierInfo.xpMult * (catB.xpMult || 1) * (1 + (dungeon.isOpenField ? 0 : modXp) / 100) - 1) * 100
    );
    const expectedMonLv = dungeon.isOpenField
      ? playerLv
      : Math.max(1, Math.round(Math.max(dungeon.recommendedLevel || 1, playerLv) + (tierInfo.levelOffset || 0)));

    // Difficulty Curve Readiness Badge
    const lvGap = expectedMonLv - playerLv;
    let dangerBadgeHtml = `<span style="color:#4ade80;font-weight:700;">✓ 适宜挑战（与 Lv.${playerLv} 匹配）</span>`;
    if (lvGap >= 8) {
      dangerBadgeHtml = `<span style="color:#f87171;font-weight:700;">⚠ 极度危险（高出 ${lvGap} 级，建议先刷经验/装备副本）</span>`;
    } else if (lvGap >= 3) {
      dangerBadgeHtml = `<span style="color:#facc15;font-weight:700;">△ 颇具挑战（高出 ${lvGap} 级，注意走位与血药）</span>`;
    }

    this._setModalHeader(
      `${catInfo.npcName} · ${catInfo.name}`,
      `暗影符石: ${player.currencies?.waystones || 0} · 深渊印记: ${player.currencies?.abyssSeals || 0} · 已解锁阶层 I–${DIFFICULTY_TIERS[maxTier - 1]?.shortName || 'I'}`
    );

    // 3 Dungeon Categories
    const catTabsHtml = [DUNGEON_CATEGORY.MATERIAL, DUNGEON_CATEGORY.GEAR, DUNGEON_CATEGORY.XP]
      .map((cid) => {
        const info = DUNGEON_CATEGORY_INFO[cid];
        const active = cid === catInfo.id;
        return `
          <button class="tab-btn${active ? ' active' : ''}" data-dungeon-cat="${cid}" style="${active ? `border-color:${info.color};color:${info.color};` : ''}">
            ${escapeHtml(info.shortName)}
          </button>
        `;
      })
      .join('');

    const catBannerHtml = `
      <div class="box-card" style="margin-bottom:10px;border-color:${catInfo.color}88;background:rgba(18,14,28,0.88);">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
          <span style="font-size:13px;font-weight:800;color:${catInfo.color};">✦ ${escapeHtml(catInfo.name)}专属加成</span>
          <span style="font-size:11px;color:#e5ddf0;">${escapeHtml(catInfo.badge)}</span>
        </div>
        <div style="font-size:11.5px;color:#d6d0e0;margin-top:4px;line-height:1.45;">${escapeHtml(catInfo.summary)}</div>
      </div>
    `;

    // 5 Zone Cards
    const zoneCardsHtml = DUNGEONS.map((d) => {
      const selected = d.id === dungeon.id;
      const boss = d.bossId ? MONSTERS[d.bossId] : null;
      let costBadge = '<span style="color:#4ade80;font-weight:700;">免费进入</span>';
      if (d.cost?.waystones) {
        costBadge = `<span style="color:#c084fc;font-weight:700;">暗影符石 ×${d.cost.waystones}</span>`;
      } else if (d.cost?.abyssSeals) {
        costBadge = `<span style="color:#fb7185;font-weight:700;">深渊印记 ×${d.cost.abyssSeals}</span>`;
      }

      return `
        <div class="dungeon-card${selected ? ' selected' : ''}" data-dungeon-id="${d.id}">
          <div style="display:flex;justify-content:space-between;align-items:baseline;gap:6px;margin-bottom:3px;">
            <span style="font-size:14px;font-weight:800;color:${selected ? '#fde047' : '#f5c969'};">${escapeHtml(d.name)}</span>
            <span style="font-size:11px;color:#b8afc4;">推荐 Lv.${d.recommendedLevel}</span>
          </div>
          <div style="font-size:11px;color:#9c92a8;margin-bottom:5px;">${escapeHtml(d.subtitle)}</div>
          <div style="font-size:11.5px;color:#d6d0e0;line-height:1.4;margin-bottom:7px;">${escapeHtml(d.description)}</div>
          <div style="font-size:11px;display:flex;justify-content:space-between;align-items:center;border-top:1px solid rgba(255,255,255,0.08);padding-top:6px;">
            <span>${costBadge}</span>
            <span style="color:#86efac;">+${d.mfBonus}% MF · +${d.xpBonus}% 经验</span>
          </div>
          <div style="font-size:10.5px;color:#fca5a5;margin-top:4px;">
            ${boss ? `守关首领：${escapeHtml(boss.name)}（${escapeHtml(boss.title || '首领')}）` : '开放野外 · 盛产暗影符石'}
          </div>
        </div>
      `;
    }).join('');

    const tierBtnsHtml = DIFFICULTY_TIERS.map((t) => {
      const unlocked = t.tier <= maxTier;
      const active = t.tier === this.selectedTier;
      return `
        <button class="btn touch-btn-sm"
          data-tier-num="${t.tier}"
          ${unlocked ? '' : 'disabled'}
          style="border-color:${active ? '#fde047' : unlocked ? t.color : '#332a40'};color:${active ? '#fde047' : unlocked ? t.color : '#6b617a'};${active ? 'background:#34254a;box-shadow:0 0 10px rgba(250,204,21,0.25);' : ''}">
          ${unlocked ? escapeHtml(t.name) : `🔒 ${escapeHtml(t.shortName)}`}
        </button>
      `;
    }).join('');

    let modsHtml = '';
    if (dungeon.isOpenField) {
      modsHtml = `<div style="font-size:11.5px;color:#9c92a8;">荒野试炼场不附加负面秘境词缀，适合随时刷取暗影符石与练级。</div>`;
    } else if (tierInfo.modifierCount === 0) {
      modsHtml = `<div style="font-size:11.5px;color:#9c92a8;">凡尘 I 阶层无额外秘境词缀。选择噩梦 II 及以上阶层将激活随机高收益词缀。</div>`;
    } else {
      modsHtml = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;">
          <span style="font-size:12px;font-weight:700;color:#fca5a5;">当前秘境词缀 (${this.rolledModifiers.length} 条)</span>
          <button id="btn-reroll-mods" class="btn touch-btn-sm">🎲 重随词缀</button>
        </div>
        <div class="mods-preview-grid">
          ${this.rolledModifiers
            .map(
              (m) => `
            <div style="padding:7px 9px;background:rgba(0,0,0,0.35);border:1px solid ${m.color}88;border-radius:4px;">
              <div style="font-size:12px;font-weight:700;color:${m.color};display:flex;justify-content:space-between;">
                <span>${escapeHtml(m.name)}</span>
                <span style="font-size:10.5px;color:#86efac;">+${m.mfBonus}% MF / +${m.xpBonus}% 经验</span>
              </div>
              <div style="font-size:11px;color:#c9c1d4;margin-top:2px;">${escapeHtml(m.description)}</div>
            </div>
          `
            )
            .join('')}
        </div>
      `;
    }

    const costParts = [];
    if (entryCost.waystones > 0) costParts.push(`暗影符石 ×${entryCost.waystones}`);
    if (entryCost.abyssSeals > 0) costParts.push(`深渊印记 ×${entryCost.abyssSeals}`);
    const costLabel = costParts.length > 0 ? costParts.join(' + ') : '免费进入';

    const recipesHtml = CRAFT_RECIPES.map((rec) => {
      const canCraft = Object.entries(rec.cost).every(([k, need]) => (player.currencies?.[k] || 0) >= need);
      const costStr = Object.entries(rec.cost)
        .map(([k, need]) => {
          const have = player.currencies?.[k] || 0;
          return `<span style="color:${have >= need ? '#f8fafc' : '#f87171'};">${CURRENCY_NAMES[k] || k} ${need}</span>`;
        })
        .join(' + ');
      const yieldStr = Object.entries(rec.yield)
        .map(([k, amt]) => `<span style="color:#4ade80;font-weight:700;">${CURRENCY_NAMES[k] || k} ×${amt}</span>`)
        .join(' + ');

      return `
        <div class="craft-recipe-card">
          <div>
            <div style="font-size:13px;font-weight:700;color:#fde68a;">${escapeHtml(rec.name)}</div>
            <div style="font-size:11px;color:#9c92a8;margin-top:2px;">${escapeHtml(rec.description)}</div>
          </div>
          <div style="font-size:11.5px;border-top:1px solid rgba(255,255,255,0.06);padding-top:6px;">
            <div>消耗：${costStr}</div>
            <div>产出：${yieldStr}</div>
          </div>
          <button class="btn touch-btn-sm" style="width:100%;" data-craft-recipe="${rec.id}" ${canCraft ? '' : 'disabled'}>立即合成</button>
        </div>
      `;
    }).join('');

    this.dom.modalBody.innerHTML = `
      <div class="tab-bar">${catTabsHtml}</div>
      ${catBannerHtml}
      <div class="dungeon-grid">${zoneCardsHtml}</div>

      <div class="box-card" style="margin-bottom:12px;">
        <div class="box-title" style="flex-wrap:wrap;gap:6px;">
          <span>选择难度阶层与词缀</span>
          <span style="font-size:11px;">${dangerBadgeHtml}</span>
        </div>
        <div class="btn-row" style="margin-bottom:10px;">${tierBtnsHtml}</div>

        <div class="dungeon-summary-grid">
          <div><div class="summary-lbl">预计怪物等级</div><strong style="color:#fde047;">Lv.${expectedMonLv}</strong></div>
          <div><div class="summary-lbl">怪物强度倍率</div><strong style="color:#fca5a5;">血×${tierInfo.hpMult} / 伤×${tierInfo.dmgMult}</strong></div>
          <div><div class="summary-lbl">寻宝 / 经验</div><strong style="color:#4ade80;">+${totalMf}% MF / ${totalXpPct >= 0 ? '+' : ''}${totalXpPct}% 经验</strong></div>
          <div><div class="summary-lbl">本次开启消耗</div><strong style="color:${entryCheck.ok ? '#c084fc' : '#f87171'};">${costLabel}</strong></div>
        </div>

        <div style="margin-bottom:12px;">${modsHtml}</div>

        <div class="dungeon-enter-bar">
          <div style="font-size:12px;">
            ${
              entryCheck.ok
                ? `<span style="color:#86efac;">准备就绪：进入【${escapeHtml(catInfo.shortName)} · ${escapeHtml(dungeon.name)} · ${escapeHtml(tierInfo.name)}】</span>`
                : `<span style="color:#f87171;font-weight:700;">无法开启：${escapeHtml(entryCheck.reason)}。可在下方符石炼金台合成，或前往荒野/悬赏获取。</span>`
            }
          </div>
          <button id="btn-enter-dungeon" class="primary-btn touch-btn-lg" ${entryCheck.ok ? '' : 'disabled'}>
            开启${escapeHtml(catInfo.shortName)}传送门
          </button>
        </div>
      </div>

      <div class="box-card">
        <div class="box-title" style="flex-wrap:wrap;gap:6px;">
          <span>符石炼金台 (钥匙合成)</span>
          <span style="font-size:11px;color:#9c92a8;">金 ${formatNumber(player.currencies?.gold || 0)} · 粉 ${formatNumber(player.currencies?.dust || 0)} · 符 ${player.currencies?.waystones || 0}</span>
        </div>
        <div class="craft-recipes-grid">
          ${recipesHtml}
        </div>
      </div>
    `;

    for (const btn of this.dom.modalBody.querySelectorAll('[data-dungeon-cat]')) {
      btn.addEventListener('click', () => {
        this.selectedDungeonCategory = btn.dataset.dungeonCat;
        this.refreshActiveModal(this.lastState);
      });
    }

    for (const card of this.dom.modalBody.querySelectorAll('[data-dungeon-id]')) {
      card.addEventListener('click', () => {
        this.selectedDungeonId = card.dataset.dungeonId;
        this.refreshActiveModal(this.lastState);
      });
    }

    for (const btn of this.dom.modalBody.querySelectorAll('[data-tier-num]')) {
      btn.addEventListener('click', () => {
        this.selectedTier = Number(btn.dataset.tierNum) || 1;
        this._ensureRolledModifiers(true);
        this.refreshActiveModal(this.lastState);
      });
    }

    this.dom.modalBody.querySelector('#btn-reroll-mods')?.addEventListener('click', () => {
      this._ensureRolledModifiers(true);
      this.refreshActiveModal(this.lastState);
    });

    this.dom.modalBody.querySelector('#btn-enter-dungeon')?.addEventListener('click', () => {
      const modsToPass = dungeon.isOpenField ? [] : this.rolledModifiers.slice();
      this.actions.onEnterDungeon?.(dungeon.id, tierInfo.tier, modsToPass, catInfo.id);
    });

    for (const btn of this.dom.modalBody.querySelectorAll('[data-craft-recipe]')) {
      btn.addEventListener('click', () => {
        this.actions.onCraftResource?.(btn.dataset.craftRecipe);
        this.refreshActiveModal(this.lastState);
      });
    }
  }

  // ---------- PANEL 6: BLACKSMITH & GAMBLER (4 TABS) ----------
  _resolveForgeItem(player, target) {
    if (!target || !player) return null;
    if (target.source === 'equipped') return player.equipment?.[target.key] || null;
    if (target.source === 'backpack') return player.backpack?.[target.key] || null;
    return null;
  }

  _collectForgeEntries(player, onlyReforgeable = false) {
    const entries = [];
    for (const slot of EQUIP_SLOTS) {
      const item = player.equipment?.[slot];
      if (!item) continue;
      if (onlyReforgeable && item.rarity !== RARITY.MAGIC && item.rarity !== RARITY.RARE) continue;
      entries.push({ source: 'equipped', key: slot, item, tag: '已穿戴' });
    }
    const bp = player.backpack || [];
    for (let idx = 0; idx < bp.length; idx++) {
      const item = bp[idx];
      if (!item) continue;
      if (onlyReforgeable && item.rarity !== RARITY.MAGIC && item.rarity !== RARITY.RARE) continue;
      entries.push({ source: 'backpack', key: idx, item, tag: '背包' });
    }
    return entries;
  }

  _renderBlacksmithPanel(state) {
    const player = state.player;
    const cur = player.currencies || {};

    this._setModalHeader(
      '铁匠铺与黑市赌博',
      `金币 ${formatNumber(cur.gold || 0)} · 秘境粉尘 ${formatNumber(cur.dust || 0)} · 暗影符石 ${cur.waystones || 0}`
    );

    const tabs = [
      { id: 'upgrade', label: '强化 (+1~5)' },
      { id: 'reforge', label: '词条重铸' },
      { id: 'gamble', label: '黑市赌博' },
      { id: 'shop', label: '补给商店' },
    ];

    const tabBarHtml = `
      <div class="tab-bar">
        ${tabs
          .map(
            (t) =>
              `<button class="tab-btn${this.blacksmithTab === t.id ? ' active' : ''}" data-bs-tab="${t.id}">${t.label}</button>`
          )
          .join('')}
      </div>
    `;

    let contentHtml = '';
    if (this.blacksmithTab === 'upgrade') {
      contentHtml = this._buildBlacksmithUpgradeHtml(player);
    } else if (this.blacksmithTab === 'reforge') {
      contentHtml = this._buildBlacksmithReforgeHtml(player);
    } else if (this.blacksmithTab === 'gamble') {
      contentHtml = this._buildBlacksmithGambleHtml(player);
    } else {
      contentHtml = this._buildBlacksmithShopHtml(player);
    }

    this.dom.modalBody.innerHTML = tabBarHtml + contentHtml;

    for (const btn of this.dom.modalBody.querySelectorAll('[data-bs-tab]')) {
      btn.addEventListener('click', () => {
        this.blacksmithTab = btn.dataset.bsTab;
        this.selectedForgeTarget = null;
        this.refreshActiveModal(this.lastState);
      });
    }

    for (const row of this.dom.modalBody.querySelectorAll('[data-forge-source]')) {
      const source = row.dataset.forgeSource;
      const key = source === 'backpack' ? Number(row.dataset.forgeKey) : row.dataset.forgeKey;
      row.addEventListener('click', () => {
        this.selectedForgeTarget = { source, key };
        this.refreshActiveModal(this.lastState);
      });
    }

    // Inspect selected forge item via Item Sheet
    this.dom.modalBody.querySelector('#btn-inspect-forge-item')?.addEventListener('click', () => {
      const it = this._resolveForgeItem(player, this.selectedForgeTarget);
      if (!it) return;
      const mode = this.selectedForgeTarget?.source === 'equipped' ? 'equipped' : 'inspect';
      this.openItemSheet(it, {
        mode,
        slot: this.selectedForgeTarget?.source === 'equipped' ? this.selectedForgeTarget.key : undefined,
        state: this.lastState,
      });
    });

    this.dom.modalBody.querySelector('#btn-do-upgrade')?.addEventListener('click', () => {
      if (!this.selectedForgeTarget) return;
      this.actions.onUpgradeItem?.(this.selectedForgeTarget.source, this.selectedForgeTarget.key);
      this.refreshActiveModal(this.lastState);
    });

    this.dom.modalBody.querySelector('#btn-do-reforge')?.addEventListener('click', () => {
      if (!this.selectedForgeTarget) return;
      this.actions.onReforgeItem?.(this.selectedForgeTarget.source, this.selectedForgeTarget.key);
      this.refreshActiveModal(this.lastState);
    });

    // Gamble slot buttons
    for (const btn of this.dom.modalBody.querySelectorAll('[data-gamble-slot]')) {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.gambleSlot;
        const prevLen = player.backpack?.length || 0;
        const res = this.actions.onGamble?.(slot);
        if (res && res.ok && res.item) {
          this.lastGambleResult = { item: res.item, cost: res.cost };
        } else if ((player.backpack?.length || 0) > prevLen) {
          const newest = player.backpack[player.backpack.length - 1];
          this.lastGambleResult = { item: newest, cost: getGambleCost(player.level, slot) };
        }
        this.refreshActiveModal(this.lastState);
      });
    }

    // Tap gamble result card -> open Item Sheet in 'gamble' mode
    const gamblePreviewEl = this.dom.modalBody.querySelector('#gamble-result-card');
    if (gamblePreviewEl && this.lastGambleResult?.item) {
      const gItem = this.lastGambleResult.item;
      gamblePreviewEl.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        this.openItemSheet(gItem, { mode: 'gamble', state: this.lastState });
      });
      this.dom.modalBody.querySelector('#btn-equip-gambled')?.addEventListener('click', () => {
        const idx = (player.backpack || []).findIndex((it) => it && it.id === gItem.id);
        if (idx >= 0) {
          this.actions.onEquipItem?.(idx);
          this.refreshActiveModal(this.lastState);
        }
      });
    }

    for (const btn of this.dom.modalBody.querySelectorAll('[data-buy-pot]')) {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.buyPot;
        const qty = Number(btn.dataset.buyQty) || 1;
        this.actions.onBuyPotion?.(kind, qty);
        this.refreshActiveModal(this.lastState);
      });
    }

    for (const btn of this.dom.modalBody.querySelectorAll('[data-shop-craft]')) {
      btn.addEventListener('click', () => {
        this.actions.onCraftResource?.(btn.dataset.shopCraft);
        this.refreshActiveModal(this.lastState);
      });
    }
  }

  _buildForgeListHtml(entries) {
    if (entries.length === 0) {
      return `<div style="font-size:12px;color:#8e849e;padding:12px 0;">没有符合条件的装备。</div>`;
    }
    return `
      <div class="forge-item-list">
        ${entries
          .map((e) => {
            const rInfo = RARITY_INFO[e.item.rarity] || RARITY_INFO[RARITY.COMMON];
            const isSel =
              this.selectedForgeTarget &&
              this.selectedForgeTarget.source === e.source &&
              String(this.selectedForgeTarget.key) === String(e.key);
            return `
              <div class="equip-slot"
                data-forge-source="${e.source}"
                data-forge-key="${e.key}"
                style="border-color:${isSel ? '#fde047' : rInfo.border};background:${isSel ? 'rgba(250,204,21,0.16)' : rInfo.bg};">
                <div class="item-icon-box" style="width:36px;height:36px;border-color:${rInfo.border};">
                  <img src="${getIconDataUrl(e.item.icon, rInfo.color)}" style="width:30px;height:30px;" alt="" />
                  ${e.item.upgradeLevel > 0 ? `<span class="upgrade-badge">+${e.item.upgradeLevel}</span>` : ''}
                </div>
                <div style="flex:1;overflow:hidden;">
                  <div style="font-size:12.5px;font-weight:700;color:${rInfo.color};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                    ${escapeHtml(e.item.name)}${e.item.upgradeLevel > 0 ? ` +${e.item.upgradeLevel}` : ''}
                  </div>
                  <div style="font-size:10.5px;color:#a79cb8;">${e.tag} · ${SLOT_NAMES[e.item.slot]} · iLvl ${e.item.ilvl}</div>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  _buildBlacksmithUpgradeHtml(player) {
    const entries = this._collectForgeEntries(player, false);
    if (!this._resolveForgeItem(player, this.selectedForgeTarget) && entries.length > 0) {
      this.selectedForgeTarget = { source: entries[0].source, key: entries[0].key };
    }
    const selectedItem = this._resolveForgeItem(player, this.selectedForgeTarget);

    let detailHtml = `<div style="color:#9c92a8;padding:20px;text-align:center;">请选择一件装备进行强化锻造。</div>`;
    if (selectedItem) {
      const rInfo = RARITY_INFO[selectedItem.rarity] || RARITY_INFO[RARITY.COMMON];
      const curLv = selectedItem.upgradeLevel || 0;
      const isMax = curLv >= MAX_UPGRADE_LEVEL;
      const cost = getUpgradeCost(selectedItem);
      const hasGold = (player.currencies?.gold || 0) >= cost.gold;
      const hasDust = (player.currencies?.dust || 0) >= cost.dust;
      const canUpgrade = !isMax && hasGold && hasDust;

      const curEff = getEffectiveItemStats(selectedItem);
      const previewClone = { ...selectedItem, upgradeLevel: Math.min(MAX_UPGRADE_LEVEL, curLv + 1) };
      const nextEff = getEffectiveItemStats(previewClone);

      const previewRows = [];
      if (selectedItem.slot === 'weapon') {
        previewRows.push(
          `<div>攻击力：<strong>${curEff.minDmg}-${curEff.maxDmg}</strong> ${!isMax ? `→ <strong style="color:#4ade80;">${nextEff.minDmg}-${nextEff.maxDmg}</strong>` : ''}</div>`
        );
      }
      for (const key of ['armor', 'maxHp', 'maxMp', 'pctSpellDmg', 'pctPhysDmg']) {
        if (selectedItem.baseStats?.[key]) {
          const label =
            key === 'armor'
              ? '基础护甲'
              : key === 'maxHp'
                ? '基础生命'
                : key === 'maxMp'
                  ? '基础法力'
                  : key === 'pctSpellDmg'
                    ? '基础法伤'
                    : '基础物伤';
          const suffix = key.startsWith('pct') ? '%' : '';
          const curVal = Math.round(selectedItem.baseStats[key] * (1 + curLv * UPGRADE_BONUS_PER_LEVEL));
          const nxtVal = Math.round(selectedItem.baseStats[key] * (1 + (curLv + 1) * UPGRADE_BONUS_PER_LEVEL));
          previewRows.push(
            `<div>${label}：<strong>${curVal}${suffix}</strong> ${!isMax ? `→ <strong style="color:#4ade80;">${nxtVal}${suffix}</strong>` : ''}</div>`
          );
        }
      }
      if (previewRows.length === 0) {
        previewRows.push(
          `<div>强化等级：<strong>+${curLv}</strong> ${!isMax ? `→ <strong style="color:#4ade80;">+${curLv + 1} (+${(curLv + 1) * 8}% 基础属性)</strong>` : ''}</div>`
        );
      }

      detailHtml = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px;">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;">
            <div class="item-icon-box" style="width:46px;height:46px;border-color:${rInfo.border};background:${rInfo.bg};">
              <img src="${getIconDataUrl(selectedItem.icon, rInfo.color)}" style="width:38px;height:38px;" alt="" />
            </div>
            <div style="min-width:0;">
              <div style="font-size:15px;font-weight:800;color:${rInfo.color};">${escapeHtml(selectedItem.name)}${curLv > 0 ? ` +${curLv}` : ''}</div>
              <div style="font-size:11px;color:#9c92a8;">${rInfo.name} · ${SLOT_NAMES[selectedItem.slot]} · iLvl ${selectedItem.ilvl} · 强化 ${curLv}/${MAX_UPGRADE_LEVEL}</div>
            </div>
          </div>
          <button id="btn-inspect-forge-item" class="btn touch-btn-sm">详情</button>
        </div>

        <div style="background:rgba(0,0,0,0.35);border:1px solid #3c314d;border-radius:4px;padding:10px;margin-bottom:12px;font-size:12px;line-height:1.65;">
          <div style="color:#fde68a;font-weight:700;margin-bottom:4px;">锻造强化预览（每级 +8% 基础属性）</div>
          ${previewRows.join('')}
        </div>

        ${
          isMax
            ? `<div style="padding:10px;background:rgba(250,204,21,0.12);border:1px solid #facc15;border-radius:4px;color:#fde047;font-weight:700;text-align:center;">★ 该装备已强化至最高等级 (+${MAX_UPGRADE_LEVEL})</div>`
            : `
          <div style="display:flex;gap:14px;margin-bottom:12px;font-size:12.5px;flex-wrap:wrap;">
            <span>消耗金币：<strong style="color:${hasGold ? '#facc15' : '#f87171'};">${formatNumber(cost.gold)}</strong></span>
            <span>消耗粉尘：<strong style="color:${hasDust ? '#38bdf8' : '#f87171'};">${formatNumber(cost.dust)}</strong></span>
          </div>
          <button id="btn-do-upgrade" class="primary-btn touch-btn-lg" style="width:100%;" ${canUpgrade ? '' : 'disabled'}>
            立即强化至 +${curLv + 1}
          </button>
        `
        }
      `;
    }

    return `
      <div class="panel-grid-2">
        <div class="box-card">
          <div class="box-title"><span>选择装备</span><span style="font-size:11px;color:#9c92a8;">共 ${entries.length} 件</span></div>
          ${this._buildForgeListHtml(entries)}
        </div>
        <div class="box-card">
          <div class="box-title"><span>锻造炉台</span></div>
          ${detailHtml}
        </div>
      </div>
    `;
  }

  _buildBlacksmithReforgeHtml(player) {
    const entries = this._collectForgeEntries(player, true);
    const curSel = this._resolveForgeItem(player, this.selectedForgeTarget);
    if ((!curSel || (curSel.rarity !== RARITY.MAGIC && curSel.rarity !== RARITY.RARE)) && entries.length > 0) {
      this.selectedForgeTarget = { source: entries[0].source, key: entries[0].key };
    } else if (entries.length === 0) {
      this.selectedForgeTarget = null;
    }
    const selectedItem = this._resolveForgeItem(player, this.selectedForgeTarget);

    let detailHtml = `<div style="color:#9c92a8;padding:20px;text-align:center;">当前没有可重铸的魔法(蓝)或稀有(黄)装备。</div>`;
    if (selectedItem) {
      const rInfo = RARITY_INFO[selectedItem.rarity] || RARITY_INFO[RARITY.MAGIC];
      const cost = getReforgeCost(selectedItem);
      const hasGold = (player.currencies?.gold || 0) >= cost.gold;
      const hasDust = (player.currencies?.dust || 0) >= cost.dust;
      const canReforge = hasGold && hasDust;

      const affixLines = (selectedItem.affixes || [])
        .map(
          (a) =>
            `<div class="tt-affix"><span>${escapeHtml(a.label)}</span><span class="tt-tier">[T${a.tier || 1}]</span></div>`
        )
        .join('');

      detailHtml = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px;">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;">
            <div class="item-icon-box" style="width:46px;height:46px;border-color:${rInfo.border};background:${rInfo.bg};">
              <img src="${getIconDataUrl(selectedItem.icon, rInfo.color)}" style="width:38px;height:38px;" alt="" />
            </div>
            <div style="min-width:0;">
              <div style="font-size:15px;font-weight:800;color:${rInfo.color};">${escapeHtml(selectedItem.name)}</div>
              <div style="font-size:11px;color:#9c92a8;">${rInfo.name} · ${SLOT_NAMES[selectedItem.slot]} · iLvl ${selectedItem.ilvl}</div>
            </div>
          </div>
          <button id="btn-inspect-forge-item" class="btn touch-btn-sm">详情</button>
        </div>

        <div style="background:rgba(0,0,0,0.35);border:1px solid #3c314d;border-radius:4px;padding:10px;margin-bottom:12px;">
          <div style="font-size:11.5px;color:#fde68a;font-weight:700;margin-bottom:6px;">当前词条（保留底材与强化等级，重随全部词条）</div>
          ${affixLines || '<div style="color:#9c92a8;">无词条</div>'}
        </div>

        <div style="display:flex;gap:14px;margin-bottom:12px;font-size:12.5px;flex-wrap:wrap;">
          <span>消耗金币：<strong style="color:${hasGold ? '#facc15' : '#f87171'};">${formatNumber(cost.gold)}</strong></span>
          <span>消耗粉尘：<strong style="color:${hasDust ? '#38bdf8' : '#f87171'};">${formatNumber(cost.dust)}</strong></span>
        </div>

        <button id="btn-do-reforge" class="primary-btn touch-btn-lg" style="width:100%;" ${canReforge ? '' : 'disabled'}>
          重铸全部词条
        </button>
      `;
    }

    return `
      <div class="panel-grid-2">
        <div class="box-card">
          <div class="box-title"><span>可重铸装备 (蓝/黄)</span><span style="font-size:11px;color:#9c92a8;">共 ${entries.length} 件</span></div>
          ${this._buildForgeListHtml(entries)}
        </div>
        <div class="box-card">
          <div class="box-title"><span>混沌重铸台</span></div>
          ${detailHtml}
        </div>
      </div>
    `;
  }

  _buildBlacksmithGambleHtml(player) {
    const bagCap = getBackpackCapacity(player);
    const bagLen = player.backpack?.length || 0;
    const bagFull = bagLen >= bagCap;
    const gold = player.currencies?.gold || 0;

    const slotCards = EQUIP_SLOTS.map((slot) => {
      const cost = getGambleCost(player.level || 1, slot);
      const canAfford = !bagFull && gold >= cost;
      return `
        <div class="gamble-slot-card">
          <div class="item-icon-box" style="width:42px;height:42px;">
            <img src="${getIconDataUrl(SLOT_DEFAULT_ICON[slot] || 'sword', '#facc15')}" style="width:34px;height:34px;" alt="" />
          </div>
          <div style="font-size:12px;font-weight:700;color:#fde68a;">神秘${SLOT_NAMES[slot]}</div>
          <div style="font-size:11.5px;color:${gold >= cost ? '#facc15' : '#f87171'};font-weight:700;">${formatNumber(cost)} 金</div>
          <button class="btn touch-btn-sm" style="width:100%;" data-gamble-slot="${slot}" ${canAfford ? '' : 'disabled'}>
            ${bagFull ? '背包满' : '赌一把'}
          </button>
        </div>
      `;
    }).join('');

    let resultHtml = `
      <div style="font-size:12px;color:#9c92a8;text-align:center;padding:14px;">
        点击上方任意部位消耗金币抽取神秘装备，有机会爆出 <span style="color:#4ade80;">套装</span> 与 <span style="color:#ff9636;">暗金传奇</span>！
      </div>
    `;

    if (this.lastGambleResult?.item) {
      const it = this.lastGambleResult.item;
      const rInfo = RARITY_INFO[it.rarity] || RARITY_INFO[RARITY.MAGIC];
      const inBag = (player.backpack || []).some((b) => b && b.id === it.id);
      const reqLv = getItemReqLevel(it);
      const reqUnmet = reqLv > (player.level || 1);
      const celebration =
        it.rarity === RARITY.UNIQUE
          ? '🔥 传说降临！爆出暗金装备！'
          : it.rarity === RARITY.SET
            ? '✨ 绿光闪耀！获得套装部件！'
            : it.rarity === RARITY.RARE
              ? '✦ 稀有珍品入手！'
              : '获得神秘装备';

      resultHtml = `
        <div id="gamble-result-card" class="gamble-result-card" style="background:${rInfo.bg};border-color:${rInfo.border};">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;">
            <div class="item-icon-box" style="width:46px;height:46px;border-color:${rInfo.border};">
              <img src="${getIconDataUrl(it.icon, rInfo.color)}" style="width:38px;height:38px;" alt="" />
            </div>
            <div style="min-width:0;">
              <div style="font-size:11px;color:${rInfo.color};font-weight:700;">${celebration}</div>
              <div style="font-size:14.5px;font-weight:800;color:${rInfo.color};">${escapeHtml(it.name)}</div>
              <div style="font-size:11px;color:#d6d0e0;">
                ${rInfo.name} · ${SLOT_NAMES[it.slot]} · iLvl ${it.ilvl} · 评分 ${it.powerScore || computeItemPowerScore(it)}
                ${it.uniqueEffect ? ` · <span style="color:#fdba74;">★ ${escapeHtml(it.uniqueEffect.name)}</span>` : ''}
              </div>
              <div style="font-size:10.5px;color:#fde68a;margin-top:2px;">点击此卡片查看完整词条与属性对比</div>
            </div>
          </div>
          <div style="flex-shrink:0;">
            ${
              inBag
                ? `<button id="btn-equip-gambled" class="primary-btn touch-btn-sm" ${reqUnmet ? 'disabled' : ''}>${reqUnmet ? `需Lv.${reqLv}` : '立即穿戴'}</button>`
                : `<span style="font-size:11px;color:#4ade80;">已穿戴或移出</span>`
            }
          </div>
        </div>
      `;
    }

    return `
      <div class="box-card" style="margin-bottom:12px;">
        <div class="box-title">
          <span>暗黑黑市赌博 (背包 ${bagLen}/${bagCap})</span>
          <span style="color:#facc15;">金币：${formatNumber(gold)}</span>
        </div>
        <div class="gamble-grid">
          ${slotCards}
        </div>
      </div>
      <div class="box-card">
        <div class="box-title"><span>最近一次鉴定结果 (点击检视对比)</span></div>
        ${resultHtml}
      </div>
    `;
  }

  _buildBlacksmithShopHtml(player) {
    const gold = player.currencies?.gold || 0;
    const dust = player.currencies?.dust || 0;
    const hpCount = player.potions?.hp || 0;
    const mpCount = player.potions?.mp || 0;
    const waystoneRecipes = CRAFT_RECIPES.filter((r) => r.yield?.waystones);

    return `
      <div class="panel-grid-2">
        <div class="box-card">
          <div class="box-title"><span>药水补给</span><span style="color:#facc15;">金币 ${formatNumber(gold)}</span></div>

          <div class="bounty-card" style="margin-bottom:10px;">
            <div>
              <div style="font-size:13.5px;font-weight:700;color:#f87171;">生命药水 (${hpCount}/${MAX_POTION_STACK})</div>
              <div style="font-size:11.5px;color:#9c92a8;">立即恢复 45% 最大生命 · 单价 ${POTION_PRICES.hp} 金</div>
            </div>
            <div class="btn-row">
              <button class="btn touch-btn-sm" data-buy-pot="hp" data-buy-qty="1" ${hpCount < MAX_POTION_STACK && gold >= POTION_PRICES.hp ? '' : 'disabled'}>买1</button>
              <button class="btn touch-btn-sm" data-buy-pot="hp" data-buy-qty="5" ${hpCount < MAX_POTION_STACK && gold >= POTION_PRICES.hp ? '' : 'disabled'}>买5</button>
            </div>
          </div>

          <div class="bounty-card" style="margin-bottom:0;">
            <div>
              <div style="font-size:13.5px;font-weight:700;color:#60a5fa;">法力药水 (${mpCount}/${MAX_POTION_STACK})</div>
              <div style="font-size:11.5px;color:#9c92a8;">立即恢复 50% 最大法力 · 单价 ${POTION_PRICES.mp} 金</div>
            </div>
            <div class="btn-row">
              <button class="btn touch-btn-sm" data-buy-pot="mp" data-buy-qty="1" ${mpCount < MAX_POTION_STACK && gold >= POTION_PRICES.mp ? '' : 'disabled'}>买1</button>
              <button class="btn touch-btn-sm" data-buy-pot="mp" data-buy-qty="5" ${mpCount < MAX_POTION_STACK && gold >= POTION_PRICES.mp ? '' : 'disabled'}>买5</button>
            </div>
          </div>
        </div>

        <div class="box-card">
          <div class="box-title"><span>暗影符石补给</span><span style="color:#c084fc;">拥有 ${player.currencies?.waystones || 0} 枚</span></div>
          ${waystoneRecipes
            .map((rec) => {
              const canBuy = Object.entries(rec.cost).every(([k, need]) => (player.currencies?.[k] || 0) >= need);
              const costDesc = Object.entries(rec.cost)
                .map(([k, need]) => `${CURRENCY_NAMES[k] || k} ${need}`)
                .join(' + ');
              return `
                <div class="bounty-card">
                  <div>
                    <div style="font-size:13px;font-weight:700;color:#c084fc;">${escapeHtml(rec.name)} (+1 暗影符石)</div>
                    <div style="font-size:11px;color:#9c92a8;">消耗：${costDesc} (当前粉尘 ${formatNumber(dust)})</div>
                  </div>
                  <button class="btn touch-btn-sm" data-shop-craft="${rec.id}" ${canBuy ? '' : 'disabled'}>兑换</button>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  // ---------- PANEL 7: STASH (TAP-TO-INSPECT) ----------
  _renderStashPanel(state) {
    const player = state.player;
    const stash = player.stash || [];
    const backpack = player.backpack || [];
    const stashCap = getStashCapacity(player);
    const bagCap = getBackpackCapacity(player);
    const playerLv = player.level || 1;

    this._setModalHeader(
      '圣所储物箱',
      '安全存放备选套装与暗金装备 · 点击装备查看并存取'
    );

    const buildGrid = (items, maxSlots, attrName) => {
      const cells = [];
      for (let i = 0; i < maxSlots; i++) {
        const it = items[i];
        if (!it) {
          cells.push(`<div class="bag-slot empty"></div>`);
          continue;
        }
        const rInfo = RARITY_INFO[it.rarity] || RARITY_INFO[RARITY.COMMON];
        const reqLv = getItemReqLevel(it);
        const locked = reqLv > playerLv;
        cells.push(`
          <div class="bag-slot" ${attrName}="${i}" style="border-color:${locked ? '#ef4444' : rInfo.border};background:${rInfo.bg};">
            <img src="${getIconDataUrl(it.icon, rInfo.color)}" alt="" />
            <span class="ilvl-tag" style="color:${locked ? '#fca5a5' : 'rgba(255,255,255,0.78)'};">${locked ? '🔒' : 'L'}${reqLv}</span>
            ${it.upgradeLevel > 0 ? `<span class="upgrade-badge">+${it.upgradeLevel}</span>` : ''}
          </div>
        `);
      }
      return cells.join('');
    };

    this.dom.modalBody.innerHTML = `
      <div class="panel-grid-2">
        <div class="panel-col">
          <div class="box-card">
            <div class="box-title">
              <span>储物箱 (${stash.length} / ${stashCap})</span>
              <span style="font-size:11px;color:#9c92a8;">点击检视/取出</span>
            </div>
            <div class="bag-grid">${buildGrid(stash, stashCap, 'data-stash-idx')}</div>
          </div>
          ${this._buildExpansionCardHtml(state, 'stash')}
        </div>

        <div class="panel-col">
          <div class="box-card">
            <div class="box-title">
              <span>随身背包 (${backpack.length} / ${bagCap})</span>
              <span style="font-size:11px;color:#9c92a8;">点击检视/存入</span>
            </div>
            <div class="bag-grid">${buildGrid(backpack, bagCap, 'data-deposit-idx')}</div>
          </div>
        </div>
      </div>
    `;

    this.dom.modalBody.querySelector('[data-expand-storage="stash"]')?.addEventListener('click', () => {
      this.actions.onExpandStorage?.('stash');
      this.refreshActiveModal(this.lastState);
    });

    for (const el of this.dom.modalBody.querySelectorAll('[data-stash-idx]')) {
      const idx = Number(el.dataset.stashIdx);
      const item = stash[idx];
      if (!item) continue;
      el.addEventListener('click', () => {
        this.openItemSheet(item, { mode: 'stash', index: idx, state: this.lastState });
      });
    }

    for (const el of this.dom.modalBody.querySelectorAll('[data-deposit-idx]')) {
      const idx = Number(el.dataset.depositIdx);
      const item = backpack[idx];
      if (!item) continue;
      el.addEventListener('click', () => {
        this.openItemSheet(item, { mode: 'deposit', index: idx, state: this.lastState });
      });
    }
  }

  // ---------- PANEL 8: IN-DUNGEON WAYPOINTS ----------
  _renderWaypointsPanel(state) {
    const map = state?.map;
    const player = state?.player;
    const wps = map?.waypoints || [];
    const activeCount = wps.filter((w) => w.activated).length;
    this._setModalHeader(
      '地牢内部传送网络',
      `${map?.name || '当前区域'} · 已激活 ${activeCount}/${wps.length} 个传送阵`
    );

    if (wps.length === 0) {
      this.dom.modalBody.innerHTML = `<div class="box-card" style="text-align:center;color:#9c92a8;padding:24px;">当前区域没有地牢内部传送阵。</div>`;
      return;
    }

    const cardsHtml = wps
      .map((wp) => {
        const dMeters = player ? Math.round(Math.hypot(player.x - wp.x, player.y - wp.y) / 32) : 0;
        const isHere = dMeters <= 2;
        const clsName = `waypoint-card${wp.isAltarWaypoint ? ' altar-wp' : ''}${wp.activated ? '' : ' locked'}`;
        return `
          <div class="${clsName}">
            <div style="min-width:0;">
              <div style="font-size:14px;font-weight:700;color:${wp.isAltarWaypoint ? '#fde047' : wp.activated ? '#7dd3fc' : '#94a3b8'};">
                ${wp.isAltarWaypoint ? '✦ ' : wp.activated ? '◈ ' : '◇ '}${escapeHtml(wp.name)}
              </div>
              <div style="font-size:11.5px;color:#a89fb6;margin-top:2px;">
                ${wp.activated ? (isHere ? '你正位于此传送阵旁' : `距离约 ${dMeters} 格 · 免费瞬时传送`) : '尚未探索 · 靠近该房间后自动激活'}
              </div>
            </div>
            <div style="flex-shrink:0;">
              ${
                wp.activated
                  ? `<button class="primary-btn touch-btn-sm" data-tp-wp="${escapeHtml(wp.id)}" ${isHere ? 'disabled' : ''}>${isHere ? '当前位置' : '立即传送'}</button>`
                  : `<span style="font-size:11px;color:#64748b;">未激活</span>`
              }
            </div>
          </div>
        `;
      })
      .join('');

    this.dom.modalBody.innerHTML = `
      <div style="font-size:12px;color:#b8afc4;margin-bottom:10px;line-height:1.5;">
        探索地牢各房间即可自动激活传送阵，随时点击右上角【◈ 传送】按钮即可在地牢内部快速穿梭。完成主线任务后，【圣光回城祭坛】也会自动加入传送列表。
      </div>
      <div>${cardsHtml}</div>
    `;

    for (const btn of this.dom.modalBody.querySelectorAll('[data-tp-wp]')) {
      btn.addEventListener('click', () => {
        const wpId = btn.dataset.tpWp;
        this.actions.onTeleportWaypoint?.(wpId);
        this.closeModal();
      });
    }
  }

  // ---------- PANEL 9: MAIN QUEST RETURN ALTAR ----------
  _renderAltarPanel(state) {
    const map = state?.map;
    const mq = map?.mainQuest;
    const reward = state?.lastAltarReward;
    this._setModalHeader('✦ 圣光回城祭坛', `${map?.name || '秘境'} · 主线征服凯旋祭坛`);

    let rewardHtml = '';
    if (mq && !mq.altarClaimed) {
      rewardHtml = `
        <div class="box-card" style="margin-bottom:12px;border-color:#d4aa5a;text-align:center;">
          <div style="font-size:15px;font-weight:700;color:#fde68a;margin-bottom:6px;">主线通关秘匣已就绪</div>
          <div style="font-size:12px;color:#c9c0d6;margin-bottom:14px;line-height:1.5;">
            祝贺你完成本层主线任务！献祭圣光可立即恢复全部生命与法力，并领取额外金币、暗影符石与稀有/暗金装备奖励。
          </div>
          <button id="btn-claim-altar" class="primary-btn touch-btn-lg" style="width:100%;">✦ 领取通关秘匣并完全恢复</button>
        </div>
      `;
    } else if (reward) {
      const bItem = reward.bonusItem;
      const rInfo = bItem ? (RARITY_INFO[bItem.rarity] || RARITY_INFO.common) : null;
      rewardHtml = `
        <div class="box-card" style="margin-bottom:12px;border-color:#22c55e;">
          <div style="font-size:13.5px;font-weight:700;color:#4ade80;margin-bottom:6px;">✓ 主线通关秘匣已领取（状态已完全恢复）</div>
          <div style="display:flex;gap:12px;flex-wrap:wrap;font-size:12px;margin-bottom:10px;">
            <span style="color:#facc15;">+${formatNumber(reward.gold || 0)} 金币</span>
            ${reward.dust > 0 ? `<span style="color:#38bdf8;">+${formatNumber(reward.dust)} 秘境粉尘</span>` : ''}
            <span style="color:#c084fc;">+${reward.waystones || 0} 暗影符石</span>
            ${reward.seals > 0 ? `<span style="color:#fb7185;">+${reward.seals} 深渊印记</span>` : ''}
            ${reward.bonusXp > 0 ? `<span style="color:#4ade80;">+${formatNumber(reward.bonusXp)} 经验圣卷</span>` : ''}
          </div>
          ${
            bItem
              ? `<div id="altar-bonus-item" class="altar-reward-item" style="border-color:${rInfo.border};background:${rInfo.bg};">
                   <img src="${getIconDataUrl(bItem.icon, rInfo.color)}" style="width:36px;height:36px;image-rendering:pixelated;" alt="" />
                   <div style="min-width:0;flex:1;">
                     <div style="font-weight:700;color:${rInfo.color};">${escapeHtml(bItem.name)}</div>
                     <div style="font-size:11px;color:#b8afc4;">${rInfo.name} · ${SLOT_NAMES[bItem.slot] || bItem.slot} · iLvl ${bItem.ilvl} (${reward.itemAddedToBag ? '已放入背包' : '已掉落于脚下'})</div>
                     <div style="font-size:10.5px;color:#fde68a;margin-top:2px;">点击查看完整属性与装备对比</div>
                   </div>
                 </div>`
              : ''
          }
        </div>
      `;
    } else {
      rewardHtml = `
        <div class="box-card" style="margin-bottom:12px;border-color:#4ade80;">
          <div style="font-size:13px;color:#86efac;">✓ 本层通关秘匣已领取。你可以随时经由圣光祭坛返回灰烬圣所！</div>
        </div>
      `;
    }

    this.dom.modalBody.innerHTML = `
      ${rewardHtml}
      <div class="btn-row" style="justify-content:center;gap:10px;padding-top:4px;">
        <button id="btn-altar-return-town" class="primary-btn touch-btn-lg">✦ 激活祭坛 · 返回灰烬圣所</button>
        <button id="btn-altar-stay" class="btn touch-btn-lg">留在地牢继续拾取战利品</button>
      </div>
    `;

    this.dom.modalBody.querySelector('#btn-claim-altar')?.addEventListener('click', () => {
      this.actions.onClaimAltarReward?.();
      this.refreshActiveModal(this.lastState);
    });
    this.dom.modalBody.querySelector('#btn-altar-return-town')?.addEventListener('click', () => {
      this.closeModal();
      this.actions.onAltarReturnTown?.();
    });
    this.dom.modalBody.querySelector('#btn-altar-stay')?.addEventListener('click', () => {
      this.closeModal();
    });

    const bonusEl = this.dom.modalBody.querySelector('#altar-bonus-item');
    if (bonusEl && reward?.bonusItem) {
      bonusEl.addEventListener('click', () => {
        this.openItemSheet(reward.bonusItem, { mode: 'altar', state: this.lastState });
      });
    }
  }

  // ---------- PANEL 10: MOBILE HELP & TOUCH CHEATSHEET ----------
  _renderHelpPanel() {
    this._setModalHeader('移动端冒险指南', '《灰烬圣所：暗影地牢》触控操作与刷宝秘境速查');

    this.dom.modalBody.innerHTML = `
      <div class="panel-grid-2">
        <div class="box-card">
          <div class="box-title"><span>触屏操作速查</span></div>
          <div class="derived-grid" style="grid-template-columns:1fr;gap:6px;">
            <div class="derived-item"><span>左手摇杆移动</span><span>按住屏幕左下区域拖动，支持 360° 精准走位</span></div>
            <div class="derived-item"><span>右手普攻与技能</span><span>按住右下大攻击键连续攻击；点击环绕 4 个技能键释放</span></div>
            <div class="derived-item"><span>智能目标瞄准</span><span>释放普攻与技能自动锁定附近敌人，无需手动点选</span></div>
            <div class="derived-item"><span>智能交互按钮</span><span>靠近 NPC、宝箱、圣坛、传送阵或战利品时自动点亮金框</span></div>
            <div class="derived-item"><span>一键自动战斗</span><span>点击右上角【自动】开启自动寻敌、走位、放技能与喝药</span></div>
            <div class="derived-item"><span>血药 / 蓝药</span><span>点击右下红/蓝药水按钮瞬时恢复生命与法力</span></div>
            <div class="derived-item"><span>装备对比与操作</span><span>点击背包/穿戴/仓库中任意装备，底部弹出完整对比卡片</span></div>
            <div class="derived-item"><span>战术小地图</span><span>点击右上角小地图可放大/缩小全层探索视野</span></div>
          </div>
        </div>

        <div class="box-card">
          <div class="box-title"><span>刷宝与三大秘境进阶循环</span></div>
          <div style="font-size:12px;color:#d6d0e0;line-height:1.65;display:flex;flex-direction:column;gap:8px;">
            <div>
              <strong style="color:#4ade80;">1. 荒野试炼场 & 悬赏告示板：</strong>
              免费进入荒野试炼场清剿魔物并领取悬赏奖励，稳定产出金币、装备与<strong>暗影符石</strong>。
            </div>
            <div>
              <strong style="color:#f59e0b;">2. 三大专精秘境（材料 / 装备 / 经验）：</strong>
              营地三位专属秘境官分别开启：<strong>材料秘境</strong>（高金币粉尘符石，专攻扩建锻造）、<strong>装备秘境</strong>（+60% MF 与 1.8× 传奇套装率）、<strong>经验秘境</strong>（2.4× 经验与密集魔潮）。
            </div>
            <div>
              <strong style="color:#ff9636;">3. 自动分解 & 铁匠锻造：</strong>
              在背包开启「自动分解: 白+蓝」可把低阶掉落直接化为金币粉尘不占格子；前往铁匠铺可进行 +1~+5 强化、蓝黄重铸与黑市赌博。
            </div>
            <div>
              <strong style="color:#facc15;">4. 软上限巅峰成长 (Lv.30+)：</strong>
              Lv.1-30 为满额成长期；超过 30 级后进入巅峰期(递减I)与 51+ 余烬期(递减II)，每级属性增益平缓递减并附赠永久掉宝率，终局核心在于词条、套装与暗金特效搭配！
            </div>
          </div>
        </div>
      </div>
    `;
  }
}
