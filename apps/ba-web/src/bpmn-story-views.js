const BPMN_NS = 'http://www.omg.org/spec/BPMN/20100524/MODEL';
const BPMNDI_NS = 'http://www.omg.org/spec/BPMN/20100524/DI';

function storyLabel(story, firstTask) {
  const intent = story.statement?.match(/(?:tôi muốn|I want(?: to)?)\s+(.+?)(?=\s+(?:để|bằng|thông qua|so that)\s|[,.;]|$)/iu)?.[1]?.trim();
  const label = story.title?.trim() || intent || firstTask.getAttribute('name') || story.id;
  return label.charAt(0).toLocaleUpperCase() + label.slice(1);
}

export function createBpmnStoryViews(xml, stories) {
  const source = new DOMParser().parseFromString(xml, 'application/xml');
  const processes = source.getElementsByTagNameNS(BPMN_NS, 'process');
  const participants = source.getElementsByTagNameNS(BPMN_NS, 'participant');
  if (processes.length !== 1 || participants.length > 1 || !Array.isArray(stories)) return [];
  const elements = Array.from(processes[0].children);
  const nodes = new Map(elements.filter(el => el.hasAttribute('id') && el.localName !== 'sequenceFlow')
    .map(el => [el.id, el]));
  const edges = elements.filter(el => el.localName === 'sequenceFlow').map(el => ({
    id: el.id, from: el.getAttribute('sourceRef'), to: el.getAttribute('targetRef'),
    label: el.getAttribute('name') || '',
  }));
  const outgoing = new Map();
  const edgeTargetByLabel = new Map();
  for (const edge of edges) {
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    outgoing.get(edge.from).push(edge);
    const labelKey = edge.label.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '-');
    if (labelKey && !edgeTargetByLabel.has(labelKey)) edgeTargetByLabel.set(labelKey, edge.to);
  }

  function resolveRefToNodeId(rawRef) {
    const cleaned = String(rawRef || '').trim();
    if (!cleaned) return '';
    if (nodes.has(cleaned)) return cleaned;
    const step = cleaned.match(/^Step[\s_-]+0*(\d+)$/i);
    if (step) {
      const id = `Task_${step[1]}`;
      return nodes.has(id) ? id : `Task_${step[1].padStart(2, '0')}`;
    }
    const labelKey = cleaned.toUpperCase().replace(/[^A-Z0-9]+/g, '-');
    if (edgeTargetByLabel.has(labelKey)) return edgeTargetByLabel.get(labelKey);
    const alt = cleaned.match(/^AF[\s_-]*0*(\d+)$/i);
    if (alt) {
      const id = `Task_Alternative_${Number(alt[1])}`;
      if (nodes.has(id)) return id;
    }
    const exc = cleaned.match(/^E(?:X)?[\s_-]*0*(\d+)$/i);
    if (exc) {
      const id = `Task_Exception_${Number(exc[1])}`;
      if (nodes.has(id)) return id;
    }
    const es = cleaned.match(/^ES[\s_-]*0*(\d+)$/i);
    if (es) {
      for (const cand of [`EndEvent_ES_${es[1].padStart(2, '0')}`, `EndEvent_ES_${Number(es[1])}`]) {
        if (nodes.has(cand)) return cand;
      }
    }
    return cleaned;
  }

  const views = [];
  const seen = new Set();
  for (const story of stories) {
    if (!story?.id || seen.has(story.id) || !Array.isArray(story.bpmn_node_ids)) continue;
    const refs = story.bpmn_node_ids.map(resolveRefToNodeId).filter(id => nodes.has(id));
    const tasks = new Set(refs.filter(id => /task$|activity$|subprocess$/i.test(nodes.get(id)?.localName || '')));
    if (!tasks.size) continue;
    seen.add(story.id);
    const included = new Set([...tasks, ...refs.filter(id => nodes.get(id)?.localName === 'endEvent')]);
    for (const id of tasks) {
      for (const edge of outgoing.get(id) || []) {
        if (/Gateway$/.test(nodes.get(edge.to)?.localName || '')) included.add(edge.to);
      }
    }
    for (const [id, node] of nodes) {
      if (node.localName === 'boundaryEvent' && tasks.has(node.getAttribute('attachedToRef'))) included.add(id);
    }
    // Keep the technical/business error handler, but stop at an unselected Workflow step.
    for (const id of [...included]) {
      for (const edge of outgoing.get(id) || []) {
        if (nodes.get(edge.to)?.localName === 'serviceTask' && !/^Task_\d+$/.test(edge.to)
          && (outgoing.get(edge.to) || []).length === 1) included.add(edge.to);
      }
    }
    for (const edge of edges) {
      if (included.has(edge.to) && nodes.get(edge.from)?.localName === 'startEvent') included.add(edge.from);
      if (included.has(edge.from) && nodes.get(edge.to)?.localName === 'endEvent') included.add(edge.to);
    }
    const transitions = edges.filter(edge => included.has(edge.from) !== included.has(edge.to))
      .map(edge => {
        const describe = id => ({ id, name: nodes.get(id)?.getAttribute('name') || id });
        return { from: describe(edge.from), to: describe(edge.to), label: edge.label, incoming: included.has(edge.to) };
      });
    const label = storyLabel(story, nodes.get(tasks.values().next().value));
    views.push({ id: story.id, label, tasks, transitions,
      getXml: () => scopedXml(source, included, edges, label),
    });
  }
  return views;
}

function scopedXml(source, included, edges, label) {
  const doc = source.cloneNode(true);
  const process = doc.getElementsByTagNameNS(BPMN_NS, 'process')[0];
  process.setAttribute('name', label);
  doc.getElementsByTagNameNS(BPMN_NS, 'participant')[0]?.setAttribute('name', label);
  const keptEdges = new Set(edges.filter(e => included.has(e.from) && included.has(e.to)).map(e => e.id));
  for (const el of Array.from(process.children)) {
    if (el.localName === 'laneSet') continue;
    if (!(el.localName === 'sequenceFlow' ? keptEdges : included).has(el.id)) {
      el.remove();
      continue;
    }
    for (const child of Array.from(el.children)) {
      if (['incoming', 'outgoing'].includes(child.localName) && !keptEdges.has(child.textContent.trim())) child.remove();
    }
    if (!keptEdges.has(el.getAttribute('default'))) el.removeAttribute('default');
  }
  for (const ref of Array.from(process.getElementsByTagNameNS(BPMN_NS, 'flowNodeRef'))) {
    if (!included.has(ref.textContent.trim())) ref.remove();
  }
  for (const lane of Array.from(process.getElementsByTagNameNS(BPMN_NS, 'lane'))) {
    if (!lane.getElementsByTagNameNS(BPMN_NS, 'flowNodeRef').length) lane.remove();
  }
  for (const diagram of Array.from(doc.getElementsByTagNameNS(BPMNDI_NS, 'BPMNDiagram'))) diagram.remove();
  for (const flow of Array.from(doc.getElementsByTagNameNS(BPMN_NS, 'messageFlow'))) {
    if (![flow.getAttribute('sourceRef'), flow.getAttribute('targetRef')].every(id => included.has(id))) flow.remove();
  }
  return new XMLSerializer().serializeToString(doc);
}
