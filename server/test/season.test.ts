// The Christmas look (the owner, 5 Nov 2026): from 5 November to 26 December, by the date in South Africa.
import { test } from "node:test";
import assert from "node:assert/strict";
import { christmasOn, seasonYear, CROSS_PICTURE } from "../../shared/season.js";

test("on from 5 November to 26 December, by the date in South Africa", () => {
  assert.equal(christmasOn(new Date("2026-11-04T21:59:00Z")), false, "23:59 on 4 Nov in Johannesburg");
  assert.equal(christmasOn(new Date("2026-11-04T22:00:00Z")), true, "midnight on 5 Nov in Johannesburg");
  assert.equal(christmasOn(new Date("2026-12-25T10:00:00Z")), true);
  assert.equal(christmasOn(new Date("2026-12-26T21:59:00Z")), true, "the last minute of 26 Dec");
  assert.equal(christmasOn(new Date("2026-12-26T22:00:00Z")), false, "27 Dec has begun in South Africa, though not in London");
  assert.equal(christmasOn(new Date("2027-01-15T10:00:00Z")), false);
  assert.equal(christmasOn(new Date("2027-07-01T10:00:00Z")), false);
  assert.equal(christmasOn(new Date("2027-11-20T10:00:00Z")), true, "every year");
  assert.equal(seasonYear(new Date("2026-12-31T22:30:00Z")), 2027, "a new year in South Africa");
});

test("the Cross banner keeps its own shape: the picture files are 2000 x 667", async () => {
  const { readFileSync } = await import("node:fs");
  // a WebP file states its size in its first chunk: a lossy frame header ("VP8 ") or the extended header ("VP8X")
  const size = (f: string) => {
    const b = readFileSync(new URL(`../../${f}`, import.meta.url));
    const kind = b.toString("ascii", 12, 16);
    if (kind === "VP8X") return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    assert.equal(kind, "VP8 ", `${f} is a lossy WebP`);
    return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  };
  for (const f of ["web/public/xmas/cross-hr-2.webp", "academy/web/public/xmas/cross-academy-2.webp"]) {
    assert.deepEqual(size(f), [CROSS_PICTURE.w, CROSS_PICTURE.h], f);
  }
});
