/**
 * Read-only BPMN diagram preview (bpmn-js NavigatedViewer).
 * Generated BA XML often has no BPMNDI — inject a simple left-to-right layout.
 */

import NavigatedViewer from 'bpmn-js/lib/NavigatedViewer';
import { routeBpmnEdges } from './bpmn-edge-router.js';
import { placeBpmnPreviewLabels } from './bpmn-preview-labels.js';
import 'bpmn-js/dist/assets/diagram-js.css';
import 'bpmn-js/dist/assets/bpmn-js.css';
import 'bpmn-js/dist/assets/bpmn-font/css/bpmn-embedded.css';

const BPMN_NS = 'http://www.omg.org/spec/BPMN/20100524/MODEL';
const BPMNDI_NS = 'http://www.omg.org/spec/BPMN/20100524/DI';
const DC_NS = 'http://www.omg.org/spec/DD/20100524/DC';
const DI_NS = 'http://www.omg.org/spec/DD/20100524/DI';

const FLOW_NODES = new Set([
  'startEvent',
  'endEvent',
  'intermediateCatchEvent',
  'intermediateThrowEvent',
  'boundaryEvent',
  'task',
  'userTask',
  'serviceTask',
  'sendTask',
  'receiveTask',
  'scriptTask',
  'businessRuleTask',
  'manualTask',
  'callActivity',
  'subProcess',
  'exclusiveGateway',
  'parallelGateway',
  'inclusiveGateway',
  'eventBasedGateway',
  'complexGateway',
]);

let viewer = null;
let importGen = 0;
const READABLE_ZOOM = 0.65;
const VIEW_PADDING = 28;
let labelExtent = [];

function fitTaskLabel(name, width, height, measure) {
  // Leave room above the centered text for the task icon and below for markers.
  const lineWidth = width - 24;
  const maxLines = Math.max(1, Math.floor((height - 34) / 15));
  if (lineWidth <= 0) return '…';
  const words = name.trim().split(/\s+/);
  const lines = [''];
  for (const word of words) {
    const last = lines.length - 1;
    const next = lines[last] ? `${lines[last]} ${word}` : word;
    if (measure(next) <= lineWidth) {
      lines[last] = next;
    } else if (lines[last] && lines.length < maxLines && measure(word) <= lineWidth) {
      lines.push(word);
    } else {
      const letters = Array.from(lines[last] || word);
      while (letters.length && measure(letters.join('').trimEnd() + '…') > lineWidth) letters.pop();
      lines[last] = letters.join('').trimEnd() + '…';
      return lines.join('\n');
    }
  }
  return name;
}

function preparePreview(xml, showBranchLabels) {
  const preview = new DOMParser().parseFromString(xml, 'application/xml');
  const fullNames = new Map();
  const docById = new Map();
  const conditions = new Map();
  const byId = new Map(Array.from(preview.getElementsByTagNameNS(BPMN_NS, '*'),
    element => [element.getAttribute('id'), element]));
  for (const [id, element] of byId.entries()) {
    if (!id) continue;
    const docEl = element.getElementsByTagNameNS(BPMN_NS, 'documentation')[0];
    const docText = docEl?.textContent?.trim();
    if (docText) docById.set(id, docText);
  }
  const changeName = (element, name) => {
    fullNames.set(element.getAttribute('id'), element.getAttribute('name'));
    if (name) element.setAttribute('name', name);
    else element.removeAttribute('name');
  };
  const namedFlows = Array.from(preview.getElementsByTagNameNS(BPMN_NS, 'sequenceFlow'))
    .filter(flow => flow.getAttribute('name')?.trim());
  const flowConditions = new Map();
  for (const flow of namedFlows) {
    const source = flow.getAttribute('sourceRef');
    const name = flow.getAttribute('name').trim();
    if (!flowConditions.has(source)) flowConditions.set(source, new Set());
    flowConditions.get(source).add(name);
    if (showBranchLabels) conditions.set(flow.id, name);
    changeName(flow, '');
  }
  for (const boundary of preview.getElementsByTagNameNS(BPMN_NS, 'boundaryEvent')) {
    const name = boundary.getAttribute('name')?.trim();
    if (!name) continue;
    if (showBranchLabels && !flowConditions.get(boundary.id)?.has(name)) conditions.set(boundary.id, name);
    changeName(boundary, '');
  }
  for (const gateway of byId.values()) {
    if (gateway && gateway.localName.endsWith('Gateway') && /^(XOR|AND)$/i.test(gateway.getAttribute('name') || '')) {
      changeName(gateway, '');
    }
  }
  const text = document.createElement('canvas').getContext('2d');
  if (text) {
    text.font = '12px Arial, sans-serif';
    for (const shape of preview.getElementsByTagNameNS(BPMNDI_NS, 'BPMNShape')) {
      const task = byId.get(shape.getAttribute('bpmnElement'));
      const name = task?.getAttribute('name');
      if (!name || !/task$/i.test(task.localName) || fullNames.has(task.getAttribute('id'))) continue;
      const bounds = shape.getElementsByTagNameNS(DC_NS, 'Bounds')[0];
      if (!bounds) continue;
      const width = Number(bounds.getAttribute('width'));
      const height = Number(bounds.getAttribute('height'));
      if (width <= 0 || height <= 0) continue;
      const fitted = fitTaskLabel(name, width, height, value => text.measureText(value).width);
      if (fitted !== name) changeName(task, fitted);
    }
  }
  return {
    previewXml: fullNames.size ? new XMLSerializer().serializeToString(preview) : xml,
    fullNames,
    docById,
    conditions,
  };
}

export function resizeBpmnPreview() {
  if (!viewer) return;
  try {
    const canvas = viewer.get('canvas');
    canvas.resized();
  } catch {
    /* viewport may be 0 during layout */
  }
}

export function fitBpmnPreview() {
  if (viewer) frameBpmn(viewer.get('canvas'));
}

function frameBpmn(canvas, minimumZoom = 0) {
  const { inner, outer } = canvas.viewbox(false);
  if (!outer.width || !outer.height) return;
  const left = Math.min(inner.x, ...labelExtent.map(rect => rect.x)) - VIEW_PADDING;
  const top = Math.min(inner.y, ...labelExtent.map(rect => rect.y)) - VIEW_PADDING;
  const right = Math.max(inner.x + inner.width, ...labelExtent.map(rect => rect.x + rect.width)) + VIEW_PADDING;
  const bottom = Math.max(inner.y + inner.height, ...labelExtent.map(rect => rect.y + rect.height)) + VIEW_PADDING;
  const fit = Math.min(1, outer.width / (right - left), outer.height / (bottom - top));
  const scale = Math.max(minimumZoom, fit);
  const width = outer.width / scale;
  const height = outer.height / scale;
  canvas.viewbox({
    x: left - Math.max(0, width - (right - left)) / 2,
    y: top - Math.max(0, height - (bottom - top)) / 2,
    width,
    height,
  });
}

export function destroyBpmnPreview() {
  importGen += 1;
  labelExtent = [];
  if (!viewer) return;
  try {
    viewer.destroy();
  } catch {
    /* already gone */
  }
  viewer = null;
}

export async function renderBpmnDiagram(container, xml, {
  showBranchLabels = true, selectionDetails, branchList, transitions = [], relayout = false,
} = {}) {
  const gen = ++importGen;
  labelExtent = [];
  if (branchList) branchList.hidden = true;
  if (viewer) {
    try {
      viewer.destroy();
    } catch {
      /* ignore */
    }
    viewer = null;
  }
  if (!container) return;

  container.dataset.bpmnReady = 'false';
  delete container.dataset.bpmnError;
  container.replaceChildren();

  try {
    const { previewXml, fullNames, docById, conditions } = preparePreview(ensureBpmnDi(xml, relayout), showBranchLabels);
    if (gen !== importGen) return;

    const instance = new NavigatedViewer({ container });
    viewer = instance;
    await instance.importXML(previewXml);
    if (gen !== importGen || viewer !== instance) return;

    const tooltip = document.createElement('div');
    tooltip.className = 'bpmn-hover-tooltip';
    tooltip.hidden = true;
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    container.appendChild(tooltip);

    const describeElement = (selected) => {
      if (!selected) return '';
      const title = String(fullNames.get(selected.id) || selected.businessObject?.name || '').trim();
      const doc = String(
        docById.get(selected.id)
        || selected.businessObject?.documentation?.[0]?.text
        || ''
      ).trim();
      if (doc && title && doc !== title && !doc.startsWith(title)) {
        return `${title}\n${doc}`;
      }
      return doc || title;
    };

    instance.on('element.hover', ({ element }) => {
      const selected = element.labelTarget || element;
      const type = selected?.businessObject?.$type || '';
      if (['bpmn:Process', 'bpmn:Collaboration', 'bpmn:Participant', 'bpmn:Lane'].includes(type)) {
        tooltip.hidden = true;
        return;
      }
      const details = describeElement(selected);
      if (!details) {
        tooltip.hidden = true;
        return;
      }
      tooltip.textContent = details;
      tooltip.hidden = false;
    });
    instance.on('element.out', () => {
      tooltip.hidden = true;
    });

    if (selectionDetails) {
      selectionDetails.style.whiteSpace = 'pre-line';
      instance.on('element.click', ({ element }) => {
        const selected = element.labelTarget || element;
        selectionDetails.textContent = describeElement(selected);
      });
      labelExtent = placeBpmnPreviewLabels(instance, conditions, transitions, selectionDetails, branchList);
    }

    try {
      frameBpmn(instance.get('canvas'), READABLE_ZOOM);
    } catch {
      /* viewport may be 0 during layout */
    }
    container.dataset.bpmnReady = 'true';
  } catch (err) {
    if (gen !== importGen) return;
    if (viewer) {
      try {
        viewer.destroy();
      } catch {
        /* ignore */
      }
      viewer = null;
    }
    container.dataset.bpmnReady = 'false';
    container.dataset.bpmnError = '1';
    const msg = document.createElement('div');
    msg.className = 'bpmn-preview-error';
    msg.textContent = 'Không thể vẽ sơ đồ BPMN. XML không hợp lệ hoặc thiếu diagram.';
    container.replaceChildren(msg);
    console.warn('BPMN preview failed:', err);
  }
}

export function ensureBpmnDi(xml, relayout = false) {
  const text = String(xml || '').trim();
  if (!text) {
    throw new Error('Empty BPMN XML');
  }
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const parseError = doc.querySelector('parsererror');
  if (parseError) {
    throw new Error('BPMN XML is not well-formed');
  }
  if (relayout && doc.getElementsByTagNameNS(BPMN_NS, 'process').length === 1
      && doc.getElementsByTagNameNS(BPMN_NS, 'participant').length <= 1) {
    for (const diagram of Array.from(doc.getElementsByTagNameNS(BPMNDI_NS, 'BPMNDiagram'))) diagram.remove();
  }
  if (doc.getElementsByTagNameNS(BPMNDI_NS, 'BPMNDiagram').length > 0) {
    return text;
  }
  if (doc.getElementsByTagName('BPMNDiagram').length > 0) {
    return text;
  }
  injectDiagramInterchange(doc);
  return new XMLSerializer().serializeToString(doc);
}

function injectDiagramInterchange(doc) {
  const defs = doc.documentElement;
  if (!defs) {
    throw new Error('BPMN XML has no root element');
  }
  const process = firstByLocalName(defs, 'process');
  if (!process) {
    throw new Error('BPMN XML has no process');
  }

  defs.setAttribute('xmlns:bpmndi', BPMNDI_NS);
  defs.setAttribute('xmlns:dc', DC_NS);
  defs.setAttribute('xmlns:di', DI_NS);

  const nodes = [];
  const outgoing = new Map();
  const incoming = new Map();
  const flows = [];
  const boundaryHosts = new Map();

  for (const child of process.children) {
    const local = child.localName;
    const id = child.getAttribute('id');
    if (!id) continue;
    if (FLOW_NODES.has(local)) {
      nodes.push({ id, local });
      if (local === 'boundaryEvent') boundaryHosts.set(id, child.getAttribute('attachedToRef'));
      if (!outgoing.has(id)) outgoing.set(id, []);
      if (!incoming.has(id)) incoming.set(id, []);
    } else if (local === 'sequenceFlow') {
      const source = child.getAttribute('sourceRef');
      const target = child.getAttribute('targetRef');
      flows.push({ id, source, target });
      if (source && target) {
        if (!outgoing.has(source)) outgoing.set(source, []);
        outgoing.get(source).push(target);
        if (!incoming.has(target)) incoming.set(target, []);
        incoming.get(target).push(source);
      }
    }
  }

  if (nodes.length === 0) {
    throw new Error('BPMN process has no flow nodes');
  }

  // The attached boundary inherits its host's position in the execution order.
  for (const [boundary, host] of boundaryHosts) {
    outgoing.get(host)?.push(boundary);
    incoming.get(boundary)?.push(host);
  }
  const placed = layoutNodes(nodes, outgoing, incoming);
  const processId = process.getAttribute('id') || 'Process_1';

  const diagram = doc.createElementNS(BPMNDI_NS, 'bpmndi:BPMNDiagram');
  diagram.setAttribute('id', 'BPMNDiagram_preview');
  const plane = doc.createElementNS(BPMNDI_NS, 'bpmndi:BPMNPlane');
  plane.setAttribute('id', 'BPMNPlane_preview');
  const lanes = Array.from(process.getElementsByTagNameNS(BPMN_NS, 'lane'));
  const participant = Array.from(defs.getElementsByTagNameNS(BPMN_NS, 'participant'))
    .find(el => el.getAttribute('processRef') === processId);
  const collaboration = participant?.parentElement;
  plane.setAttribute('bpmnElement', collaboration?.id || processId);

  function addShape(id, box, horizontal = false) {
    const shape = doc.createElementNS(BPMNDI_NS, 'bpmndi:BPMNShape');
    shape.setAttribute('id', `${id}_di`);
    shape.setAttribute('bpmnElement', id);
    if (horizontal) shape.setAttribute('isHorizontal', 'true');
    const bounds = doc.createElementNS(DC_NS, 'dc:Bounds');
    for (const [attr, value] of Object.entries({ x: box.x, y: box.y, width: box.w, height: box.h })) {
      bounds.setAttribute(attr, String(value));
    }
    shape.append(bounds);
    plane.append(shape);
    return shape;
  }

  if (lanes.length && participant) {
    const laneGroups = lanes.map(lane => ({
      id: lane.id,
      ids: Array.from(lane.getElementsByTagNameNS(BPMN_NS, 'flowNodeRef'), ref => ref.textContent.trim()),
    }));
    const assigned = new Set(laneGroups.flatMap(lane => lane.ids));
    laneGroups[0].ids.push(...nodes.map(node => node.id).filter(id => !assigned.has(id)));
    const pool = { x: 0, y: 0, w: Math.max(...Array.from(placed.values(), box => box.x + box.w)) + 85, h: 0 };
    const laneShapes = [];
    for (const lane of laneGroups) {
      const rows = new Map();
      for (const id of lane.ids) {
        const box = placed.get(id);
        if (!box || boundaryHosts.has(id)) continue;
        const row = rows.get(box.x) || 0;
        box.y = pool.h + 56 + row * 142;
        rows.set(box.x, row + 1);
      }
      const height = 112 + Math.max(1, ...rows.values()) * 142;
      laneShapes.push([lane.id, { x: 30, y: pool.h, w: pool.w - 30, h: height }]);
      pool.h += height;
    }
    addShape(participant.id, pool, true);
    for (const [id, box] of laneShapes) addShape(id, box, true);
  }
  const attachedCounts = new Map();
  for (const [id, host] of boundaryHosts) {
    const box = placed.get(id);
    const hostBox = placed.get(host);
    if (!box || !hostBox) continue;
    const index = attachedCounts.get(host) || 0;
    attachedCounts.set(host, index + 1);
    box.x = hostBox.x + box.w * (index + 0.5);
    box.y = hostBox.y + hostBox.h - box.h / 2;
  }

  for (const node of nodes) {
    const box = placed.get(node.id);
    const shape = addShape(node.id, box);
    if (node.local.toLowerCase().includes('gateway')) {
      shape.setAttribute('isMarkerVisible', 'true');
    }
  }

  const routes = routeBpmnEdges(placed, flows, boundaryHosts);
  for (const flow of flows) {
    const src = placed.get(flow.source);
    const tgt = placed.get(flow.target);
    if (!src || !tgt || !flow.id) continue;
    const edge = doc.createElementNS(BPMNDI_NS, 'bpmndi:BPMNEdge');
    edge.setAttribute('id', `${flow.id}_di`);
    edge.setAttribute('bpmnElement', flow.id);
    for (const [x, y] of routes.get(flow.id)) {
      const wp = doc.createElementNS(DI_NS, 'di:waypoint');
      wp.setAttribute('x', String(x));
      wp.setAttribute('y', String(y));
      edge.appendChild(wp);
    }
    plane.appendChild(edge);
  }

  diagram.appendChild(plane);
  defs.appendChild(diagram);
}

function firstByLocalName(parent, localName) {
  for (const child of parent.children) {
    if (child.localName === localName) return child;
  }
  return parent.getElementsByTagNameNS(BPMN_NS, localName)[0] || null;
}

function nodeSize(localName) {
  const name = localName.toLowerCase();
  if (name.includes('gateway')) return { w: 50, h: 50 };
  if (name.includes('event')) return { w: 36, h: 36 };
  return { w: 155, h: 76 };
}

function layoutNodes(nodes, outgoing, incoming) {
  const colWidth = 250;
  const rowHeight = 130;
  const originX = 80;
  const originY = 80;
  const placed = new Map();
  const visited = new Set();
  const colCount = new Map();

  const starts = nodes.filter((n) => (incoming.get(n.id) || []).length === 0);
  const queue = (starts.length ? starts : [nodes[0]]).map((n) => ({ id: n.id, col: 0 }));

  while (queue.length) {
    const { id, col } = queue.shift();
    if (visited.has(id)) continue;
    visited.add(id);
    const meta = nodes.find((n) => n.id === id);
    if (!meta) continue;
    const size = nodeSize(meta.local);
    const row = colCount.get(col) || 0;
    colCount.set(col, row + 1);
    placed.set(id, {
      x: originX + col * colWidth,
      y: originY + row * rowHeight,
      w: size.w,
      h: size.h,
    });
    for (const next of outgoing.get(id) || []) {
      if (!visited.has(next)) queue.push({ id: next, col: col + 1 });
    }
  }

  for (const node of nodes) {
    if (placed.has(node.id)) continue;
    const size = nodeSize(node.local);
    const col = Math.max(0, ...colCount.keys(), 0);
    const row = colCount.get(col) || 0;
    colCount.set(col, row + 1);
    placed.set(node.id, {
      x: originX + col * colWidth,
      y: originY + row * rowHeight,
      w: size.w,
      h: size.h,
    });
  }
  return placed;
}
