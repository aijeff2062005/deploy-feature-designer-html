const GAP = 5;
const MAX_LABEL_WIDTH = 152;
const FONT = '600 12px system-ui, sans-serif';
const LABEL_HEIGHT = 22;
const ANCHOR_OFFSETS = [GAP, GAP + 14, GAP + 28];

function overlaps(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x
    && a.y < b.y + b.height && a.y + a.height > b.y;
}

function shapeCandidates(shape, width, height) {
  const centerX = shape.x + shape.width / 2;
  const centerY = shape.y + shape.height / 2;
  return ANCHOR_OFFSETS.flatMap(gap => [
    [centerX - width / 2, shape.y - height - gap],
    [shape.x + shape.width + gap, centerY - height / 2],
    [shape.x - width - gap, centerY - height / 2],
    [centerX - width / 2, shape.y + shape.height + gap],
  ]);
}

function edgeCandidates(points, width, height) {
  const candidates = [];
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1];
    const to = points[i];
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    if (Math.abs(dx) + Math.abs(dy) < LABEL_HEIGHT) continue;
    for (const ratio of [0.35, 0.5, 0.65]) {
      const x = from.x + dx * ratio;
      const y = from.y + dy * ratio;
      for (const gap of ANCHOR_OFFSETS) {
        if (Math.abs(dx) >= Math.abs(dy)) {
          candidates.push([x - width / 2, y - height - gap], [x - width / 2, y + gap]);
        } else {
          candidates.push([x + gap, y - height / 2], [x - width - gap, y - height / 2]);
        }
      }
    }
  }
  return candidates;
}

function shorten(text, measure) {
  if (measure(text) <= MAX_LABEL_WIDTH) return text;
  const words = text.split(/\s+/);
  while (words.length > 1 && measure(words.join(' ') + '…') > MAX_LABEL_WIDTH) words.pop();
  const short = words.join(' ') + '…';
  return measure(short) <= MAX_LABEL_WIDTH ? short : '';
}

export function placeBpmnPreviewLabels(instance, conditions, transitions, selectionDetails, branchList) {
  const registry = instance.get('elementRegistry');
  const overlays = instance.get('overlays');
  const text = document.createElement('canvas').getContext('2d');
  if (text) text.font = FONT;
  const measure = value => text?.measureText(value).width ?? value.length * 8;
  const obstacles = [];
  for (const element of registry.getAll()) {
    if (element.waypoints) {
      for (let i = 1; i < element.waypoints.length; i++) {
        const from = element.waypoints[i - 1];
        const to = element.waypoints[i];
        obstacles.push({ x: Math.min(from.x, to.x) - 2, y: Math.min(from.y, to.y) - 2,
          width: Math.abs(from.x - to.x) + 4, height: Math.abs(from.y - to.y) + 4 });
      }
    } else if (element.width && element.height) {
      const type = element.businessObject?.$type;
      if (!element.labelTarget && ['bpmn:Participant', 'bpmn:Lane'].includes(type)) {
        // Keep the pool/lane caption strip and the horizontal borders clear.
        obstacles.push({ x: element.x, y: element.y, width: 30, height: element.height });
        for (const y of [element.y, element.y + element.height]) {
          obstacles.push({ x: element.x, y: y - 2, width: element.width, height: 4 });
        }
      } else {
        obstacles.push({ x: element.x - 3, y: element.y - 3, width: element.width + 6, height: element.height + 6 });
      }
    }
  }
  const extent = [];
  function place(element, label, details, className) {
    if (!element || !label) return false;
    const width = Math.ceil(measure(label)) + 14;
    const locations = element.waypoints ? edgeCandidates(element.waypoints, width, LABEL_HEIGHT)
      : shapeCandidates(element, width, LABEL_HEIGHT);
    for (const [x, y] of locations) {
      const rect = { x, y, width, height: LABEL_HEIGHT };
      if (obstacles.some(box => overlaps(rect, box))) continue;
      const badge = document.createElement('button');
      badge.type = 'button';
      badge.className = `bpmn-transition-marker ${className}`;
      badge.style.width = `${width}px`;
      badge.textContent = label;
      badge.title = details;
      badge.setAttribute('aria-label', details);
      badge.addEventListener('click', () => { selectionDetails.textContent = details; });
      const anchorX = element.waypoints ? Math.min(...element.waypoints.map(point => point.x)) : element.x;
      const anchorY = element.waypoints ? Math.min(...element.waypoints.map(point => point.y)) : element.y;
      overlays.add(element.id, { position: { left: x - anchorX, top: y - anchorY }, html: badge });
      obstacles.push({ x: x - GAP, y: y - GAP, width: width + GAP * 2, height: LABEL_HEIGHT + GAP * 2 });
      extent.push(rect);
      return true;
    }
    return false;
  }

  branchList?.replaceChildren();
  if (branchList) branchList.hidden = true;
  const fallback = document.createElement('ol');
  for (const [id, condition] of conditions) {
    const element = registry.get(id);
    if (!element || place(element, shorten(condition, measure), condition, 'bpmn-condition-marker')) continue;
    const number = fallback.children.length + 1;
    const numbered = place(element, String(number), condition, 'bpmn-condition-marker');
    const item = document.createElement('li');
    const target = element.target?.businessObject?.name || element.target?.id;
    item.textContent = numbered || !target ? condition : `${condition} → ${target}`;
    fallback.append(item);
  }
  if (fallback.children.length && branchList) {
    const summary = document.createElement('summary');
    summary.textContent = `Điều kiện chi tiết (${fallback.children.length})`;
    branchList.append(summary, fallback);
    branchList.hidden = false;
  }

  const groups = new Map();
  for (const transition of transitions) {
    const id = transition.incoming ? transition.to.id : transition.from.id;
    const key = `${id}:${transition.incoming}`;
    if (!groups.has(key)) groups.set(key, { id, incoming: transition.incoming, items: [] });
    groups.get(key).items.push(transition);
  }
  for (const { id, incoming, items } of groups.values()) {
    const heading = incoming ? 'Bước đi vào luồng' : 'Bước tiếp tục ngoài luồng';
    const details = [heading, ...items.map(item =>
      `${item.from.name} → ${item.to.name}${item.label ? ` · ${item.label}` : ''}`)].join('\n');
    place(registry.get(id), incoming ? `↘ ${items.length}` : `↗ ${items.length}`, details, '');
  }
  return extent;
}
