// Links sent to candidates open the page, never a search (the owner, 15 Oct 2026). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanBaseUrl, testLink } from "../../shared/links.js";

test("the site address is cleaned of anything that would turn a link into a search", () => {
  const good = "https://puriflow-hr.onrender.com";
  for (const raw of [good, `${good}/`, ` ${good} `, `${good}\n`, `\u200B${good}\u200B`, `${good}\u00A0`, `\uFEFF${good}`, "puriflow-hr.onrender.com", `"${good}"`, `<${good}>`])
    assert.equal(cleanBaseUrl(raw), good, JSON.stringify(raw));
  assert.equal(cleanBaseUrl("http://localhost:3340/"), "http://localhost:3340");
  for (const bad of ["", "   ", "not a url", "ftp://files.example.com", "javascript:alert(1)"]) assert.equal(cleanBaseUrl(bad), "", bad);
});

test("a test link is absolute, clean, and uses the fallback when the setting is unusable", () => {
  assert.equal(testLink("https://puriflow-hr.onrender.com\u200B", "h33m-snwl"), "https://puriflow-hr.onrender.com/test/H33M-SNWL");
  assert.equal(testLink("", "H33M-SNWL\u200B ", "https://puriflow-hr.onrender.com/"), "https://puriflow-hr.onrender.com/test/H33M-SNWL");
  const link = testLink("https://puriflow-hr.onrender.com ", "H33M-SNWL");
  assert.doesNotMatch(link, /\s|[\u200B-\u200F\uFEFF]/);
  assert.doesNotThrow(() => new URL(link));
});
