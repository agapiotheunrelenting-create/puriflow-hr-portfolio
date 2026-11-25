import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request } from "express";
import { pace } from "../src/pace.js";

test("Pace: a learner sending answers faster than a person could is slowed down; others aren't", () => {
  const mw = pace(3);
  const send = (id: number) => {
    let err: { status?: number } | undefined;
    mw({ learner: { id } } as unknown as Request, {} as never, (e?: unknown) => void (err = e as typeof err));
    return err?.status ?? 200;
  };
  assert.deepEqual([send(1), send(1), send(1), send(1)], [200, 200, 200, 429]);
  assert.equal(send(2), 200, "another learner has their own allowance");
});
