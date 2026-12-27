#!/usr/bin/env node
/**
 * 依 poe.ninja 通貨匯率 + 官方 pathofexile.com/api/trade2 即時直購(securable)掛單，
 * 更新 PoE 2 魔法裝備「熱門基底」清單 (poe2/src/web/price-check/filters/hot-bases.json)。
 *
 * 兩類熱門基底：
 * 1. anyIlvl（不限物等）：先抓 poe.ninja 傳奇裝備 >= 100 神聖石的基底，
 *    再上官方市集查該基底「普通白底、不限物等、即時直購」最低價，
 *    換算成崇高石 > 1 ex 才列入（排除無法機會石點出的頭目限定傳奇底材）。
 * 2. highIlvl（物等 >= 81）：依各裝備分類（不含珠寶）抓官方市集「普通白底、物等 >= 81、
 *    未汙染、即時直購、標價 > 1 崇高石」的最新掛單，以 poe.ninja 通貨匯率換算，
 *    統計近期實際有熱度的熱門基底。
 *
 * 用法：
 *   node scripts/update-hot-bases.mjs [--league "Conquerors of Wraeclast"] [--min-ex 1] [--min-ilvl 81]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.resolve(
  HERE,
  "../poe2/src/web/price-check/filters/hot-bases.json",
);
const UA = "exile-appraiser/0.9.6-Fork.0.0.1";

function arg(name, fallback) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const LEAGUE = arg("--league", "Conquerors of Wraeclast");
const MIN_EX = Number(arg("--min-ex", "1"));
const MIN_ILVL = Number(arg("--min-ilvl", "81"));
const MIN_UNIQUE_DIV = Number(arg("--min-unique-div", "100"));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: {
      "User-Agent": UA,
      Accept: "application/json",
      ...(init.headers ?? {}),
    },
  });
  return { res, data: res.ok ? await res.json() : null };
}

/** 依照 GGG x-rate-limit-ip / x-rate-limit-ip-state 自動節流，避免觸發 429 */
async function throttleFromHeaders(res) {
  const rules = (res.headers.get("x-rate-limit-ip") ?? "")
    .split(",")
    .map((s) => s.split(":").map(Number))
    .filter((a) => a.length === 3);
  const states = (res.headers.get("x-rate-limit-ip-state") ?? "")
    .split(",")
    .map((s) => s.split(":").map(Number))
    .filter((a) => a.length === 3);

  let waitMs = 2200;
  for (let i = 0; i < Math.min(rules.length, states.length); i++) {
    const [maxHits, periodSec] = rules[i];
    const [curHits, , penalty] = states[i];
    if (penalty > 0) {
      waitMs = Math.max(waitMs, (penalty + 1) * 1000);
    } else if (curHits >= maxHits - 1) {
      // 完整等到這個限速時間窗釋放，避免連續請求觸發 600 秒懲罰
      waitMs = Math.max(waitMs, (periodSec + 2) * 1000);
    }
  }
  await sleep(waitMs);
}

async function tradeSearch(queryObj, sortObj) {
  const url = `https://www.pathofexile.com/api/trade2/search/poe2/${encodeURIComponent(LEAGUE)}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { res, data } = await fetchJson(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: queryObj, sort: sortObj }),
    });
    if (res.status === 429) {
      const retry = Number(res.headers.get("retry-after") ?? "15");
      console.warn(`  [429 search] sleeping ${retry + 1}s...`);
      await sleep((retry + 1) * 1000);
      continue;
    }
    await throttleFromHeaders(res);
    if (!res.ok) {
      console.warn(`  [search HTTP ${res.status}]`);
      return null;
    }
    return data;
  }
  return null;
}

async function tradeFetch(queryId, ids) {
  if (!ids.length) return [];
  const results = [];
  for (let i = 0; i < ids.length; i += 10) {
    const chunk = ids.slice(i, i + 10);
    const url = `https://www.pathofexile.com/api/trade2/fetch/${chunk.join(",")}?query=${queryId}&realm=poe2`;
    for (let attempt = 0; attempt < 3; attempt++) {
      const { res, data } = await fetchJson(url);
      if (res.status === 429) {
        const retry = Number(res.headers.get("retry-after") ?? "10");
        console.warn(`  [429 fetch] sleeping ${retry + 1}s...`);
        await sleep((retry + 1) * 1000);
        continue;
      }
      await throttleFromHeaders(res);
      if (res.ok && data?.result) {
        results.push(...data.result.filter(Boolean));
      }
      break;
    }
  }
  return results;
}

// 1. 從 poe.ninja 取得通貨匯率（換算成崇高石）
console.log(`[1/4] Fetching poe.ninja Currency rates for "${LEAGUE}"...`);
const encLeague = encodeURIComponent(LEAGUE);
const { data: curData } = await fetchJson(
  `https://poe.ninja/poe2/api/economy/exchange/current/overview?league=${encLeague}&type=Currency`,
);
if (!curData?.core) throw new Error("Failed to fetch poe.ninja currency rates");

const primary = curData.core.primary ?? "divine";
const exPerPrimary = primary === "exalted" ? 1 : (curData.core.rates?.exalted ?? 0);
if (!exPerPrimary) throw new Error("Missing exalted rate from poe.ninja");

const exRates = new Map([
  ["exalted", 1],
  ["divine", primary === "divine" ? exPerPrimary : exPerPrimary / (curData.core.rates?.divine ?? 1)],
  ["chaos", primary === "chaos" ? exPerPrimary : exPerPrimary / (curData.core.rates?.chaos ?? 1)],
]);
for (const line of curData.lines ?? []) {
  if (line.id && typeof line.primaryValue === "number") {
    exRates.set(line.id, line.primaryValue * exPerPrimary);
  }
}
console.log(
  `  1 divine = ${exRates.get("divine")?.toFixed(1)} ex, 1 chaos = ${exRates.get("chaos")?.toFixed(2)} ex (${exRates.size} currencies)`,
);

function priceInExalted(price) {
  if (!price || typeof price.amount !== "number" || !price.currency) return null;
  const rate = exRates.get(price.currency);
  if (rate == null) return null;
  return price.amount * rate;
}

// 2. 從 poe.ninja 取得傳奇 >= 100D 的基底清單
console.log(`[2/4] Fetching poe.ninja Uniques >= ${MIN_UNIQUE_DIV} div...`);
const uniqueTypes = [
  "UniqueWeapons",
  "UniqueArmours",
  "UniqueAccessories",
  "UniqueFlasks",
  "UniqueCharms",
];
const bigUniqueBases = new Map(); // baseType -> { uniqueName, div }
for (const type of uniqueTypes) {
  await sleep(300);
  const { data } = await fetchJson(
    `https://poe.ninja/poe2/api/economy/stash/current/item/overview?league=${encLeague}&type=${type}`,
  );
  if (!data?.lines) continue;
  const p = data.core?.primary ?? "divine";
  const divFactor = p === "divine" ? 1 : (data.core?.rates?.divine ?? 0);
  for (const line of data.lines) {
    const div = p === "divine" ? line.primaryValue : line.primaryValue * divFactor;
    if (div >= MIN_UNIQUE_DIV && line.baseType) {
      const prev = bigUniqueBases.get(line.baseType);
      if (!prev || div > prev.div) {
        bigUniqueBases.set(line.baseType, {
          uniqueName: line.name,
          div: Math.round(div * 10) / 10,
        });
      }
    }
  }
}
console.log(`  Found ${bigUniqueBases.size} base types from >=${MIN_UNIQUE_DIV}D uniques:`, [...bigUniqueBases.keys()]);

// 3. 上官方市集查證 >100D 傳奇基底的普通白底（不限物等）直購價是否 > 1 崇高石
console.log(`[3/4] Verifying >=${MIN_UNIQUE_DIV}D unique bases on trade2 (any ilvl, normal, securable)...`);
const anyIlvl = [];
const anyIlvlDetails = {};
for (const [baseType, info] of bigUniqueBases) {
  const s = await tradeSearch(
    {
      status: { option: "securable" },
      type: baseType,
      stats: [{ type: "and", filters: [] }],
      filters: {
        type_filters: {
          filters: { rarity: { option: "normal" } },
        },
        misc_filters: {
          filters: { corrupted: { option: "false" } },
        },
        trade_filters: {
          filters: {
            collapse: { option: "true" },
          },
        },
      },
    },
    { price: "asc" },
  );
  if (!s?.result?.length) {
    console.log(`  [anyIlvl] ${baseType} (${info.uniqueName} ${info.div}D): 0 listings -> skip`);
    continue;
  }
  const listings = await tradeFetch(s.id, s.result.slice(0, 5));
  const prices = listings
    .map((r) => priceInExalted(r.listing?.price))
    .filter((v) => v != null)
    .sort((a, b) => a - b);
  // 取第 3 便宜（不足 3 筆取中位）防單筆低價假單
  const sampleEx = prices.length >= 3 ? prices[2] : prices[Math.floor(prices.length / 2)];
  const passed = s.total >= 3 && sampleEx != null && sampleEx > MIN_EX;
  console.log(
    `  [anyIlvl] ${baseType} (${info.uniqueName} ${info.div}D): total=${s.total}, sample=${sampleEx?.toFixed(2) ?? "?"} ex -> ${passed ? "HOT" : "skip"}`,
  );
  if (passed) {
    anyIlvl.push(baseType);
    anyIlvlDetails[baseType] = {
      unique: info.uniqueName,
      uniqueDiv: info.div,
      sampleEx: Math.round(sampleEx * 100) / 100,
      total: s.total,
    };
  }
}

// 4. 依各非珠寶裝備分類抓取 ilvl >= 81、直購標價 > 1 崇高石的熱門工藝基底
console.log(`[4/4] Sampling high-ilvl (>=${MIN_ILVL}) hot bases across equipment categories...`);
const CATEGORIES = [
  "armour.chest",
  "armour.helmet",
  "armour.gloves",
  "armour.boots",
  "armour.shield",
  "armour.buckler",
  "armour.focus",
  "armour.quiver",
  "accessory.amulet",
  "accessory.ring",
  "accessory.belt",
  "flask",
  "flask.charm",
  "weapon.bow",
  "weapon.crossbow",
  "weapon.wand",
  "weapon.staff",
  "weapon.sceptre",
  "weapon.warstaff",
  "weapon.spear",
  "weapon",
];

const baseStats = new Map(); // baseType -> { prices: number[], category: string }
for (const category of CATEGORIES) {
  const s = await tradeSearch(
    {
      status: { option: "securable" },
      stats: [{ type: "and", filters: [] }],
      filters: {
        type_filters: {
          filters: {
            category: { option: category },
            rarity: { option: "normal" },
            ilvl: { min: MIN_ILVL },
          },
        },
        misc_filters: {
          filters: { corrupted: { option: "false" } },
        },
        trade_filters: {
          filters: {
            collapse: { option: "true" },
            price: { min: MIN_EX + 1 },
          },
        },
      },
    },
    { indexed: "desc" },
  );
  if (!s?.result?.length) {
    console.log(`  [${category}] 0 listings`);
    continue;
  }
  // 每分類抓 10 筆（1 次 fetch），整輪不超過 50 fetch / 300 秒限制
  const listings = await tradeFetch(s.id, s.result.slice(0, 10));
  let kept = 0;
  for (const r of listings) {
    const baseType = r.item?.baseType;
    const ex = priceInExalted(r.listing?.price);
    if (!baseType || ex == null || ex <= MIN_EX) continue;
    kept++;
    let entry = baseStats.get(baseType);
    if (!entry) {
      entry = { prices: [], category };
      baseStats.set(baseType, entry);
    }
    entry.prices.push(ex);
  }
  console.log(`  [${category}] total=${s.total}, fetched=${listings.length}, >${MIN_EX}ex=${kept}`);
}

const highIlvl = [];
const highIlvlDetails = {};
for (const [baseType, info] of baseStats) {
  const sorted = [...info.prices].sort((a, b) => a - b);
  const medianEx = sorted[Math.floor(sorted.length / 2)];
  // 至少 2 筆近期直購 > 1 ex，或單筆 >= 10 ex（高價稀有底材）才算熱門，過濾偶發亂標價
  if (sorted.length >= 2 || medianEx >= 10) {
    highIlvl.push(baseType);
    highIlvlDetails[baseType] = {
      category: info.category,
      samples: sorted.length,
      medianEx: Math.round(medianEx * 100) / 100,
    };
  }
}

anyIlvl.sort();
highIlvl.sort();

const output = {
  league: LEAGUE,
  updatedAt: new Date().toISOString(),
  minExalted: MIN_EX,
  minHighIlvl: MIN_ILVL,
  minUniqueDivine: MIN_UNIQUE_DIV,
  exaltedPerDivine: Math.round((exRates.get("divine") ?? 0) * 10) / 10,
  anyIlvl,
  highIlvl,
  details: {
    anyIlvl: anyIlvlDetails,
    highIlvl: highIlvlDetails,
  },
};

fs.writeFileSync(OUT_FILE, JSON.stringify(output, null, 2) + "\n", "utf8");
console.log(`\nWrote ${OUT_FILE}`);
console.log(`  anyIlvl (${anyIlvl.length}):`, anyIlvl.join(", "));
console.log(`  highIlvl (${highIlvl.length}):`, highIlvl.slice(0, 25).join(", "), highIlvl.length > 25 ? "..." : "");
