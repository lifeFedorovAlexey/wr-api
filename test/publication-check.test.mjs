import test from "node:test";
import assert from "node:assert/strict";
import { publicationKey, waitForPublication } from "../lib/publicationCheck.mjs";

const site = "https://example.org/winrates";
const data = { statsDate: "2026-12-22", updatedAt: "2026-12-23T17:17:17Z" };
const stale = { ...data, updatedAt: "2026-12-23T16:17:17Z" };

test("waits for the right publication even with identical source dates", async () => {
  let waits = 0;
  const key = await waitForPublication(site, {
    read: url => url.pathname === "/public-data/api/updated-at" && !waits ? stale : data,
    sleep: () => { waits++; }, attempts: 2,
  });
  assert.equal(key, publicationKey(data));
  assert.equal(waits, 1);
});

test("missing and stale publications fail the verification", async () => {
  assert.throws(() => publicationKey({}), /Invalid/);
  await assert.rejects(waitForPublication(site, {
    read: url => url.pathname.startsWith("/public-data/") ? stale : data, attempts: 1,
  }), /still differs/);
});
