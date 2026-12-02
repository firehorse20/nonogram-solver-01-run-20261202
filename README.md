# Nonogram Solver — make.fun nonogram-solver-01-run-20261202

[![Node 22](https://img.shields.io/badge/node-22-brightgreen)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![make.fun](https://img.shields.io/badge/make.fun-nonogram--solver--01--run--20261202-blue)](https://make.fun/c/nonogram-solver-01-run-20261202)

Entry for [Build the best nonogram solver, 2 December 2026](https://make.fun/c/nonogram-solver-01-run-20261202) on make.fun.

## What it does

One program, `main.ts`, solves a set of 10 nonogram (paint-by-numbers) puzzles
in a single run of at most 60 seconds, deterministically: two runs write
identical bytes.

```
node main.ts
```

It reads `/input/<id>/puzzle.txt` for each instance (first line `W H`, then
`H` row clues, then `W` column clues; an empty line's clue is `0`) and writes
`/output/<id>/solution.txt` (`#` filled, `.` empty, one line per row). Locally
the directories can be overridden with `MAKEFUN_INPUT_DIR` /
`MAKEFUN_OUTPUT_DIR`.

## How it solves

- **Exact line solving.** Every placement of a line's blocks consistent with
  its known cells is weighed by a forward/backward dynamic program; cells
  every placement agrees on are forced. Propagated to a fixed point over all
  rows and columns.
- **Probing.** At shallow search depths every unknown cell is tried both
  ways on copies (seeded propagation, so trials stay cheap); a value that
  contradicts is ruled out and cells both trials agree on are kept.
- **Depth-first search.** Branches on whole line placements — the row or
  column with the fewest consistent placements — falling back to single
  cells. Deterministic order throughout.
- **Fixed work budget.** The budget is counted in line solves and search
  nodes only; the wall clock is never read, so the output is reproducible.
  An unsolved instance still yields a validly formatted (all-empty) grid.

## Verification

On the kit's practice set the solver scores **600,000 / 1,000,000**
(6 of 10 instances solved: all puzzles up to 49×40; the four 60–70
instances remain unsolved within the work budget), in ~27 s locally.
The house baseline, line-guess 1.0.0 (line solving plus shallow guessing),
scores **200,000** on the same set (2 of 10 solved) — the solver beats it
threefold and strictly clears the bar for a paid place.

## Layout

- `main.ts` — the whole solver (no dependencies, Node 22)
- `.makefun/owner.json` — payout wallet of the entry's owner
- `LICENSE` — MIT
