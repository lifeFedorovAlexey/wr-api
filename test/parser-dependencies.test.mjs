import test from "node:test";
import assert from "node:assert/strict";
import { load } from "cheerio";

test("Cheerio traverses, filters and serializes with the current DOM libraries", () => {
  const $ = load("<section><p>Alpha</p><p><b>Beta</b></p></section>");
  assert.equal($("section > p").last().find("b").text(), "Beta");
  assert.equal($("section").children().filter(":first").text(), "Alpha");
  assert.equal($("p").last().html(), "<b>Beta</b>");
});
