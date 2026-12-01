const CLEARANCE = 10;
const PORT_GAP = 18;
const TRACK_GAP = 10;
const BEND_COST = 30;

function axes(positions) {
  const anchors = [...new Set(positions)].sort((a, b) => a - b);
  return [...new Set(anchors.flatMap((value, index) => {
    const next = anchors[index + 1];
    return next - value > TRACK_GAP * 2 ? [value, value + TRACK_GAP, next - TRACK_GAP] : [value];
  }))].sort((a, b) => a - b);
}

function push(heap, item) {
  let index = heap.length;
  heap.push(item);
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (heap[parent].score <= item.score) break;
    heap[index] = heap[parent];
    index = parent;
  }
  heap[index] = item;
}

function pop(heap) {
  const first = heap[0];
  const last = heap.pop();
  if (!heap.length) return first;
  let index = 0;
  while (index * 2 + 1 < heap.length) {
    let child = index * 2 + 1;
    if (heap[child + 1]?.score < heap[child].score) child += 1;
    if (heap[child].score >= last.score) break;
    heap[index] = heap[child];
    index = child;
  }
  heap[index] = last;
  return first;
}

export function routeBpmnEdges(boxes, flows, boundaryHosts) {
  const endpoints = flows.flatMap(flow => {
    const source = boxes.get(flow.source);
    const target = boxes.get(flow.target);
    if (!source || !target) return [];
    const boundary = boundaryHosts.has(flow.source);
    const start = boundary ? [source.x + source.w / 2, source.y + source.h]
      : [source.x + source.w, source.y + source.h / 2];
    const end = [target.x, target.y + target.h / 2];
    return [{ flow, start, end, exit: boundary ? [start[0], start[1] + PORT_GAP] : [start[0] + PORT_GAP, start[1]],
      entry: [end[0] - PORT_GAP, end[1]], boundary }];
  });
  const obstacles = [...boxes.values()].map(b => ({
    left: b.x - CLEARANCE, right: b.x + b.w + CLEARANCE,
    top: b.y - CLEARANCE, bottom: b.y + b.h + CLEARANCE,
  }));
  const xs = axes([...obstacles.flatMap(b => [b.left, (b.left + b.right) / 2, b.right]),
    ...endpoints.flatMap(e => [e.exit[0], e.entry[0]])]);
  const ys = axes([...obstacles.flatMap(b => [b.top, (b.top + b.bottom) / 2, b.bottom]),
    ...endpoints.flatMap(e => [e.exit[1], e.entry[1]])]);
  const cols = xs.length;
  const size = cols * ys.length;
  const blocked = new Uint8Array(size);
  for (const b of obstacles) {
    for (let y = ys.indexOf(b.top) + 1; ys[y] < b.bottom; y++) {
      for (let x = xs.indexOf(b.left) + 1; xs[x] < b.right; x++) blocked[y * cols + x] = 1;
    }
  }
  const horizontalUse = new Uint16Array(size);
  const verticalUse = new Uint16Array(size);
  const gridIndex = ([x, y]) => ys.indexOf(y) * cols + xs.indexOf(x);
  const results = new Map();
  for (const { flow, start, end, exit, entry, boundary } of endpoints) {
    const first = gridIndex(exit);
    const last = gridIndex(entry);
    const parents = new Int32Array(size * 2).fill(-1);
    const costs = new Float64Array(size * 2).fill(Infinity);
    const initial = first * 2 + Number(boundary);
    costs[initial] = 0;
    const heap = [{ state: initial, cost: 0, score: 0 }];
    while (heap.length) {
      const { state, cost } = pop(heap);
      if (cost !== costs[state]) continue;
      const vertex = state >> 1;
      const x = vertex % cols;
      const y = Math.floor(vertex / cols);
      if (vertex === last) {
        const points = [];
        for (let at = state; at !== -1; at = parents[at]) {
          const point = at >> 1;
          points.push([xs[point % cols], ys[Math.floor(point / cols)]]);
          const previous = parents[at] >> 1;
          if (previous >= 0) (at & 1 ? verticalUse : horizontalUse)[Math.min(point, previous)]++;
        }
        results.set(flow.id, simplify([start, ...points.reverse(), end]));
        break;
      }
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || ny < 0 || nx >= cols || ny >= ys.length) continue;
        const next = ny * cols + nx;
        if (blocked[next]) continue;
        const vertical = Number(nx === x);
        const usage = vertical ? verticalUse : horizontalUse;
        const distance = Math.abs(xs[nx] - xs[x]) + Math.abs(ys[ny] - ys[y]);
        const nextCost = cost + distance * (1 + usage[Math.min(vertex, next)] * 3)
          + (vertical !== (state & 1) ? BEND_COST : 0);
        const key = next * 2 + vertical;
        if (nextCost >= costs[key]) continue;
        costs[key] = nextCost;
        parents[key] = state;
        push(heap, { state: key, cost: nextCost,
          score: nextCost + Math.abs(xs[nx] - entry[0]) + Math.abs(ys[ny] - entry[1]) });
      }
    }
    if (!results.has(flow.id)) throw new Error(`Cannot route BPMN flow ${flow.id}`);
  }
  return results;
}

function simplify(points) {
  const unique = points.filter(([x, y], i) => !i || x !== points[i - 1][0] || y !== points[i - 1][1]);
  return unique.filter(([x, y], i) => {
    const prev = unique[i - 1];
    const next = unique[i + 1];
    return !prev || !next || !((prev[0] === x && next[0] === x) || (prev[1] === y && next[1] === y));
  });
}
