[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126/bisnanjp01-spec/diff-speed-01-run-20261126-entry/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126/bisnanjp01-spec/diff-speed-01-run-20261126-entry/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

# Fast exact drop-in for makefun-diff 1.0.0

`run(input)` returns makefun-diff's patch of `{ old, new }` as one JSON string,
byte-identical to the reference on every input — and several times faster.

## How it is faster

The reference spends its time on two things: building a linked path object
for every step of Myers's search, and comparing lines as strings at every
step of every snake. This entry keeps the exact same search and the exact
same tie-break (a deletion wins a tie with an insertion, no move past either
text's end, no edge diagonal pruned), but:

- every distinct line is interned once to a small integer id, so the millions
  of line comparisons inside the search are integer comparisons;
- the search keeps one compact `Int32Array` row per edit distance instead of
  a path object per diagonal, and that row doubles as the backtrack trace,
  so the edit script is recovered by walking the rows back from the first
  path to reach both ends;
- most of the search never runs at all: the problem is split at anchors —
  maximal runs of lines that occur exactly once in each text and run
  consecutively in both — and each segment between anchors is solved
  separately. An anchor is kept only when it is strictly monotone with the
  anchors before it and its phase sits close to the local phase, estimated
  as the median phase of nearby candidate runs (the true phase wanders as
  the edits accumulate, so a straight interpolation from the start cannot
  predict it; the median tracks it, and a run inside a moved block is a
  lone outlier against it). Dropping a genuine anchor is always safe: its
  segment just grows and is still solved exactly;
- the patch is rendered without building a string per line: the op and the
  line go into the output array as separate pieces and are joined once.

Locally (CPU time, medians of 5 runs on the kit's practice set) this entry
answers a case in 55–95 ms against the reference's 240–315 ms — about
3.5× faster on the set as a whole.

Nothing is cached from one case to the next; each call builds its own tables.

## Layout

- `solve.js` — the entry: `run(input)`.
- `main.ts` — the driver the harness runs: reads `/input/cases.json`,
  answers each case with `run`, writes `/output/answers.json`.
- `package.json` — `{"type": "module"}`.

## Check

Run the entry on the kit's practice set and compare with the reference
answers in `practice/reference/expected.json`; every case must match
byte for byte before speed counts.
