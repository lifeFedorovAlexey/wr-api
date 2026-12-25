import { eq, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { champions, guideAbilities, guideCaptureRoleSnapshots, guideOfficialMeta } from "../db/schema.js";
import { getChampionSlugRecord } from "../lib/championSlug.mjs";
import { filterChampionsForPublicPool } from "../lib/championPublicPool.mjs";
import { publicChampion, officialGuideDetail } from "../lib/publicGuide.mjs";
import { canonicalizeGuideCaptureRowsForPublicPool, projectGuideCaptureArchive, projectGuideCaptureSnapshot } from "../lib/guideCaptureArchive.mjs";
import { setCors } from "./utils/cors.js";

function warnSlugLookup({ service, requestedSlug, candidateSlug = "", source = "", status = "" }) {
  const parts = [
    "[slug-warn]",
    `service=${service}`,
    `requested=${String(requestedSlug || "").trim() || "-"}`,
  ];

  if (candidateSlug) {
    parts.push(`candidate=${String(candidateSlug).trim()}`);
  }
  if (source) {
    parts.push(`source=${source}`);
  }
  if (status) {
    parts.push(`status=${status}`);
  }

  console.warn(parts.join(" "));
}

function setPublicCache(res, { sMaxAge = 3600, swr = 21600 } = {}) {
  res.setHeader(
    "Cache-Control",
    `public, s-maxage=${sMaxAge}, stale-while-revalidate=${swr}`,
  );
}

function setNoStore(res) {
  res.setHeader("Cache-Control", "no-store");
}

export default async function handler(req, res) {
  setCors(req, res);

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") {
    setNoStore(res);
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const slug = String(req.params?.slug || "").trim();

  if (!slug) {
    setNoStore(res);
    return res.status(400).json({ error: "Missing slug" });
  }

  try {
    if (slug === "capture-archive") {
      const [captureRows, candidateChampionRows] = await Promise.all([
        db.select().from(guideCaptureRoleSnapshots),
        db.select().from(champions),
      ]);
      const { rows: publicCaptureRows, publicChampions } =
        canonicalizeGuideCaptureRowsForPublicPool(captureRows, candidateChampionRows);
      const lang = String(req.query?.lang || "ru_ru");
      const guideNames = Object.fromEntries(
        Array.from(publicChampions, ([canonicalSlug, row]) => [
          canonicalSlug,
          publicChampion(row, lang).name,
        ]),
      );

      setPublicCache(res, { sMaxAge: 300, swr: 900 });
      return res.status(200).json(projectGuideCaptureArchive(publicCaptureRows, guideNames));
    }

    const championSlugRecord = getChampionSlugRecord(slug);
    const championLookupSlugs = championSlugRecord?.aliases || [slug];

    const rows = filterChampionsForPublicPool(
      await db.select().from(champions).where(inArray(champions.slug, championLookupSlugs)),
    );
    const champion = rows.find((row) => row.slug === championSlugRecord?.canonical) || rows[0];
    if (!champion) {
      warnSlugLookup({
        service: "wr-api/guides-detail",
        requestedSlug: slug,
        source: "champions",
        status: "404",
      });
      setNoStore(res);
      return res.status(404).json({ error: "Not Found" });
    }

    const officialRows = await db.select().from(guideOfficialMeta)
      .where(inArray(guideOfficialMeta.guideSlug, championLookupSlugs));
    const official = officialRows.find((row) => row.guideSlug === champion.slug) || officialRows[0];
    const abilities = await db.select().from(guideAbilities)
      .where(eq(guideAbilities.guideSlug, official?.guideSlug || champion.slug));
    const detail = officialGuideDetail(champion, official, abilities, req.query?.lang || "ru_ru");
    const captureRows = await db.select().from(guideCaptureRoleSnapshots)
      .where(inArray(guideCaptureRoleSnapshots.guideSlug, championLookupSlugs));
    const { rows: publicCaptureRows } =
      canonicalizeGuideCaptureRowsForPublicPool(captureRows, [champion]);
    detail.captureArchive = publicCaptureRows.map(projectGuideCaptureSnapshot);

    setPublicCache(res, { sMaxAge: 3600, swr: 21600 });
    return res.status(200).json(detail);
  } catch (error) {
    console.error("[wr-api] /api/guides/:slug error:", error);
    setNoStore(res);
    return res.status(500).json({ error: "Internal Server Error" });
  }
}
