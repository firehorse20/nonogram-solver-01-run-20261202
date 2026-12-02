// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
// Hand-written in session: exact line solving by placement DP, propagation to a
// fixed point (seeded from the lines a branch actually touched, so trials stay
// cheap), probing, and deterministic depth-first search that branches on whole
// line placements (falling back to single cells). Work is budgeted by fixed
// counts only -- the wall clock is never read, so two runs agree byte for
// byte. Node 22, no dependencies, no network, no files outside /bot, /input,
// /output, /tmp.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Line solving: every placement of the clue's blocks consistent with the
// line's known cells, weighed; cells every placement agrees on are forced.
// Returns false when no placement fits (contradiction).
// Scratch buffers are reused across calls (single-threaded) to keep the
// hot loop allocation-free.
// ---------------------------------------------------------------------------

class LineScratch {
  // Sized for lines up to 128 cells and 64 blocks; grown if ever needed.
  emptyBefore = new Int32Array(129);
  filledBefore = new Int32Array(129);
  fwd = new Uint8Array(65 * 129);
  bwd = new Uint8Array(65 * 129);
  canEmpty = new Uint8Array(128);
  fillMark = new Int32Array(129);
}

const scratch = new LineScratch();

function solveLine(line: Int8Array, clue: number[], out: Int8Array): boolean {
  const L = line.length;
  const k = clue.length;
  const { emptyBefore, filledBefore, fwd, bwd, canEmpty, fillMark } = scratch;
  const W1 = L + 1;

  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const hasEmpty = (a: number, b: number): boolean => emptyBefore[b]! - emptyBefore[a]! > 0;
  const hasFilled = (a: number, b: number): boolean => filledBefore[b]! - filledBefore[a]! > 0;

  // fwd[j][i]: blocks 0..j-1 fit inside [0, i). No block fits in an empty
  // prefix, and no block fits in an empty suffix: set those endpoints
  // explicitly, since the scratch buffers are reused across calls.
  for (let i = 0; i <= L; i++) fwd[i] = hasFilled(0, i) ? 0 : 1;
  for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      if (!ok) {
        const s = i - len;
        if (s >= 0 && !hasEmpty(s, i)) {
          if (j === 1) ok = fwd[s] === 1;
          else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
        }
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  // bwd[j][i]: blocks j..k-1 fit inside [i, L).
  for (let i = 0; i <= L; i++) bwd[k * W1 + i] = hasFilled(i, L) ? 0 : 1;
  for (let j = 0; j < k; j++) bwd[j * W1 + L] = 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W1;
    const next = (j + 1) * W1;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      if (!ok) {
        const e = i + len;
        if (e <= L && !hasEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * W1 + e] === 1;
          else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        }
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }

  for (let c = 0; c < L; c++) canEmpty[c] = 0;
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W1 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }

  for (let c = 0; c <= L; c++) fillMark[c] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let s = 0; s + len <= L; s++) {
      if (hasEmpty(s, s + len)) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right =
        j === k - 1
          ? bwd[k * W1 + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * W1 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]!++;
      fillMark[e]!--;
    }
  }

  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c]!;
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? line[c]! : f ? FILLED : EMPTY;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Placement enumeration for one line: all block-start lists consistent with
// the line's known cells, up to `cap` of them (null when there are more).
// ---------------------------------------------------------------------------

function enumPlacements(line: Int8Array, clue: number[], cap: number): number[][] | null {
  const L = line.length;
  const k = clue.length;
  const out: number[][] = [];
  const starts: number[] = new Array(k).fill(0);
  // Minimum span of blocks j..k-1 (blocks plus one separator each, except after the last).
  const minSpan = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) minSpan[j] = minSpan[j + 1]! + clue[j]! + (j + 1 < k ? 1 : 0);

  const rec = (j: number, pos: number): boolean => {
    if (out.length > cap) return false; // over cap: stop, caller sees null
    if (j === k) {
      // Tail must hold no FILLED cell.
      for (let i = pos; i < L; i++) if (line[i] === FILLED) return true;
      out.push(starts.slice());
      return true;
    }
    const len = clue[j]!;
    const lastStart = L - minSpan[j]!;
    for (let s = pos; s <= lastStart; s++) {
      // Gap [pos, s) must hold no FILLED cell.
      let ok = true;
      for (let i = pos; i < s; i++) {
        if (line[i] === FILLED) {
          ok = false;
          break;
        }
      }
      if (!ok) break; // a FILLED cell further right only makes later starts worse
      // Block [s, s+len) must hold no EMPTY cell.
      for (let i = s; i < s + len; i++) {
        if (line[i] === EMPTY) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      // Separator after the block (when another block follows) must not be FILLED.
      if (j + 1 < k && line[s + len] === FILLED) continue;
      starts[j] = s;
      if (!rec(j + 1, s + len + 1)) return false;
    }
    return true;
  };
  rec(0, 0);
  return out.length > cap ? null : out;
}

// ---------------------------------------------------------------------------
// Puzzle + solver
// ---------------------------------------------------------------------------

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

type Status = 'solved' | 'stuck' | 'contradiction';

class Solver {
  // Fixed-count work accounting only; the clock is never read.
  lineSolves = 0;
  nodes = 0;
  workLimit: number;
  private lineBase = 0;
  private nodeBase = 0;
  private puzzleCap = 0;
  // Reused propagation buffers, sized per puzzle in solve().
  private rowDirty = new Uint8Array(0);
  private colDirty = new Uint8Array(0);
  private rowBuf = new Int8Array(0);
  private rowOut = new Int8Array(0);
  private colBuf = new Int8Array(0);
  private colOut = new Int8Array(0);
  private lineBuf = new Int8Array(0);

  constructor(workLimit: number) {
    this.workLimit = workLimit;
  }

  get overBudget(): boolean {
    return (
      this.lineSolves - this.lineBase + (this.nodes - this.nodeBase) * 16 > this.puzzleCap ||
      this.lineSolves + this.nodes * 16 > this.workLimit
    );
  }

  private initBuffers(p: Puzzle): void {
    this.rowDirty = new Uint8Array(p.height);
    this.colDirty = new Uint8Array(p.width);
    this.rowBuf = new Int8Array(p.width);
    this.rowOut = new Int8Array(p.width);
    this.colBuf = new Int8Array(p.height);
    this.colOut = new Int8Array(p.height);
    this.lineBuf = new Int8Array(Math.max(p.width, p.height));
  }

  /**
   * Propagate the grid to a fixed point. Mutates grid. When seedRow/seedCol
   * are given, only those lines start dirty (the caller already settled the
   * rest and changed just that line/cell); otherwise every line starts dirty.
   */
  propagate(p: Puzzle, grid: Int8Array, seedRows: number[] | null = null, seedCols: number[] | null = null): Status {
    const W = p.width;
    const H = p.height;
    const { rowDirty, colDirty, rowBuf, rowOut, colBuf, colOut } = this;
    rowDirty.fill(0);
    colDirty.fill(0);
    if (seedRows === null && seedCols === null) {
      rowDirty.fill(1);
      colDirty.fill(1);
    } else {
      if (seedRows !== null) for (const y of seedRows) rowDirty[y] = 1;
      if (seedCols !== null) for (const x of seedCols) colDirty[x] = 1;
    }
    for (let more = true; more; ) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          rowBuf[x] = grid[y * W + x]!;
          if (rowBuf[x] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++this.lineSolves > this.workLimit) return 'stuck';
        if (!solveLine(rowBuf, p.rows[y]!, rowOut)) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (rowOut[x] !== rowBuf[x]) {
            grid[y * W + x] = rowOut[x]!;
            colDirty[x] = 1;
            more = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          colBuf[y] = grid[y * W + x]!;
          if (colBuf[y] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++this.lineSolves > this.workLimit) return 'stuck';
        if (!solveLine(colBuf, p.cols[x]!, colOut)) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (colOut[y] !== colBuf[y]) {
            grid[y * W + x] = colOut[y]!;
            rowDirty[y] = 1;
            more = true;
          }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return this.verify(p, grid) ? 'solved' : 'contradiction';
  }

  verify(p: Puzzle, grid: Int8Array): boolean {
    const W = p.width;
    const H = p.height;
    const blocks = (cells: Int8Array, n: number): number[] => {
      const out: number[] = [];
      let run = 0;
      for (let i = 0; i < n; i++) {
        if (cells[i] === FILLED) run++;
        else if (run > 0) {
          out.push(run);
          run = 0;
        }
      }
      if (run > 0) out.push(run);
      return out;
    };
    const same = (a: number[], b: number[]): boolean =>
      a.length === b.length && a.every((v, i) => v === b[i]);
    const line = this.lineBuf;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) line[x] = grid[y * W + x]!;
      if (!same(blocks(line, W), p.rows[y]!)) return false;
    }
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) line[y] = grid[y * W + x]!;
      if (!same(blocks(line, H), p.cols[x]!)) return false;
    }
    return true;
  }

  /**
   * One probing pass over a limited set of cells: each tried both ways on
   * copies, seeded from that cell's row and column only; a value that
   * contradicts is ruled out, cells both trials agree on are kept.
   */
  probe(p: Puzzle, grid: Int8Array, maxTrials: number): 'solved' | 'stuck' | 'contradiction' | 'moved' {
    const W = p.width;
    const H = p.height;
    // Unknown cells of the most constrained lines first.
    const lineCells: number[][] = [];
    for (let y = 0; y < H; y++) {
      const cs: number[] = [];
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) cs.push(y * W + x);
      if (cs.length > 0) lineCells.push(cs);
    }
    for (let x = 0; x < W; x++) {
      const cs: number[] = [];
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) cs.push(y * W + x);
      if (cs.length > 0) lineCells.push(cs);
    }
    lineCells.sort((a, b) => a.length - b.length);
    const seen = new Uint8Array(grid.length);
    const cells: number[] = [];
    for (const cs of lineCells) {
      for (const c of cs) {
        if (!seen[c]) {
          seen[c] = 1;
          cells.push(c);
        }
      }
      if (cells.length >= maxTrials) break;
    }
    let moved = false;
    for (const cell of cells.slice(0, maxTrials)) {
      if (grid[cell] !== UNKNOWN) continue;
      if (this.overBudget) return 'stuck';
      const cy = (cell / W) | 0;
      const cx = cell % W;
      const a = grid.slice();
      a[cell] = FILLED;
      const sa = this.propagate(p, a, [cy], [cx]);
      if (sa === 'solved') {
        grid.set(a);
        return 'solved';
      }
      const b = grid.slice();
      b[cell] = EMPTY;
      const sb = this.propagate(p, b, [cy], [cx]);
      if (sb === 'solved') {
        grid.set(b);
        return 'solved';
      }
      if (sa === 'contradiction' && sb === 'contradiction') return 'contradiction';
      if (sa === 'contradiction') {
        grid.set(b);
        moved = true;
      } else if (sb === 'contradiction') {
        grid.set(a);
        moved = true;
      } else {
        let changed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a[i] !== UNKNOWN && a[i] === b[i]) {
            grid[i] = a[i]!;
            changed = true;
          }
        }
        if (changed) {
          moved = true;
          const s = this.propagate(p, grid);
          if (s !== 'stuck') return s;
        }
      }
    }
    return moved ? 'moved' : 'stuck';
  }

  /** Settle a grid: propagate, then probe until nothing moves. */
  settle(p: Puzzle, grid: Int8Array, probeTrials: number): Status {
    let s = this.propagate(p, grid);
    if (s !== 'stuck') return s;
    if (probeTrials <= 0) return 'stuck';
    for (;;) {
      const r = this.probe(p, grid, probeTrials);
      if (r === 'solved' || r === 'contradiction' || r === 'stuck') return r;
      s = this.propagate(p, grid);
      if (s !== 'stuck') return s;
    }
  }

  /** The best branch line: among rows/columns with at most 10 unknown
   *  cells, the one with the fewest consistent placements (at most 32
   *  enumerated; null when there are more). Falls back to the line with the
   *  fewest unknowns when no line qualifies. */
  bestBranchLine(
    p: Puzzle,
    grid: Int8Array,
  ): { isRow: boolean; index: number; placements: number[][] | null; unknown: number } | null {
    const W = p.width;
    const H = p.height;
    const buf = this.lineBuf;
    let best: { isRow: boolean; index: number; placements: number[][] | null; unknown: number } | null = null;
    let bestFew: { isRow: boolean; index: number; unknown: number } | null = null;
    const consider = (isRow: boolean, index: number, clue: number[], len: number): void => {
      let unknown = 0;
      for (let i = 0; i < len; i++) if (buf[i] === UNKNOWN) unknown++;
      if (unknown === 0) return;
      if (bestFew === null || unknown < bestFew.unknown) bestFew = { isRow, index, unknown };
      if (unknown > 10) return;
      if (best !== null && best.placements !== null && unknown >= best.unknown) return;
      const placements = enumPlacements(buf.subarray(0, len), clue, 32);
      if (placements === null) return;
      if (best === null || placements.length < best.placements!.length) {
        best = { isRow, index, placements, unknown };
      }
    };
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) buf[x] = grid[y * W + x]!;
      consider(true, y, p.rows[y]!, W);
      if (best !== null && best.placements!.length <= 2) return best;
    }
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) buf[y] = grid[y * W + x]!;
      consider(false, x, p.cols[x]!, H);
      if (best !== null && best.placements!.length <= 2) return best;
    }
    if (best !== null) return best;
    if (bestFew === null) return null;
    return { isRow: bestFew.isRow, index: bestFew.index, placements: null, unknown: bestFew.unknown };
  }

  /** Apply one placement of a branch line to a grid copy; answers the copy
   *  plus the crossing lines whose cells changed (the propagation seeds). */
  private applyPlacement(
    p: Puzzle,
    grid: Int8Array,
    branch: { isRow: boolean; index: number },
    starts: number[],
  ): { g: Int8Array; seedRows: number[]; seedCols: number[] } {
    const W = p.width;
    const clue = branch.isRow ? p.rows[branch.index]! : p.cols[branch.index]!;
    const len = branch.isRow ? W : p.height;
    const g = grid.slice();
    for (let i = 0; i < len; i++) {
      const cell = branch.isRow ? branch.index * W + i : i * W + branch.index;
      g[cell] = EMPTY;
    }
    for (let j = 0; j < clue.length; j++) {
      for (let t = 0; t < clue[j]!; t++) {
        const i = starts[j]! + t;
        const cell = branch.isRow ? branch.index * W + i : i * W + branch.index;
        g[cell] = FILLED;
      }
    }
    const seedRows: number[] = [];
    const seedCols: number[] = [];
    for (let i = 0; i < len; i++) {
      const cell = branch.isRow ? branch.index * W + i : i * W + branch.index;
      if (g[cell] !== grid[cell]) {
        if (branch.isRow) seedCols.push(i);
        else seedRows.push(i);
      }
    }
    return { g, seedRows, seedCols };
  }

  search(p: Puzzle, grid: Int8Array, depth: number): boolean {
    if (this.overBudget) return false;
    this.nodes++;
    // Probe at shallow depths (every unknown cell, seeded trials); deeper
    // nodes settle by propagation alone, so the search stays fast.
    const status = depth <= 2 ? this.settle(p, grid, Infinity) : this.propagate(p, grid);
    if (status === 'solved') return true;
    if (status === 'contradiction' || this.overBudget) return false;

    const branch = this.bestBranchLine(p, grid);
    const W = p.width;
    if (branch !== null && branch.placements !== null && branch.placements.length > 1) {
      for (const starts of branch.placements) {
        const { g, seedRows, seedCols } = this.applyPlacement(p, grid, branch, starts);
        if (this.searchSeeded(p, g, depth + 1, seedRows, seedCols)) {
          grid.set(g);
          return true;
        }
        if (this.overBudget) return false;
      }
      return false;
    }

    // Fallback: branch on one cell of the most constrained line.
    let cell = -1;
    if (branch !== null) {
      if (branch.isRow) {
        for (let x = 0; x < W; x++) {
          if (grid[branch.index * W + x] === UNKNOWN) {
            cell = branch.index * W + x;
            break;
          }
        }
      } else {
        for (let y = 0; y < p.height; y++) {
          if (grid[y * W + branch.index] === UNKNOWN) {
            cell = y * W + branch.index;
            break;
          }
        }
      }
    } else {
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === UNKNOWN) {
          cell = i;
          break;
        }
      }
    }
    if (cell < 0) return false;
    const cy = (cell / W) | 0;
    const cx = cell % W;
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[cell] = v;
      if (this.searchSeeded(p, g, depth + 1, [cy], [cx])) {
        grid.set(g);
        return true;
      }
      if (this.overBudget) return false;
    }
    return false;
  }

  /** Search from a grid that differs from a settled parent in one seeded
   *  line only: propagate from that seed instead of from scratch. */
  private searchSeeded(p: Puzzle, grid: Int8Array, depth: number, seedRows: number[], seedCols: number[]): boolean {
    if (this.overBudget) return false;
    this.nodes++;
    const status = depth <= 2 ? this.settleSeeded(p, grid, Infinity, seedRows, seedCols) : this.propagate(p, grid, seedRows, seedCols);
    if (status === 'solved') return true;
    if (status === 'contradiction' || this.overBudget) return false;
    // Reuse the unseeded path from here: the grid is settled, branch as usual.
    return this.searchBranch(p, grid, depth);
  }

  private settleSeeded(p: Puzzle, grid: Int8Array, probeTrials: number, seedRows: number[], seedCols: number[]): Status {
    let s = this.propagate(p, grid, seedRows, seedCols);
    if (s !== 'stuck') return s;
    if (probeTrials <= 0) return 'stuck';
    for (;;) {
      const r = this.probe(p, grid, probeTrials);
      if (r === 'solved' || r === 'contradiction' || r === 'stuck') return r;
      s = this.propagate(p, grid);
      if (s !== 'stuck') return s;
    }
  }

  private searchBranch(p: Puzzle, grid: Int8Array, depth: number): boolean {
    const branch = this.bestBranchLine(p, grid);
    const W = p.width;
    if (branch !== null && branch.placements !== null && branch.placements.length > 1) {
      for (const starts of branch.placements) {
        const { g, seedRows, seedCols } = this.applyPlacement(p, grid, branch, starts);
        if (this.searchSeeded(p, g, depth + 1, seedRows, seedCols)) {
          grid.set(g);
          return true;
        }
        if (this.overBudget) return false;
      }
      return false;
    }
    let cell = -1;
    if (branch !== null) {
      if (branch.isRow) {
        for (let x = 0; x < W; x++) {
          if (grid[branch.index * W + x] === UNKNOWN) {
            cell = branch.index * W + x;
            break;
          }
        }
      } else {
        for (let y = 0; y < p.height; y++) {
          if (grid[y * W + branch.index] === UNKNOWN) {
            cell = y * W + branch.index;
            break;
          }
        }
      }
    } else {
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === UNKNOWN) {
          cell = i;
          break;
        }
      }
    }
    if (cell < 0) return false;
    const cy = (cell / W) | 0;
    const cx = cell % W;
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[cell] = v;
      if (this.searchSeeded(p, g, depth + 1, [cy], [cx])) {
        grid.set(g);
        return true;
      }
      if (this.overBudget) return false;
    }
    return false;
  }

  solve(p: Puzzle): { grid: Int8Array; solved: boolean } {
    this.initBuffers(p);
    // One puzzle may not eat the whole set's budget: cap it, and keep the
    // global cap as well (overBudget checks both).
    this.lineBase = this.lineSolves;
    this.nodeBase = this.nodes;
    this.puzzleCap = 250_000;
    const grid = new Int8Array(p.width * p.height);
    const ok = this.search(p, grid, 0);
    return { grid, solved: ok };
  }
}

// ---------------------------------------------------------------------------
// Driver: read every instance, solve, write solution.txt.
// ---------------------------------------------------------------------------

function readPuzzle(text: string): Puzzle {
  const lines = text.split('\n');
  const [width, height] = lines[0]!.trim().split(/\s+/).map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  return {
    width: width!,
    height: height!,
    rows: lines.slice(1, 1 + height!).map(clue),
    cols: lines.slice(1 + height!, 1 + height! + width!).map(clue),
  };
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Fixed work budget for the whole set (line solves + 16 per search node):
// sized so 10 puzzles up to 70x70 finish well inside 60 seconds on one CPU.
// No wall clock is read anywhere.
const TOTAL_WORK = 1_100_000;
const solver = new Solver(TOTAL_WORK);

const ids = readdirSync(INPUT_DIR).sort();
for (const id of ids) {
  const text = readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8');
  const puzzle = readPuzzle(text);
  const before = solver.lineSolves;
  const nodesBefore = solver.nodes;
  const { grid, solved } = solver.solve(puzzle);
  // An unsolved grid still has to be a valid answer file: unknown cells are
  // written empty (scores 0 for that instance, but the format stays valid).
  const lines: string[] = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) {
      row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    }
    lines.push(row);
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), lines.join('\n') + '\n');
  process.stderr.write(
    `${id}: ${puzzle.width}x${puzzle.height} ${solved ? 'SOLVED' : 'UNSOLVED'} lineSolves=${solver.lineSolves - before} nodes=${solver.nodes - nodesBefore}\n`,
  );
}
