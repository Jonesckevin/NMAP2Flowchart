import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DESIGN_EXTENSION,
  DESIGN_FORMAT,
  buildDesignFile,
  designCounts,
  looksLikeJson,
  readDesignFile,
} from '../src/doc/designFile';
import { createDocFromScan } from '../src/doc/docFromScan';
import { parseNmapXml } from '../src/nmap/parseNmapXml';
import { MAIN_LAYER } from '../src/doc/types';
import { defaultRiskPolicy } from '../src/doc/risk';
import { SAMPLE_FILE_NAME, SAMPLE_SCAN_XML } from '../src/data/sampleScan';

const sampleDoc = () => createDocFromScan(parseNmapXml(SAMPLE_SCAN_XML, SAMPLE_FILE_NAME));

test('a design file carries the whole document and only inherited risk levels', () => {
  const doc = sampleDoc();
  const plain = buildDesignFile(doc);
  assert.equal(plain.format, DESIGN_FORMAT);
  assert.equal(plain.doc, doc);
  assert.equal(plain.risk, undefined, 'the built-in default needs no snapshot');
  assert.equal(DESIGN_EXTENSION, '.nmap2flowchart.json');

  const policy = defaultRiskPolicy();
  assert.equal(buildDesignFile(doc, { policy, scope: 'default' }).risk, undefined);
  assert.equal(buildDesignFile(doc, { policy, scope: 'diagram' }).risk, undefined);
  assert.deepEqual(buildDesignFile(doc, { policy, scope: 'account' }).risk, {
    policy,
    scope: 'account',
  });
});

test('reading accepts a design file, a legacy workspace and a bare document', () => {
  const doc = sampleDoc();

  const design = readDesignFile(JSON.stringify(buildDesignFile(doc)));
  assert.equal(design.ok, true);
  assert.equal(design.doc.nodes.length, doc.nodes.length);
  assert.deepEqual(design.repair, { layers: 0, nodes: 0, edges: 0 });

  const workspace = readDesignFile(JSON.stringify({ version: 2, doc }));
  assert.equal(workspace.ok, true);
  assert.equal(workspace.doc.fileName, SAMPLE_FILE_NAME);

  // The autosave envelope carries its own storeVersion; adding it must not confuse
  // the reader, and an older envelope without it must still open.
  const envelope = readDesignFile(JSON.stringify({ storeVersion: 3, version: 2, doc }));
  assert.equal(envelope.ok, true);
  assert.equal(envelope.doc.nodes.length, doc.nodes.length);
  assert.deepEqual(envelope.repair, { layers: 0, nodes: 0, edges: 0 });

  const bare = readDesignFile(JSON.stringify(doc));
  assert.equal(bare.ok, true);
  assert.equal(bare.doc.edges.length, doc.edges.length);

  assert.equal(readDesignFile('{"hello":true}').ok, false);
  assert.equal(readDesignFile('not json').ok, false);
  assert.equal(readDesignFile('{"format":"nmap2flowchart-design","formatVersion":99,"doc":{}}').ok, false);
});

test('broken documents are repaired instead of rejected', () => {
  const doc = sampleDoc();
  const host = doc.nodes.find((node) => node.kind === 'host');
  const section = doc.nodes.find((node) => node.kind === 'section');

  const broken = JSON.parse(JSON.stringify(doc));
  broken.nodes.push({ ...broken.nodes[0] });                                  // duplicate id
  broken.nodes.push({ ...host, id: 'host:orphan', layerId: 'layer:gone' });   // deleted layer
  broken.nodes.push({ ...host, id: 'host:orphan', layerId: MAIN_LAYER });     // duplicate again
  broken.nodes.push({ id: 'host:no-host', kind: 'host', layerId: MAIN_LAYER, position: { x: 0, y: 0 } });
  broken.nodes = broken.nodes.filter((node) => node.id !== 'broken:section');
  broken.nodes.push({ id: 'child:orphan', kind: 'note', parentId: 'missing:section', layerId: MAIN_LAYER, position: { x: 1, y: 1 } });
  broken.edges.push({ id: 'edge:dangling', source: section.id, target: 'missing:node', kind: 'link' });

  const read = readDesignFile(JSON.stringify({ version: 2, doc: broken }));
  assert.equal(read.ok, true);

  assert.ok(read.repair.nodes >= 3, 'duplicates and host-less cards are dropped');
  assert.ok(read.repair.edges >= 1, 'the dangling edge is dropped');

  const ids = read.doc.nodes.map((node) => node.id);
  assert.equal(new Set(ids).size, ids.length, 'ids stay unique');
  assert.equal(read.doc.nodes.find((node) => node.id === 'host:orphan').layerId, read.doc.layers[0].id);
  assert.equal(read.doc.nodes.find((node) => node.id === 'child:orphan').parentId, null);
  assert.equal(read.doc.edges.some((edge) => edge.id === 'edge:dangling'), false);

  // Everything that survived still points at something real.
  const nodeIds = new Set(ids);
  assert.ok(read.doc.edges.every((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target)));
});

test('the risk snapshot survives a round trip', () => {
  const doc = sampleDoc();
  const policy = defaultRiskPolicy();
  policy.levels[0].label = 'Severe';
  const file = buildDesignFile(doc, { policy, scope: 'server' });
  const read = readDesignFile(JSON.stringify(file));

  assert.equal(read.ok, true);
  assert.deepEqual(read.design.risk, { policy, scope: 'server' });
  assert.equal(read.doc.risk, null, 'a snapshot is not merged into the document');
});

test('json detection prefers content over file names', () => {
  assert.equal(looksLikeJson('  \n {"version":2}'), true);
  assert.equal(looksLikeJson('\uFEFF[]'), true);
  assert.equal(looksLikeJson('<?xml version="1.0"?><nmaprun/>'), false);
});

test('design counts match the dialog preview', () => {
  const counts = designCounts(sampleDoc());
  assert.equal(counts.hosts, 12);
  assert.equal(counts.sections, 2);
  assert.equal(counts.layers, 2);
  assert.ok(counts.openPorts > 0);
});

test('a design file keeps scan history, targets and grouping', () => {
  const doc = sampleDoc();
  const host = doc.nodes.find((node) => node.host && node.host.ports.length > 0);
  const port = host.host.ports[0];
  assert.ok(host.host.seenAt, 'the parser stamps the scan time');

  const file = buildDesignFile(
    {
      ...doc,
      targets: ['10.0.0.0/24', '10.10.20.0/24'],
      grouping: { ipv4: 22 },
      nodes: doc.nodes.map((node) =>
        node.id === host.id
          ? {
              ...node,
              host: {
                ...node.host,
                seenAt: '2025-11-01T12:00:00.000Z',
                scanFile: 'lab-scan.xml',
                ports: node.host.ports.map((entry) =>
                  entry.port === port.port
                    ? { ...entry, firstSeen: '2025-10-01T00:00:00.000Z', lastSeen: '2025-11-01T12:00:00.000Z', previousState: 'filtered' }
                    : entry,
                ),
              },
            }
          : node,
      ),
    },
    { policy: defaultRiskPolicy(), scope: 'default' },
  );

  const read = readDesignFile(JSON.stringify(file));
  assert.equal(read.ok, true);
  assert.deepEqual(read.doc.targets, ['10.0.0.0/24', '10.10.20.0/24']);
  assert.deepEqual(read.doc.grouping, { ipv4: 22 });

  const restored = read.doc.nodes.find((node) => node.id === host.id);
  assert.equal(restored.host.seenAt, '2025-11-01T12:00:00.000Z');
  assert.equal(restored.host.scanFile, 'lab-scan.xml');
  const restoredPort = restored.host.ports.find((entry) => entry.port === port.port);
  assert.equal(restoredPort.firstSeen, '2025-10-01T00:00:00.000Z');
  assert.equal(restoredPort.lastSeen, '2025-11-01T12:00:00.000Z');
  assert.equal(restoredPort.previousState, 'filtered');

  // Junk in those fields is dropped, not fatal.
  const repaired = readDesignFile(
    JSON.stringify({ ...file, doc: { ...file.doc, grouping: { ipv4: 'wide', ipv6: 999 }, targets: [1, '10.0.0.0/24'] } }),
  );
  assert.equal(repaired.ok, true);
  assert.deepEqual(repaired.doc.targets, ['10.0.0.0/24']);
  assert.equal(repaired.doc.grouping, undefined);
});

test('a design file keeps a node background and drops one that is not a colour', () => {
  const doc = sampleDoc();
  const host = doc.nodes.find((node) => node.kind === 'host');
  const section = doc.nodes.find((node) => node.kind === 'section');
  const painted = {
    ...doc,
    nodes: doc.nodes.map((node) =>
      node.id === host.id ? { ...node, fill: '#4b9fff' } : node.id === section.id ? { ...node, fill: 'not-a-colour' } : node,
    ),
  };

  const read = readDesignFile(JSON.stringify(buildDesignFile(painted)));
  assert.equal(read.ok, true);
  assert.equal(read.doc.nodes.find((node) => node.id === host.id).fill, '#4b9fff');
  assert.equal(
    read.doc.nodes.find((node) => node.id === section.id).fill,
    undefined,
    'an unreadable colour leaves the node on the design default',
  );
});

test('a design file clamps a fade and keeps a solid colour solid', () => {
  const doc = sampleDoc();
  const host = doc.nodes.find((node) => node.kind === 'host');
  const section = doc.nodes.find((node) => node.kind === 'section');
  const painted = {
    ...doc,
    nodes: doc.nodes.map((node) =>
      node.id === host.id
        ? { ...node, fill: '#4b9fff', fillAlpha: 0.45, accent: '#f2d64b', accentAlpha: 1 }
        : node.id === section.id
          ? { ...node, fillAlpha: 4 }
          : node,
    ),
  };

  const read = readDesignFile(JSON.stringify(buildDesignFile(painted)));
  assert.equal(read.ok, true);
  const readHost = read.doc.nodes.find((node) => node.id === host.id);
  assert.equal(readHost.fillAlpha, 0.45);
  assert.equal(readHost.accentAlpha, undefined, 'a solid colour stores no alpha');
  assert.equal(
    read.doc.nodes.find((node) => node.id === section.id).fillAlpha,
    undefined,
    'an impossible alpha is clamped to solid rather than trusted',
  );
});

test('a design file keeps nested frames and repairs a frame that claims to hold itself', () => {
  const doc = sampleDoc();
  const outer = { id: 'section:hq', kind: 'section', layerId: MAIN_LAYER, position: { x: 0, y: 0 }, label: 'HQ' };
  const inner = doc.nodes
    .filter((node) => node.kind === 'section')
    .slice(0, 2)
    .map((node, index) => ({ ...node, parentId: outer.id, position: { x: 40 + index * 400, y: 80 } }));
  const nested = {
    ...doc,
    nodes: [...doc.nodes.filter((node) => !inner.some((item) => item.id === node.id)), ...inner, outer],
  };

  const round = readDesignFile(JSON.stringify(buildDesignFile(nested)));
  assert.equal(round.ok, true);
  for (const node of inner) {
    assert.equal(round.doc.nodes.find((item) => item.id === node.id).parentId, outer.id, 'nesting survives the file');
  }

  // A file that claims two frames each hold the other is repaired, not trusted.
  const cyclic = {
    ...nested,
    nodes: nested.nodes.map((node) =>
      node.id === outer.id ? { ...node, parentId: inner[0].id } : node,
    ),
  };
  const repaired = readDesignFile(JSON.stringify(buildDesignFile(cyclic)));
  assert.equal(repaired.ok, true);
  const byId = new Map(repaired.doc.nodes.map((node) => [node.id, node]));
  const inCycle = repaired.doc.nodes.filter((node) =>
    [outer.id, inner[0].id].includes(node.id),
  );
  assert.ok(
    inCycle.some((node) => node.parentId === null),
    'the cycle is broken by lifting one of the frames out',
  );
  const looped = repaired.doc.nodes.some((node) => {
    let current = node;
    let guard = 0;
    while (current?.parentId && guard < 64) {
      if (current.parentId === node.id) return true;
      current = byId.get(current.parentId);
      guard += 1;
    }
    return false;
  });
  assert.equal(looped, false, 'no frame is left inside itself');
});
