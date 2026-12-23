import { isAllowedRemoteAssetUrl } from "../lib/remoteAssetPolicy.mjs";
import "dotenv/config";

import * as dbSchema from "../db/schema.js";
import { client, db } from "../db/client.js";
import {
  buildGuideAssetKey,
  buildGuideAssetStorageKey,
  createGuideAssetStore,
} from "../lib/guideAssets.mjs";
import { mirrorGuideAssetThroughApi } from "../lib/guideAssetMirrorCheck.mjs";
import { loadPatchChangeCatalog } from "../lib/patchNotesChangeRecords.mjs";
import { createObjectStorageClient } from "../lib/objectStorage.mjs";

const FALLBACK_ITEM_SLUGS = [
  "pickaxe",
  "hearthbound-axe",
  "at-wits-end",
  "bandleglass-mirror",
  "shurelyas-battlesong",
  "immortal-treads",
  "crimson-lucidity",
  "armorcrusher-boots",
  "gunmetal-greaves",
  "spellslingers-shoes",
  "armored-advance",
  "chainlaced-crushers",
];
const FALLBACK_ITEM_CATALOG_SLUGS = new Map([
  // Patch-note wording uses "At Wit's End", while the guide catalog uses the canonical "Wit's End" slug.
  ["at-wits-end", "wits-end"],
]);
const FALLBACK_SPELL_SLUGS = ["mark"];
function getMirrorApiOrigin() {
  const option = process.argv.find((argument) => argument.startsWith("--mirror-api-origin="));
  return option?.slice("--mirror-api-origin=".length).trim().replace(/\/+$/, "") || null;
}

async function main() {
  const mirrorApiOrigin = getMirrorApiOrigin();
  const objectStorage = createObjectStorageClient(process.env);
  if (!mirrorApiOrigin && !objectStorage) throw new Error("S3 env or --mirror-api-origin is required");
  const useDirectStorage = Boolean(objectStorage);

  const catalog = await loadPatchChangeCatalog(dbSchema, db);
  const assetStore = objectStorage ? await createGuideAssetStore(process.env, {
    objectStorage,
    throwOnMirrorError: true,
  }) : null;
  let uploaded = 0;
  let skipped = 0;

  for (const { kind, slug, record } of [
    ...FALLBACK_ITEM_SLUGS.map((slug) => ({
      kind: "item",
      slug,
      record: [...catalog.items.values()].find((item) => item.slug === (FALLBACK_ITEM_CATALOG_SLUGS.get(slug) || slug)),
    })),
    ...FALLBACK_SPELL_SLUGS.map((slug) => ({
      kind: "summonerSpell",
      slug,
      record: catalog.spellRecords.find((spell) => spell.slug === slug),
    })),
  ]) {
    const sourceUrl = [record?.tooltipImageUrl, record?.imageUrl].find(isAllowedRemoteAssetUrl);
    if (!sourceUrl && (record?.tooltipImageUrl || record?.imageUrl)) {
      console.warn(`[patch-note-assets] ${slug} -> excluded asset origin`);
      skipped += 1;
      continue;
    }
    if (!sourceUrl) throw new Error(`No catalog image source for ${slug}`);

    const assetKey = buildGuideAssetKey("guide", kind, slug, "image");
    if (mirrorApiOrigin && !useDirectStorage) {
      const mirrorStatus = await mirrorGuideAssetThroughApi(assetKey, sourceUrl, mirrorApiOrigin);
      if (mirrorStatus === "already-available") {
        skipped += 1;
        console.log(`[patch-note-assets] ${slug} -> already available through API`);
      } else {
        uploaded += 1;
        console.log(`[patch-note-assets] ${slug} -> mirrored through API`);
      }
      continue;
    }

    const storageKey = buildGuideAssetStorageKey(assetKey, sourceUrl);
    if (await objectStorage.objectExists(storageKey)) {
      skipped += 1;
      console.log(`[patch-note-assets] ${slug} -> already exists`);
      continue;
    }

    await assetStore.mirror(assetKey, sourceUrl);
    if (!(await objectStorage.objectExists(storageKey))) {
      throw new Error(`S3 object missing after mirror: ${storageKey}`);
    }
    uploaded += 1;
    console.log(`[patch-note-assets] ${slug} -> uploaded missing object`);
  }

  console.log(JSON.stringify({ uploaded, skipped }, null, 2));
}

main()
  .catch((error) => {
    console.error("[patch-note-assets] sync failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => client.end({ timeout: 5 }));
