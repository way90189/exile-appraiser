import builtInHotBasesData from "./hot-bases.json";
import { ItemCategory, ItemRarity, type ParsedItem } from "@/parser";

export interface HotBasesData {
  league: string;
  updatedAt: string;
  minExalted: number;
  minHighIlvl: number;
  minUniqueDivine: number;
  exaltedPerDivine: number;
  anyIlvl: string[];
  highIlvl: string[];
  details?: {
    anyIlvl?: Record<
      string,
      { unique: string; uniqueDiv: number; sampleEx: number; total: number }
    >;
    highIlvl?: Record<
      string,
      { category: string; samples: number; medianEx: number }
    >;
  };
}

export interface HotBasesInfo {
  league: string;
  updatedAt: string;
  minHighIlvl: number;
  exaltedPerDivine: number;
  anyIlvlCount: number;
  highIlvlCount: number;
  source: "builtin" | "user";
}

const BUILTIN_DATA: HotBasesData = builtInHotBasesData;

let activeData: HotBasesData = BUILTIN_DATA;
let activeSource: "builtin" | "user" = "builtin";
let chanceUniqueBases = new Set<string>(BUILTIN_DATA.anyIlvl);
let highIlvlBases = new Set<string>(BUILTIN_DATA.highIlvl);
let activeMinHighIlvl = BUILTIN_DATA.minHighIlvl;

export const HOT_BASE_MIN_HIGH_ILVL = BUILTIN_DATA.minHighIlvl;

/**
 * 覆寫執行期熱門基底清單（由使用者手動更新後存於 userData/hot-bases.json，啟動讀取或手動更新完成時立即生效）。
 * 傳入 null 時還原為內建清單。
 */
export function setHotBasesOverride(data: HotBasesData | null): void {
  if (
    data &&
    Array.isArray(data.anyIlvl) &&
    Array.isArray(data.highIlvl) &&
    typeof data.league === "string"
  ) {
    activeData = data;
    activeSource = "user";
    chanceUniqueBases = new Set<string>(data.anyIlvl);
    highIlvlBases = new Set<string>(data.highIlvl);
    activeMinHighIlvl =
      typeof data.minHighIlvl === "number" && Number.isFinite(data.minHighIlvl)
        ? data.minHighIlvl
        : BUILTIN_DATA.minHighIlvl;
  } else {
    activeData = BUILTIN_DATA;
    activeSource = "builtin";
    chanceUniqueBases = new Set<string>(BUILTIN_DATA.anyIlvl);
    highIlvlBases = new Set<string>(BUILTIN_DATA.highIlvl);
    activeMinHighIlvl = BUILTIN_DATA.minHighIlvl;
  }
}

export function getHotBasesInfo(): HotBasesInfo {
  return {
    league: activeData.league,
    updatedAt: activeData.updatedAt,
    minHighIlvl: activeMinHighIlvl,
    exaltedPerDivine: activeData.exaltedPerDivine,
    anyIlvlCount: chanceUniqueBases.size,
    highIlvlCount: highIlvlBases.size,
    source: activeSource,
  };
}

/**
 * 判斷是否為「≥ 100 神聖石傳奇的普通裝底材」（機會石底材，經市集驗證白底不限物等 > 1 崇高石）。
 * 僅適用於普通裝（Normal）：普通裝查這些底材時選基底、但不限制物品等級。
 */
export function isChanceUniqueBase(item: ParsedItem): boolean {
  return (
    item.rarity === ItemRarity.Normal &&
    chanceUniqueBases.has(item.info.refName)
  );
}

/**
 * 判斷魔法裝備的底材是否屬於「高物等熱門基底」（物等 >= 81 且市集直購 > 1 崇高石）。
 * - 珠寶（Jewel / AbyssJewel）一律回傳 false（統一選物品類型）。
 * - 魔法裝不能使用機會石，因此不套用不限物等的傳奇底材（anyIlvl）。
 * 清單僅在手動更新時依國際服最新市價刷新。
 */
export function isHotMagicBase(item: ParsedItem): boolean {
  if (
    item.category === ItemCategory.Jewel ||
    item.category === ItemCategory.AbyssJewel
  ) {
    return false;
  }
  return (
    highIlvlBases.has(item.info.refName) &&
    (item.itemLevel == null || item.itemLevel >= activeMinHighIlvl)
  );
}
