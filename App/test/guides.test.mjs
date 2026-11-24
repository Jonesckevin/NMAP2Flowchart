import assert from 'node:assert/strict';
import test from 'node:test';

import { alignmentGuides } from '../src/graph/guides';
import { HOST_H, HOST_W } from '../src/graph/layout';

const host = (id, x, y, extra = {}) => ({
  id,
  kind: 'host',
  layerId: 'layer:main',
  position: { x, y },
  host: {
    id: `h-${id}`,
    ip: '10.0.0.1',
    hostnames: [],
    status: 'up',
    os: [],
    ports: [],
    portsScanned: true,
    scripts: [],
    hops: [],
  },
  ...extra,
});

const doc = (...nodes) => ({
  version: 2,
  fileName: 'guides.xml',
  layers: [{ id: 'layer:main', name: 'Main', color: '#888', visible: true }],
  nodes,
  edges: [],
});

test('a guide appears when a dragged card lines up with a neighbour', () => {
  const dragged = host('a', 0, 0);
  const below = host('b', 0, HOST_H + 40);

  const guides = alignmentGuides(doc(dragged, below), dragged, { x: 0, y: 0 }, 5);
  const vertical = guides.find((guide) => guide.axis === 'x');
  assert.ok(vertical, 'a shared left edge produces a vertical guide');
  assert.equal(vertical.at, 0);
  assert.equal(vertical.from, 0);
  assert.equal(vertical.to, HOST_H * 2 + 40, 'the line spans both cards');
  assert.equal(guides.some((guide) => guide.axis === 'y'), false, 'nothing lines up horizontally');
});

test('a guide is a hint, not a snap: nothing shows past the threshold', () => {
  const dragged = host('a', 0, 0);
  const near = host('b', 3, 400);
  const far = host('c', 40, 400);

  assert.ok(alignmentGuides(doc(dragged, near), dragged, { x: 0, y: 0 }, 5).length > 0);
  assert.equal(alignmentGuides(doc(dragged, far), dragged, { x: 0, y: 0 }, 5).length, 0);
});

test('the exact match wins over a near one', () => {
  const dragged = host('a', 100, 0);
  const offLeft = host('b', 103, 300);
  const onCentre = host('c', 100 + HOST_W / 2, 600);

  const vertical = alignmentGuides(doc(dragged, offLeft, onCentre), dragged, { x: 100, y: 0 }, 5).find(
    (guide) => guide.axis === 'x',
  );
  assert.ok(vertical);
  assert.equal(vertical.at, 100 + HOST_W / 2, 'the centre match beats the 3 px left-edge match');
});

test('cards inside a section align in absolute coordinates', () => {
  const section = {
    id: 'section-1',
    kind: 'section',
    layerId: 'layer:main',
    position: { x: 500, y: 500 },
    size: { w: 400, h: 300 },
  };
  // A child's position is relative to its section; the outside card is not.
  const child = host('child', 24, 60, { parentId: 'section-1' });
  const outside = host('outside', 524, 40);

  const vertical = alignmentGuides(doc(section, child, outside), child, { x: 24, y: 60 }, 5).find(
    (guide) => guide.axis === 'x',
  );
  assert.ok(vertical);
  assert.ok(Math.abs(vertical.at - 524) < 0.5, 'the shared edge is compared in absolute space');
});

test('the prepared index answers exactly like a full scan', async () => {
  const { createGuideIndex, guidesFromIndex } = await import('../src/graph/guides');
  const { absolutePosition, nodeSize } = await import('../src/doc/measure');

  // A grid plus a few off-grid cards: the index must keep the same tolerance and
  // the same span as the one-shot helper it replaced.
  const cards = [];
  for (let row = 0; row < 12; row += 1) {
    for (let col = 0; col < 12; col += 1) cards.push(host(`g${row}-${col}`, col * (HOST_W + 16), row * (HOST_H + 14)));
  }
  cards.push(host('off-1', 37.5, 611.25));
  cards.push(host('off-2', 1000.75, 3.5));
  const document = doc(...cards);
  const dragged = cards[0];
  const byId = new Map(document.nodes.map((node) => [node.id, node]));
  const index = createGuideIndex(document, dragged.id);
  const size = nodeSize(dragged);

  for (const position of [
    { x: 0, y: 0 },
    { x: 19, y: 98 },
    { x: 232, y: 110 },
    { x: -14, y: 611.25 },
    { x: 1000.75, y: 3.5 },
    { x: 5000, y: 5000 },
  ]) {
    const absolute = absolutePosition({ ...dragged, position }, byId);
    const expected = alignmentGuides(document, dragged, position, 5);
    const actual = guidesFromIndex(index, { x: absolute.x, y: absolute.y, w: size.w, h: size.h }, 5);
    assert.deepEqual(actual, expected, `position ${position.x},${position.y}`);
  }
});

test('a drag does not rescan the document per frame', async () => {
  const { createGuideIndex, guidesFromIndex } = await import('../src/graph/guides');

  const cards = Array.from({ length: 2000 }, (_, index) =>
    host(`n${index}`, (index % 40) * 240, Math.floor(index / 40) * 120),
  );
  const document = doc(...cards);

  const started = Date.now();
  const index = createGuideIndex(document, 'n0');
  const prepared = Date.now() - started;

  const frameStarted = Date.now();
  for (let step = 0; step < 600; step += 1) {
    guidesFromIndex(index, { x: step, y: step / 2, w: HOST_W, h: HOST_H }, 5);
  }
  const frames = Date.now() - frameStarted;

  assert.ok(prepared < 250, `preparing 2,000 cards took ${prepared} ms`);
  assert.ok(frames < 250, `600 drag frames took ${frames} ms`);
});
