// Fast exact drop-in for makefun-diff 1.0.0.
//
// run(input) returns makefun-diff's patch of input { old, new } as one JSON
// string: the same answer, byte for byte, on every input. The method:
//
//   1. Split both texts into lines (after every "\n"; a last line with no
//      "\n" is a line too) and intern every distinct line to a small integer
//      id with one shared map, so line equality becomes integer equality.
//      A line's id carries its ending: id = base * 2 + (ends in "\n" ? 1 : 0).
//   2. Keep the common prefix of lines, then the common suffix of the lines
//      left, exactly as the reference does.
//   3. Between them, split the problem at anchors: maximal runs of lines
//      that occur exactly once in each middle and run consecutively in both
//      texts. A run is kept as an anchor only when it is strictly monotone
//      with the anchors before it and its phase (x - y) sits close to the
//      local phase, estimated as the median phase of nearby candidate runs
//      (the true phase wanders as the edits accumulate, so a straight
//      interpolation from the start cannot predict it; the median tracks
//      it, and a run inside a moved block is a lone outlier against it).
//      Each segment between anchors is then solved exactly, by Myers's
//      greedy search on the id arrays with a compact row per edit distance
//      (one Int32Array per d, kept as the backtrack trace), the reference's
//      own rules: on each diagonal keep the path reaching furthest into the
//      old text, a deletion wins a tie with an insertion, no move past
//      either text's end, no edge diagonal pruned, and every run of equal
//      lines followed as far as it goes. Dropping a genuine anchor is
//      always safe: its segment just grows and is still solved exactly.
//   4. Walk each trace back from the first path to reach both ends to get
//      the edit script, then render the patch with 3 lines of context and
//      hunks merged across at most 6 kept lines, deletions before
//      insertions inside a change run.
//
// Nothing is cached from one case to the next: every call builds its own
// map and tables. No dependencies, no I/O, no network.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const MIN_LEN = 6;
const MEDIAN_WINDOW = 500;
const MEDIAN_TOL = 16;

/** Split a text the way the reference does and intern its lines. */
function internLines(text, map, next) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const n = parts[last] !== '' ? parts.length : last;
  const ids = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const p = parts[i];
    let id = map.get(p);
    if (id === undefined) {
      id = next.value;
      next.value = id + 1;
      map.set(p, id);
    }
    ids[i] = id * 2 + (i < last ? 1 : 0);
  }
  return { ids, parts, last, n };
}

/**
 * The edit runs of the middles A (length N) and B (length M), as
 * [{ kind, count }] in order, by the reference's greedy search.
 * A and B are Int32Array views of the interned line ids.
 */
function editRuns(A, B, N, M) {
  const kStar = N - M;
  // d = 0: the snake from (0, 0).
  let x = 0;
  while (x < N && x < M && A[x] === B[x]) x++;
  const trace = [new Int32Array([x])];
  if (x >= N && x >= M) return x > 0 ? [{ kind: KEEP, count: x }] : [];
  const maxD = N + M;
  let D = -1;
  for (let d = 1; d <= maxD; d++) {
    const cur = new Int32Array(2 * d + 1);
    const prev = trace[d - 1];
    {
      const insX = prev[0];
      if (insX >= 0 && insX + d - 1 < M) {
        let xx = insX, yy = xx + d;
        while (xx < N && yy < M && A[xx] === B[yy]) { xx++; yy++; }
        cur[0] = xx;
        if (kStar === -d && xx >= N) { D = d; trace.push(cur); break; }
      } else cur[0] = -1;
    }
    let delX = prev[0];
    for (let k = -d + 2; k <= d - 2; k += 2) {
      const insX = prev[k + d];
      const delC = delX >= 0 && delX < N ? delX + 1 : -1;
      const insC = insX >= 0 && insX - k - 1 < M ? insX : -1;
      let xx = delC >= insC ? delC : insC;
      if (xx < 0) cur[k + d] = -1;
      else {
        let yy = xx - k;
        while (xx < N && yy < M && A[xx] === B[yy]) { xx++; yy++; }
        cur[k + d] = xx;
        if (k === kStar && xx >= N) { D = d; trace.push(cur); break; }
      }
      delX = insX;
    }
    if (D >= 0) break;
    {
      const dlX = prev[2 * d - 2];
      if (dlX >= 0 && dlX < N) {
        let xx = dlX + 1, yy = xx - d;
        while (xx < N && yy < M && A[xx] === B[yy]) { xx++; yy++; }
        cur[2 * d] = xx;
        if (kStar === d && xx >= N) D = d;
      } else cur[2 * d] = -1;
    }
    trace.push(cur);
    if (D >= 0) break;
  }
  if (D < 0) throw new Error('no D');
  const rev = [];
  let cx = N, ck = kStar;
  for (let d = D; d >= 1; d--) {
    const row = trace[d - 1];
    const delX = ck + d - 2 >= 0 && ck + d - 2 < row.length ? row[ck + d - 2] : -1;
    const insX = ck + d >= 0 && ck + d < row.length ? row[ck + d] : -1;
    const delC = delX >= 0 && delX < N ? delX + 1 : -1;
    const insC = insX >= 0 && insX - ck - 1 < M ? insX : -1;
    if (delC < 0 && insC < 0) throw new Error('backtrack lost path');
    let prevX, op;
    if (delC >= insC) { prevX = delC; op = DELETE; ck = ck - 1; }
    else { prevX = insC; op = INSERT; ck = ck + 1; }
    const keep = cx - prevX;
    if (keep > 0) rev.push({ kind: KEEP, count: keep });
    rev.push({ kind: op, count: 1 });
    cx = delC >= insC ? delX : insX;
  }
  if (cx > 0) rev.push({ kind: KEEP, count: cx });
  rev.reverse();
  const runs = [];
  for (const r of rev) {
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/**
 * Maximal runs of lines that occur exactly once in each middle and run
 * consecutively in both texts, as [{ x, y, len }] in old-text order.
 */
function rawRuns(A, B, N, M, nextId) {
  const SZ = 2 * nextId + 2;
  const countA = new Int32Array(SZ);
  const countB = new Int32Array(SZ);
  for (let i = 0; i < N; i++) countA[A[i]]++;
  for (let j = 0; j < M; j++) countB[B[j]]++;
  const bPos = new Int32Array(SZ).fill(-1);
  for (let j = 0; j < M; j++) {
    const f = B[j];
    if (countA[f] === 1 && countB[f] === 1) bPos[f] = j;
  }
  const runs = [];
  let i = 0;
  while (i < N) {
    const y0 = bPos[A[i]];
    if (y0 < 0) { i++; continue; }
    let len = 1;
    while (i + len < N && bPos[A[i + len]] === y0 + len) len++;
    runs.push({ x: i, y: y0, len });
    i += len;
  }
  return runs;
}

/**
 * Keep the anchor runs: length at least MIN_LEN, strictly monotone in both
 * texts (a run overlapping the last kept run is dropped unless it is
 * longer, in which case it displaces it), phase-consistent with the
 * previous kept anchor, and within MEDIAN_TOL of the median phase of the
 * candidate runs within MEDIAN_WINDOW lines (a straight interpolation
 * cannot track the phase's wander; the median can, and a run inside a
 * moved block is a lone outlier against it). Where the window holds fewer
 * than 5 candidates the straight interpolation toward the end point is
 * used instead, so the tail stays guarded.
 */
function filterRuns(runs, N, M) {
  const long = runs.filter((r) => r.len >= MIN_LEN);
  const mono = [];
  for (const r of long) {
    let cur = r;
    for (;;) {
      const p = mono.length ? mono[mono.length - 1] : null;
      if (!p || (cur.x >= p.x + p.len && cur.y >= p.y + p.len)) { mono.push(cur); break; }
      if (cur.len > p.len) { mono.pop(); continue; }
      break;
    }
  }
  const ks = mono.map((r) => r.x - r.y);
  const med = new Array(mono.length);
  const winCount = new Array(mono.length);
  let lo = 0, hi = 0;
  for (let i = 0; i < mono.length; i++) {
    const x = mono[i].x;
    while (mono[lo].x < x - MEDIAN_WINDOW) lo++;
    if (hi < i) hi = i;
    while (hi + 1 < mono.length && mono[hi + 1].x <= x + MEDIAN_WINDOW) hi++;
    const win = ks.slice(lo, hi + 1).sort((a, b) => a - b);
    med[i] = win[Math.floor(win.length / 2)];
    winCount[i] = hi - lo + 1;
  }
  const kStar = N - M;
  const kept = [];
  for (let i = 0; i < mono.length; i++) {
    const r = mono[i];
    const k = ks[i];
    const prev = kept.length ? kept[kept.length - 1] : null;
    const px = prev ? prev.x + prev.len : 0;
    const pk = prev ? prev.x - prev.y : 0;
    const gap = r.x - px;
    if (prev && Math.abs(k - pk) > Math.min(8 + gap / 25, 45)) continue;
    if (winCount[i] >= 5) {
      if (Math.abs(k - med[i]) > MEDIAN_TOL) continue;
    } else {
      const span = N - px;
      const kExp = span > 0 ? pk + ((kStar - pk) * (r.x - px)) / span : kStar;
      if (Math.abs(k - kExp) > Math.min(8 + gap / 100, 20)) continue;
    }
    kept.push(r);
  }
  return kept;
}

/** Split the middles at the anchors and solve each segment exactly. */
function anchorSplit(A, B, N, M, nextId) {
  const anchors = filterRuns(rawRuns(A, B, N, M, nextId), N, M);
  const runs = [];
  let ax = 0, ay = 0;
  const seg = (x0, y0, x1, y1) => {
    const n = x1 - x0, m = y1 - y0;
    if (n === 0 && m === 0) return;
    runs.push(...editRuns(A.subarray(x0, x1), B.subarray(y0, y1), n, m));
  };
  for (const a of anchors) {
    seg(ax, ay, a.x, a.y);
    runs.push({ kind: KEEP, count: a.len });
    ax = a.x + a.len;
    ay = a.y + a.len;
  }
  seg(ax, ay, N, M);
  return runs;
}

/** Render the patch for the whole texts from the edit runs. */
function renderPatch(a, b, n, m, runs) {
  const changes = [];
  let o = 0, p = 0, deleted = 0, inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) { o += r.count; p += r.count; continue; }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) { c = { o, p, dels: 0, ins: 0 }; changes.push(c); }
    if (r.kind === DELETE) { c.dels += r.count; o += r.count; deleted += r.count; }
    else { c.ins += r.count; p += r.count; inserted += r.count; }
  }
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const pushLine = (op, parts, last, i) => {
    out.push(op, parts[i]);
    if (i < last) out.push('\n'); else out.push('\n%\n');
  };
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) pushLine('=', a.parts, a.last, at);
      for (let i = 0; i < c.dels; i++) pushLine('-', a.parts, a.last, c.o + i);
      for (let i = 0; i < c.ins; i++) pushLine('+', b.parts, b.last, c.p + i);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine('=', a.parts, a.last, at);
  }
  return out.join('');
}

export function run(input) {
  const map = new Map();
  const next = { value: 0 };
  const a = internLines(input.old, map, next);
  const b = internLines(input.new, map, next);
  const n = a.n, m = b.n;
  let prefix = 0;
  while (prefix < n && prefix < m && a.ids[prefix] === b.ids[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a.ids[n - 1 - suffix] === b.ids[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...anchorSplit(a.ids.subarray(prefix, n - suffix), b.ids.subarray(prefix, m - suffix), n - prefix - suffix, m - prefix - suffix, next.value));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });
  return renderPatch(a, b, n, m, runs);
}
