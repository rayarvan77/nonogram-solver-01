// A nonogram solver: one program answers a whole set of ten puzzles in a
// single run, inside the 60 second wall budget, deterministically.
//
// Method
// ------
// * Exact line solving. For every row and column, a forward/backward dynamic
//   program over its clue works out which cells can stay empty and which some
//   block can cover; a cell every placement agrees on is fixed, and a line
//   with no placement at all is a contradiction. Rows and columns are solved
//   round robin, with dirty flags, until nothing moves.
// * Probing. When line solving stalls, every still-unknown cell is tried both
//   ways on a copy; a value that contradicts is ruled out, and cells both
//   trials agree on are kept. Cells on the most constrained lines go first.
// * Search. When probing stalls too, the solver branches on a whole line: the
//   line with the fewest unknown cells, trying each of its placements in turn
//   (or, when a line has too many placements to list, on one cell of it),
//   depth first, propagating after every step.
// * Work budget. Progress is counted in line solves and search nodes, never in
//   wall-clock time, so two runs on the same set write the same bytes. A puzzle
//   that exhausts its budget is answered with its best partial grid, written
//   as '.' for the cells still unknown, so every instance is always answered
//   in the stated format.
//
// Input:  /input/<id>/puzzle.txt (or $MAKEFUN_INPUT_DIR) — "<width> <height>",
//         then one line of block lengths per row, then one per column, "0" for
//         an empty clue.
// Output: /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR) — one line per
//         row of '#' and '.', exactly the puzzle's width.
//
// Node 22, TypeScript with erasable syntax only, no dependencies.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

type Status = 'solved' | 'stuck' | 'contradiction' | 'over';

interface Work {
  solves: number;
  limit: number;
  nodes: number;
  nodeLimit: number;
}

// Scratch space for one line solve, grown on demand. solveLine is never
// re-entered, so a single shared set is enough.
let fwd = new Uint8Array(0);
let bwd = new Uint8Array(0);
let preEmpty = new Int32Array(0);
let preFilled = new Int32Array(0);
let canEmpty = new Uint8Array(0);
let fillMark = new Int32Array(0);

function ensureLineScratch(L: number, k: number): void {
  const needF = (k + 1) * (L + 1);
  if (fwd.length < needF) fwd = new Uint8Array(needF);
  const needB = (k + 1) * (L + 2);
  if (bwd.length < needB) bwd = new Uint8Array(needB);
  if (preEmpty.length < L + 1) {
    preEmpty = new Int32Array(L + 1);
    preFilled = new Int32Array(L + 1);
  }
  if (canEmpty.length < L) canEmpty = new Uint8Array(L);
  if (fillMark.length < L + 1) fillMark = new Int32Array(L + 1);
}

/**
 * Solve one line exactly against its clue. `line` holds UNKNOWN/FILLED/EMPTY;
 * `out` receives the cells every placement consistent with the clue agrees on
 * (UNKNOWN where placements disagree). Returns false on contradiction.
 */
function solveLine(line: Uint8Array, clue: number[], out: Uint8Array): boolean {
  const L = line.length;
  const k = clue.length;
  ensureLineScratch(L, k);
  // The tables' edges are boundary values, not written by the recurrences
  // below: no block fits in zero cells, and no block fits past the last one.
  // Zero them here, or a longer line solved earlier leaves stale 1s behind.
  fwd.fill(0);
  bwd.fill(0);
  preEmpty[0] = 0;
  preFilled[0] = 0;
  for (let i = 0; i < L; i++) {
    preEmpty[i + 1] = preEmpty[i]! + (line[i] === EMPTY ? 1 : 0);
    preFilled[i + 1] = preFilled[i]! + (line[i] === FILLED ? 1 : 0);
  }
  const W = L + 1;
  // fwd[j*W+i]: blocks 0..j-1 fit in cells [0, i).
  for (let i = 0; i <= L; i++) fwd[i] = preFilled[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      if (!ok) {
        const s = i - len;
        if (s >= 0 && preEmpty[i]! - preEmpty[s]! === 0) {
          if (j === 1) ok = fwd[s] === 1;
          else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
        }
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W + L] !== 1) return false;
  const W2 = L + 2;
  // bwd[j*W2+i]: blocks j..k-1 fit in cells [i, L).
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = preFilled[L]! - preFilled[i]! === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      if (!ok) {
        const e = i + len;
        if (e <= L && preEmpty[e]! - preEmpty[i]! === 0) {
          if (j === k - 1) ok = bwd[k * W2 + e] === 1;
          else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        }
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }
  // A cell may stay empty when some split of the blocks fits around it.
  for (let c = 0; c < L; c++) {
    canEmpty[c] = 0;
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  // A cell some block may cover: sweep each block's feasible starts.
  for (let i = 0; i <= L; i++) fillMark[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let s = 0; s + len <= L; s++) {
      if (preEmpty[s + len]! - preEmpty[s]! !== 0) continue;
      let left: boolean;
      if (j === 0) left = fwd[s] === 1;
      else left = s >= 1 && line[s - 1] !== FILLED && fwd[j * W + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      let right: boolean;
      if (j === k - 1) right = bwd[k * W2 + e] === 1;
      else right = e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s] = fillMark[s]! + 1;
      fillMark[e] = fillMark[e]! - 1;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c]!;
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// Line buffers for propagation, shared: propagate is never re-entered.
let rowDirty = new Uint8Array(0);
let colDirty = new Uint8Array(0);
let rowBuf = new Uint8Array(0);
let rowOut = new Uint8Array(0);
let colBuf = new Uint8Array(0);
let colOut = new Uint8Array(0);

function ensurePropScratch(W: number, H: number): void {
  if (rowDirty.length < H) rowDirty = new Uint8Array(H);
  if (colDirty.length < W) colDirty = new Uint8Array(W);
  if (rowBuf.length < W) {
    rowBuf = new Uint8Array(W);
    rowOut = new Uint8Array(W);
  }
  if (colBuf.length < H) {
    colBuf = new Uint8Array(H);
    colOut = new Uint8Array(H);
  }
}

/**
 * Line solving to a fixed point on `grid` (changed in place). With no seeds
 * every line starts dirty; with seeds only the named rows/columns do, which is
 * what trial propagation uses. A seeded line is validated even when it is
 * already full, so a trial that completes a line against its clue is caught.
 */
function propagate(
  p: Puzzle,
  grid: Uint8Array,
  work: Work,
  seedRows: readonly number[] | null = null,
  seedCols: readonly number[] | null = null,
): Status {
  const W = p.width;
  const H = p.height;
  ensurePropScratch(W, H);
  // Views of exactly this puzzle's line lengths: the shared buffers keep the
  // largest size a previous puzzle needed, and solveLine trusts length.
  const rLine = rowBuf.subarray(0, W);
  const rOut = rowOut.subarray(0, W);
  const cLine = colBuf.subarray(0, H);
  const cOut = colOut.subarray(0, H);
  rowDirty.fill(0);
  colDirty.fill(0);
  const rowForce = new Uint8Array(H);
  const colForce = new Uint8Array(W);
  if (seedRows === null) {
    rowDirty.fill(1);
    colDirty.fill(1);
  } else {
    for (const y of seedRows) {
      rowDirty[y] = 1;
      rowForce[y] = 1;
    }
    if (seedCols !== null) {
      for (const x of seedCols) {
        colDirty[x] = 1;
        colForce[x] = 1;
      }
    }
  }
  for (;;) {
    let moved = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      const force = rowForce[y] === 1;
      rowForce[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        const v = grid[y * W + x]!;
        rLine[x] = v;
        if (v === UNKNOWN) unknown++;
      }
      if (unknown === 0 && !force) continue;
      if (++work.solves > work.limit) return 'over';
      if (!solveLine(rLine, p.rows[y]!, rOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rOut[x] !== rLine[x]) {
          grid[y * W + x] = rOut[x]!;
          colDirty[x] = 1;
          moved = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      const force = colForce[x] === 1;
      colForce[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        const v = grid[y * W + x]!;
        cLine[y] = v;
        if (v === UNKNOWN) unknown++;
      }
      if (unknown === 0 && !force) continue;
      if (++work.solves > work.limit) return 'over';
      if (!solveLine(cLine, p.cols[x]!, cOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (cOut[y] !== cLine[y]) {
          grid[y * W + x] = cOut[y]!;
          rowDirty[y] = 1;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(p, grid) ? 'solved' : 'contradiction';
}

/** The block lengths of one line of the grid. */
function lineBlocks(grid: Uint8Array, start: number, len: number, step: number): number[] {
  const out: number[] = [];
  let run = 0;
  for (let i = 0; i < len; i++) {
    if (grid[start + i * step] === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Whether a full grid satisfies every row and column clue. */
function verify(p: Puzzle, grid: Uint8Array): boolean {
  const W = p.width;
  const H = p.height;
  for (let y = 0; y < H; y++) {
    if (!sameClue(lineBlocks(grid, y * W, W, 1), p.rows[y]!)) return false;
  }
  for (let x = 0; x < W; x++) {
    if (!sameClue(lineBlocks(grid, x, H, W), p.cols[x]!)) return false;
  }
  return true;
}

/**
 * Probing on `grid` (changed in place): line solving, then each unknown cell
 * tried filled and empty, most constrained lines first. A value that
 * contradicts is ruled out; cells both trials agree on are kept. Repeats
 * until a full pass moves nothing.
 */
function probe(p: Puzzle, grid: Uint8Array, work: Work): Status {
  const W = p.width;
  const H = p.height;
  let status = propagate(p, grid, work);
  if (status !== 'stuck') return status;
  for (;;) {
    const rowUnk = new Int32Array(H);
    const colUnk = new Int32Array(W);
    const cells: number[] = [];
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (grid[y * W + x] === UNKNOWN) {
          rowUnk[y] = rowUnk[y]! + 1;
          colUnk[x] = colUnk[x]! + 1;
          cells.push(y * W + x);
        }
      }
    }
    if (cells.length === 0) return verify(p, grid) ? 'solved' : 'contradiction';
    cells.sort((a, b) => {
      const sa = Math.min(rowUnk[(a / W) | 0]!, colUnk[a % W]!);
      const sb = Math.min(rowUnk[(b / W) | 0]!, colUnk[b % W]!);
      return sa - sb || a - b;
    });
    let moved = false;
    for (const cell of cells) {
      if (grid[cell] !== UNKNOWN) continue;
      const y = (cell / W) | 0;
      const x = cell % W;
      const trialA = grid.slice();
      trialA[cell] = FILLED;
      const sa = propagate(p, trialA, work, [y], [x]);
      if (sa === 'solved') {
        grid.set(trialA);
        return 'solved';
      }
      if (sa === 'over') return 'over';
      const trialB = grid.slice();
      trialB[cell] = EMPTY;
      const sb = propagate(p, trialB, work, [y], [x]);
      if (sb === 'solved') {
        grid.set(trialB);
        return 'solved';
      }
      if (sb === 'over') return 'over';
      if (sa === 'contradiction' && sb === 'contradiction') return 'contradiction';
      if (sa === 'contradiction' || sb === 'contradiction') {
        grid[cell] = sa === 'contradiction' ? EMPTY : FILLED;
        const s = propagate(p, grid, work, [y], [x]);
        if (s === 'solved') return 'solved';
        if (s !== 'stuck') return s;
        moved = true;
        break;
      }
      // Both trials live: keep the cells they agree on.
      let agreed = false;
      for (const c of cells) {
        if (grid[c] === UNKNOWN && trialA[c] !== UNKNOWN && trialA[c] === trialB[c]) {
          grid[c] = trialA[c]!;
          agreed = true;
        }
      }
      if (agreed) {
        const s = propagate(p, grid, work);
        if (s === 'solved') return 'solved';
        if (s !== 'stuck') return s;
        moved = true;
        break;
      }
    }
    if (!moved) return 'stuck';
  }
}

/**
 * List every placement of `line` against `clue` (a full line of FILLED/EMPTY
 * cells each), or null when there are more than `cap` of them or the listing
 * itself runs too long. A placement must cover every FILLED cell of the line
 * and avoid every EMPTY one.
 */
function enumeratePlacements(line: Uint8Array, clue: number[], cap: number): Uint8Array[] | null {
  const L = line.length;
  const k = clue.length;
  const placements: Uint8Array[] = [];
  const cur = new Uint8Array(L).fill(EMPTY);
  let steps = 0;
  let overflow = false;
  const rec = (j: number, pos: number): void => {
    if (overflow || placements.length > cap) return;
    if (++steps > 200000) {
      overflow = true;
      return;
    }
    if (j === k) {
      for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
      placements.push(cur.slice());
      return;
    }
    const len = clue[j]!;
    let tail = 0;
    for (let t = j + 1; t < k; t++) tail += clue[t]! + 1;
    const lastStart = L - len - tail;
    for (let s = pos; s <= lastStart; s++) {
      if (overflow || placements.length > cap) return;
      let ok = true;
      for (let i = pos; i < s; i++) {
        if (line[i] === FILLED) {
          ok = false;
          break;
        }
      }
      if (!ok) break;
      for (let i = s; i < s + len; i++) {
        if (line[i] === EMPTY) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      for (let i = s; i < s + len; i++) cur[i] = FILLED;
      rec(j + 1, s + len + 1);
      for (let i = s; i < s + len; i++) cur[i] = EMPTY;
      if (line[s] === FILLED) break;
    }
  };
  rec(0, 0);
  if (overflow || placements.length > cap) return null;
  return placements;
}

/**
 * Depth-first search for a solution. At each node the grid is propagated
 * (and probed at the root); then the line with the fewest unknown cells is
 * branched on, placement by placement, or cell by cell when the line has too
 * many placements to list. Returns a solved grid, or null when the tree is
 * exhausted or the work budget runs out.
 */
function search(
  p: Puzzle,
  grid: Uint8Array,
  work: Work,
  depth: number,
  seedRows: readonly number[] | null,
  seedCols: readonly number[] | null,
): Uint8Array | null {
  if (++work.nodes > work.nodeLimit) return null;
  const st = propagate(p, grid, work, seedRows, seedCols);
  if (st === 'solved') return grid;
  if (st !== 'stuck') return null;
  // Probing pays only where propagation is strong: on the 60-70 tier it
  // burns the whole budget without moving a cell, so it is skipped there.
  if (depth === 0 && Math.max(p.width, p.height) <= 50) {
    const ps = probe(p, grid, work);
    if (ps === 'solved') return grid;
    if (ps !== 'stuck') return null;
  }
  const W = p.width;
  const H = p.height;
  let bestIsRow = true;
  let bestIdx = 0;
  let bestUnk = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
    if (n > 0 && n < bestUnk) {
      bestUnk = n;
      bestIsRow = true;
      bestIdx = y;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) n++;
    if (n > 0 && n < bestUnk) {
      bestUnk = n;
      bestIsRow = false;
      bestIdx = x;
    }
  }
  const L = bestIsRow ? W : H;
  const line = new Uint8Array(L);
  if (bestIsRow) {
    for (let x = 0; x < W; x++) line[x] = grid[bestIdx * W + x]!;
  } else {
    for (let y = 0; y < H; y++) line[y] = grid[y * W + bestIdx]!;
  }
  const clue = bestIsRow ? p.rows[bestIdx]! : p.cols[bestIdx]!;
  const placements = enumeratePlacements(line, clue, 48);
  if (placements !== null && placements.length >= 1) {
    for (const pl of placements) {
      const g = grid.slice();
      if (bestIsRow) {
        const changedCols: number[] = [];
        for (let x = 0; x < W; x++) {
          if (g[bestIdx * W + x] !== pl[x]) {
            g[bestIdx * W + x] = pl[x]!;
            changedCols.push(x);
          }
        }
        const r = search(p, g, work, depth + 1, [bestIdx], changedCols);
        if (r) return r;
      } else {
        const changedRows: number[] = [];
        for (let y = 0; y < H; y++) {
          if (g[y * W + bestIdx] !== pl[y]) {
            g[y * W + bestIdx] = pl[y]!;
            changedRows.push(y);
          }
        }
        const r = search(p, g, work, depth + 1, changedRows, [bestIdx]);
        if (r) return r;
      }
      if (work.nodes > work.nodeLimit || work.solves > work.limit) return null;
    }
    return null;
  }
  // Too many placements to list: branch on one cell of the chosen line.
  let cell = -1;
  if (bestIsRow) {
    for (let x = 0; x < W; x++) {
      if (grid[bestIdx * W + x] === UNKNOWN) {
        cell = bestIdx * W + x;
        break;
      }
    }
  } else {
    for (let y = 0; y < H; y++) {
      if (grid[y * W + bestIdx] === UNKNOWN) {
        cell = y * W + bestIdx;
        break;
      }
    }
  }
  if (cell < 0) return null;
  const y = (cell / W) | 0;
  const x = cell % W;
  for (const v of [FILLED, EMPTY]) {
    const g = grid.slice();
    g[cell] = v;
    const r = search(p, g, work, depth + 1, [y], [x]);
    if (r) return r;
    if (work.nodes > work.nodeLimit || work.solves > work.limit) return null;
  }
  return null;
}

/**
 * The work budget for one puzzle, by its size tier. Small puzzles solve in a
 * few hundred line solves, so their cap is generous headroom; medium ones
 * earn a larger cap because probing does real work there; the 60-70 tier gets
 * a small cap on purpose — it does not solve inside any affordable budget, so
 * it must fail fast and leave the wall budget for the rest of the set.
 */
function budgetFor(p: Puzzle): { limit: number; nodeLimit: number } {
  const side = Math.max(p.width, p.height);
  if (side <= 30) return { limit: 60000, nodeLimit: 3000 };
  if (side <= 50) return { limit: 300000, nodeLimit: 8000 };
  return { limit: 100000, nodeLimit: 1500 };
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width: width!,
    height: height!,
    rows: lines.slice(1, 1 + height!).map(clue),
    cols: lines.slice(1 + height!, 1 + height! + width!).map(clue),
  };
}

function gridText(p: Puzzle, grid: Uint8Array): string {
  const lines: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let s = '';
    for (let x = 0; x < p.width; x++) s += grid[y * p.width + x] === FILLED ? '#' : '.';
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

/** Solve one puzzle; an unsolved one keeps its best partial grid. */
function solvePuzzle(p: Puzzle): Uint8Array {
  const budget = budgetFor(p);
  const work: Work = { solves: 0, limit: budget.limit, nodes: 0, nodeLimit: budget.nodeLimit };
  const grid = new Uint8Array(p.width * p.height);
  const st = propagate(p, grid, work);
  if (st === 'solved') return grid;
  if (st === 'stuck') {
    const found = search(p, grid, work, 0, null, null);
    // Never trust a claimed solution without re-checking every clue first:
    // a grid that fails verification is answered with the partial grid
    // instead, which at least stays in the stated format.
    if (found && verify(p, found)) return found;
  }
  return grid;
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function main(): void {
  const ids = readdirSync(INPUT_DIR).sort();
  for (const id of ids) {
    try {
      const text = readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8');
      const p = parsePuzzle(text);
      const grid = solvePuzzle(p);
      mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
      writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(p, grid));
    } catch {
      // A broken instance must not sink the whole set; leave it unanswered.
    }
  }
}

main();
