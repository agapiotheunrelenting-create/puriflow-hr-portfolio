// Known solutions to Pipe Master's twelve stages, for the tests (never sent to the phone).
import type { Kind, Move } from "../../../shared/pipe-master.js";
import { pipeStage } from "../../../shared/pipe-master-stages.js";

export const s = (n: number) => pipeStage(n)!;
export const cell = (n: number, x: number, y: number) => y * s(n).cols + x;
export const turn = (n: number, x: number, y: number, times = 1): Move[] => Array.from({ length: times }, () => ({ t: "turn", cell: cell(n, x, y) }));
export const place = (n: number, kind: Kind, x: number, y: number, turns = 0): Move[] => [{ t: "place", cell: cell(n, x, y), kind }, ...turn(n, x, y, turns)];
export const toggle = (n: number, x: number, y: number): Move => ({ t: "toggle", cell: cell(n, x, y) });
export const swap = (n: number, x: number, y: number): Move => ({ t: "swap", cell: cell(n, x, y) });
export const lift = (n: number, x: number, y: number): Move => ({ t: "lift", cell: cell(n, x, y) });

export const SOLUTIONS: Record<number, Move[]> = {
  1: [...turn(1, 1, 1), ...turn(1, 2, 1, 2), ...turn(1, 2, 2, 3)],
  2: [...place(2, "elbow", 2, 2, 3), ...place(2, "straight", 2, 1), ...place(2, "elbow", 2, 0, 1)],
  3: [...turn(3, 1, 2), ...turn(3, 2, 2, 2), toggle(3, 2, 1), toggle(3, 3, 2)],
  4: [
    ...place(4, "elbow", 1, 2, 3),
    ...place(4, "straight", 1, 1),
    ...place(4, "elbow", 1, 0, 1),
    ...turn(4, 2, 0, 2),
    ...place(4, "elbow", 3, 0, 2),
    ...place(4, "straight", 3, 1),
    ...place(4, "elbow", 3, 2),
  ],
  5: [...place(5, "sediment", 1, 0), ...place(5, "gac", 2, 0), ...place(5, "carbon", 3, 1, 1), ...place(5, "straight", 2, 2, 1), ...place(5, "straight", 1, 2, 1)],
  6: [...place(6, "elbow", 4, 1, 2), ...place(6, "membrane", 4, 2, 1), ...place(6, "post", 4, 3, 1)],
  7: [toggle(7, 1, 0), swap(7, 2, 0), swap(7, 3, 6)],
  8: [
    ...place(8, "elbow", 3, 1, 1),
    ...place(8, "straight", 3, 2),
    ...place(8, "elbow", 3, 3, 3),
    ...place(8, "straight", 2, 3, 1),
    ...place(8, "straight", 1, 3, 1),
    ...place(8, "post", 4, 2, 1),
    ...place(8, "elbow", 4, 3),
  ],
  9: [swap(9, 2, 0)],
  10: [
    toggle(10, 1, 0),
    ...place(10, "sediment", 2, 0),
    ...place(10, "gac", 3, 0),
    ...place(10, "carbon", 4, 0),
    ...place(10, "membrane", 5, 1, 1),
    ...place(10, "straight", 4, 1, 1),
    ...place(10, "tank", 5, 2, 1),
    ...place(10, "post", 5, 3, 1),
    ...place(10, "elbow", 5, 4, 3),
  ],
  11: [
    ...turn(11, 4, 4, 2),
    toggle(11, 3, 4),
    toggle(11, 5, 5),
    swap(11, 2, 4),
    ...place(11, "straight", 3, 1, 1),
    ...place(11, "straight", 2, 1, 1),
    ...place(11, "straight", 1, 1, 1),
  ],
  12: [
    toggle(12, 1, 0),
    lift(12, 2, 0),
    lift(12, 3, 0),
    ...place(12, "sediment", 2, 0),
    ...place(12, "gac", 3, 0),
    ...turn(12, 4, 0, 2),
    lift(12, 5, 2),
    ...place(12, "tank", 5, 2, 1),
    swap(12, 5, 4),
    ...place(12, "straight", 4, 1, 1),
    ...place(12, "straight", 3, 1, 1),
    ...place(12, "elbow", 2, 1, 1),
    ...place(12, "straight", 2, 2),
  ],
};
