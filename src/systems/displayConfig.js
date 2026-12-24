// Adaptive Mobile Display & Viewport Scaling Engine for 《灰烬圣所：暗影地牢》
// Smoothly adapts world camera FOV, HUD scale, touch pad scale, and optional aspect ratio
// across any mobile screen size or orientation, with 4 built-in presets + fine-tuning.

import { clamp } from '../core/utils.js';

export const DISPLAY_STORAGE_KEY = 'ashen_sanctum_mobile_display_v1';

export const DISPLAY_PRESETS = [
  {
    id: 'auto',
    name: '智能自适应',
    badge: '默认推荐',
    desc: '按手机分辨率与横竖屏自动匹配视野与控件比例，任何机型都舒适清晰',
    zoomMult: 1.0,
    uiMult: 1.0,
    padMult: 1.0,
  },
  {
    id: 'wide',
    name: '宽广视野',
    badge: '高层/远程',
    desc: '拉远镜头并适度精简界面，提前看清 Boss 技能范围、远程弹幕与地牢地形',
    zoomMult: 0.82,
    uiMult: 0.90,
    padMult: 0.90,
  },
  {
    id: 'compact',
    name: '紧凑小屏',
    badge: '小屏/竖屏',
    desc: '缩小状态栏与摇杆轮盘，为小屏手机或竖屏留出更宽敞的中心战斗区域',
    zoomMult: 0.92,
    uiMult: 0.82,
    padMult: 0.82,
  },
  {
    id: 'large',
    name: '大屏舒适',
    badge: '大屏/平板',
    desc: '放大像素角色与触控按键，点击更轻松、装备与数值文字更易阅读',
    zoomMult: 1.15,
    uiMult: 1.10,
    padMult: 1.12,
  },
];

export const DISPLAY_PRESETS_BY_ID = Object.fromEntries(
  DISPLAY_PRESETS.map((p) => [p.id, p])
);

export const FIT_MODES = [
  {
    id: 'fill',
    name: '全屏铺满',
    desc: '自适应填满整块屏幕（自动避让刘海与安全区）',
    aspect: null,
  },
  {
    id: '16:9',
    name: '16:9 宽屏',
    desc: '锁定经典 16:9 比例居中显示，防止超宽屏或竖屏变形',
    aspect: 16 / 9,
  },
  {
    id: '4:3',
    name: '4:3 掌机',
    desc: '经典复古掌机比例，适合平板或偏好紧凑画面框的玩家',
    aspect: 4 / 3,
  },
];

export const FIT_MODES_BY_ID = Object.fromEntries(
  FIT_MODES.map((m) => [m.id, m])
);

export function getDefaultDisplaySettings() {
  return {
    presetId: 'auto',
    fitMode: 'fill',
    zoomOffset: 0, // -0.20 .. +0.30
    uiOffset: 0,   // -0.20 .. +0.25
  };
}

export function normalizeDisplaySettings(raw) {
  const def = getDefaultDisplaySettings();
  if (!raw || typeof raw !== 'object') return def;
  return {
    presetId: DISPLAY_PRESETS_BY_ID[raw.presetId] ? raw.presetId : def.presetId,
    fitMode: FIT_MODES_BY_ID[raw.fitMode] ? raw.fitMode : def.fitMode,
    zoomOffset: clamp(Math.round((Number(raw.zoomOffset) || 0) * 100) / 100, -0.2, 0.3),
    uiOffset: clamp(Math.round((Number(raw.uiOffset) || 0) * 100) / 100, -0.2, 0.25),
  };
}

export function loadDisplaySettings() {
  try {
    const raw = localStorage.getItem(DISPLAY_STORAGE_KEY);
    if (!raw) return getDefaultDisplaySettings();
    return normalizeDisplaySettings(JSON.parse(raw));
  } catch {
    return getDefaultDisplaySettings();
  }
}

export function saveDisplaySettings(cfg) {
  const normalized = normalizeDisplaySettings(cfg);
  try {
    localStorage.setItem(DISPLAY_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore private-mode storage quota errors
  }
  return normalized;
}

/**
 * Reads the real visible mobile viewport dimensions using `visualViewport` when available
 * so dynamic iOS/Android address bars never cause clipping or phantom scrollbars.
 */
export function getVisibleViewportSize() {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const w = Math.max(
    320,
    Math.round(vv?.width || (typeof window !== 'undefined' ? window.innerWidth : 844) || 844)
  );
  const h = Math.max(
    240,
    Math.round(vv?.height || (typeof window !== 'undefined' ? window.innerHeight : 390) || 390)
  );
  return { viewportW: w, viewportH: h };
}

/**
 * Computes exact stage bounds, adaptive camera zoom, and adaptive HUD/touch-control scales
 * for any viewport size, orientation, preset, and fit mode.
 */
export function computeDisplayMetrics(viewportW, viewportH, rawCfg) {
  const cfg = normalizeDisplaySettings(rawCfg);
  const preset = DISPLAY_PRESETS_BY_ID[cfg.presetId] || DISPLAY_PRESETS_BY_ID.auto;
  const fit = FIT_MODES_BY_ID[cfg.fitMode] || FIT_MODES_BY_ID.fill;

  let stageW = viewportW;
  let stageH = viewportH;
  let offsetX = 0;
  let offsetY = 0;
  let isLetterboxed = false;

  if (fit.aspect) {
    const currentAspect = viewportW / viewportH;
    if (currentAspect > fit.aspect + 0.01) {
      stageH = viewportH;
      stageW = Math.round(viewportH * fit.aspect);
      offsetX = Math.floor((viewportW - stageW) / 2);
      isLetterboxed = true;
    } else if (currentAspect < fit.aspect - 0.01) {
      stageW = viewportW;
      stageH = Math.round(viewportW / fit.aspect);
      offsetY = Math.floor((viewportH - stageH) / 2);
      isLetterboxed = true;
    }
  }

  stageW = Math.max(320, stageW);
  stageH = Math.max(240, stageH);

  const isLandscape = stageW >= stageH;
  const shortSide = Math.min(stageW, stageH);

  // Target consistent tactical battlefield FOV regardless of physical screen resolution:
  // - Landscape: ~455 world px vertically (~14.2 tiles) & >=640 world px horizontally
  // - Portrait:  ~480 world px horizontally (~15 tiles) & >=620 world px vertically
  const baseZoom = isLandscape
    ? clamp(Math.min(stageH / 455, stageW / 640), 0.60, 1.35)
    : clamp(Math.min(stageW / 480, stageH / 620), 0.60, 1.30);

  const cameraZoom = clamp(
    Math.round(baseZoom * preset.zoomMult * (1 + cfg.zoomOffset) * 1000) / 1000,
    0.50,
    1.75
  );

  // Smooth proportional HUD & touch pad scaling without abrupt media-query jumps
  const baseUi = clamp(shortSide / 410, 0.78, 1.08);
  const basePad = clamp(shortSide / 415, 0.78, 1.08);

  const hudScale = clamp(
    Math.round(baseUi * preset.uiMult * (1 + cfg.uiOffset) * 1000) / 1000,
    0.68,
    1.25
  );
  const padScale = clamp(
    Math.round(basePad * preset.padMult * (1 + cfg.uiOffset) * 1000) / 1000,
    0.68,
    1.25
  );

  const joySize = Math.round(112 * padScale);
  const knobSize = Math.round(48 * padScale);
  const joyMaxRadius = Math.round(46 * padScale);

  const worldViewW = Math.round(stageW / cameraZoom);
  const worldViewH = Math.round(stageH / cameraZoom);
  const tilesX = Math.round((worldViewW / 32) * 10) / 10;
  const tilesY = Math.round((worldViewH / 32) * 10) / 10;

  return {
    cfg,
    preset,
    fit,
    viewportW,
    viewportH,
    stageW,
    stageH,
    offsetX,
    offsetY,
    isLetterboxed,
    isLandscape,
    cameraZoom,
    hudScale,
    padScale,
    joySize,
    knobSize,
    joyMaxRadius,
    worldViewW,
    worldViewH,
    tilesX,
    tilesY,
  };
}
