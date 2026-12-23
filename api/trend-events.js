import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { champions, patchNotes, patchNoteChanges } from "../db/schema.js";
import { buildPublicIconPath } from "../lib/championIcons.mjs";
import { getPatchEffectiveDateMetadata } from "../lib/patchEffectiveDates.mjs";
import { RANKED_SEASONS } from "../lib/rankedSeasons.mjs";
import { buildTrendEvents, validEventDate } from "../lib/trendEvents.mjs";
import { setCors } from "./utils/cors.js";

async function loadPatches() {
  const rows = await db.select({
    patchVersion: patchNotes.patchVersion, locale: patchNotes.locale, sourceUrl: patchNotes.sourceUrl,
    // JSON extraction also works during rollout, before the date migration.
    // Unknown effective dates stay unknown; publishedAt is never substituted.
    effectiveDate: sql`to_jsonb(${patchNotes})->>'effective_date'`,
    effectiveRegion: sql`to_jsonb(${patchNotes})->>'effective_region'`,
    effectiveDateSourceUrl: sql`to_jsonb(${patchNotes})->>'effective_date_source_url'`,
  }).from(patchNotes).where(isNotNull(patchNotes.parsedPayload));
  return rows.map((row) => {
    const fallback = getPatchEffectiveDateMetadata(row.patchVersion);
    return row.effectiveDate ? row : { ...row, ...fallback };
  });
}

async function loadChanges(slug, versions) {
  if (!versions.length) return [];
  const [rows, championRows] = await Promise.all([
    db.select().from(patchNoteChanges).where(and(
      inArray(patchNoteChanges.patchVersion, versions),
      eq(patchNoteChanges.entityKind, "champion"),
      eq(patchNoteChanges.entitySlug, slug),
    )).orderBy(patchNoteChanges.ordinal),
    db.select({ icon: champions.icon }).from(champions).where(eq(champions.slug, slug)).limit(1),
  ]);
  const icon = championRows[0]?.icon;
  return icon ? rows.map((row) => ({ ...row, imageUrl: buildPublicIconPath(slug, icon) })) : rows;
}

export default async function handler(req, res) {
  setCors(req, res);
  if (req.method === "OPTIONS") return res.status(204).end();
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ error: "Method Not Allowed" });
  const { slug, lane, from, to } = req.query;
  if (typeof slug !== "string" || !/^[a-z0-9-]{1,80}$/.test(slug)
    || !["top", "jungle", "mid", "adc", "support"].includes(lane)
    || !validEventDate(from) || !validEventDate(to) || from > to) {
    return res.status(400).json({ error: "Bad Request" });
  }
  try {
    const patches = await loadPatches();
    const versions = [...new Set(patches.filter((row) => row.effectiveRegion === "CN"
      && validEventDate(row.effectiveDate) && row.effectiveDate >= from && row.effectiveDate <= to)
      .map((row) => row.patchVersion))];
    const changes = await loadChanges(slug, versions);
    const result = buildTrendEvents({ patches, changes, slug, from, to, seasons: RANKED_SEASONS });
    res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=1800");
    return res.status(200).json(result);
  } catch (error) {
    console.error("[wr-api] /api/trend-events error:", error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
}
