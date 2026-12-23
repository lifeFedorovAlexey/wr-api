import { asc } from "drizzle-orm";

import { db } from "../db/client.js";
import { champions } from "../db/schema.js";
import { filterChampionsForPublicPool } from "../lib/championPublicPool.mjs";
import { guideIndexItem } from "../lib/publicGuide.mjs";
import { setCors } from "./utils/cors.js";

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

  try {
    const fields = typeof req.query.fields === "string" ? req.query.fields.trim() : "";

    const rows = filterChampionsForPublicPool(
      await db.select().from(champions).orderBy(asc(champions.name)),
    );

    if (fields === "slug") {
      setPublicCache(res, { sMaxAge: 3600, swr: 21600 });
      return res.status(200).json(rows.map((row) => row.slug).filter(Boolean));
    }

    const items = rows.map((row) => guideIndexItem(row, req.query.lang || "ru_ru"));

    setPublicCache(res, { sMaxAge: 3600, swr: 21600 });
    return res.status(200).json({
      count: items.length,
      items,
    });
  } catch (error) {
    console.error("[wr-api] /api/guides error:", error);
    setNoStore(res);
    return res.status(500).json({ error: "Internal Server Error" });
  }
}
