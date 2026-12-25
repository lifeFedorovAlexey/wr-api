import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";

import { canonicalizeGuideCaptureRowsForPublicPool, projectGuideCaptureSnapshot } from "../lib/guideCaptureArchive.mjs";

test("guide capture archive canonicalizes aliases and filters outside the public pool", () => {
  const result = canonicalizeGuideCaptureRowsForPublicPool(
    [
      { guideSlug: "monkeyking", role: "solo", payload: {} },
      { guideSlug: "ahri", role: "mid", payload: {} },
      { guideSlug: "not-a-champion", role: "jungle", payload: {} },
    ],
    [
      { slug: "wukong", name: "Wukong", nameLocalizations: { ru_ru: "Вуконг", en_us: "Wukong" } },
      { slug: "ahri", name: "Ahri", nameLocalizations: { ru_ru: "", en_us: "" } },
    ],
  );

  assert.deepEqual(result.rows.map((row) => row.guideSlug), ["wukong"]);
  assert.equal(result.publicChampions.get("wukong").nameLocalizations.ru_ru, "Вуконг");
  assert.equal(result.publicChampions.has("ahri"), false);
});
test("guide capture projection keeps the exact 6 item, 5 rune, and 2 spell slots", async () => {
  const assetsDir = await mkdtemp(path.join(os.tmpdir(), "wr-guide-capture-"));
  const priorAssetsDir = process.env.GUIDE_ASSETS_DIR;
  process.env.GUIDE_ASSETS_DIR = assetsDir;

  try {
    const kinds = [
      ["item", 6],
      ["rune", 5],
      ["summonerspell", 2],
    ];
    const verifiedMappings = [];
    const slots = {};

    for (const [kind, total] of kinds) {
      slots[kind] = Array.from({ length: total }, (_, index) => ({ state: "candidate", id: `${kind}-${index + 1}` }));
      for (let slot = 1; slot <= total; slot += 1) {
        const id = `${kind}-${slot}`;
        const assetKey = `guide-${kind}-${id}-image`;
        await writeFile(path.join(assetsDir, `${assetKey}.png`), "image");
        verifiedMappings.push({
          tab: "popular",
          place: 1,
          kind,
          slot,
          id,
          label: id,
          imageUrl: null,
          localAsset: `${assetKey}.png`,
          provenance: "visual review",
        });
      }
    }

    const snapshot = projectGuideCaptureSnapshot({
      guideSlug: "gwen",
      role: "solo",
      recordStatus: "HOLD",
      payload: {
        groups: [{
          tab: "popular",
          rows: [{ place: 1, item: slots.item, rune: slots.rune, summonerspell: slots.summonerspell }],
        }],
      },
      verifiedMappings,
    });

    const build = snapshot.groups[0].rows[0];
    assert.deepEqual(build.itemSlots, { candidates: 6, total: 6 });
    assert.deepEqual(build.runeSlots, { candidates: 5, total: 5 });
    assert.deepEqual(build.summonerSpellSlots, { candidates: 2, total: 2 });
    assert.deepEqual(
      Object.fromEntries(kinds.map(([kind]) => [kind, build.verifiedIcons.filter((icon) => icon.kind === kind).length])),
      { item: 6, rune: 5, summonerspell: 2 },
    );
    assert.ok(build.verifiedIcons.every((icon) => icon.imageUrl.startsWith("/wr-api/api/assets/guide-")));
  } finally {
    if (priorAssetsDir === undefined) delete process.env.GUIDE_ASSETS_DIR;
    else process.env.GUIDE_ASSETS_DIR = priorAssetsDir;
    await rm(assetsDir, { recursive: true, force: true });
  }
});
