import assert from 'node:assert/strict';
import test from 'node:test';

import { routeEdges } from '../src/doc/docFromScan';
import { MAIN_LAYER } from '../src/doc/types';
import { parseNmapXml } from '../src/nmap/parseNmapXml';
import { SAMPLE_FILE_NAME, SAMPLE_SCAN_XML } from '../src/data/sampleScan';

/**
 * Route edges are the picture of "this trace went through these boxes". A scan
 * with two independent paths must draw two paths, not the cross product of them.
 */

const origin = { id: 'origin', kind: 'origin', layerId: MAIN_LAYER, position: { x: 0, y: 0 } };

const hop = (ip, depth) => ({
  id: `hop:${ip}`,
  kind: 'hop',
  layerId: MAIN_LAYER,
  position: { x: 0, y: 0 },
  address: ip,
  depth,
});

const host = (ip, hops, depth) => ({
  id: `host:${ip}`,
  kind: 'host',
  layerId: MAIN_LAYER,
  position: { x: 0, y: 0 },
  ...(depth ? { depth } : {}),
  host: { id: `h-${ip}`, ip, hostnames: [], status: 'up', os: [], ports: [], scripts: [], hops },
});

const pairs = (edges) => edges.map((edge) => `${edge.source} -> ${edge.target}`).sort();

test('two independent traces stay two paths', () => {
  const nodes = [
    origin,
    hop('10.0.0.1', 1),
    hop('10.0.0.2', 2),
    hop('10.1.0.1', 1),
    hop('10.1.0.2', 2),
    host('10.0.0.50', ['10.0.0.1', '10.0.0.2', '10.0.0.50']),
    host('10.1.0.50', ['10.1.0.1', '10.1.0.2', '10.1.0.50']),
  ];

  assert.deepEqual(pairs(routeEdges(nodes)), [
    'hop:10.0.0.1 -> hop:10.0.0.2',
    'hop:10.0.0.2 -> host:10.0.0.50',
    'hop:10.1.0.1 -> hop:10.1.0.2',
    'hop:10.1.0.2 -> host:10.1.0.50',
    'origin -> hop:10.0.0.1',
    'origin -> hop:10.1.0.1',
  ]);
});

test('a shared trunk is one line, and every branch leaves from it', () => {
  const nodes = [
    origin,
    hop('10.0.0.1', 1),
    hop('10.0.0.2', 2),
    host('10.0.0.51', ['10.0.0.1', '10.0.0.2']),
    host('10.0.0.52', ['10.0.0.1', '10.0.0.2']),
    host('10.0.0.53', ['10.0.0.1', '10.0.0.2']),
  ];

  assert.deepEqual(pairs(routeEdges(nodes)), [
    'hop:10.0.0.1 -> hop:10.0.0.2',
    'hop:10.0.0.2 -> host:10.0.0.51',
    'hop:10.0.0.2 -> host:10.0.0.52',
    'hop:10.0.0.2 -> host:10.0.0.53',
    'origin -> hop:10.0.0.1',
  ]);
});

test('a router that is also a scanned host is drawn once, on the path', () => {
  const nodes = [
    origin,
    host('10.0.0.1', ['10.0.0.1'], 1),
    host('10.0.0.50', ['10.0.0.1', '10.0.0.50']),
  ];

  assert.deepEqual(pairs(routeEdges(nodes)), ['host:10.0.0.1 -> host:10.0.0.50', 'origin -> host:10.0.0.1']);
});

test('a card no trace names gets no invented route', () => {
  const nodes = [origin, host('10.0.0.7', []), host('10.0.0.8', [])];
  assert.deepEqual(routeEdges(nodes), []);
});

test('every sample route edge is a consecutive pair on a real trace', () => {
  const scan = parseNmapXml(SAMPLE_SCAN_XML, SAMPLE_FILE_NAME);
  const nodes = [
    origin,
    ...scan.hosts.flatMap((entry) =>
      entry.hops
        .filter((ip) => ip !== entry.ip)
        .map((ip) => hop(ip, entry.hops.indexOf(ip) + 1)),
    ),
    ...scan.hosts.map((entry) => host(entry.ip, entry.hops)),
  ];
  // One card per address, as the document has it.
  const unique = [...new Map(nodes.map((node) => [node.id, node])).values()];
  const byId = new Map(unique.map((node) => [node.id, node]));

  const traces = new Set(
    scan.hosts.map((entry) => {
      const path = entry.hops.filter((ip) => ip !== entry.ip);
      return path.map((ip, index) => `${path[index - 1] ?? 'origin'} -> ${ip}`).join('|');
    }),
  );

  for (const edge of routeEdges(unique)) {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    assert.ok(source && target, `${edge.id} names cards that exist`);
    const sourceAddress = source ? (source.address ?? source.host?.ip ?? 'origin') : '';
    const targetAddress = target ? (target.address ?? target.host?.ip ?? '') : '';
    const isConsecutive = scan.hosts.some((entry) => {
      const path = [null, ...entry.hops.filter((ip) => ip !== entry.ip), entry.ip];
      for (let index = 1; index < path.length; index += 1) {
        const from = path[index - 1] ?? 'origin';
        if (from === sourceAddress && path[index] === targetAddress) return true;
      }
      return false;
    });
    assert.ok(isConsecutive, `${edge.id} follows a trace`);
  }
  assert.ok(traces.size > 0);
});
