import test from "node:test";
import assert from "node:assert/strict";
import { guideIndexItem, officialGuideDetail } from "../lib/publicGuide.mjs";

test("guide pages use Riot records without importing archived recommendations", () => {
  const champion = { slug: "ahri", name: "Ahri", roles: ["Mage"], tier: "S", buildCount: 3,
    recommendedRole: "Mid", patch: "old", variants: [{ lane: "mid" }] };
  const summary = guideIndexItem(champion);
  assert.equal(summary.buildCount, 0);
  assert.equal(summary.tier, null);
  const guide = officialGuideDetail(champion, { championTitle: "Fox" },
    [{ name: "Charm", abilitySlug: "charm", orderIndex: 1 }]);
  assert.equal(guide.official.champion.title, "Fox");
  assert.equal(guide.abilitiesRu[0].name, "Charm");
  assert.deepEqual(guide.variants, []);
  assert.equal(guide.metadata.patch, null);
  assert.equal(guide.buildBreakdown, null);
  assert.deepEqual(guide.dictionaries.items, {});
});
