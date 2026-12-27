import { beforeAll, describe, expect, it } from "vitest";
import { init } from "@/assets/data";
import { parseClipboard } from "@/parser";
import { createPresets, createTradeRequest } from "../../../../src/index";
import { getHotBasesInfo, setHotBasesOverride } from "@/web/price-check/filters/hot-bases";
import { setupTests } from "../../../vitest.setup";
import * as fs from "node:fs";
import * as path from "node:path";
import { FIXTURES_DIR } from "../../../zhTW/helpers/fixture-harness";

// 2026-10-15 使用者裁定(與 EE2 不同,與 PoE1 一致):魔法 / 稀有的武器 / 防具 / 飾品 / 箭袋預設仍是 pseudo preset,但搜尋改查該底材 type(不查類別),不看物等
const OPTS = {
  league: "Standard",
  realm: "intl" as const,
  clientLanguage: "en" as const,
  searchStatRange: 10,
  currency: null,
  collapseListings: "api" as const,
  activateStockFilter: false,
  merchantOnly: false,
};

const BOOTS = (ilvl: number, extra = "") => `Item Class: Boots
Rarity: Rare
Grim Trek
Luxurious Slippers
--------
Energy Shield: 120
--------
Requires: Level 70, 58 Int
--------
Item Level: ${ilvl}
--------
{ Prefix Modifier "Cheetah's" (Tier: 2) — Speed }
30% increased Movement Speed
{ Suffix Modifier "of the Typhoon" (Tier: 3) — Elemental, Lightning, Resistance }
+35(31-35)% to Lightning Resistance
${extra}`;

const RING_MAGIC = `Item Class: Rings
Rarity: Magic
Sapphire Ring of the Typhoon
--------
Requires: Level 60
--------
Item Level: 80
--------
{ Implicit Modifier — Elemental, Cold, Resistance }
+25(20-30)% to Cold Resistance (implicit)
--------
{ Suffix Modifier "of the Typhoon" (Tier: 3) — Elemental, Lightning, Resistance }
+35(31-35)% to Lightning Resistance
`;

function build(text: string) {
  const item = parseClipboard(text)._unsafeUnwrap();
  const { presets, active } = createPresets(item, OPTS);
  const preset = presets.find((p) => p.id === active)!;
  const query = createTradeRequest(preset, item).query;
  return { presets, active, query, item };
}

beforeAll(async () => {
  setupTests({ language: "en" });
  await init("en");
});

const JEWEL_RARE = fs
  .readFileSync(path.join(FIXTURES_DIR, "en", "jewel-rare-01.txt"), "utf8")
  .split(String.fromCharCode(13))
  .join("");
const category = (q: any) => q.filters.type_filters?.filters.category?.option;

// 2026-11-15 使用者推翻 2026-10-15 的「預設查底材」:預設查物品類型,基底在名稱列以並排選項顯示、點一下改查該基底
describe("PoE2 魔法 / 稀有底材預設查物品類型,可切到基底(preset 不變)", () => {
  /** 名稱列點「基底」= searchRelaxed.disabled = true */
  function pickBase(r: ReturnType<typeof build>) {
    const preset = r.presets.find((p) => p.id === r.active)!;
    preset.filters.searchRelaxed!.disabled = true;
    return createTradeRequest(preset, r.item).query;
  }

  it("稀有奢華便鞋物等 80 預設 pseudo、查類別不查 type;切到基底改查 Luxurious Slippers", () => {
    const r = build(BOOTS(80));
    expect(r.presets.map((p) => p.id)).toEqual([
      "filters.preset_pseudo",
      "filters.preset_base_item",
    ]);
    expect(r.active).toBe("filters.preset_pseudo");
    expect(r.query.type).toBeUndefined();
    expect(category(r.query)).toBeDefined();
    const q = pickBase(r);
    expect(q.type).toBe("Luxurious Slippers");
    expect(category(q)).toBeUndefined();
  });

  it("魔法熱門高物等基底(藍玉戒指 ilvl 81)：勾選基底 Sapphire Ring、物等、所有原始詞綴，且單詞補空 1 詞", () => {
    const r = build(RING_MAGIC.replace("Item Level: 80", "Item Level: 81"));
    expect(r.active).toBe("filters.preset_pseudo");
    expect(r.query.type).toBe("Sapphire Ring");
    expect(category(r.query)).toBeUndefined();
    const preset = r.presets.find((p) => p.id === r.active)!;
    expect(preset.filters.itemLevel).toMatchObject({ value: 81, disabled: false });
    expect(r.query.filters.type_filters?.filters.ilvl?.min).toBe(81);
    const lightning = preset.stats.find(
      (s) => s.statRef === "#% to Lightning Resistance",
    );
    expect(lightning?.disabled).toBe(false);
    const empty = preset.stats.find(
      (s) => s.tradeId[0] === "item.has_empty_modifier",
    );
    expect(empty).toBeDefined();
    expect(empty?.disabled).toBe(false);
    expect(empty?.hidden).toBeUndefined();
    expect(empty?.roll?.min).toBe(1);
  });

  it("魔法高物等基底但物等 < 81(藍玉戒指 ilvl 80)：改選物品類型，仍勾物等、原始詞與空 1 詞", () => {
    const r = build(RING_MAGIC);
    const preset = r.presets.find((p) => p.id === r.active)!;
    expect(r.query.type).toBeUndefined();
    expect(category(r.query)).toBe("accessory.ring");
    expect(preset.filters.itemLevel).toMatchObject({ value: 80, disabled: false });
    expect(
      preset.stats.find((s) => s.statRef === "#% to Lightning Resistance")
        ?.disabled,
    ).toBe(false);
    expect(
      preset.stats.find((s) => s.tradeId[0] === "item.has_empty_modifier")
        ?.disabled,
    ).toBe(false);
  });

  it("傳奇機會石底材(重革腰帶)：普通裝選基底且不限物等；低物等魔法裝改選物品類型", () => {
    const HEAVY_BELT_NORMAL = (ilvl: number) => `Item Class: Belts
Rarity: Normal
Heavy Belt
--------
Item Level: ${ilvl}
`;
    const n45 = build(HEAVY_BELT_NORMAL(45));
    expect(n45.query.type).toBe("Heavy Belt");
    expect(category(n45.query)).toBeUndefined();
    expect(n45.presets[0].filters.itemLevel).toMatchObject({ value: 45, disabled: true });
    expect(n45.query.filters.type_filters?.filters.ilvl).toBeUndefined();

    const n82 = build(HEAVY_BELT_NORMAL(82));
    expect(n82.query.type).toBe("Heavy Belt");
    expect(n82.presets[0].filters.itemLevel).toMatchObject({ value: 82, disabled: true });

    // 魔法裝不能點機會石：物等 < 81 選物品類型；物等 >= 81 才依 highIlvl 選基底
    const HEAVY_BELT_MAGIC = (ilvl: number) => `Item Class: Belts
Rarity: Magic
Heavy Belt of the Typhoon
--------
Requires: Level 30
--------
Item Level: ${ilvl}
--------
{ Implicit Modifier — Attribute }
+25(20-30) to Strength (implicit)
--------
{ Suffix Modifier "of the Typhoon" (Tier: 3) — Elemental, Lightning, Resistance }
+35(31-35)% to Lightning Resistance
`;
    const m45 = build(HEAVY_BELT_MAGIC(45));
    expect(m45.query.type).toBeUndefined();
    expect(category(m45.query)).toBe("accessory.belt");

    const m81 = build(HEAVY_BELT_MAGIC(81));
    expect(m81.query.type).toBe("Heavy Belt");
    expect(category(m81.query)).toBeUndefined();
  });

  it("魔法非熱門基底(鐵戒指 ilvl 82)與魔法珠寶：統一選物品類型", () => {
    const IRON_RING_MAGIC = `Item Class: Rings
Rarity: Magic
Iron Ring of the Typhoon
--------
Requires: Level 60
--------
Item Level: 82
--------
{ Suffix Modifier "of the Typhoon" (Tier: 3) — Elemental, Lightning, Resistance }
+35(31-35)% to Lightning Resistance
`;
    const rRing = build(IRON_RING_MAGIC);
    expect(rRing.query.type).toBeUndefined();
    expect(category(rRing.query)).toBe("accessory.ring");

    const JEWEL_MAGIC = `Item Class: Jewels
Rarity: Magic
Healthy Ruby
--------
Item Level: 82
--------
{ Prefix Modifier "Healthy" — Life }
+15 to maximum Life
`;
    const rJewel = build(JEWEL_MAGIC);
    expect(rJewel.query.type).toBeUndefined();
    expect(category(rJewel.query)).toBe("jewel");
  });

  it("護符與藥劑(所有稀有度)：只勾物等 81 以上；普通黃金護符為傳奇機會石底材不限物等", () => {
    const CHARM = (rarity: string, name: string, ilvl: number, mod = "") => `Item Class: Charms
Rarity: ${rarity}
${name}
--------
Item Level: ${ilvl}
${mod}`;
    // 普通紅玉護符(非傳奇機會石底材)：80 不勾、81 勾選
    expect(build(CHARM("Normal", "Ruby Charm", 80)).presets[0].filters.itemLevel).toMatchObject({ value: 80, disabled: true });
    expect(build(CHARM("Normal", "Ruby Charm", 81)).presets[0].filters.itemLevel).toMatchObject({ value: 81, disabled: false });

    // 普通黃金護符(>=100D 傳奇機會石底材)：選基底、不限物等
    const nGold81 = build(CHARM("Normal", "Golden Charm", 81));
    expect(nGold81.query.type).toBe("Golden Charm");
    expect(nGold81.presets[0].filters.itemLevel).toMatchObject({ value: 81, disabled: true });

    // 魔法黃金護符 ilvl 70 -> 藍裝不點機會石且 < 81：選物品類型、不勾物等
    const mGold70 = build(CHARM("Magic", "Golden Charm", 70));
    expect(mGold70.query.type).toBeUndefined();
    expect(category(mGold70.query)).toBe("flask.charm");
    expect(mGold70.presets[0].filters.itemLevel).toMatchObject({ value: 70, disabled: true });

    // 魔法黃金護符 ilvl 81 -> highIlvl 熱門基底選基底、物等 >= 81 勾選
    const mGold81 = build(CHARM("Magic", "Golden Charm", 81));
    expect(mGold81.query.type).toBe("Golden Charm");
    expect(mGold81.presets[0].filters.itemLevel).toMatchObject({ value: 81, disabled: false });

    // 魔法紅玉護符(非熱門) ilvl 81 -> 選物品類型、且物等 >= 81 勾選
    const mRuby81 = build(CHARM("Magic", "Ruby Charm", 81));
    expect(mRuby81.query.type).toBeUndefined();
    expect(category(mRuby81.query)).toBe("flask.charm");
    expect(mRuby81.presets[0].filters.itemLevel).toMatchObject({ value: 81, disabled: false });

    // 普通藥劑 ilvl 80 vs 81
    const FLASK = (ilvl: number) => `Item Class: Life Flasks
Rarity: Normal
Ultimate Life Flask
--------
Item Level: ${ilvl}
`;
    expect(build(FLASK(80)).presets[0].filters.itemLevel).toMatchObject({ value: 80, disabled: true });
    expect(build(FLASK(81)).presets[0].filters.itemLevel).toMatchObject({ value: 81, disabled: false });
  });

  it("魔法裝有兩詞(1 前 1 後)時勾選基底(熱門 81+)、物等與所有原始詞，不加入空詞", () => {
    const RING_MAGIC_TWO = `Item Class: Rings
Rarity: Magic
Healthy Sapphire Ring of the Typhoon
--------
Requires: Level 60
--------
Item Level: 81
--------
{ Implicit Modifier — Elemental, Cold, Resistance }
+25(20-30)% to Cold Resistance (implicit)
--------
{ Prefix Modifier "Healthy" (Tier: 2) — Life }
+75(70-79) to maximum Life
{ Suffix Modifier "of the Typhoon" (Tier: 3) — Elemental, Lightning, Resistance }
+35(31-35)% to Lightning Resistance
`;
    const r = build(RING_MAGIC_TWO);
    const preset = r.presets.find((p) => p.id === r.active)!;
    expect(r.query.type).toBe("Sapphire Ring");
    expect(preset.filters.itemLevel).toMatchObject({ value: 81, disabled: false });
    expect(
      preset.stats.find((s) => s.statRef === "# to maximum Life")?.disabled,
    ).toBe(false);
    expect(
      preset.stats.find((s) => s.statRef === "#% to Lightning Resistance")
        ?.disabled,
    ).toBe(false);
    expect(
      preset.stats.find((s) => s.tradeId[0] === "item.has_empty_modifier"),
    ).toBeUndefined();
  });

  it("一般 Ctrl+C 複製(無前後綴標頭)的一詞魔法裝也能加入空 1 詞", () => {
    const RING_MAGIC_PLAIN = `Item Class: Rings
Rarity: Magic
Sapphire Ring of the Typhoon
--------
Requires: Level 60
--------
Item Level: 81
--------
+25% to Cold Resistance (implicit)
--------
+35% to Lightning Resistance
`;
    const r = build(RING_MAGIC_PLAIN);
    const preset = r.presets.find((p) => p.id === r.active)!;
    expect(r.query.type).toBe("Sapphire Ring");
    expect(preset.filters.itemLevel).toMatchObject({ value: 81, disabled: false });
    expect(
      preset.stats.find((s) => s.statRef === "#% to Lightning Resistance")
        ?.disabled,
    ).toBe(false);
    const empty = preset.stats.find(
      (s) => s.tradeId[0] === "item.has_empty_modifier",
    );
    expect(empty).toBeDefined();
    expect(empty?.disabled).toBe(false);
    expect(empty?.hidden).toBeUndefined();
    expect(empty?.roll?.min).toBe(1);
  });

  it("普通裝預設勾選基底與物品等級", () => {
    const BOOTS_NORMAL = `Item Class: Boots
Rarity: Normal
Luxurious Slippers
--------
Energy Shield: 120
--------
Requires: Level 70, 58 Int
--------
Item Level: 82
`;
    const r = build(BOOTS_NORMAL);
    const preset = r.presets.find((p) => p.id === r.active)!;
    expect(r.query.type).toBe("Luxurious Slippers");
    expect(category(r.query)).toBeUndefined();
    expect(preset.filters.itemLevel).toMatchObject({ value: 82, disabled: false });
    expect(r.query.filters.type_filters?.filters.ilvl?.min).toBe(82);
  });

  it("物等過低的稀有便鞋同樣預設查類別(不看物等)", () => {
    const r = build(BOOTS(40));
    expect(r.presets.map((p) => p.id)).toEqual(["filters.preset_pseudo"]);
    expect(r.query.type).toBeUndefined();
    expect(category(r.query)).toBeDefined();
  });

  it("已汙染(成品)便鞋維持 pseudo、同樣預設查類別", () => {
    const r = build(BOOTS(80, "--------\nCorrupted\n"));
    expect(r.presets.map((p) => p.id)).toEqual(["filters.preset_pseudo"]);
    expect(r.query.type).toBeUndefined();
    expect(category(r.query)).toBeDefined();
  });

  it("稀有珠寶不動、維持查類別", () => {
    const r = build(JEWEL_RARE);
    expect(r.query.type).toBeUndefined();
    expect(category(r.query)).toBeDefined();
  });

  it("未鑑定階級（所有階級，包含階級 2）預設皆勾選", () => {
    const UNID_TIER_2 = `Item Class: Spears
Rarity: Magic
Akoyan Spear
--------
Physical Damage: 37-69
Critical Hit Chance: 7.50%
Attacks per Second: 1.55
--------
Item Level: 82
--------
Unidentified (Tier 2)
`;
    const r = build(UNID_TIER_2);
    const preset = r.presets.find((p) => p.id === r.active)!;
    expect(preset.id).toBe("filters.preset_exact");
    expect(preset.filters.rarity?.value).toBe("magic");
    expect(preset.filters.unidentifiedTier).toEqual({ value: 2, disabled: false });
    expect(r.query.type).toBe("Akoyan Spear");
    expect(r.query.filters.misc_filters?.filters.unidentified_tier).toEqual({ min: 2 });
  });

  it("setHotBasesOverride 可即時熱套用手動更新後的熱門基底清單，傳入 null 還原內建", () => {
    const IRON_RING_MAGIC = `Item Class: Rings
Rarity: Magic
Iron Ring of the Typhoon
--------
Requires: Level 60
--------
Item Level: 82
--------
{ Suffix Modifier "of the Typhoon" (Tier: 3) — Elemental, Lightning, Resistance }
+35(31-35)% to Lightning Resistance
`;
    expect(getHotBasesInfo().source).toBe("builtin");
    expect(build(IRON_RING_MAGIC).query.type).toBeUndefined();

    try {
      setHotBasesOverride({
        league: "Conquerors of Wraeclast",
        updatedAt: "2026-12-27T04:00:00.000Z",
        minExalted: 1,
        minHighIlvl: 81,
        minUniqueDivine: 100,
        exaltedPerDivine: 375,
        anyIlvl: ["Silk Robe"],
        highIlvl: ["Iron Ring"],
      });
      expect(getHotBasesInfo().source).toBe("user");
      expect(getHotBasesInfo().anyIlvlCount).toBe(1);
      expect(getHotBasesInfo().highIlvlCount).toBe(1);
      expect(build(IRON_RING_MAGIC).query.type).toBe("Iron Ring");
    } finally {
      setHotBasesOverride(null);
    }

    expect(getHotBasesInfo().source).toBe("builtin");
    expect(build(IRON_RING_MAGIC).query.type).toBeUndefined();
  });
});
