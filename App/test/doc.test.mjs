import assert from 'node:assert/strict';
import test from 'node:test';

import { parseNmapXml } from '../src/nmap/parseNmapXml';
import { createDocFromScan, emptyDoc, importScanAsLayer, mergeScanIntoDoc } from '../src/doc/docFromScan';
import {
  COLLAPSED_H,
  SECTION_HEADER,
  SECTION_MIN_H,
  SECTION_MIN_W,
  SECTION_TITLE_MAX,
  SECTION_TITLE_SIZE,
  absolutePosition,
  measureSection,
  nodeSize,
  nodeSizer,
  sectionAt,
  sectionAtFrames,
  sectionFrames,
  sectionHeaderHeight,
  sectionTitleSize,
  basicSymbolSize,
  nodeTitleSize,
  titleDetail,
  slotInSection,
  slotsInSection,
} from '../src/doc/measure';
import {
  addLink,
  alignNodes,
  bringNodeZ,
  deleteLayer,
  descendantNodeIds,
  duplicateNode,
  groupIntoSection,
  patchNode,
  removeNodes,
  regroupSections,
  setNodeSection,
  setNoteSize,
  setNodeHeaderSize,
} from '../src/doc/operations';
import { MAIN_LAYER, NOTES_LAYER, edgeArrow, edgeSides, nodeTitle } from '../src/doc/types';
import {
  ALPHA_MAX,
  ALPHA_MIN,
  alphaOf,
  clampAlpha,
  colorWithAlpha,
  INK_ON_DARK,
  INK_ON_LIGHT,
  frameFill,
  inkOn,
  isFillColor,
  luminance,
  mixHex,
  readableColor,
  takesInk,
} from '../src/doc/paint';
import { buildDesignFile, readDesignFile } from '../src/doc/designFile';
import { buildScene } from '../src/graph/scene';
import { defaultRiskPolicy } from '../src/doc/risk';
import { HOST_H, HOST_W, NOTE_H, NOTE_W } from '../src/graph/layout';
import { SAMPLE_FILE_NAME, SAMPLE_SCAN_XML } from '../src/data/sampleScan';

const sampleScan = () => parseNmapXml(SAMPLE_SCAN_XML, SAMPLE_FILE_NAME);

/** Two host cards the imports did not already connect, so a new link is really new. */
const unconnectedPair = (doc) => {
  const hosts = doc.nodes.filter((node) => node.kind === 'host');
  const taken = new Set(doc.edges.flatMap((edge) => [`${edge.source}|${edge.target}`, `${edge.target}|${edge.source}`]));
  for (const first of hosts) {
    for (const second of hosts) {
      if (first !== second && !taken.has(`${first.id}|${second.id}`)) return [first, second];
    }
  }
  throw new Error('every pair is already connected');
};

const discoveryXml = (args = 'nmap -sn -oX ping.xml 10.0.0.0/24') =>
  `<?xml version="1.0"?>
   <nmaprun scanner="nmap" args="${args}" version="7.95">
     <host><status state="up"/><address addr="10.0.0.7" addrtype="ipv4"/></host>
     <host><status state="up"/><address addr="10.0.0.8" addrtype="ipv4"/></host>
   </nmaprun>`;

test('a scan becomes a document with sections, cards and routes', () => {
  const doc = createDocFromScan(sampleScan());

  assert.equal(doc.version, 2);
  assert.equal(doc.fileName, SAMPLE_FILE_NAME);
  assert.deepEqual(doc.layers.map((layer) => layer.id), [MAIN_LAYER, NOTES_LAYER]);
  assert.equal(doc.focusedLayerId, null);

  const sections = doc.nodes.filter((node) => node.kind === 'section');
  assert.deepEqual(sections.map((node) => node.cidr).sort(), ['10.0.0.0/24', '10.10.20.0/24']);

  const hosts = doc.nodes.filter((node) => node.kind === 'host');
  assert.equal(hosts.length, 12);
  const sectionIds = new Set(sections.map((node) => node.id));
  for (const host of hosts) {
    assert.ok(sectionIds.has(host.parentId), `${host.host.ip} belongs to a subnet section`);
    assert.ok(host.icon, 'every card gets an icon');
    assert.ok(host.position.x >= 0 && host.position.y >= 0, 'child coordinates are section-relative');
  }

  assert.equal(doc.nodes.filter((node) => node.kind === 'origin').length, 1);
  assert.ok(doc.edges.length > 0);
  assert.ok(doc.edges.every((edge) => edge.kind === 'route'));
  const ids = new Set(doc.nodes.map((node) => node.id));
  for (const edge of doc.edges) {
    assert.ok(ids.has(edge.source) && ids.has(edge.target), `edge ${edge.id} has both ends`);
  }
});

test('a scanned host that other traces pass through keeps one card', () => {
  // 10.0.0.1 is both a probed host and the first hop of every other trace, and a
  // target's own trace entry names the card itself. Both must not add a second
  // card: the address is drawn once, and that card carries the route lane depth.
  const scan = parseNmapXml(
    `<?xml version="1.0"?>
     <nmaprun scanner="nmap" args="nmap -sV --traceroute -oX traced.xml 10.0.0.0/24" version="7.95">
       <host><status state="up"/><address addr="10.0.0.1" addrtype="ipv4"/>
         <trace><hop ttl="1" ipaddr="10.0.0.1"/></trace></host>
       <host><status state="up"/><address addr="10.0.0.5" addrtype="ipv4"/>
         <trace><hop ttl="1" ipaddr="10.0.0.1"/><hop ttl="2" ipaddr="10.0.0.5"/></trace></host>
       <host><status state="up"/><address addr="10.0.0.9" addrtype="ipv4"/>
         <trace><hop ttl="1" ipaddr="10.0.0.1"/><hop ttl="2" ipaddr="10.0.0.254"/><hop ttl="3" ipaddr="10.0.0.9"/></trace></host>
     </nmaprun>`,
    'traced.xml',
  );
  const doc = createDocFromScan(scan);

  const drawn = doc.nodes.filter((node) => node.kind === 'host' || node.kind === 'hop');
  const addresses = drawn.map((node) => (node.kind === 'host' ? node.host.ip : node.address));
  assert.deepEqual(addresses.filter((ip, index) => addresses.indexOf(ip) !== index), [], 'no address is drawn twice');

  const gateway = drawn.find((node) => node.id === 'host:10.0.0.1');
  assert.equal(gateway.kind, 'host');
  assert.equal(gateway.depth, 1, 'the card is in the route lane');
  assert.equal(gateway.icon, 'router-3d', 'a card the traces pass through wears a 3D network icon');
  assert.ok(gateway.parentId, 'and still lives in its subnet frame');

  // 10.0.0.254 is only ever a hop, so it stays a router card of the route lane.
  assert.equal(drawn.find((node) => node.address === '10.0.0.254').kind, 'hop');

  const originEdge = doc.edges.find((edge) => edge.source === 'origin');
  assert.equal(originEdge.target, 'host:10.0.0.1', 'the route starts at the gateway card');
});

test('the same scan lays out identically every time', () => {
  assert.equal(JSON.stringify(createDocFromScan(sampleScan())), JSON.stringify(createDocFromScan(sampleScan())));
});

test('discovery-only scans never grow ports in the diagram', () => {
  const doc = createDocFromScan(parseNmapXml(discoveryXml()));

  const hosts = doc.nodes.filter((node) => node.kind === 'host');
  assert.equal(hosts.length, 2);
  for (const host of hosts) {
    assert.equal(host.host.portsScanned, false);
    assert.deepEqual(host.host.ports, []);
  }
  const origin = doc.nodes.find((node) => node.kind === 'origin');
  assert.match(origin.subtitle, /no port scan/);
});

test('a connection remembers the sides it was drawn between', () => {
  const doc = mergeScanIntoDoc(createDocFromScan(sampleScan()), sampleScan()).doc;
  const [a, b] = unconnectedPair(doc);

  const before = doc.edges.length;
  const linked = addLink(doc, a.id, b.id, { from: 't', to: 'b' });
  assert.equal(linked.edges.length, before + 1, 'the link is added');
  const edge = linked.edges.at(-1);
  assert.deepEqual({ from: edge.from, to: edge.to }, { from: 't', to: 'b' });
  assert.deepEqual(edgeSides(edge), { from: 't', to: 'b' });
  assert.equal(edgeArrow(edge), 'target', 'a link points at its target until told otherwise');

  // A line with no arrowhead at all is a choice too.
  assert.equal(edgeArrow({ ...edge, arrow: 'both' }), 'both');
  assert.equal(edgeArrow({ ...edge, arrow: 'none' }), 'none');

  // The shorthand survives without either side being set.
  const [c, d] = unconnectedPair(linked);
  const shorthand = addLink(linked, c.id, d.id);
  const plainEdge = shorthand.edges.at(-1);
  assert.notEqual(plainEdge.id, edge.id);
  assert.deepEqual(edgeSides(plainEdge), { from: 'r', to: 'l' });
});

test('the design reader keeps the sides and the arrowhead, and drops nonsense', () => {
  const doc = mergeScanIntoDoc(createDocFromScan(sampleScan()), sampleScan()).doc;
  const [a, b] = unconnectedPair(doc);
  const linked = addLink(doc, a.id, b.id, { from: 'l', to: 't' });
  const linkId = linked.edges.at(-1).id;
  assert.equal(linked.edges.at(-1).from, 'l', 'the link carries its sides before saving');
  const withArrow = {
    ...linked,
    edges: linked.edges.map((edge) => (edge.id === linkId ? { ...edge, arrow: 'none' } : edge)),
  };

  const result = readDesignFile(JSON.stringify(buildDesignFile(withArrow)));
  assert.equal(result.ok, true);
  const edge = result.doc.edges.find((item) => item.id === linkId);
  assert.deepEqual({ from: edge.from, to: edge.to, arrow: edge.arrow }, { from: 'l', to: 't', arrow: 'none' });

  // A saved file from another tool (or a typo) cannot invent a side.
  const broken = JSON.parse(JSON.stringify(buildDesignFile(withArrow)));
  const brokenEdge = broken.doc.edges.find((item) => item.id === linkId);
  brokenEdge.from = 'sideways';
  brokenEdge.arrow = 'wobble';
  const repaired = readDesignFile(JSON.stringify(broken));
  assert.equal(repaired.ok, true);
  const repairedEdge = repaired.doc.edges.find((item) => item.id === linkId);
  assert.equal(repairedEdge.from, undefined);
  assert.equal(repairedEdge.arrow, undefined);
  assert.equal(repairedEdge.to, 't', 'a valid side is kept');
});

test('sizes: fixed per kind, sections grow with their children', () => {
  assert.deepEqual(nodeSize({ kind: 'host', position: { x: 0, y: 0 } }), { w: HOST_W, h: HOST_H });
  assert.deepEqual(nodeSize({ kind: 'note', position: { x: 0, y: 0 } }), { w: NOTE_W, h: NOTE_H });
  assert.deepEqual(nodeSize({ kind: 'note', position: { x: 0, y: 0 }, size: { w: 300, h: 200 } }), {
    w: 300,
    h: 200,
  });

  const section = { id: 's', kind: 'section', position: { x: 0, y: 0 }, size: { w: 100, h: 100 } };
  assert.deepEqual(measureSection(section, []), { w: SECTION_MIN_W, h: SECTION_MIN_H });

  const far = { kind: 'host', position: { x: 900, y: 700 } };
  const grown = measureSection(section, [far]);
  assert.ok(grown.w > 900 && grown.h > 700, 'the section grows to enclose its children');

  assert.deepEqual(measureSection({ ...section, collapsed: true }, [far]), {
    w: SECTION_MIN_W,
    h: COLLAPSED_H,
  });
  assert.deepEqual(measureSection({ ...section, manualSize: true, size: { w: 500, h: 400 } }, [far]), {
    w: 500,
    h: 400,
  });
});

test('a bigger section title grows the header band and pushes its cards down', () => {
  const doc = createDocFromScan(sampleScan());
  const section = doc.nodes.find((node) => node.kind === 'section');
  const before = doc.nodes.filter((node) => node.parentId === section.id).map((node) => node.position.y);
  assert.equal(sectionHeaderHeight(section), SECTION_HEADER, 'the standard header is unchanged');

  const bigger = setNodeHeaderSize(doc, section.id, 26);
  const grown = bigger.nodes.find((node) => node.id === section.id);
  assert.equal(sectionTitleSize(grown), 26);
  assert.ok(sectionHeaderHeight(grown) > SECTION_HEADER, 'the band grows with the title');
  // A bigger title must not cover the cards: they move down by exactly the band's growth.
  const delta = sectionHeaderHeight(grown) - SECTION_HEADER;
  assert.deepEqual(
    bigger.nodes.filter((node) => node.parentId === section.id).map((node) => node.position.y),
    before.map((y) => y + delta),
  );
  assert.ok(
    measureSection(grown, bigger.nodes.filter((node) => node.parentId === section.id)).h >
      measureSection(section, doc.nodes.filter((node) => node.parentId === section.id)).h,
    'the frame is measured with the taller band',
  );

  const reset = setNodeHeaderSize(bigger, section.id, SECTION_TITLE_SIZE);
  assert.equal(reset.nodes.find((node) => node.id === section.id).headerSize, undefined, 'the standard size is the default');

  const clamped = setNodeHeaderSize(doc, section.id, 400);
  assert.equal(sectionTitleSize(clamped.nodes.find((node) => node.id === section.id)), SECTION_TITLE_MAX);
  assert.equal(setNodeHeaderSize(doc, 'no-such-section', 26), doc);
});

test('every node kind takes a title size, and a card keeps its box', () => {
  const doc = createDocFromScan(sampleScan());
  const host = doc.nodes.find((node) => node.kind === 'host');
  const note = doc.nodes.find((node) => node.kind === 'note') ?? {
    id: 'note:test',
    kind: 'note',
    layerId: NOTES_LAYER,
    position: { x: 0, y: 0 },
  };
  const withNote = doc.nodes.some((node) => node.id === note.id) ? doc : { ...doc, nodes: [...doc.nodes, note] };

  assert.equal(nodeTitleSize(host), 11.5, 'a host starts at the card title size');
  assert.equal(nodeTitleSize(note), 10.5);

  const sized = setNodeHeaderSize(withNote, host.id, 26);
  const bigger = sized.nodes.find((node) => node.id === host.id);
  assert.equal(nodeTitleSize(bigger), 26);
  assert.equal(titleDetail(bigger), 'compact', 'a big title takes the room the detail needs');
  assert.deepEqual(nodeSize(bigger), nodeSize(host), 'a card keeps its box – nothing else moves');
  assert.deepEqual(
    sized.nodes.map((node) => node.position),
    withNote.nodes.map((node) => node.position),
    'no card is displaced by a bigger title',
  );

  // Below the threshold the card keeps its detail, and the default size is not stored.
  const modest = setNodeHeaderSize(withNote, host.id, 16);
  assert.equal(titleDetail(modest.nodes.find((node) => node.id === host.id)), 'full');
  // A size that rounds to the kind's own default is stored as “no size at all”.
  assert.equal(setNodeHeaderSize(modest, host.id, 12).nodes.find((node) => node.id === host.id).headerSize, undefined);
  assert.equal(setNodeHeaderSize(modest, host.id, null).nodes.find((node) => node.id === host.id).headerSize, undefined);

  // The basic design's symbol shrinks to make room and lets go entirely when it must.
  assert.equal(basicSymbolSize(host), 40);
  assert.equal(basicSymbolSize(bigger), 40, 'a 26 px title still leaves room for the icon');
  assert.ok(basicSymbolSize({ kind: 'host', headerSize: 36 }) < 40, 'the icon shrinks as the title grows');
  assert.equal(basicSymbolSize({ kind: 'host', headerSize: 48 }), 0, 'at the largest size the title is the card');

  // A note keeps its body: the ladder never hides it.
  const noted = setNodeHeaderSize(withNote, note.id, 40);
  assert.equal(titleDetail(noted.nodes.find((node) => node.id === note.id)), 'full');
  assert.equal(nodeTitleSize(noted.nodes.find((node) => node.id === note.id)), 40);
});

test('a node background picks an ink that reads on it', () => {
  assert.equal(isFillColor('#4b9fff'), true);
  assert.equal(isFillColor('#abc'), true);
  assert.equal(isFillColor('blue'), false);
  assert.equal(isFillColor(undefined), false);

  // Pale fills take dark ink, dark fills take white, and 3-digit hex is understood.
  assert.equal(inkOn('#ffffff'), INK_ON_LIGHT);
  assert.equal(inkOn('#f2d64b'), INK_ON_LIGHT);
  assert.equal(inkOn('#132a4a'), INK_ON_DARK);
  assert.equal(inkOn('#000'), INK_ON_DARK);
  assert.ok(luminance('#ffffff') > luminance('#000000'));

  // A frame's wash keeps the grid and the cards inside it readable.
  assert.equal(frameFill('#4b9fff'), 'rgba(75, 159, 255, 0.22)');
  assert.equal(frameFill('#fff', 0.5), 'rgba(255, 255, 255, 0.5)');
  assert.equal(mixHex('#4b9fff', '#ffffff', 0.78), '#d7eaff');
});

test('risk label colors keep their hue while meeting text contrast', () => {
  const readableRed = readableColor('#e5484d', '#ffffff');
  const contrast = (foreground, background) => {
    const a = luminance(foreground);
    const b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };

  assert.notEqual(readableRed, '#e5484d', 'red needs darkening on a light card');
  assert.ok(contrast(readableRed, '#ffffff') >= 4.5);
  assert.equal(readableColor('#e3c53d', '#0c121a'), '#e3c53d', 'a readable dark-theme hue stays unchanged');
  assert.ok(contrast(readableColor('#132a4a', '#0c121a'), '#0c121a') >= 4.5);
});

test('a colour can be faded, and a faded fill leaves the ink to the theme', () => {
  // Solid is the absence of an alpha, so a diagram that never faded anything stores nothing.
  assert.equal(clampAlpha(1), undefined);
  assert.equal(clampAlpha(undefined), undefined);
  assert.equal(clampAlpha('0.5'), undefined, 'a string is not a stored alpha');
  assert.equal(clampAlpha(0.6), 0.6);

  // Out-of-range values are clamped rather than trusted.
  assert.equal(clampAlpha(4), undefined, 'over 100 % is solid');
  assert.equal(clampAlpha(0), ALPHA_MIN);

  assert.equal(alphaOf(undefined), ALPHA_MAX);
  assert.equal(alphaOf(0.4), 0.4);
  assert.equal(alphaOf(0), ALPHA_MIN);

  assert.equal(colorWithAlpha('#4b9fff', undefined), '#4b9fff');
  assert.equal(colorWithAlpha('#4b9fff', 0.5), 'rgba(75, 159, 255, 0.5)');

  // Above the ink threshold the fill owns the card's text; below it the fill reads as
  // the surface underneath and the theme's ink stays readable.
  assert.equal(takesInk(undefined), true);
  assert.equal(takesInk(0.9), true);
  assert.equal(takesInk(0.5), false);
  assert.equal(takesInk(0.1), false);
});

test('absolutePosition walks the parent chain; sectionAt finds the tightest box', () => {
  const doc = createDocFromScan(sampleScan());
  const byId = new Map(doc.nodes.map((node) => [node.id, node]));
  const host = doc.nodes.find((node) => node.kind === 'host');
  const section = byId.get(host.parentId);

  assert.deepEqual(absolutePosition(host, byId), {
    x: section.position.x + host.position.x,
    y: section.position.y + host.position.y,
  });

  const size = measureSection(section, doc.nodes.filter((node) => node.parentId === section.id));
  assert.equal(
    sectionAt(doc.nodes, { x: section.position.x + size.w / 2, y: section.position.y + size.h / 2 }),
    section.id,
  );
  assert.equal(sectionAt(doc.nodes, { x: -5000, y: -5000 }), null);
});

test('operations stay pure and repair the surrounding document', () => {
  const doc = createDocFromScan(sampleScan());
  const host = doc.nodes.find((node) => node.kind === 'host');
  const section = doc.nodes.find((node) => node.kind === 'section');

  const patched = patchNode(doc, host.id, { label: 'renamed' });
  assert.notEqual(patched, doc);
  assert.equal(doc.nodes.find((node) => node.id === host.id).label, undefined, 'source is untouched');
  assert.equal(patched.nodes.find((node) => node.id === host.id).label, 'renamed');

  // Removing a section adopts its children and drops the orphaned routes.
  const removed = removeNodes(doc, [section.id]);
  assert.equal(removed.nodes.some((node) => node.id === section.id), false);
  const adopted = removed.nodes.find((node) => node.id === host.id);
  assert.equal(adopted.parentId, null);
  assert.ok(adopted.position.x >= section.position.x, 'the child keeps its canvas position');
  const alive = new Set(removed.nodes.map((node) => node.id));
  assert.ok(removed.edges.every((edge) => alive.has(edge.source) && alive.has(edge.target)));

  const copy = duplicateNode(doc, host.id);
  assert.ok(copy && copy.newId !== host.id);
  assert.equal(copy.doc.nodes.filter((node) => node.kind === 'host').length, 13);
  assert.equal(copy.doc.nodes.find((node) => node.id === copy.newId).host, undefined, 'a copy is not a scan host');

  const linked = addLink(doc, host.id, section.id);
  assert.equal(linked.edges.length, doc.edges.length + 1);
  assert.equal(addLink(linked, section.id, host.id), linked, 'duplicate links are refused');
  assert.equal(addLink(doc, host.id, host.id), doc);
});

test('moving a card between sections converts its coordinates', () => {
  const doc = createDocFromScan(sampleScan());
  const sections = doc.nodes.filter((node) => node.kind === 'section');
  const source = doc.nodes.find((node) => node.kind === 'host' && node.parentId === sections[0].id);

  const moved = setNodeSection(doc, source.id, sections[1].id, 'append');
  const node = moved.nodes.find((item) => item.id === source.id);
  assert.equal(node.parentId, sections[1].id);
  assert.ok(node.position.x >= 24 && node.position.y >= 44, 'relative to the new section');

  const released = setNodeSection(moved, source.id, null);
  assert.equal(released.nodes.find((item) => item.id === source.id).parentId, null);

  assert.equal(setNodeSection(doc, source.id, sections[0].id), doc, 'same parent is a no-op');
});

test('layer deletion re-homes or removes the cards on it', () => {
  const doc = createDocFromScan(sampleScan());

  // 'keep' moves the cards to a surviving layer; nothing is lost.
  const kept = deleteLayer(doc, MAIN_LAYER, 'keep');
  assert.equal(kept.layers.length, doc.layers.length - 1);
  assert.equal(kept.nodes.length, doc.nodes.length);
  const alive = new Set(kept.layers.map((layer) => layer.id));
  assert.ok(kept.nodes.every((node) => alive.has(node.layerId)), 'no card points at a deleted layer');
  assert.ok(kept.nodes.every((node) => node.layerId !== MAIN_LAYER));

  // 'all' removes the cards and every edge that touched them.
  const removed = deleteLayer(doc, MAIN_LAYER, 'all');
  assert.equal(removed.layers.length, doc.layers.length - 1);
  assert.equal(removed.nodes.length, 0);
  assert.equal(removed.edges.length, 0);

  // The last layer never disappears.
  const single = { ...doc, layers: [doc.layers[0]], nodes: [], edges: [] };
  assert.equal(deleteLayer(single, MAIN_LAYER, 'all'), single);
});

test('stacking and alignment only touch the nodes they are given', () => {
  const doc = createDocFromScan(sampleScan());
  const [a, b] = doc.nodes.filter((node) => node.kind === 'host');

  const front = bringNodeZ(doc, a.id, 'front');
  const zA = front.nodes.find((node) => node.id === a.id).z;
  assert.ok(zA > (front.nodes.find((node) => node.id === b.id).z ?? 0));

  const aligned = alignNodes(doc, [a.id, b.id], 'left');
  const lefts = [a, b].map((node) => absolutePosition(
    aligned.nodes.find((item) => item.id === node.id),
    new Map(aligned.nodes.map((item) => [item.id, item])),
  ).x);
  assert.equal(lefts[0], lefts[1]);
});

test('an empty document is still a valid document', () => {
  const doc = emptyDoc();
  assert.equal(doc.version, 2);
  assert.deepEqual(doc.nodes, []);
  assert.deepEqual(doc.edges, []);
  assert.equal(doc.focusedLayerId, null);
  assert.equal(nodeTitle({ kind: 'note', layerId: NOTES_LAYER, position: { x: 0, y: 0 } }), 'Note');
});

test('a second scan can land in a new layer or merge into the current one', () => {
  const base = createDocFromScan(sampleScan());
  const scan = parseNmapXml(discoveryXml());

  const layered = importScanAsLayer(base, scan);
  assert.equal(layered.added, 4, 'origin + section + two hosts');
  assert.equal(layered.doc.layers.length, 3);
  const added = layered.doc.nodes.filter((node) => node.layerId === layered.layerId);
  assert.equal(added.length, layered.added);
  assert.ok(added.every((node) => node.layerId !== MAIN_LAYER));
  assert.ok(added.some((node) => node.kind === 'origin'));

  // A re-scan of the same subnets adds cards but keeps every existing node id.
  const merged = mergeScanIntoDoc(base, sampleScan());
  assert.equal(merged.added, 0);
  assert.equal(merged.gone, 0);
  assert.equal(merged.doc.nodes.length, base.nodes.length);
});

test('the prepared section frames agree with the one-shot hit test', () => {
  const document = createDocFromScan(parseNmapXml(SAMPLE_SCAN_XML, SAMPLE_FILE_NAME));
  const frames = sectionFrames(document.nodes);

  assert.equal(
    frames.length,
    document.nodes.filter((node) => node.kind === 'section').length,
    'every section gets one frame',
  );
  assert.equal(sectionAtFrames(frames, { x: -5000, y: -5000 }), null);

  for (const frame of frames) {
    const inside = { x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 };
    assert.equal(sectionAt(document.nodes, inside), sectionAtFrames(frames, inside));
    assert.equal(sectionAtFrames(frames, inside, { skip: frame.id }), sectionAt(document.nodes, inside, { skip: frame.id }));
  }
});

const card = (id, x, y, extra = {}) => ({
  id,
  kind: 'host',
  layerId: MAIN_LAYER,
  position: { x, y },
  host: { id: `h-${id}`, ip: `10.0.0.${id.length}`, hostnames: [], status: 'up', os: [], ports: [], scripts: [], hops: [] },
  ...extra,
});

const overlapsCard = (slot, sibling, gap = 14) => {
  const size = nodeSize(sibling);
  return !(
    slot.x + HOST_W + gap <= sibling.position.x ||
    sibling.position.x + size.w + gap <= slot.x ||
    slot.y + HOST_H + gap <= sibling.position.y ||
    sibling.position.y + size.h + gap <= slot.y
  );
};

test('a free slot in a dense section never lands on a card', () => {
  const section = {
    id: 's1',
    kind: 'section',
    layerId: MAIN_LAYER,
    position: { x: 0, y: 0 },
    cidr: '10.0.0.0/24',
    size: { w: 6 * (HOST_W + 16) + 48, h: 2400 },
  };
  const children = [];
  for (let row = 0; row < 5; row += 1) {
    for (let col = 0; col < 6; col += 1) {
      children.push(card(`c${row}-${col}`, 24 + col * (HOST_W + 16), 68 + row * (HOST_H + 14)));
    }
  }
  // Off-grid cards, which is what a hand-dragged diagram looks like.
  children.push(card('off', 40.5, 700.25));

  const slot = slotInSection(section, children, { w: HOST_W, h: HOST_H });
  assert.equal(
    children.some((child) => overlapsCard(slot, child)),
    false,
    `slot ${slot.x},${slot.y} is free`,
  );
  assert.ok(slot.y >= 68, 'a card is never placed in the section header');
});

test('placing many cards at once keeps them off each other', () => {
  const section = {
    id: 's1',
    kind: 'section',
    layerId: MAIN_LAYER,
    position: { x: 0, y: 0 },
    cidr: '10.0.0.0/24',
    size: { w: 8 * (HOST_W + 16), h: 3000 },
  };
  const siblings = [card('a', 24, 68), card('b', 24 + HOST_W + 16, 68)];
  const placed = slotsInSection(section, siblings, 26, { w: HOST_W, h: HOST_H });

  assert.equal(placed.length, 26);
  const taken = [...siblings.map((node) => node.position)];
  for (const slot of placed) {
    assert.equal(taken.some((position) => Math.abs(position.x - slot.x) < 1 && Math.abs(position.y - slot.y) < 1), false);
    assert.equal(
      siblings.some((sibling) => overlapsCard(slot, sibling)),
      false,
    );
    taken.push(slot);
  }
  assert.equal(new Set(placed.map((slot) => `${slot.x}:${slot.y}`)).size, placed.length);
});

test('slot search stays fast in a full section', () => {
  const section = {
    id: 's1',
    kind: 'section',
    layerId: MAIN_LAYER,
    position: { x: 0, y: 0 },
    cidr: '10.0.0.0/24',
    size: { w: 10 * (HOST_W + 16), h: 4000 },
  };
  const children = Array.from({ length: 400 }, (_, index) =>
    card(`c${index}`, 24 + (index % 10) * (HOST_W + 16), 68 + Math.floor(index / 10) * (HOST_H + 14)),
  );

  const started = Date.now();
  const placed = slotsInSection(section, children, 50, { w: HOST_W, h: HOST_H });
  const elapsed = Date.now() - started;

  assert.equal(new Set(placed.map((slot) => `${slot.x}:${slot.y}`)).size, placed.length);
  assert.ok(elapsed < 250, `placing 50 cards in a 400-card section took ${elapsed} ms`);
});

test('hosts group by the scan range, not by a fixed /24', () => {
  // One /22: the third octet runs 0-3, which is what a /22 masks.
  const block = (octet) =>
    Array.from({ length: 3 }, (_, index) => `<host><status state="up"/><address addr="10.0.${octet}.${index + 1}" addrtype="ipv4"/></host>`).join('');
  const xml = `<?xml version="1.0"?>
    <nmaprun scanner="nmap" args="nmap -sn -oX wide.xml 10.0.0.0/22" start="1761998400">
      ${block(0)}${block(1)}${block(2)}${block(3)}
    </nmaprun>`;

  const wide = createDocFromScan(parseNmapXml(xml, 'wide.xml'));
  assert.deepEqual(wide.grouping, { ipv4: 22 }, 'the /22 the scan names is the grouping');
  assert.equal(wide.targets[0], '10.0.0.0/22');
  const sections = wide.nodes.filter((node) => node.kind === 'section');
  assert.equal(sections.length, 1);
  assert.equal(sections[0].cidr, '10.0.0.0/22');
  assert.equal(wide.nodes.filter((node) => node.kind === 'host').length, 12);

  // A /24 scan keeps /24 frames; with no target information at all the grouping is
  // simply absent, and the layout falls back to the usual /24.
  const narrow = createDocFromScan(parseNmapXml(xml.replace('10.0.0.0/22', '10.0.0.0/24'), 'narrow.xml'));
  assert.deepEqual(narrow.grouping, { ipv4: 24 });
  assert.equal(narrow.nodes.filter((node) => node.kind === 'section').length, 4, 'one frame per /24');

  const blind = createDocFromScan(parseNmapXml(xml.replace('args=', 'argsx='), 'blind.xml'));
  assert.equal(blind.grouping, undefined, 'nothing to suggest a grouping from');
  assert.equal(blind.nodes.filter((node) => node.kind === 'section').length, 4);

  const explicit = createDocFromScan(parseNmapXml(xml, 'wide.xml'), { ipv4: 30 });
  assert.deepEqual(explicit.grouping, { ipv4: 30 });
  assert.equal(explicit.nodes.filter((node) => node.kind === 'section').length, 4, 'a /30 holds three hosts');
});

test('an IPv6 scan groups by its real /64 and sorts numerically', () => {
  const xml = `<?xml version="1.0"?>
    <nmaprun scanner="nmap" args="nmap -6 -oX v6.xml 2001:db8:1:2::/64">
      <host><status state="up"/><address addr="2001:db8:1:2::10" addrtype="ipv6"/></host>
      <host><status state="up"/><address addr="2001:db8:1:2::2" addrtype="ipv6"/></host>
      <host><status state="up"/><address addr="2001:db8:1:9::1" addrtype="ipv6"/></host>
    </nmaprun>`;

  const doc = createDocFromScan(parseNmapXml(xml, 'v6.xml'));
  const cidrs = doc.nodes.filter((node) => node.kind === 'section').map((node) => node.cidr);
  assert.deepEqual(cidrs, ['2001:db8:1:2::/64', '2001:db8:1:9::/64']);

  const section = doc.nodes.find((node) => node.cidr === '2001:db8:1:2::/64');
  const ordered = doc.nodes.filter((node) => node.parentId === section.id).map((node) => node.position.y);
  assert.deepEqual(ordered, [...ordered].sort((a, b) => a - b), '::2 is drawn above ::10');
});

test('regrouping rebuilds generated frames and leaves hand-made sections alone', () => {
  const doc = createDocFromScan(sampleScan());
  const host = doc.nodes.find((node) => node.kind === 'host');
  const manual = {
    ...doc,
    nodes: [
      ...doc.nodes,
      { id: 'section:mine', kind: 'section', layerId: MAIN_LAYER, position: { x: 4000, y: 4000 }, cidr: '10.9.9.0/24', label: 'My rack', size: { w: 520, h: 360 }, manualSize: true },
      { ...host, id: 'host:rack-1', parentId: 'section:mine', position: { x: 40, y: 80 } },
    ],
  };

  const regrouped = regroupSections(manual, { ipv4: 23 });
  const mine = regrouped.nodes.find((node) => node.id === 'section:mine');
  assert.deepEqual(mine.position, { x: 4000, y: 4000 }, 'a hand-made section does not move');
  assert.equal(regrouped.nodes.find((node) => node.id === 'host:rack-1').parentId, 'section:mine');

  const frames = regrouped.nodes.filter((node) => node.kind === 'section' && !node.label && node.cidr);
  assert.ok(frames.length > 0);
  assert.ok(frames.every((node) => node.cidr.endsWith('/23')), 'generated frames follow the new grouping');
  assert.deepEqual(regrouped.grouping, { ipv4: 23 });

  const moved = regrouped.nodes.filter((node) => node.kind === 'host' && node.parentId !== 'section:mine');
  assert.ok(moved.every((node) => frames.some((frame) => frame.id === node.parentId)));
  assert.equal(moved.length, doc.nodes.filter((node) => node.kind === 'host').length, 'no card is lost');
  assert.equal(new Set(regrouped.nodes.map((node) => node.id)).size, regrouped.nodes.length, 'ids stay unique');
});

/** A frame holding two frames, each with a card – the shape the nesting work adds. */
const nestedDoc = () => {
  const doc = createDocFromScan(sampleScan());
  const sections = doc.nodes.filter((node) => node.kind === 'section').slice(0, 2);
  const outer = {
    id: 'section:outer',
    kind: 'section',
    layerId: MAIN_LAYER,
    position: { x: 2000, y: 2000 },
    label: 'HQ',
  };
  const inner = sections.map((section, index) => {
    const absolute = absolutePosition(section, new Map(doc.nodes.map((node) => [node.id, node])));
    return {
      ...section,
      parentId: outer.id,
      position: { x: 40 + index * 420, y: 80 },
      size: undefined,
      manualSize: false,
      collapsed: false,
      // The originals are left where they were; this frame is the group's.
      label: `inner-${index}`,
      _absolute: absolute,
    };
  });
  const nodes = [
    ...doc.nodes.filter((node) => !sections.some((section) => section.id === node.id)),
    ...inner.map(({ _absolute, ...node }) => node),
    outer,
  ];
  return { doc: { ...doc, nodes }, outer, inner: inner.map(({ _absolute, ...node }) => node) };
};

test('a section can hold sections, and nothing can be dropped into itself', () => {
  const { doc, outer, inner } = nestedDoc();
  const moved = setNodeSection(doc, inner[0].id, outer.id, 'append');
  const item = moved.nodes.find((node) => node.id === inner[0].id);
  assert.equal(item.parentId, outer.id);
  assert.ok(item.position.x >= 24 && item.position.y >= 44, 'positioned inside the parent frame');

  assert.equal(setNodeSection(moved, outer.id, inner[0].id), moved, 'a frame never moves into its own child');
  assert.equal(setNodeSection(moved, outer.id, outer.id), moved, 'a frame never moves into itself');

  const released = setNodeSection(moved, inner[0].id, null);
  assert.equal(released.nodes.find((node) => node.id === inner[0].id).parentId, null);

  const descendants = descendantNodeIds(doc.nodes, outer.id);
  for (const node of inner) assert.ok(descendants.has(node.id), 'a nested frame is a descendant');
  assert.equal(descendants.has('section:outer'), false, 'a frame is not its own descendant');
  assert.ok(
    descendants.size > inner.length,
    'the cards inside the nested frames come along, so they are descendants too',
  );
});

test('a frame is measured from its finished children, so nesting round sizes hold', () => {
  const { doc, outer, inner } = nestedDoc();
  const sizeOf = nodeSizer(doc.nodes);
  const innerSize = sizeOf(inner[0]);
  assert.ok(innerSize.w >= SECTION_MIN_W && innerSize.h >= SECTION_MIN_H);
  assert.deepEqual(measureSection(inner[0], doc.nodes.filter((node) => node.parentId === inner[0].id)), innerSize);

  const outerSize = sizeOf(outer);
  assert.ok(
    outerSize.w > inner[0].position.x + innerSize.w,
    'the outer frame encloses the inner one at its position',
  );
  assert.ok(outerSize.h > inner[0].position.y + innerSize.h);

  const frames = sectionFrames(doc.nodes);
  const outerFrame = frames.find((frame) => frame.id === outer.id);
  const innerFrame = frames.find((frame) => frame.id === inner[0].id);
  assert.equal(innerFrame.x, outerFrame.x + inner[0].position.x, 'nested frames are found by absolute position');
  const centre = { x: innerFrame.x + innerFrame.w / 2, y: innerFrame.y + innerFrame.h / 2 };
  assert.equal(sectionAt(doc.nodes, centre), inner[0].id, 'the innermost frame wins the hit test');
});

test('a collapsed frame hides the frames and cards inside it', () => {
  const { doc, outer } = nestedDoc();
  const collapsed = patchNode(doc, outer.id, { collapsed: true });
  const scene = buildScene(collapsed, defaultRiskPolicy());
  assert.equal(scene.ids.has(outer.id), true, 'the collapsed frame is still drawn');
  const nested = collapsed.nodes.filter((node) => node.parentId === outer.id);
  assert.ok(nested.length > 0);
  for (const node of nested) {
    assert.equal(scene.ids.has(node.id), false, `${node.id} is hidden with its parent`);
  }
  const nestedCards = collapsed.nodes.filter((node) => nested.some((item) => item.id === node.parentId));
  assert.ok(nestedCards.length > 0);
  for (const node of nestedCards) assert.equal(scene.ids.has(node.id), false);
});

test('grouping a selection builds a frame around it and keeps every position', () => {
  const { doc, outer, inner } = nestedDoc();
  const byId = new Map(doc.nodes.map((node) => [node.id, node]));
  const before = inner.map((node) => absolutePosition(node, byId));

  const result = groupIntoSection(doc, inner.map((node) => node.id), 'Both racks');
  assert.ok(result);
  const section = result.doc.nodes.find((node) => node.id === result.id);
  assert.equal(section.kind, 'section');
  assert.equal(nodeTitle(section), 'Both racks');

  const after = new Map(result.doc.nodes.map((node) => [node.id, node]));
  inner.forEach((node, index) => {
    const placed = after.get(node.id);
    assert.equal(placed.parentId, result.id, 'the selected frames become children of the new one');
    assert.deepEqual(absolutePosition(placed, after), before[index], 'grouping never moves anything');
  });

  const frame = sectionFrames(result.doc.nodes).find((item) => item.id === result.id);
  const child = sectionFrames(result.doc.nodes).find((item) => item.id === inner[0].id);
  assert.ok(frame.x <= child.x && frame.y <= child.y, 'the new frame encloses its members');
  assert.ok(frame.x + frame.w >= child.x + child.w && frame.y + frame.h >= child.y + child.h);
});

test('grouping frames does not lift the cards out of them', () => {
  const { doc, inner } = nestedDoc();
  const memberCards = doc.nodes.filter((node) => node.parentId === inner[0].id);
  assert.ok(memberCards.length > 0);

  const result = groupIntoSection(doc, inner.map((node) => node.id));
  assert.ok(result);
  for (const card of memberCards) {
    assert.equal(
      result.doc.nodes.find((node) => node.id === card.id).parentId,
      inner[0].id,
      'only the outermost members are re-parented',
    );
  }
});

test('a note keeps the size it was dragged to', () => {
  const doc = createDocFromScan(sampleScan());
  const note = { id: 'note:one', kind: 'note', layerId: NOTES_LAYER, position: { x: 0, y: 0 }, notes: 'hello' };
  const withNote = { ...doc, nodes: [...doc.nodes, note] };
  assert.deepEqual(nodeSize(note), { w: NOTE_W, h: NOTE_H });

  const sized = setNoteSize(withNote, note.id, { w: 320.4, h: 210.6 });
  const stored = sized.nodes.find((node) => node.id === note.id);
  assert.deepEqual(stored.size, { w: 320, h: 211 });
  assert.deepEqual(nodeSize(stored), { w: 320, h: 211 });

  assert.equal(withNote.nodes.find((node) => node.id === note.id).size, undefined, 'the source is untouched');
  assert.deepEqual(setNoteSize(withNote, 'host:nope', { w: 10, h: 10 }), withNote, 'only a note can be resized');
  assert.equal(setNoteSize(sized, note.id, null).nodes.find((node) => node.id === note.id).size, undefined);
});

test('deleting a frame adopts what it held at any depth', () => {
  const { doc, outer, inner } = nestedDoc();
  const byId = new Map(doc.nodes.map((node) => [node.id, node]));
  const card = doc.nodes.find((node) => node.parentId === inner[0].id);
  const where = absolutePosition(card, byId);

  const removed = removeNodes(doc, [outer.id, ...inner.map((node) => node.id)]);
  const adopted = removed.nodes.find((node) => node.id === card.id);
  assert.equal(adopted.parentId, null);
  assert.deepEqual(adopted.position, where, 'it keeps the place it had on the canvas');
});
