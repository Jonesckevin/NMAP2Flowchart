import assert from 'node:assert/strict';
import test from 'node:test';

import { runImport } from '../src/nmap/runImport';
import { parseNmapXml } from '../src/nmap/parseNmapXml';
import { createDocFromScan, previewImport, scanEffects } from '../src/doc/docFromScan';
import { MAIN_LAYER } from '../src/doc/types';
import { SAMPLE_FILE_NAME, SAMPLE_SCAN_XML } from '../src/data/sampleScan';

const sampleDoc = () => createDocFromScan(parseNmapXml(SAMPLE_SCAN_XML, SAMPLE_FILE_NAME));

const discoveryXml = `<?xml version="1.0"?>
<nmaprun scanner="nmap" args="nmap -sn -oX ping.xml 10.9.0.0/24" version="7.95">
  <host><status state="up"/><address addr="10.9.0.7" addrtype="ipv4"/></host>
  <host><status state="up"/><address addr="10.9.0.8" addrtype="ipv4"/></host>
</nmaprun>`;

test('the worker pipeline returns everything the app needs to commit', () => {
  const doc = sampleDoc();
  const result = runImport({ text: SAMPLE_SCAN_XML, fileName: SAMPLE_FILE_NAME, mode: 'merge', doc });

  assert.equal(result.ok, true);
  assert.equal(result.fileName, SAMPLE_FILE_NAME);
  assert.equal(result.mode, 'merge');
  assert.equal(result.scan.hosts.length, 12);
  assert.equal(result.added, 0, 'a re-scan of the same subnets adds nothing');
  assert.equal(result.gone, 0);
  assert.equal(result.layerId, null);
  assert.equal(result.doc.nodes.length, doc.nodes.length);

  // The effect counts are the ones the dialog shows, from the same layout pass.
  for (const mode of ['merge', 'replace', 'layer']) {
    assert.deepEqual(result.effects[mode], previewImport(doc, result.scan, mode));
  }
});

test('the origin card shows the scan, not the path nmap was run from', () => {
  const originOf = (args) => {
    const scan = parseNmapXml(
      `<nmaprun args="${args}"><host><status state="up"/><address addr="10.1.2.51" addrtype="ipv4"/></host></nmaprun>`,
      'scan.xml',
    );
    return createDocFromScan(scan).nodes.find((node) => node.kind === 'origin').address;
  };

  // nmap writes the full path of its own binary. It is worthless on the card and it
  // ate the whole 120-character budget, so the flags that describe the scan were cut.
  assert.equal(
    originOf('&quot;C:\\Program Files (x86)\\Nmap\\nmap.exe&quot; -sV -Pn -oX scan.xml 10.1.2.0/24'),
    'nmap -sV -Pn -oX scan.xml 10.1.2.0/24',
  );
  assert.equal(
    originOf('C:\\Program Files (x86)\\Nmap\\nmap.exe -sS -oX scan.xml 10.1.2.0/24'),
    'nmap -sS -oX scan.xml 10.1.2.0/24',
    'the unquoted Windows form too',
  );
  assert.equal(originOf('nmap -sn 10.9.0.0/24'), 'nmap -sn 10.9.0.0/24', 'a plain command is left alone');
  assert.equal(originOf('&quot;nmap&quot; -sV'), 'nmap -sV', 'and a quoted name needs no path');
});

test('a scan that found nothing is explained, not drawn', () => {
  const doc = sampleDoc();
  const empty = `<?xml version="1.0"?>
<nmaprun scanner="nmap" args="nmap -sV -sC -O --traceroute -oX scan7.xml 10.1.0.0/22" version="7.99">
<runstats><finished elapsed="827.34" exit="success"
  summary="Nmap done at Mon Nov  9 21:39:25 2026; 1024 IP addresses (0 hosts up) scanned in 827.34 seconds"/>
  <hosts up="0" down="1024" total="1024"/></runstats>
</nmaprun>`;

  for (const mode of ['replace', 'merge', 'layer']) {
    const result = runImport({ text: empty, fileName: 'scan7.xml', mode, doc });
    assert.equal(result.ok, false, `${mode}: nothing is committed`);
    assert.match(result.error, /scan7\.xml is a valid scan, but it found 0 hosts up/);
    assert.match(result.error, /0 hosts up\) scanned/, 'nmap\'s own summary is quoted');
    assert.match(result.error, /-Pn/, 'and it says what to try next');
  }

  // With no document open, the answer is the same one.
  const fresh = runImport({ text: empty, fileName: 'scan7.xml', mode: 'replace', doc: null });
  assert.equal(fresh.ok, false);
});

test('each mode produces the document its name promises', () => {
  const doc = sampleDoc();

  const replaced = runImport({ text: discoveryXml, fileName: 'ping.xml', mode: 'replace', doc });
  assert.equal(replaced.ok, true);
  assert.equal(replaced.doc.nodes.filter((node) => node.kind === 'host').length, 2);
  assert.equal(replaced.doc.layers.length, doc.layers.length);

  const layered = runImport({ text: discoveryXml, fileName: 'ping.xml', mode: 'layer', doc });
  assert.equal(layered.ok, true);
  assert.equal(layered.doc.layers.length, doc.layers.length + 1);
  assert.ok(layered.layerId);
  const onLayer = layered.doc.nodes.filter((node) => node.layerId === layered.layerId);
  assert.equal(onLayer.length, layered.added);

  const merged = runImport({ text: discoveryXml, fileName: 'ping.xml', mode: 'merge', doc });
  assert.equal(merged.ok, true);
  // The origin node is matched by identity, so only its section and cards are new.
  assert.equal(merged.added, 3);
  assert.equal(merged.effects.merge.matched, 1);
  assert.ok(merged.doc.nodes.length > doc.nodes.length);
  assert.ok(merged.doc.nodes.every((node) => node.layerId === MAIN_LAYER || node.layerId === doc.layers[1].id));
});

test('a new browse session starts a document instead of merging into nothing', () => {
  const result = runImport({ text: SAMPLE_SCAN_XML, fileName: SAMPLE_FILE_NAME, mode: 'merge', doc: null });
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'replace', 'with no open document there is nothing to merge into');
  assert.equal(result.doc.nodes.filter((node) => node.kind === 'host').length, 12);
  assert.equal(result.effects.merge.nodes, result.effects.replace.nodes);
});

test('unreadable files come back as a message, not an exception', () => {
  const junk = runImport({ text: '<html/>', fileName: 'page.html', mode: 'merge', doc: null });
  assert.equal(junk.ok, false);
  assert.match(junk.error, /No <nmaprun> root element/);

  const broken = runImport({ text: '{"not":"xml"', fileName: 'x.xml', mode: 'merge', doc: null });
  assert.equal(broken.ok, false);
  assert.ok(broken.error.length > 0);
});

test('effect counts come from one layout pass and stay consistent', () => {
  const doc = sampleDoc();
  const scan = parseNmapXml(discoveryXml, 'ping.xml');

  const effects = scanEffects(doc, scan);
  assert.deepEqual(effects.replace, { nodes: 4, matched: 0, added: 4, stale: 0, updated: 0, closedPorts: 0 });
  // The existing origin matches the new one, so merge adds the rest. The twelve
  // probed hosts are kept as stale – a host that disappeared is counted once, not
  // as twelve closed ports.
  assert.deepEqual(effects.merge, { nodes: 4, matched: 1, added: 3, stale: 12, updated: 0, closedPorts: 0 });
  assert.deepEqual(effects.layer, effects.replace);
  assert.deepEqual(scanEffects(null, scan).merge, effects.replace);
});

test('a thousand-host scan still imports inside the budget', () => {
  // The canvas only paints what is on screen, so the cost that matters here is the
  // main-thread pipeline: parse → layout → effects. This is a guard against an
  // accidental quadratic pass, not a benchmark – the bound is deliberately loose.
  const hosts = Array.from({ length: 1000 }, (_, index) => {
    const octet3 = Math.floor(index / 200);
    return `<host><status state="up"/><address addr="10.${40 + octet3}.0.${(index % 200) + 1}" addrtype="ipv4"/>
      <ports><port protocol="tcp" portid="22"><state state="open"/><service name="ssh"/></port>
      <port protocol="tcp" portid="445"><state state="open"/><service name="microsoft-ds"/></port></ports></host>`;
  }).join('');
  const xml = `<?xml version="1.0"?><nmaprun scanner="nmap" args="nmap -sV -oX big.xml 10.40.0.0/16">
    ${hosts}<runstats><finished time="1"/><hosts up="1000" down="0" total="1000"/></runstats></nmaprun>`;

  const started = Date.now();
  const result = runImport({ text: xml, fileName: 'big.xml', mode: 'replace', doc: null });
  const elapsed = Date.now() - started;

  assert.equal(result.ok, true);
  assert.ok(result.doc.nodes.length > 1000, 'every host becomes a card');
  assert.ok(elapsed < 8000, `a 1000-host import took ${elapsed} ms`);
});

const scanXml = (args, start, ports, address = '10.5.0.1') => `<?xml version="1.0"?>
<nmaprun scanner="nmap" args="${args}" start="${start}" version="7.95">
  <host>
    <status state="up"/>
    <address addr="${address}" addrtype="ipv4"/>
    <hostnames><hostname name="files.lab" type="PTR"/></hostnames>
    <ports>
      ${ports
        .map(
          (port) =>
            `<port protocol="tcp" portid="${port.port}"><state state="${port.state ?? 'open'}"/><service name="svc${port.port}"/></port>`,
        )
        .join('\n      ')}
    </ports>
  </host>
</nmaprun>`;

const hostOf = (document, ip) => document.nodes.find((node) => node.host?.ip === ip);

test('a rescan keeps port history instead of replacing the list', () => {
  const args = 'nmap -sV -oX scan.xml 10.5.0.0/24';
  const first = runImport({
    text: scanXml(args, '1761998400', [{ port: 22 }, { port: 80 }]),
    fileName: 'january.xml',
    mode: 'replace',
    doc: null,
  });
  assert.equal(first.ok, true);
  const january = first.doc;
  const seen = hostOf(january, '10.5.0.1').host;
  assert.equal(seen.ports.find((port) => port.port === 22).state, 'open');
  assert.equal(seen.ports.find((port) => port.port === 22).firstSeen, '2025-11-01T12:00:00.000Z');
  assert.equal(seen.seenAt, '2025-11-01T12:00:00.000Z');
  assert.equal(seen.scanFile, 'january.xml');

  // February: 22 is still open, 80 now filtered, 443 is new.
  const second = runImport({
    text: scanXml(args, '1764590400', [{ port: 22 }, { port: 80, state: 'filtered' }, { port: 443 }]),
    fileName: 'february.xml',
    mode: 'merge',
    doc: january,
  });
  assert.equal(second.ok, true);
  assert.equal(second.added, 0, 'the same host is refreshed, not duplicated');
  assert.equal(second.effects.merge.closedPorts, 1, '80 was open and is not any more');

  const merged = hostOf(second.doc, '10.5.0.1').host;
  const port = (number) => merged.ports.find((entry) => entry.port === number);
  assert.equal(merged.ports.length, 3, 'no port is forgotten');
  assert.equal(port(22).state, 'open');
  assert.equal(port(22).firstSeen, '2025-11-01T12:00:00.000Z', 'first seen keeps the first scan');
  assert.equal(port(22).lastSeen, '2025-12-01T12:00:00.000Z', 'last seen moves with the newest scan');
  assert.equal(port(80).state, 'filtered');
  assert.equal(port(80).previousState, 'open', 'the card can say it used to be open');
  assert.equal(port(443).firstSeen, '2025-12-01T12:00:00.000Z');
  assert.equal(merged.seenAt, '2025-12-01T12:00:00.000Z');
  assert.equal(merged.scanFile, 'february.xml');

  // March omits 22 entirely: silence is not proof the service is gone.
  const third = runImport({
    text: scanXml(args, '1766990400', [{ port: 443 }]),
    fileName: 'march.xml',
    mode: 'merge',
    doc: second.doc,
  });
  const afterQuietScan = hostOf(third.doc, '10.5.0.1').host;
  const silent = afterQuietScan.ports.find((entry) => entry.port === 22);
  assert.equal(silent.state, 'open', 'a port the scan did not mention keeps its state');
  assert.equal(silent.lastSeen, '2025-12-01T12:00:00.000Z', 'and its last-seen time');
});

test('a merge never overwrites what the user drew', () => {
  const args = 'nmap -sV -oX scan.xml 10.5.0.0/24';
  const january = runImport({
    text: scanXml(args, '1761998400', [{ port: 22 }]),
    fileName: 'january.xml',
    mode: 'replace',
    doc: null,
  }).doc;
  const original = hostOf(january, '10.5.0.1');
  const edited = {
    ...january,
    nodes: january.nodes.map((node) =>
      node.id === original.id
        ? {
            ...node,
            position: { x: 1234, y: 567 },
            label: 'File server (Dana)',
            subtitle: 'rack 4',
            notes: 'do not reboot',
            accent: '#123456',
            z: 7,
            icon: 'printer',
            size: { w: 240, h: 120 },
            manualSize: true,
            collapsed: true,
          }
        : node,
    ),
  };

  const merged = hostOf(
    runImport({
      text: scanXml(args, '1764590400', [{ port: 22 }, { port: 445 }]),
      fileName: 'february.xml',
      mode: 'merge',
      doc: edited,
    }).doc,
    '10.5.0.1',
  );

  assert.deepEqual(merged.position, { x: 1234, y: 567 });
  assert.equal(merged.label, 'File server (Dana)');
  assert.equal(merged.subtitle, 'rack 4');
  assert.equal(merged.notes, 'do not reboot');
  assert.equal(merged.accent, '#123456');
  assert.equal(merged.z, 7);
  assert.equal(merged.icon, 'printer', 'a hand-picked icon is not replaced by the detector');
  assert.deepEqual(merged.size, { w: 240, h: 120 });
  assert.equal(merged.manualSize, true);
  assert.equal(merged.collapsed, true);
  assert.equal(merged.host.ports.length, 2, 'the ports still merge');
});

test('a merge keeps the routes the user styled and previews a scope mismatch', () => {
  const doc = sampleDoc();
  const route = doc.edges.find((edge) => edge.kind === 'route');
  const styled = {
    ...doc,
    edges: doc.edges.map((edge) => (edge.id === route.id ? { ...edge, label: 'core uplink', line: 'solid' } : edge)),
  };

  const result = runImport({
    text: scanXml('nmap -sV -oX scan.xml 10.6.0.0/24', '1764590400', [{ port: 22 }], '10.6.0.9'),
    fileName: 'other-range.xml',
    mode: 'merge',
    doc: styled,
  });

  assert.equal(result.ok, true);
  const kept = result.doc.edges.find((edge) => edge.id === route.id);
  assert.equal(kept?.label, 'core uplink');
  assert.equal(kept?.line, 'solid');
  assert.ok(result.warnings.some((warning) => /10\.6\.0\.0\/24/.test(warning)), 'the preview names the new range');
  assert.ok(result.warnings.some((warning) => /10\.0\.0\.0\/24/.test(warning)), 'and the one the diagram came from');
});
