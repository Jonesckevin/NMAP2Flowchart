import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import test from 'node:test';

import { toDrawio } from '../src/export/drawio';
import { toMermaid } from '../src/export/mermaid';
import { toSvg } from '../src/export/svg';
import { toRiskCsv } from '../src/export/riskReport';
import { createDocFromScan } from '../src/doc/docFromScan';
import { addLink } from '../src/doc/operations';
import { parseNmapXml } from '../src/nmap/parseNmapXml';
import { defaultRiskPolicy, nodeRisk, riskSummary } from '../src/doc/risk';
import { nodeTitle } from '../src/doc/types';
import { mixHex, readableColor } from '../src/doc/paint';
import { SAMPLE_FILE_NAME, SAMPLE_SCAN_XML } from '../src/data/sampleScan';
import { fixture, updateGoldens } from './helpers.mjs';
import { iconById } from '../src/icons/registry';
import { NETWORK_EQUIPMENT_ICON_IDS } from '../src/icons/networkVariants';

/**
 * The exporters are the part of the app with no browser to fall back on: the
 * canvas can be checked by eye, an exported file cannot. These snapshots pin the
 * geometry, ordering and styling so a refactor cannot silently reshape a
 * customer's diagram. `N2F_GOLDEN=1 npm run test:doc` rewrites them on purpose.
 */
const doc = createDocFromScan(parseNmapXml(SAMPLE_SCAN_XML, SAMPLE_FILE_NAME));
const policy = defaultRiskPolicy();

function hasFilledFace(node) {
  if (Array.isArray(node)) return node.some(hasFilledFace);
  if (!node || typeof node !== 'object') return false;
  if (
    (node.type === 'polygon' || node.type === 'ellipse') &&
    typeof node.props?.fill === 'string'
  ) {
    return true;
  }
  return hasFilledFace(node.props?.children);
}

async function golden(name, actual) {
  const file = fixture(name);
  if (updateGoldens) {
    await writeFile(file, actual, 'utf8');
    return;
  }
  const expected = await readFile(file, 'utf8');
  assert.equal(
    actual,
    expected,
    `${name} changed. If that was intended, regenerate with N2F_GOLDEN=1 npm run test:doc`,
  );
}

const svg = toSvg(doc, policy);
const drawio = toDrawio(doc, policy);
const mermaid = toMermaid(doc, policy);

test('svg export is stable', async () => {
  assert.ok(svg.width > 0 && svg.height > 0);
  assert.match(svg.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="\d+" height="\d+"/);
  assert.ok(svg.svg.includes('10.0.0.40'), 'cards carry their address');
  assert.ok(svg.svg.includes('10.0.0.0/24'), 'sections carry their subnet');
  await golden('sample.svg', svg.svg);
});

test('draw.io export is stable', async () => {
  assert.match(drawio, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.ok(drawio.includes('<mxGraphModel'));
  assert.ok(drawio.includes('10.0.0.40'));
  await golden('sample.drawio', drawio);
});

test('mermaid export is stable', async () => {
  assert.match(mermaid, /^(flowchart|graph) /);
  await golden('sample.mmd', mermaid);
});

test('exporters are deterministic', () => {
  const again = toSvg(createDocFromScan(parseNmapXml(SAMPLE_SCAN_XML, SAMPLE_FILE_NAME)), policy);
  assert.equal(again.svg, svg.svg);
  assert.equal(again.width, svg.width);
});

test('exports follow the resolved risk policy', () => {
  const nothing = toSvg(doc, { version: 1, levels: [] });
  assert.notEqual(nothing.svg, svg.svg, 'a policy with no levels must not be flagged in the picture');
  assert.equal(toMermaid(doc, { version: 1, levels: [] }).includes('risk_critical'), false);
});

test('risk port labels keep their level hue with readable ink in both themes', () => {
  const host = doc.nodes.find((node) => node.kind === 'host' && nodeRisk(node.host, policy));
  assert.ok(host);
  const risk = nodeRisk(host.host, policy);
  const lightInk = readableColor(risk.color, mixHex('#ffffff', risk.color, 0.16));
  const darkInk = readableColor(risk.color, mixHex('#161f2a', risk.color, 0.16));

  assert.ok(toSvg(doc, policy, 'light').svg.includes(`fill="${lightInk}"`));
  assert.ok(toSvg(doc, policy, 'dark').svg.includes(`fill="${darkInk}"`));
});

test('the dark theme recolours the picture without moving it', () => {
  const dark = toSvg(doc, policy, 'dark');
  assert.equal(dark.width, svg.width, 'the palette must not change the geometry');
  assert.equal(dark.height, svg.height);
  assert.ok(dark.svg.includes('fill="#0b1118"'), 'the page is dark');
  assert.equal(dark.svg.includes('fill="#ffffff"'), false, 'no white page or card is left behind');
  assert.ok(dark.svg.includes('10.0.0.40'), 'the same cards are drawn');

  // Risk colours come from the policy, so a palette may not touch them.
  for (const colour of ['#e5484d', '#f08c2e', '#e3c53d', '#a855f7', '#3b82f6']) {
    assert.equal(
      dark.svg.includes(colour),
      svg.svg.includes(colour),
      `${colour} belongs to the risk policy, not to the theme`,
    );
  }
  assert.equal(toSvg(doc, policy, 'light').svg, svg.svg, 'light stays the default');
});

test('picture exports can hide node chrome without removing node data', () => {
  for (const design of ['detailed', 'basic']) {
    const withChrome = toSvg(doc, policy, 'light', design).svg;
    const withoutChrome = toSvg(doc, policy, 'light', design, false).svg;
    const shapeCount = (output) => (output.match(/<rect\b/g) ?? []).length;

    assert.ok(withoutChrome.includes('10.0.0.40'), `${design} keeps host data`);
    assert.ok(withoutChrome.includes('10.0.0.0/24'), `${design} keeps section labels`);
    assert.ok(shapeCount(withoutChrome) < shapeCount(withChrome), `${design} omits node surfaces`);
  }
});

test('a frame keeps its outline when the cards go borderless', () => {
  // A section frame is the grouping, not a card surface: the detailed picture draws it
  // as a dashed rect and the basic one as an unfilled rect, and both survive the switch.
  const signatures = { detailed: /stroke-dasharray="7 6"/g, basic: /<rect[^>]*fill="none"[^>]*stroke="#/g };
  for (const design of ['detailed', 'basic']) {
    const withChrome = toSvg(doc, policy, 'light', design).svg;
    const withoutChrome = toSvg(doc, policy, 'light', design, false).svg;
    const frames = (output) => (output.match(signatures[design]) ?? []).length;

    assert.ok(frames(withChrome) > 0, `${design} draws section frames`);
    assert.equal(frames(withoutChrome), frames(withChrome), `${design} keeps every section frame in the borderless picture`);
  }
});

test('borderless picture connections attach to visible node content', () => {
  for (const design of ['detailed', 'basic']) {
    const withChrome = toSvg(doc, policy, 'light', design, true).svg;
    const withoutChrome = toSvg(doc, policy, 'light', design, false).svg;
    const firstRoute = (output) => output.match(/<path d="M ([\d.-]+) ([\d.-]+)[^"]*" fill="none" stroke="#8ba1b8"/);

    assert.notDeepEqual(
      firstRoute(withoutChrome)?.slice(1),
      firstRoute(withChrome)?.slice(1),
      `${design} connection endpoints move with the visible content`,
    );
  }
});

test('a hidden layer and a focused layer change what the picture holds', () => {
  const hidden = { ...doc, layers: doc.layers.map((layer) => ({ ...layer, visible: false })) };
  const empty = toSvg(hidden, policy);
  assert.equal(empty.svg.includes('10.0.0.40'), false);
  assert.equal(toDrawio(hidden, policy).includes('10.0.0.40'), false);

  const focused = { ...doc, focusedLayerId: doc.layers[0].id };
  assert.equal(toSvg(focused, policy).svg.includes('10.0.0.40'), true);

  const otherFocus = { ...doc, focusedLayerId: doc.layers[1].id };
  assert.equal(toSvg(otherFocus, policy).svg.includes('10.0.0.40'), false);
});

test('a collapsed section hides its cards in every picture format', () => {
  const section = doc.nodes.find((node) => node.kind === 'section');
  const collapsed = {
    ...doc,
    nodes: doc.nodes.map((node) => (node.id === section.id ? { ...node, collapsed: true } : node)),
  };

  for (const [name, output] of [
    ['svg', toSvg(collapsed, policy).svg],
    ['drawio', toDrawio(collapsed, policy)],
  ]) {
    assert.equal(output.includes('10.0.0.40'), false, `${name} hides cards inside a collapsed section`);
  }
});

test('a label cannot smuggle markup, control characters or syntax into an export', () => {
  const card = doc.nodes.find((node) => node.host);
  assert.ok(card, 'the sample scan has at least one host card');
  const hostile = {
    ...doc,
    // Short enough not to be truncated by the SVG's width fitting.
    nodes: doc.nodes.map((node) => (node.id === card.id ? { ...node, label: '<b>x</b>\u0007' } : node)),
    edges: doc.edges.map((edge, index) => (index === 0 ? { ...edge, label: 'a|b #c "d" \u0000' } : edge)),
  };

  const svgOut = toSvg(hostile, policy).svg;
  const drawioOut = toDrawio(hostile, policy);
  const mermaidOut = toMermaid(hostile, policy);

  for (const [name, output] of [
    ['svg', svgOut],
    ['drawio', drawioOut],
    ['mermaid', mermaidOut],
  ]) {
    assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(output), false, `${name} drops control characters`);
  }
  assert.ok(svgOut.includes('&lt;b&gt;x&lt;/b&gt;'), 'svg escapes markup');
  // draw.io decodes XML and then HTML, so user text is escaped twice on purpose.
  assert.ok(drawioOut.includes('&amp;lt;b&amp;gt;x&amp;lt;/b&amp;gt;'), 'draw.io keeps markup visible as text');
  assert.equal(drawioOut.includes('<b>x</b>'), false, 'draw.io does not treat a label as markup');
  assert.ok(mermaidOut.includes('#124;'), 'mermaid escapes the pipe that would end an edge label');
  assert.ok(mermaidOut.includes('#35;'), 'mermaid escapes the hash that starts an entity');
  assert.equal(mermaidOut.includes('|a|b'), false, 'no raw pipe survives in an edge label');
});

test('the exporters follow the sides and the arrowhead a connection was given', () => {
  // The sample scan links its cards by traces only, so draw one by hand.
  const drawn = (patch) => {
    const hosts = doc.nodes.filter((node) => node.kind === 'host');
    const taken = new Set(doc.edges.flatMap((edge) => [`${edge.source}|${edge.target}`, `${edge.target}|${edge.source}`]));
    let pair;
    for (const first of hosts) {
      const second = hosts.find((node) => node !== first && !taken.has(`${first.id}|${node.id}`));
      if (second) {
        pair = [first, second];
        break;
      }
    }
    const linked = addLink(doc, pair[0].id, pair[1].id, { from: 't', to: 'b' });
    const link = linked.edges.at(-1);
    return { ...linked, edges: [{ ...link, ...patch }] };
  };
  const heads = (output) => output.match(/d="M 0 0 L/g)?.length ?? 0;

  assert.equal(heads(toSvg(drawn({ arrow: 'none' }), policy).svg), 0, 'no arrowhead when none was asked for');
  assert.equal(heads(toSvg(drawn({ arrow: 'target' }), policy).svg), 1, 'one arrowhead at the target');
  assert.equal(heads(toSvg(drawn({ arrow: 'source' }), policy).svg), 1, 'one arrowhead at the source');
  assert.equal(heads(toSvg(drawn({ arrow: 'both' }), policy).svg), 2, 'two arrowheads for both ends');

  assert.notEqual(
    toSvg(drawn({ from: 'l', to: 'r' }), policy).svg,
    toSvg(drawn({ from: 't', to: 'b' }), policy).svg,
    'the sides decide where the line meets the cards',
  );

  const drawioOut = toDrawio(drawn({ arrow: 'both' }), policy);
  assert.ok(drawioOut.includes('exitX=0.5;exitY=0'), 'draw.io leaves the top edge');
  assert.ok(drawioOut.includes('entryX=0.5;entryY=1'), 'and arrives at the bottom edge');
  assert.ok(drawioOut.includes('startArrow=block'), 'draw.io draws the source arrowhead');
  assert.ok(drawioOut.includes('endArrow=block'), 'draw.io draws the target arrowhead');
  assert.ok(
    toDrawio(drawn({ from: 'l', to: 'r' }), policy).includes('exitX=0;exitY=0.5;exitDx=0;exitDy=0;entryX=1;entryY=0.5'),
    'a left-to-right link keeps the default sides',
  );
  assert.equal(toDrawio(drawn({ arrow: 'none' }), policy).includes('endArrow=block'), false);

  const solid = toMermaid(drawn({ arrow: 'target', line: 'solid' }), policy);
  assert.ok(solid.includes('-->'), 'a solid link points with -->');
  assert.ok(toMermaid(drawn({ arrow: 'both', line: 'solid' }), policy).includes('<-->'), 'both ends point with <-->');
  assert.ok(toMermaid(drawn({ arrow: 'none', line: 'dashed' }), policy).includes('-.-'), 'a plain dotted link is -.-');
});

test('nothing is drawn outside the picture, whichever way a connection runs', () => {
  const hosts = doc.nodes
    .filter((node) => node.kind === 'host')
    .sort((a, b) => a.position.x - b.position.x);
  const right = hosts.at(-1);
  const left = hosts[0];

  /** Connector paths only: card outlines and arrowheads are drawn inside a box. */
  const pointsOf = (d) => {
    const parts = d.match(/[A-Za-z]|-?[\d.]+/g) ?? [];
    const points = [];
    let x = 0;
    let y = 0;
    // H and V take one number, every other command here takes x/y pairs.
    let pending = 'pair-x';
    for (const part of parts) {
      if (/[A-Za-z]/.test(part)) {
        const command = part.toUpperCase();
        pending = command === 'H' ? 'x' : command === 'V' ? 'y' : 'pair-x';
        continue;
      }
      const value = Number(part);
      if (pending === 'x') {
        x = value;
        pending = 'pair-x';
        points.push({ x, y });
      } else if (pending === 'y') {
        y = value;
        pending = 'pair-x';
        points.push({ x, y });
      } else if (pending === 'pair-x') {
        x = value;
        pending = 'pair-y';
      } else {
        y = value;
        pending = 'pair-x';
        points.push({ x, y });
      }
    }
    return points;
  };
  const connector = (svg) => [...svg.matchAll(/<path d="([^"]+)" fill="none"/g)].flatMap((m) => pointsOf(m[1]));

  /** Everything inside the group is offset by it, so measure in page coordinates. */
  const shiftOf = (svg) => {
    const group = /<g transform="translate\((-?[\d.]+) (-?[\d.]+)\)">/.exec(svg);
    return { x: group ? Number(group[1]) : 0, y: group ? Number(group[2]) : 0 };
  };

  const inside = (svg, width, height, label) => {
    const shift = shiftOf(svg);
    for (const point of connector(svg)) {
      const x = point.x + shift.x;
      const y = point.y + shift.y;
      assert.ok(x >= 0 && x <= width && y >= 0 && y <= height, `${label}: (${x}, ${y}) is outside ${width}×${height}`);
    }
  };

  // Right to left: an unconditional bend would throw the curve past the left edge.
  const backwards = addLink(doc, right.id, left.id, { from: 'r', to: 'l' });
  const back = toSvg(backwards, policy);
  inside(back.svg, back.width, back.height, 'right to left');

  // And cards above or left of the origin have to move the page, not fall off it.
  const shifted = {
    ...doc,
    nodes: doc.nodes.map((node) => ({ ...node, position: { x: node.position.x - 400, y: node.position.y - 400 } })),
  };
  const moved = toSvg(shifted, policy);
  inside(moved.svg, moved.width, moved.height, 'shifted origin');
  const shift = shiftOf(moved.svg);
  const boxes = [...moved.svg.matchAll(/<rect x="(-?[\d.]+)" y="(-?[\d.]+)"/g)].map((m) => ({
    x: +m[1] + shift.x,
    y: +m[2] + shift.y,
  }));
  assert.ok(boxes.every((box) => box.x >= 0 && box.y >= 0), 'no card is drawn at a negative coordinate');
});

test('the CSV report marks spreadsheet formulas as text', () => {
  const summary = riskSummary(
    [
      {
        id: 'node-1',
        kind: 'host',
        layerId: 'layer:main',
        position: { x: 0, y: 0 },
        host: {
          id: 'h',
          ip: '10.0.0.1',
          hostnames: ['=cmd|calc'],
          status: 'up',
          os: [],
          ports: [{ port: 445, protocol: 'tcp', state: 'open', scripts: [] }],
          portsScanned: true,
          scripts: [],
          hops: [],
        },
      },
    ],
    policy,
    new Map([['layer:main', { id: 'layer:main', name: '=Bad layer', color: '#888', visible: true }]]),
  );
  const csv = toRiskCsv(summary, {
    diagram: '=scan.xml',
    scope: 'diagram',
    scopeLabel: 'whole diagram',
    policyScope: 'the built-in default',
    generated: '2026-01-01T00:00:00.000Z',
  });
  const row = csv.split('\r\n').find((line) => line.includes("'=cmd"));
  assert.ok(row, 'the row with a formula-like hostname is prefixed');
  assert.ok(row.includes("'=cmd|calc"), 'hostname is marked as text');
  assert.equal(/,[=+]/.test(csv), false, 'no cell starts with a bare = or +');
});

test('the host inventory is a table of what the canvas shows', async () => {
  const { toInventoryCsv, toInventoryMarkdown } = await import('../src/export/inventory');
  const { createDocFromScan } = await import('../src/doc/docFromScan');
  const { parseNmapXml } = await import('../src/nmap/parseNmapXml');
  const { defaultRiskPolicy } = await import('../src/doc/risk');
  const { SAMPLE_FILE_NAME, SAMPLE_SCAN_XML } = await import('../src/data/sampleScan');
  const { MAIN_LAYER } = await import('../src/doc/types');

  const doc = createDocFromScan(parseNmapXml(SAMPLE_SCAN_XML, SAMPLE_FILE_NAME));
  const policy = defaultRiskPolicy();
  const meta = {
    diagram: doc.fileName,
    scopeLabel: 'whole diagram',
    policyScope: 'default',
    generated: '2025-11-01T12:00:00.000Z',
  };

  const markdown = toInventoryMarkdown(doc, policy, meta);
  assert.match(markdown, /^# lab-scan\.xml – host inventory$/m);
  assert.match(markdown, /\| Address \| Names \| Role \| OS \| Open ports \| Risk \| Findings \| Layer \|/);
  assert.match(markdown, /\| 10\.0\.0\.1 \|/);
  assert.match(markdown, /## 10\.0\.0\.0\/24/);
  assert.match(markdown, /\d+ hosts, \d+ open ports, \d+ findings?\./);

  const csv = toInventoryCsv(doc, policy, meta);
  const [comment, header, ...rows] = csv.split('\r\n');
  assert.match(comment, /^# lab-scan\.xml · host inventory/);
  assert.equal(header, 'section,address,names,role,os,open_ports,risk,cves,layer');
  assert.ok(rows.length >= 12, 'one row per host card');
  assert.ok(rows.some((row) => row.includes('10.0.0.1')));

  // Hidden layers and a focused layer narrow the table exactly like the picture.
  const hidden = {
    ...doc,
    layers: doc.layers.map((layer) => (layer.id === MAIN_LAYER ? { ...layer, visible: false } : layer)),
  };
  assert.match(toInventoryMarkdown(hidden, policy, meta), /No host cards are in the exported scope/);
  assert.equal(toInventoryCsv(hidden, policy, meta).split('\r\n').length, 2, 'header only');
});

test('a table survives pipes, newlines and formula-looking cells', async () => {
  const { toInventoryCsv, toInventoryMarkdown } = await import('../src/export/inventory');
  const { emptyDoc } = await import('../src/doc/docFromScan');
  const { MAIN_LAYER } = await import('../src/doc/types');
  const { defaultRiskPolicy } = await import('../src/doc/risk');

  const doc = {
    ...emptyDoc(),
    nodes: [
      {
        id: 'host:odd',
        kind: 'host',
        layerId: MAIN_LAYER,
        position: { x: 0, y: 0 },
        host: {
          id: 'h',
          ip: '10.0.0.99',
          hostnames: ['a|b', 'second line\nhere', '=cmd()'],
          status: 'up',
          os: [{ name: 'Linux | 6', accuracy: 90 }],
          ports: [{ port: 22, protocol: 'tcp', state: 'open', service: 'ssh', scripts: [] }],
          scripts: [],
          hops: [],
        },
      },
      {
        id: 'host:formula',
        kind: 'host',
        layerId: MAIN_LAYER,
        position: { x: 0, y: 200 },
        host: {
          id: 'h2',
          ip: '10.0.0.98',
          hostnames: ['=cmd()'],
          status: 'up',
          os: [],
          ports: [],
          scripts: [],
          hops: [],
        },
      },
    ],
  };
  const meta = { diagram: 'odd', scopeLabel: 'whole diagram', policyScope: 'default', generated: 'now' };
  const policy = defaultRiskPolicy();

  const markdown = toInventoryMarkdown(doc, policy, meta);
  assert.match(markdown, /a\\\|b/, 'pipes are escaped, not left to split the table');
  assert.match(markdown, /second line here/, 'newlines become spaces');

  const csv = toInventoryCsv(doc, policy, meta);
  const row = csv.split('\r\n').find((line) => line.includes('10.0.0.99'));
  assert.ok(row);
  const formula = csv.split('\r\n').find((line) => line.includes('10.0.0.98'));
  assert.ok(formula.includes("'=cmd()"), 'a cell starting with = is marked as text so no spreadsheet runs it');
});

test('the basic design draws the same diagram with less on it', () => {
  const basic = toSvg(doc, policy, 'light', 'basic');
  assert.equal(basic.width, svg.width, 'the design must not change the geometry');
  assert.equal(basic.height, svg.height);
  assert.ok(basic.svg.includes('10.0.0.40'), 'cards keep their address');
  assert.ok(basic.svg.includes('10.0.0.0/24'), 'sections keep their title');
  assert.ok(basic.svg.includes('ws-office.lab.internal'), 'the hostname survives');
  assert.equal(basic.svg.includes('22 ssh'), false, 'port chips are detail the basic design drops');
  assert.ok(basic.svg.length < svg.svg.length, 'the basic picture is the smaller one');

  // Risk is a finding, not decoration: a flagged host keeps its outline colour.
  for (const host of doc.nodes.filter((node) => node.kind === 'host')) {
    const risk = nodeRisk(host.host, policy);
    if (!risk) continue;
    assert.ok(basic.svg.includes(risk.color), `${host.id} keeps its risk colour`);
  }

  const dark = toSvg(doc, policy, 'dark', 'basic');
  assert.ok(dark.svg.includes('fill="#0b1118"'), 'the basic design follows the dark palette');
  assert.equal(dark.width, basic.width);
});

test('networking icons use familiar symbols in both designs', () => {
  const host = {
    id: 'host:10.0.0.2',
    kind: 'host',
    layerId: 'layer:main',
    position: { x: 40, y: 40 },
    host: { id: 'h2', ip: '10.0.0.2', hostnames: [], status: 'up', os: [], ports: [], scripts: [], hops: [] },
  };
  const signatures = {
    router: ['<circle cx="12" cy="12" r="10"/>', 'M12 12V5.5M9.8 7.7 12 5.5l2.2 2.2'],
    switch: ['<rect x="3" y="5" width="18" height="14" rx="2"/>', 'M6 9h12m-2.5-2.5L18 9l-2.5 2.5'],
    hub: ['<circle cx="12" cy="12" r="3"/>', 'M12 9V4.5M12 15v4.5M9 12H4.5M15 12h4.5'],
    tap: ['<rect x="7" y="8" width="10" height="8" rx="1.5"/>', 'M2.5 10h4.5m10 0h4.5M2.5 14h4.5m10 0h4.5'],
    'span-port': ['<rect x="3" y="8" width="18" height="11" rx="2"/>', 'M11 8V4h6m-2.5-2.5L17 4l-2.5 2.5'],
  };

  for (const [id, signatureParts] of Object.entries(signatures)) {
    const mini = { ...doc, nodes: [{ ...host, icon: id }], edges: [] };
    for (const design of ['basic', 'detailed']) {
      const output = toSvg(mini, policy, 'light', design).svg;
      for (const signature of signatureParts) {
        assert.ok(output.includes(signature), `${id} renders its symbol in ${design} view`);
      }
    }
  }
});

test('network 3D variants draw shaded device faces instead of offset shadows', () => {
  const host = {
    id: 'host:10.0.0.2',
    kind: 'host',
    layerId: 'layer:main',
    position: { x: 40, y: 40 },
    host: { id: 'h2', ip: '10.0.0.2', hostnames: [], status: 'up', os: [], ports: [], scripts: [], hops: [] },
  };

  for (const id of NETWORK_EQUIPMENT_ICON_IDS) {
    const flat = iconById(id);
    const raised = iconById(`${id}-3d`);
    assert.equal(flat.style, undefined, `${id} stays flat`);
    assert.equal(raised.style, '3d', `${id} has a 3D variant`);
    assert.notEqual(raised.glyph, flat.glyph, `${id} has dedicated 3D geometry`);
    assert.equal(raised.glyph.type, 'svg', `${raised.id} wraps its geometry in a canvas SVG`);
    assert.ok(hasFilledFace(raised.glyph.props.children), `${raised.id} draws shaded faces on the canvas`);
    const diagram = { ...doc, nodes: [{ ...host, icon: raised.id }], edges: [] };
    for (const design of ['basic', 'detailed']) {
      const output = toSvg(diagram, policy, 'light', design).svg;
      assert.match(output, /<(?:polygon|ellipse)[^>]+fill="#[0-9a-f]{6}"/, `${raised.id} has a filled 3D face in ${design}`);
      assert.doesNotMatch(output, /translate\(1\.5 1\.8\)/, `${raised.id} is drawn as geometry, not a shadow in ${design}`);
      // The symbol is projected onto the device face, so the export has to keep the
      // same projection group the canvas draws or the picture drifts from the screen.
      assert.match(
        output,
        /transform="matrix\(/,
        `${raised.id} keeps its projected symbol in ${design}`,
      );
    }
  }
});

test('a section title size reaches the picture and its header band', () => {
  const section = doc.nodes.find((node) => node.kind === 'section');
  const wide = { ...doc, nodes: doc.nodes.map((node) => (node.id === section.id ? { ...node, headerSize: 26 } : node)) };
  const basic = toSvg(wide, policy, 'light', 'basic').svg;
  assert.ok(basic.includes('font-size="26"'), 'the title is drawn at the chosen size');
  assert.ok(toSvg(doc, policy, 'light', 'basic').svg.includes('font-size="13"'), 'the standard header stays 13');

  const detailed = toSvg(wide, policy, 'light', 'detailed').svg;
  assert.ok(detailed.includes('font-size="26"'), 'the detailed design follows the same header size');
});

test('a card title size reaches the picture, and the detail makes room', () => {
  const host = doc.nodes.find((node) => node.kind === 'host');
  const sized = { ...doc, nodes: doc.nodes.map((node) => (node.id === host.id ? { ...node, headerSize: 26 } : node)) };

  for (const design of ['detailed', 'basic']) {
    const svg = toSvg(sized, policy, 'light', design).svg;
    assert.ok(svg.includes(`font-size="26"`), `${design} draws the card title at the chosen size`);
    // The compact card drops the port chips and the second line rather than clipping them.
    const address = nodeTitle(host);
    assert.ok(svg.includes(address), `${design} keeps the address`);
  }

  // At the standard size the same card still shows its second line; at 26 px it gives way.
  const plain = toSvg(doc, policy, 'light', 'basic').svg;
  assert.ok(plain.includes('gw.lab.internal'), 'the standard card keeps its second line');
  assert.equal(
    toSvg(
      {
        ...doc,
        nodes: doc.nodes.map((node) =>
          node.host?.hostnames.includes('gw.lab.internal') ? { ...node, headerSize: 26 } : node,
        ),
      },
      policy,
      'light',
      'basic',
    ).svg.includes('gw.lab.internal'),
    false,
    'a big title takes the second line',
  );

  // draw.io only overrides its own typography when the document states a size.
  const cell = toDrawio(sized, policy).split('\n').find((line) => line.includes(`c_${host.id.replace(/[^0-9a-zA-Z]+/g, '_')}`));
  assert.ok(cell && cell.includes('fontSize=26'), 'the draw.io cell carries the size');
  const plainCell = toDrawio(doc, policy).split('\n').find((line) => line.includes(`c_${host.id.replace(/[^0-9a-zA-Z]+/g, '_')}`));
  assert.ok(plainCell && plainCell.includes('fontSize=11'), 'an unstyled card keeps the cell style');
});

test('a background colour paints the card and picks a readable ink', () => {
  const host = doc.nodes.find((node) => node.kind === 'host');
  const dark = { ...host, fill: '#132a4a' };
  const light = { ...host, fill: '#f2d64b' };
  const withFill = (node) => ({ ...doc, nodes: doc.nodes.map((item) => (item.id === host.id ? node : item)) });

  const darkSvg = toSvg(withFill(dark), policy, 'light', 'detailed').svg;
  assert.ok(darkSvg.includes('fill="#132a4a"'), 'the chosen colour is the card fill');
  assert.ok(darkSvg.includes('#f6f9fc'), 'white ink on a dark fill');

  const lightSvg = toSvg(withFill(light), policy, 'light', 'basic').svg;
  assert.ok(lightSvg.includes('fill="#f2d64b"'), 'the basic design paints it too');
  assert.ok(lightSvg.includes('#101820'), 'dark ink on a pale fill');

  // A section fill is a wash, so the cards inside it stay readable.
  const section = doc.nodes.find((node) => node.kind === 'section');
  const frame = { ...doc, nodes: doc.nodes.map((item) => (item.id === section.id ? { ...item, fill: '#4b9fff' } : item)) };
  assert.match(toSvg(frame, policy, 'light', 'detailed').svg, /fill="rgba\(75, 159, 255, 0\.22\)"/);

  // draw.io takes the colour as a solid fill and the ink as its font colour.
  const cell = toDrawio(withFill(dark), policy)
    .split('\n')
    .find((line) => line.includes(`c_${host.id.replace(/[^0-9a-zA-Z]+/g, '_')}`));
  assert.ok(cell && cell.includes('fillColor=#132a4a'), 'the draw.io cell is filled');
  assert.ok(cell && cell.includes('fontColor=#f6f9fc'), 'and its text follows');
});

test('the basic map paints the card icon, not the device class colour', () => {
  const basic = toSvg(doc, policy, 'light', 'basic').svg;
  const docker = doc.nodes.find((node) => node.kind === 'host' && node.icon === 'docker');
  const dockerIcon = iconById(docker.icon);
  const dockerMarkup = `<path d="${dockerIcon.logo}" fill="${dockerIcon.color}"/>`;
  assert.ok(basic.includes(dockerMarkup), 'the sample keeps its selected Docker logo in basic view');

  const detailed = toSvg(doc, policy, 'light', 'detailed').svg;
  assert.ok(detailed.includes(dockerMarkup), 'the same selected Docker logo appears in detailed view');
});

test('a faded colour keeps its hue on every surface', () => {  const host = doc.nodes.find((node) => node.kind === 'host');
  const withNode = (node) => ({ ...doc, nodes: doc.nodes.map((item) => (item.id === host.id ? node : item)) });

  // The SVG carries the alpha as an opacitiy, so the page and the grid show through.
  const faded = toSvg(withNode({ ...host, fill: '#132a4a', fillAlpha: 0.5 }), policy, 'light', 'detailed').svg;
  assert.match(faded, /fill="#132a4a" fill-opacity="0\.5"/);
  assert.equal(faded.includes('#f6f9fc'), false, 'a faded fill leaves the ink to the theme');

  // A solid fill still writes no opacity at all, which is what keeps the goldens stable.
  const solid = toSvg(withNode({ ...host, fill: '#132a4a' }), policy, 'light', 'detailed').svg;
  assert.equal(solid.includes('fill-opacity'), false);

  // An accent can be faded too: on a card the risk colour owns the edge, so the accent
  // is drawn as its stripe – and a note keeps its accent as the edge.
  const accent = toSvg(withNode({ ...host, accent: '#4b9fff', accentAlpha: 0.4 }), policy, 'light', 'detailed').svg;
  assert.match(accent, /fill="#4b9fff" fill-opacity="0\.4"/, 'the faded accent stripe');
  const noted = {
    ...doc,
    nodes: [
      ...doc.nodes,
      {
        id: 'note:faded',
        kind: 'note',
        layerId: doc.layers[0].id,
        position: { x: 900, y: 520 },
        label: 'faded',
        accent: '#4b9fff',
        accentAlpha: 0.4,
      },
    ],
  };
  assert.match(toSvg(noted, policy, 'light', 'detailed').svg, /stroke="#4b9fff" stroke-width="1" stroke-opacity="0\.4"/);
  const section = doc.nodes.find((node) => node.kind === 'section');
  const frame = {
    ...doc,
    nodes: doc.nodes.map((item) => (item.id === section.id ? { ...item, fill: '#4b9fff', fillAlpha: 0.5 } : item)),
  };
  assert.match(toSvg(frame, policy, 'light', 'detailed').svg, /fill="rgba\(75, 159, 255, 0\.11\)"/);

  // draw.io has no alpha in a cell style, so the colour is pre-blended toward the page.
  const cell = toDrawio(withNode({ ...host, fill: '#132a4a', fillAlpha: 0.5 }), policy)
    .split('\n')
    .find((line) => line.includes(`c_${host.id.replace(/[^0-9a-zA-Z]+/g, '_')}`));
  assert.ok(cell && cell.includes('fillColor=#8995a5'), 'half-faded navy on a white page');
  assert.ok(cell && cell.includes('fontColor=#111827'), 'a faded fill keeps the dark page ink');
});

test('nested frames are drawn once, outer first, in every picture export', () => {
  const outer = {
    id: 'section:hq',
    kind: 'section',
    layerId: 'layer:main',
    position: { x: -400, y: -400 },
    label: 'HQ',
  };
  const nested = { ...doc, nodes: [...doc.nodes, outer] };
  const sections = doc.nodes.filter((node) => node.kind === 'section');
  const inner = {
    ...sections[0],
    parentId: outer.id,
    position: { x: 60, y: 70 },
  };
  const nestedDoc = {
    ...nested,
    nodes: [...nested.nodes.filter((node) => node.id !== sections[0].id), inner],
  };

  const picture = toSvg(nestedDoc, policy).svg;
  assert.equal(picture.includes('HQ'), true);
  assert.equal(picture.includes(nodeTitle(inner)), true);

  const mermaid = toMermaid(nestedDoc, policy);
  assert.match(mermaid, /subgraph n_section_hq\["HQ"\]\n {4}direction TB\n {4}subgraph /, 'the inner frame is a subgraph inside the outer one');
  assert.match(mermaid, /\n {4}end\n {2}end\n/, 'both subgraphs are closed');
});
