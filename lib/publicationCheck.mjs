import { setTimeout as delay } from "node:timers/promises";

export function publicationKey(marker) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(marker?.statsDate) ||
      typeof marker.updatedAt !== "string" || !Number.isFinite(Date.parse(marker.updatedAt))) {
    throw new Error("Invalid statistics publication marker");
  }
  return marker.statsDate + "/" + Date.parse(marker.updatedAt);
}

async function readMarker(url) {
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("Statistics marker HTTP " + response.status);
  return response.json();
}

export async function waitForPublication(site, { read = readMarker, sleep = delay, attempts = 31 } = {}) {
  for (let i = 0; i < attempts; i++) {
    const [source, published] = await Promise.all(
      ["/wr-api/api/updated-at", "/public-data/api/updated-at"].map(path => read(new URL(path, site))),
    );
    const key = publicationKey(source);
    if (key === publicationKey(published)) return key;
    if (i + 1 < attempts) await sleep(60000);
  }
  throw new Error("Public snapshot still differs from the latest import");
}
