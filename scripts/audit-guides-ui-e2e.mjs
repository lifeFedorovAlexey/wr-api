/* global document */
import puppeteer from "puppeteer";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const FALLBACK_LANE_LABELS = {
  top: "Барон",
  jungle: "Лес",
  mid: "Мид",
  adc: "Дракон",
  support: "Саппорт",
};

function fallbackRepairGuideText(value = "") {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim();
}

function fallbackLocalizeGuideLane(value = "") {
  const normalized = String(value || "").trim().toLowerCase();
  return FALLBACK_LANE_LABELS[normalized] || fallbackRepairGuideText(value);
}

async function fallbackScrapeGuide() {
  return { variants: [] };
}

let scrapeGuide = fallbackScrapeGuide;
let localizeGuideLane = fallbackLocalizeGuideLane;
let repairGuideText = fallbackRepairGuideText;

try {
  const uiGuideParser = require("../../ui/scripts/parse-wildriftfire-guide.cjs");
  const guideShared = require("../../ui/shared/guides-shared.js");

  scrapeGuide = uiGuideParser?.scrapeGuide || fallbackScrapeGuide;
  localizeGuideLane = guideShared?.localizeGuideLane || fallbackLocalizeGuideLane;
  repairGuideText = guideShared?.repairGuideText || fallbackRepairGuideText;
} catch {}

const DEFAULT_UI_ORIGIN = process.env.UI_ORIGIN || "http://127.0.0.1:3000";
const DEFAULT_API_ORIGIN =
  process.env.API_ORIGIN ||
  process.env.STATS_API_ORIGIN ||
  process.env.API_PROXY_TARGET ||
  "http://127.0.0.1:3001";

function shouldDisablePuppeteerSandbox() {
  if (process.env.PUPPETEER_NO_SANDBOX === "0") {
    return false;
  }

  if (process.env.PUPPETEER_NO_SANDBOX === "1") {
    return true;
  }

  return process.platform === "linux"
    && typeof process.getuid === "function"
    && process.getuid() === 0;
}

function buildPuppeteerLaunchOptions(options = {}) {
  const args = [];

  if (shouldDisablePuppeteerSandbox()) {
    args.push("--no-sandbox", "--disable-setuid-sandbox");
  }

  return {
    headless: options.headless,
    args,
  };
}

function parseArgs(argv = process.argv.slice(2)) {
  const options = {
    slug: null,
    limit: null,
    uiOrigin: DEFAULT_UI_ORIGIN,
    apiOrigin: DEFAULT_API_ORIGIN,
    headless: true,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--slug") {
      options.slug = argv[index + 1] || null;
      index += 1;
      continue;
    }

    if (arg === "--limit") {
      const value = Number.parseInt(argv[index + 1] || "", 10);
      options.limit = Number.isFinite(value) && value > 0 ? value : null;
      index += 1;
      continue;
    }

    if (arg === "--ui-origin") {
      options.uiOrigin = String(argv[index + 1] || options.uiOrigin).replace(/\/+$/, "");
      index += 1;
      continue;
    }

    if (arg === "--api-origin") {
      options.apiOrigin = String(argv[index + 1] || options.apiOrigin).replace(/\/+$/, "");
      index += 1;
      continue;
    }

    if (arg === "--headful") {
      options.headless = false;
      continue;
    }

    if (arg === "--help" || arg === "-h") {
      options.help = true;
    }
  }

  return options;
}

function printHelp() {
  console.log(`
Usage:
  npm run audit:guides:ui -- [--slug kalista] [--limit 10] [--ui-origin http://127.0.0.1:3000] [--api-origin http://127.0.0.1:3001] [--headful]

What it checks:
  - local guide pages in the browser
  - local wr-api guide payloads
  - WildRiftFire donor guide variants

Examples:
  npm run audit:guides:ui -- --slug kalista
  npm run audit:guides:ui -- --limit 20
  npm run audit:guides:ui -- --ui-origin https://wildriftallstats.ru --api-origin https://wildriftallstats.ru/wr-api
`);
}

async function fetchJson(url) {
  const response = await fetch(url, { cache: "no-store" });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }

  return await response.json();
}

async function fetchGuideSlugs(apiOrigin) {
  const payload = await fetchJson(`${apiOrigin}/api/guides?fields=slug`);
  const items = Array.isArray(payload) ? payload : payload?.items || [];

  return Array.from(
    new Set(
      items
        .map((item) => String(item?.slug || item || "").trim())
        .filter(Boolean),
    ),
  );
}

async function resolveAuditSlugs(options = {}) {
  if (Array.isArray(options.slugs) && options.slugs.length) {
    return Array.from(
      new Set(
        options.slugs
          .map((item) => String(item || "").trim())
          .filter(Boolean),
      ),
    );
  }

  if (options.slug) {
    return [options.slug];
  }

  return (await fetchGuideSlugs(options.apiOrigin)).slice(0, options.limit || undefined);
}

async function fetchGuidePayload(apiOrigin, slug) {
  return await fetchJson(`${apiOrigin}/api/guides/${encodeURIComponent(slug)}?lang=ru_ru`);
}

function normalizeWrfVariantLabel(variant) {
  const laneLabel = localizeGuideLane(variant?.lane || variant?.title || "");
  const fallbackLabel = repairGuideText(variant?.title || variant?.lane || "").trim();

  if (!laneLabel && /^build\s*\d+$/i.test(fallbackLabel)) {
    return "";
  }

  if (!laneLabel && /^guide\s*\d+$/i.test(fallbackLabel)) {
    return "";
  }

  return repairGuideText(laneLabel || fallbackLabel).trim();
}

function variantHasBuilds(variant) {
  const itemBuild = variant?.itemBuild || {};
  return [
    itemBuild.starting,
    itemBuild.core,
    itemBuild.boots,
    itemBuild.finalBuild,
  ].some((items) => Array.isArray(items) && items.length);
}

async function getGuideSectionSnapshot(page, title) {
  return await page.evaluate((targetTitle) => {
    const headings = Array.from(document.querySelectorAll("h2"));
    const heading = headings.find((node) => node.textContent.trim() === targetTitle);
    const section = heading?.closest("section");

    if (!section) {
      return { exists: false, text: "", labels: [], itemNames: [] };
    }

    const text = section.innerText || "";
    const itemNames = Array.from(
      section.querySelectorAll("img[alt]"),
    )
      .map((img) => img.getAttribute("alt") || "")
      .map((value) => value.trim())
      .filter(Boolean);
    const matchupNames = Array.from(section.querySelectorAll("a[href], article"))
      .map((node) => {
        const values = Array.from(node.querySelectorAll("div"))
          .map((child) => child.textContent?.trim() || "")
          .filter(Boolean);
        return (
          values.find(
            (value) =>
              !["Процент побед", "Коэффициент выбора", "Лучшие", "Худшие"].includes(value) &&
              !value.startsWith("#"),
          ) || ""
        );
      })
      .filter(Boolean);
    const linkedGuideSlugs = Array.from(section.querySelectorAll("a[href]"))
      .map((link) => link.getAttribute("href") || "")
      .map((href) => {
        const match = href.match(/\/guides\/([^/?#]+)/i);
        return match?.[1] || "";
      })
      .filter(Boolean);
    const labels = Array.from(section.querySelectorAll("h3"))
      .map((node) => node.textContent.trim())
      .filter(Boolean);
    const visibleEntryCount = Array.from(section.querySelectorAll("*")).filter(
      (node) => node.textContent.trim() === "Процент побед",
    ).length;
    const totalMatch = text.match(/Весь список \((\d+)\)/);
    const totalCount = Number.parseInt(totalMatch?.[1] || "", 10);
    const uniqueItemNames = Array.from(new Set(itemNames));

    return {
      exists: true,
      text,
      labels,
      itemNames: uniqueItemNames,
      matchupNames: Array.from(new Set(matchupNames)),
      linkedGuideSlugs: Array.from(new Set(linkedGuideSlugs)),
      visibleEntryCount,
      totalCount: Number.isFinite(totalCount) ? totalCount : visibleEntryCount,
    };
  }, title);
}

function collectExpectedWrfLabels(wrfGuide) {
  return (wrfGuide?.variants || [])
    .filter(variantHasBuilds)
    .map(normalizeWrfVariantLabel)
    .filter(Boolean);
}

function createIssue(section, message, extra = {}) {
  return { section, message, ...extra };
}

async function auditGuide({
  browser,
  uiOrigin,
  apiOrigin,
  slug,
}) {
  const issues = [];
  const page = await browser.newPage();

  try {
    const [apiGuide, wrfGuide] = await Promise.all([
      fetchGuidePayload(apiOrigin, slug),
      scrapeGuide(slug),
    ]);

    await page.goto(`${uiOrigin}/guides/${encodeURIComponent(slug)}`, {
      waitUntil: "networkidle2",
      timeout: 60000,
    });

    const pageText = await page.evaluate(() => document.body.innerText || "");
    const championName = repairGuideText(apiGuide?.champion?.name || slug);

    if (!pageText.includes(championName)) {
      issues.push(createIssue("page", "UI page is missing champion name", { championName }));
    }

    const wrfSection = await getGuideSectionSnapshot(page, "Сборки WildRiftFire");
    const expectedWrfLabels = collectExpectedWrfLabels(wrfGuide);

    if (expectedWrfLabels.length && !wrfSection.exists) {
      issues.push(createIssue("wildriftfire", "WildRiftFire builds section is missing", {
        expectedLabels: expectedWrfLabels,
      }));
    }

    if (wrfSection.exists) {
      for (const label of expectedWrfLabels) {
        if (!wrfSection.labels.some((item) => item.includes(label))) {
          issues.push(createIssue("wildriftfire", "Missing WildRiftFire build variant label", {
            label,
          }));
        }
      }
    }

    return {
      slug,
      ok: issues.length === 0,
      issues,
      expectedWrfVariants: expectedWrfLabels.length,
    };
  } finally {
    await page.close();
  }
}

async function runAudit(options = {}, callbacks = {}) {
  const resolvedOptions = {
    slug: null,
    limit: null,
    uiOrigin: DEFAULT_UI_ORIGIN,
    apiOrigin: DEFAULT_API_ORIGIN,
    headless: true,
    ...options,
  };
  const startedAt = new Date().toISOString();
  const slugs = await resolveAuditSlugs(resolvedOptions);

  callbacks.onResolvedSlugs?.(slugs);

  if (!slugs.length) {
    throw new Error("No guide slugs resolved from local API");
  }

  const browser = await puppeteer.launch(
    buildPuppeteerLaunchOptions(resolvedOptions),
  );

  const results = [];

  try {
    for (const slug of slugs) {
      callbacks.onGuideStart?.(slug);

      const result = await auditGuide({
        browser,
        uiOrigin: resolvedOptions.uiOrigin,
        apiOrigin: resolvedOptions.apiOrigin,
        slug,
      });

      results.push(result);
      callbacks.onGuideResult?.(result, {
        index: results.length - 1,
        processedCount: results.length,
        totalCount: slugs.length,
      });
    }
  } finally {
    await browser.close();
  }

  const failed = results.filter((result) => !result.ok);
  const passed = results.length - failed.length;

  return {
    startedAt,
    finishedAt: new Date().toISOString(),
    options: {
      slug: resolvedOptions.slug || null,
      limit: resolvedOptions.limit || null,
      uiOrigin: resolvedOptions.uiOrigin,
      apiOrigin: resolvedOptions.apiOrigin,
      headless: Boolean(resolvedOptions.headless),
    },
    slugs,
    total: results.length,
    passed,
    failed: failed.length,
    results,
  };
}

function printResult(result) {
  if (result.ok) {
    console.log(
      `[guides-ui-audit] ${result.slug} -> ok | wrfVariants=${result.expectedWrfVariants}`,
    );
    return;
  }

  console.log(
    `[guides-ui-audit] ${result.slug} -> failed | issues=${result.issues.length}`,
  );

  for (const issue of result.issues) {
    const details = Object.entries(issue)
      .filter(([key]) => !["section", "message"].includes(key))
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join(" ");
    console.log(`  - [${issue.section}] ${issue.message}${details ? ` | ${details}` : ""}`);
  }
}

async function main() {
  const options = parseArgs();

  if (options.help) {
    printHelp();
    return;
  }
  const run = await runAudit(options, {
    onGuideStart(slug) {
      console.log(`[guides-ui-audit] start ${slug}`);
    },
    onGuideResult(result) {
      printResult(result);
    },
  });

  console.log(
    `[guides-ui-audit] done -> total=${run.total} passed=${run.passed} failed=${run.failed}`,
  );

  if (run.failed) {
    process.exitCode = 1;
  }
}

const isMainModule =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  main().catch((error) => {
    console.error("[guides-ui-audit] fatal", error);
    process.exitCode = 1;
  });
}

export {
  DEFAULT_API_ORIGIN,
  DEFAULT_UI_ORIGIN,
  resolveAuditSlugs,
  runAudit,
};
