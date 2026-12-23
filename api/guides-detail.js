import { and, eq, inArray, or } from "drizzle-orm";

import { db } from "../db/client.js";
import {
  guideAbilities,
  guideBuildBreakdowns,
  guideEntities,
  guideOfficialMeta,
  guideSummaries,
  guideVariantMatchups,
  guideVariantSections,
  guideVariantSkillOrders,
  guideVariantSkillRows,
  guideVariants,
} from "../db/schema.js";
import { getChampionSlugRecord } from "../lib/championSlug.mjs";
import { assembleGuideDetail, collectGuideEntityRefs } from "../lib/guides.mjs";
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
    const championSlugRecord = getChampionSlugRecord(slug);
    const championLookupSlugs = championSlugRecord?.aliases || [slug];

    const summaryRows = await db
      .select()
      .from(guideSummaries)
      .where(inArray(guideSummaries.slug, championLookupSlugs))
      .limit(championLookupSlugs.length || 1);

    if (!summaryRows.length) {
      warnSlugLookup({
        service: "wr-api/guides-detail",
        requestedSlug: slug,
        source: "guide-summary",
        status: "404",
      });
      setNoStore(res);
      return res.status(404).json({ error: "Not Found" });
    }

    const guideSlug = summaryRows[0].slug;

    const [officialMetaRows, abilityRows, buildBreakdownRows, variantRows, sectionRows, skillOrderRows, skillRowRows, matchupRows] =
      await Promise.all([
        db.select().from(guideOfficialMeta).where(eq(guideOfficialMeta.guideSlug, guideSlug)),
        db.select().from(guideAbilities).where(eq(guideAbilities.guideSlug, guideSlug)),
        db
          .select()
          .from(guideBuildBreakdowns)
          .where(eq(guideBuildBreakdowns.guideSlug, guideSlug)),
        db.select().from(guideVariants).where(eq(guideVariants.guideSlug, guideSlug)),
        db.select().from(guideVariantSections).where(eq(guideVariantSections.guideSlug, guideSlug)),
        db
          .select()
          .from(guideVariantSkillOrders)
          .where(eq(guideVariantSkillOrders.guideSlug, guideSlug)),
        db.select().from(guideVariantSkillRows).where(eq(guideVariantSkillRows.guideSlug, guideSlug)),
        db.select().from(guideVariantMatchups).where(eq(guideVariantMatchups.guideSlug, guideSlug)),
      ]);

    const entityRefs = collectGuideEntityRefs({
      abilities: abilityRows,
      buildBreakdown: buildBreakdownRows[0] || null,
      sections: sectionRows,
      skillOrders: skillOrderRows,
      skillRows: skillRowRows,
      matchups: matchupRows,
    });

    const entityRows = entityRefs.length
      ? await db
          .select()
          .from(guideEntities)
          .where(
            or(
              ...entityRefs.map((ref) =>
                and(eq(guideEntities.kind, ref.kind), eq(guideEntities.slug, ref.slug)),
              ),
            ),
          )
      : [];

    const detail = assembleGuideDetail({
      summary: summaryRows[0],
      officialMeta: officialMetaRows[0] || null,
      abilities: abilityRows,
      buildBreakdown: buildBreakdownRows[0] || null,
      variants: variantRows,
      sections: sectionRows,
      skillOrders: skillOrderRows,
      skillRows: skillRowRows,
      matchups: matchupRows,
      entities: entityRows,
    });

    setPublicCache(res, { sMaxAge: 3600, swr: 21600 });
    return res.status(200).json(detail);
  } catch (error) {
    console.error("[wr-api] /api/guides/:slug error:", error);
    setNoStore(res);
    return res.status(500).json({ error: "Internal Server Error" });
  }
}
