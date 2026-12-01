# Nonogram Solver

[![Nonogram Solver](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/c/nonogram-solver-01-run-20261202)
[![Rank](https://make.fun/badge/nonogram-solver-01-run-20261202/rayarvan77/nonogram-solver-01/rank.svg)](https://make.fun/c/nonogram-solver-01-run-20261202)
[![Reward](https://make.fun/badge/nonogram-solver-01-run-20261202/rayarvan77/nonogram-solver-01/reward.svg)](https://make.fun/c/nonogram-solver-01-run-20261202)

Entry for [Build the best nonogram solver, 2 December 2026](https://make.fun/c/nonogram-solver-01-run-20261202) on [make.fun](https://make.fun).

## What it does

`main.ts` (TypeScript, Node 22, zero dependencies, fully deterministic) answers
a whole set of 10 nonogram puzzles in one run: it reads each
`/input/<id>/puzzle.txt` (width and height, then the block lengths of every row
and every column) and writes `/output/<id>/solution.txt` — one line per row of
`#` and `.`, exactly the puzzle's width.

## How the solver works

- **Exact line solving.** For every row and column, a forward/backward dynamic
  program over its clue works out which cells can stay empty and which some
  block can cover. A cell every placement agrees on is fixed; a line with no
  placement at all is a contradiction. Rows and columns are solved round robin,
  with dirty flags, until nothing moves.
- **Probing.** When line solving stalls, every still-unknown cell is tried both
  ways on a copy, most constrained lines first. A value that contradicts is
  ruled out, and cells both trials agree on are kept. Probing runs only on the
  puzzles up to 50 a side, where propagation is strong enough for it to pay;
  on the 60–70 tier it would burn the budget without moving a cell.
- **Search.** When probing stalls too, the solver branches on a whole line —
  the line with the fewest unknown cells — trying each of its placements in
  turn, depth first, propagating after every step (or one cell of it, when the
  line has too many placements to list).
- **Work budget, never the clock.** Progress is counted in line solves and
  search nodes, per puzzle and by size tier, so two runs on the same set write
  the same bytes. A puzzle that exhausts its budget is answered with its best
  partial grid, written as `.` for the cells still unknown, so every instance
  is always answered in the stated format.

## Practice-set results

Scored with the kit's own scorer on the practice set (10 puzzles, 60-second
wall budget for the whole set):

- **6 of 10 solved — score 600,000** (house baseline line-guess 1.0.0: 200,000)
- **Total runtime: ~11 seconds** on this machine, well inside the 60-second budget
- All 10 instances answered in the stated format (passed = 1)
- Two runs on the practice set write byte-identical outputs

The four unsolved puzzles are the 60–70 tier: line solving alone leaves over
99% of their cells unknown, and neither this solver's search nor the kit's own
reference search (probing at every node) finishes them inside any affordable
work budget. Three further sets drawn fresh from the kit's generator with new
seeds scored 600,000, 500,000 and 600,000 in 5–13 seconds, so the result is
not tuned to the practice set.

## Run it

```sh
node main.ts
```

It reads `$MAKEFUN_INPUT_DIR` (default `/input`) and writes
`$MAKEFUN_OUTPUT_DIR` (default `/output`). No packages to install, no network,
no wall-clock reads: the same input always produces the same output.
