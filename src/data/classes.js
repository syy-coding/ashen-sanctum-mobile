// Playable classes, base attributes, active skills, and passive skills for Ashen Sanctum (灰烬圣所)

import { CLASS_ID, DAMAGE_TYPE } from '../core/constants.js';

export const CLASSES = {
  [CLASS_ID.BERSERKER]: {
    id: CLASS_ID.BERSERKER,
    name: '狂战士',
    title: '灰烬血斧',
    description: '浴血奋战的近战煞星，以沉重斧刃撕裂敌阵，借由怒吼与钢铁之躯硬撼深渊魔物。',
    color: '#ef4444',
    primaryStat: 'str',
    baseStats: { str: 16, dex: 8, vit: 15, eng: 6 },
    baseHp: 185,
    baseMp: 65,
    hpPerLevel: 26,
    mpPerLevel: 6,
    baseSpeed: 152,
    attackStyle: 'melee',
    startingWeaponBaseId: 'iron_axe',
    startingArmorBaseId: 'iron_cuirass',
    skills: [
      {
        id: 'cleave',
        name: '裂地重斩',
        type: 'active',
        slot: 1,
        hotkey: '右键/1',
        maxLevel: 10,
        icon: 'cleave',
        damageType: DAMAGE_TYPE.PHYSICAL,
        manaCost: 12,
        cooldown: 2.8,
        baseMult: 1.50,
        multPerLevel: 0.14,
        arcAngle: 2.1,
        range: 86,
        bleedDuration: 3.0,
        bleedDpsMult: 0.28,
        description(lvl = 1) {
          const mult = Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100);
          const bleed = Math.round((this.bleedDpsMult + 0.035 * (lvl - 1)) * 100);
          return `挥出大范围扇形重斩，对前方敌人造成 ${mult}% 武器物理伤害，并附加持续 3 秒的流血效果（每秒 ${bleed}% 伤害）。`;
        },
      },
      {
        id: 'whirlwind',
        name: '旋风斩',
        type: 'active',
        slot: 2,
        hotkey: 'Q/2',
        maxLevel: 10,
        icon: 'whirlwind',
        damageType: DAMAGE_TYPE.PHYSICAL,
        manaCost: 24,
        cooldown: 8.5,
        baseMult: 0.62,
        multPerLevel: 0.06,
        duration: 2.0,
        tickInterval: 0.22,
        radius: 78,
        moveSpeedMult: 0.85,
        description(lvl = 1) {
          const mult = Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100);
          const dur = (this.duration + 0.08 * (lvl - 1)).toFixed(1);
          return `化作钢铁风暴高速旋转 ${dur} 秒，期间可自由移动，每 0.22 秒对周围敌人造成 ${mult}% 物理伤害。`;
        },
      },
      {
        id: 'leap_slam',
        name: '跃击重踏',
        type: 'active',
        slot: 3,
        hotkey: 'E/3',
        maxLevel: 10,
        icon: 'leap_slam',
        damageType: DAMAGE_TYPE.PHYSICAL,
        manaCost: 20,
        cooldown: 9.5,
        baseMult: 1.75,
        multPerLevel: 0.18,
        maxDistance: 230,
        impactRadius: 96,
        stunDuration: 1.2,
        description(lvl = 1) {
          const mult = Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100);
          const stun = (this.stunDuration + 0.08 * (lvl - 1)).toFixed(1);
          return `跃向光标位置并猛击地面，释放震荡波造成 ${mult}% 物理伤害，击晕范围内敌人 ${stun} 秒。`;
        },
      },
      {
        id: 'battle_cry',
        name: '不屈战吼',
        type: 'active',
        slot: 4,
        hotkey: 'Space/4',
        maxLevel: 10,
        icon: 'battle_cry',
        damageType: DAMAGE_TYPE.PHYSICAL,
        manaCost: 26,
        cooldown: 18.0,
        baseMult: 0.14,
        multPerLevel: 0.02,
        duration: 6.0,
        healPct: 0.10,
        armorPctBonus: 0.20,
        attackSpeedBonus: 0.10,
        description(lvl = 1) {
          const dmgPct = Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100);
          const armorPct = Math.round((this.armorPctBonus + 0.025 * (lvl - 1)) * 100);
          const aspdPct = Math.round((this.attackSpeedBonus + 0.015 * (lvl - 1)) * 100);
          const heal = Math.round((this.healPct + 0.01 * (lvl - 1)) * 100);
          return `战术战吼回复 ${heal}% 最大生命，并在 6 秒爆发期内提升 +${dmgPct}% 伤害、+${armorPct}% 护甲与 +${aspdPct}% 攻速。`;
        },
      },
      {
        id: 'weapon_mastery',
        name: '兵器精通',
        type: 'passive',
        slot: null,
        hotkey: '被动',
        maxLevel: 10,
        icon: 'weapon_mastery',
        damageType: DAMAGE_TYPE.PHYSICAL,
        manaCost: 0,
        cooldown: 0,
        baseMult: 0.05,
        multPerLevel: 0.035,
        critPerLevel: 1.2,
        passiveBonuses(lvl = 0) {
          if (lvl <= 0) return {};
          return {
            pctPhysDmg: Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100),
            critChance: +(this.critPerLevel * lvl).toFixed(1),
          };
        },
        description(lvl = 1) {
          const effLvl = Math.max(1, lvl);
          const phys = Math.round((this.baseMult + this.multPerLevel * (effLvl - 1)) * 100);
          const crit = (this.critPerLevel * effLvl).toFixed(1);
          return `炉火纯青的重器掌控：永久提升 +${phys}% 物理伤害与 +${crit}% 暴击率。`;
        },
      },
      {
        id: 'iron_skin',
        name: '钢铁之躯',
        type: 'passive',
        slot: null,
        hotkey: '被动',
        maxLevel: 10,
        icon: 'iron_skin',
        damageType: DAMAGE_TYPE.PHYSICAL,
        manaCost: 0,
        cooldown: 0,
        baseMult: 0.08,
        multPerLevel: 0.05,
        hpPctPerLevel: 2.5,
        passiveBonuses(lvl = 0) {
          if (lvl <= 0) return {};
          return {
            armorPct: Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100),
            maxHpPct: +(this.hpPctPerLevel * lvl).toFixed(1),
          };
        },
        description(lvl = 1) {
          const effLvl = Math.max(1, lvl);
          const armor = Math.round((this.baseMult + this.multPerLevel * (effLvl - 1)) * 100);
          const hp = (this.hpPctPerLevel * effLvl).toFixed(1);
          return `百战铸就的钢铁肌骨：永久提升 +${armor}% 护甲值与 +${hp}% 最大生命值。`;
        },
      },
    ],
  },

  [CLASS_ID.RANGER]: {
    id: CLASS_ID.RANGER,
    name: '猎魔游侠',
    title: '暗影追猎者',
    description: '身法诡谲的远程猎手，擅长箭雨压制、寒冰陷阱控场与致命暴击，于瞬息间瓦解魔群。',
    color: '#22c55e',
    primaryStat: 'dex',
    baseStats: { str: 9, dex: 17, vit: 11, eng: 8 },
    baseHp: 145,
    baseMp: 90,
    hpPerLevel: 19,
    mpPerLevel: 10,
    baseSpeed: 168,
    attackStyle: 'ranged',
    startingWeaponBaseId: 'short_bow',
    startingArmorBaseId: 'leather_tunic',
    skills: [
      {
        id: 'multishot',
        name: '多重齐射',
        type: 'active',
        slot: 1,
        hotkey: '右键/1',
        maxLevel: 10,
        icon: 'multishot',
        damageType: DAMAGE_TYPE.PHYSICAL,
        manaCost: 14,
        cooldown: 3.0,
        baseMult: 0.85,
        multPerLevel: 0.07,
        baseArrows: 3,
        maxArrows: 7,
        spreadAngle: 0.58,
        projectileSpeed: 470,
        getArrowCount(lvl = 1) {
          return Math.min(this.maxArrows, this.baseArrows + Math.floor((lvl - 1) / 2));
        },
        description(lvl = 1) {
          const count = this.getArrowCount(lvl);
          const mult = Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100);
          return `向前方扇形区域齐射 ${count} 支利箭，每支箭造成 ${mult}% 武器物理伤害（随等级提升至 7 支）。`;
        },
      },
      {
        id: 'piercing_arrow',
        name: '穿透魔箭',
        type: 'active',
        slot: 2,
        hotkey: 'Q/2',
        maxLevel: 10,
        icon: 'piercing_arrow',
        damageType: DAMAGE_TYPE.COLD,
        manaCost: 18,
        cooldown: 5.8,
        baseMult: 1.85,
        multPerLevel: 0.18,
        projectileSpeed: 620,
        pierceCount: 99,
        chillDuration: 2.2,
        description(lvl = 1) {
          const mult = Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100);
          return `凝聚霜寒之力射出极速贯穿箭矢，穿透沿途所有敌人造成 ${mult}% 寒冰/物理混合伤害并施加冰缓。`;
        },
      },
      {
        id: 'frost_trap',
        name: '寒冰陷阱',
        type: 'active',
        slot: 3,
        hotkey: 'E/3',
        maxLevel: 10,
        icon: 'frost_trap',
        damageType: DAMAGE_TYPE.COLD,
        manaCost: 20,
        cooldown: 10.0,
        baseMult: 1.40,
        multPerLevel: 0.15,
        triggerRadius: 54,
        blastRadius: 112,
        freezeDuration: 1.5,
        trapLifetime: 12.0,
        description(lvl = 1) {
          const mult = Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100);
          const freeze = (this.freezeDuration + 0.10 * (lvl - 1)).toFixed(1);
          return `在目标位置埋设寒冰陷阱，敌人靠近时引爆冰霜新星造成 ${mult}% 寒冰伤害，冻结敌人 ${freeze} 秒。`;
        },
      },
      {
        id: 'shadow_dash',
        name: '暗影翻滚',
        type: 'active',
        slot: 4,
        hotkey: 'Space/4',
        maxLevel: 10,
        icon: 'shadow_dash',
        damageType: DAMAGE_TYPE.PHYSICAL,
        manaCost: 16,
        cooldown: 8.5,
        baseMult: 0.12,
        multPerLevel: 0.015,
        dashDistance: 170,
        invulnDuration: 0.25,
        buffDuration: 3.0,
        critBonus: 8,
        description(lvl = 1) {
          const spd = Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100);
          const crit = this.critBonus + (lvl - 1);
          const cd = Math.max(5.5, this.cooldown - 0.3 * (lvl - 1)).toFixed(1);
          return `化影翻滚并获得 0.25 秒短暂无敌，之后 3 秒内提升 +${spd}% 移动速度与 +${crit}% 暴击率（冷却 ${cd} 秒）。`;
        },
      },
      {
        id: 'deadeye',
        name: '鹰眼专注',
        type: 'passive',
        slot: null,
        hotkey: '被动',
        maxLevel: 10,
        icon: 'deadeye',
        damageType: DAMAGE_TYPE.PHYSICAL,
        manaCost: 0,
        cooldown: 0,
        baseMult: 0.015,
        multPerLevel: 0.012,
        critDmgBase: 8,
        critDmgPerLevel: 5,
        passiveBonuses(lvl = 0) {
          if (lvl <= 0) return {};
          return {
            critChance: +((this.baseMult + this.multPerLevel * (lvl - 1)) * 100).toFixed(1),
            critDmg: this.critDmgBase + this.critDmgPerLevel * (lvl - 1),
          };
        },
        description(lvl = 1) {
          const effLvl = Math.max(1, lvl);
          const crit = ((this.baseMult + this.multPerLevel * (effLvl - 1)) * 100).toFixed(1);
          const cdmg = this.critDmgBase + this.critDmgPerLevel * (effLvl - 1);
          return `洞悉弱点的猎手直觉：永久提升 +${crit}% 暴击率与 +${cdmg}% 暴击伤害。`;
        },
      },
      {
        id: 'windwalker',
        name: '疾风步法',
        type: 'passive',
        slot: null,
        hotkey: '被动',
        maxLevel: 10,
        icon: 'windwalker',
        damageType: DAMAGE_TYPE.PHYSICAL,
        manaCost: 0,
        cooldown: 0,
        baseMult: 0.03,
        multPerLevel: 0.015,
        dodgePerLevel: 1.2,
        aspdPerLevel: 1.8,
        passiveBonuses(lvl = 0) {
          if (lvl <= 0) return {};
          return {
            moveSpeed: Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100),
            dodge: +(this.dodgePerLevel * lvl).toFixed(1),
            attackSpeed: +(this.aspdPerLevel * lvl).toFixed(1),
          };
        },
        description(lvl = 1) {
          const effLvl = Math.max(1, lvl);
          const ms = Math.round((this.baseMult + this.multPerLevel * (effLvl - 1)) * 100);
          const dodge = (this.dodgePerLevel * effLvl).toFixed(1);
          const aspd = (this.aspdPerLevel * effLvl).toFixed(1);
          return `如影随形的轻灵步伐：永久提升 +${ms}% 移动速度、+${dodge}% 闪避率与 +${aspd}% 攻击速度。`;
        },
      },
    ],
  },

  [CLASS_ID.ARCANIST]: {
    id: CLASS_ID.ARCANIST,
    name: '秘术师',
    title: '虚空秘仪师',
    description: '驾驭烈焰、寒霜与虚空雷霆的禁忌学者，以毁灭性的范围奥术将黑暗军团化作灰烬。',
    color: '#a855f7',
    primaryStat: 'eng',
    baseStats: { str: 6, dex: 9, vit: 10, eng: 20 },
    baseHp: 125,
    baseMp: 145,
    hpPerLevel: 15,
    mpPerLevel: 18,
    baseSpeed: 156,
    attackStyle: 'magic',
    startingWeaponBaseId: 'apprentice_staff',
    startingArmorBaseId: 'acolyte_robe',
    skills: [
      {
        id: 'void_orb',
        name: '虚空火球',
        type: 'active',
        slot: 1,
        hotkey: '右键/1',
        maxLevel: 10,
        icon: 'void_orb',
        damageType: DAMAGE_TYPE.FIRE,
        manaCost: 16,
        cooldown: 3.0,
        baseMult: 1.65,
        multPerLevel: 0.17,
        projectileSpeed: 390,
        blastRadius: 88,
        description(lvl = 1) {
          const mult = Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100);
          return `发射一颗燃烧虚空之火的法球，命中或抵达终点后剧烈爆炸，对范围内敌人造成 ${mult}% 火焰/奥术伤害。`;
        },
      },
      {
        id: 'chain_lightning',
        name: '连锁闪电',
        type: 'active',
        slot: 2,
        hotkey: 'Q/2',
        maxLevel: 10,
        icon: 'chain_lightning',
        damageType: DAMAGE_TYPE.LIGHTNING,
        manaCost: 22,
        cooldown: 6.5,
        baseMult: 1.35,
        multPerLevel: 0.14,
        baseBounces: 3,
        maxBounces: 7,
        bounceRange: 185,
        getBounceCount(lvl = 1) {
          return Math.min(this.maxBounces, this.baseBounces + Math.floor((lvl - 1) / 2));
        },
        description(lvl = 1) {
          const bounces = this.getBounceCount(lvl);
          const mult = Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100);
          return `召唤狂暴雷弧在最多 ${bounces} 名附近敌人之间弹跳，每次电击造成 ${mult}% 闪电伤害（随等级提升至 7 次）。`;
        },
      },
      {
        id: 'frost_nova',
        name: '冰霜新星',
        type: 'active',
        slot: 3,
        hotkey: 'E/3',
        maxLevel: 10,
        icon: 'frost_nova',
        damageType: DAMAGE_TYPE.COLD,
        manaCost: 26,
        cooldown: 11.5,
        baseMult: 1.50,
        multPerLevel: 0.16,
        radius: 138,
        freezeDuration: 1.6,
        shatterBonus: 0.25,
        description(lvl = 1) {
          const mult = Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100);
          const freeze = (this.freezeDuration + 0.10 * (lvl - 1)).toFixed(1);
          return `以自身为中心瞬发凛冬冲击环，对周围敌人造成 ${mult}% 寒冰伤害并冻结 ${freeze} 秒，冰冻目标承受额外碎冰伤害。`;
        },
      },
      {
        id: 'arcane_blink',
        name: '秘法传送',
        type: 'active',
        slot: 4,
        hotkey: 'Space/4',
        maxLevel: 10,
        icon: 'arcane_blink',
        damageType: DAMAGE_TYPE.ARCANE,
        manaCost: 22,
        cooldown: 10.0,
        baseMult: 1.25,
        multPerLevel: 0.14,
        maxDistance: 230,
        blastRadius: 88,
        shieldHpPct: 0.12,
        shieldDuration: 3.5,
        description(lvl = 1) {
          const mult = Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100);
          const shield = Math.round((this.shieldHpPct + 0.012 * (lvl - 1)) * 100);
          const cd = Math.max(6.8, this.cooldown - 0.35 * (lvl - 1)).toFixed(1);
          return `瞬间传送至光标处，在起点与落点释放奥术震爆造成 ${mult}% 奥术伤害，并获得吸收 ${shield}% 最大生命的 3.5 秒护盾（冷却 ${cd} 秒）。`;
        },
      },
      {
        id: 'arcane_power',
        name: '奥术洪流',
        type: 'passive',
        slot: null,
        hotkey: '被动',
        maxLevel: 10,
        icon: 'arcane_power',
        damageType: DAMAGE_TYPE.ARCANE,
        manaCost: 0,
        cooldown: 0,
        baseMult: 0.06,
        multPerLevel: 0.04,
        mpRegenPctPerLevel: 6,
        passiveBonuses(lvl = 0) {
          if (lvl <= 0) return {};
          return {
            pctSpellDmg: Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100),
            mpRegenPct: this.mpRegenPctPerLevel * lvl,
          };
        },
        description(lvl = 1) {
          const effLvl = Math.max(1, lvl);
          const spell = Math.round((this.baseMult + this.multPerLevel * (effLvl - 1)) * 100);
          const regen = this.mpRegenPctPerLevel * effLvl;
          return `引动奔涌不息的星界魔流：永久提升 +${spell}% 法术伤害与 +${regen}% 法力回复速度。`;
        },
      },
      {
        id: 'mana_barrier',
        name: '魔力护盾',
        type: 'passive',
        slot: null,
        hotkey: '被动',
        maxLevel: 10,
        icon: 'mana_barrier',
        damageType: DAMAGE_TYPE.ARCANE,
        manaCost: 0,
        cooldown: 0,
        baseMult: 0.025,
        multPerLevel: 0.018,
        maxMpPctPerLevel: 3.5,
        dmgReductionPerLevel: 1.0,
        passiveBonuses(lvl = 0) {
          if (lvl <= 0) return {};
          return {
            allRes: Math.round((this.baseMult + this.multPerLevel * (lvl - 1)) * 100),
            maxMpPct: +(this.maxMpPctPerLevel * lvl).toFixed(1),
            dmgReduction: +(this.dmgReductionPerLevel * lvl).toFixed(1),
          };
        },
        description(lvl = 1) {
          const effLvl = Math.max(1, lvl);
          const res = Math.round((this.baseMult + this.multPerLevel * (effLvl - 1)) * 100);
          const mp = (this.maxMpPctPerLevel * effLvl).toFixed(1);
          const dr = (this.dmgReductionPerLevel * effLvl).toFixed(1);
          return `以凝实法力构筑周身结界：永久提升 +${res}% 全元素抗性、+${mp}% 最大法力与 +${dr}% 伤害减免。`;
        },
      },
    ],
  },
};

export const CLASS_LIST = [
  CLASSES[CLASS_ID.BERSERKER],
  CLASSES[CLASS_ID.RANGER],
  CLASSES[CLASS_ID.ARCANIST],
];

export function getClassSkill(classId, skillId) {
  const cls = CLASSES[classId];
  if (!cls) return null;
  return cls.skills.find((s) => s.id === skillId) ?? null;
}
