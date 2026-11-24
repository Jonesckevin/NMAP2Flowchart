import assert from 'node:assert/strict';
import test from 'node:test';

import { parseNmapXml } from '../src/nmap/parseNmapXml';
import { repairXml, salvageHostBlocks } from '../src/nmap/xmlRepair';
import { runImport } from '../src/nmap/runImport';
import { openPorts } from '../src/model/types';
import { SAMPLE_FILE_NAME, SAMPLE_SCAN_XML } from '../src/data/sampleScan';

const HOSTS = `
  <host><status state="up"/><address addr="10.0.0.5" addrtype="ipv4"/>
    <hostnames><hostname name="web-01.lab"/></hostnames>
    <ports><port protocol="tcp" portid="80"><state state="open"/>
      <service name="http" product="nginx" version="1.24.0"/></port></ports></host>
  <host><status state="up"/><address addr="10.0.0.6" addrtype="ipv4"/>
    <ports><port protocol="tcp" portid="22"><state state="open"/>
      <service name="ssh" product="OpenSSH" version="9.6p1"/></port></ports></host>`;

const scan = (body) =>
  `<?xml version="1.0"?>\n<nmaprun scanner="nmap" args="nmap -sV -oX scan.xml 10.0.0.0/24" version="7.95">${body}</nmaprun>`;

const ips = (parsed) => parsed.hosts.map((host) => host.ip);

test('a well-formed file is read as written and warns about nothing', () => {
  const parsed = parseNmapXml(scan(HOSTS), 'scan.xml');

  assert.deepEqual(ips(parsed), ['10.0.0.5', '10.0.0.6']);
  assert.equal(parsed.recovered, undefined);
  assert.equal(parsed.warnings, undefined);
  assert.equal(openPorts(parsed.hosts[0])[0].service, 'http');
});

test('the bundled sample needs no repair either', () => {
  const parsed = parseNmapXml(SAMPLE_SCAN_XML, SAMPLE_FILE_NAME);
  assert.equal(parsed.recovered, undefined);
  assert.deepEqual(repairXml(SAMPLE_SCAN_XML.replace(/<!DOCTYPE[\s\S]*?>/i, '')).repairs, []);
});

test('a scan cut off before its closing tags is closed and read', () => {
  const cut = scan(HOSTS).replace(/<\/nmaprun>$/, '');
  const repair = repairXml(cut);
  assert.ok(repair.problem, 'the validator says what was wrong');
  assert.deepEqual(repair.repairs, ['unclosed tags closed']);

  const parsed = parseNmapXml(cut, 'cut.xml');
  assert.equal(parsed.recovered, true);
  assert.deepEqual(ips(parsed), ['10.0.0.5', '10.0.0.6']);
  assert.match(parsed.warnings[0], /not well-formed XML/);
  assert.match(parsed.warnings[0], /unclosed tags closed/);
});

test('an unclosed <ports> block loses only the element it was in', () => {
  const cut = scan(`
    <host><status state="up"/><address addr="10.0.0.5" addrtype="ipv4"/>
      <ports><port protocol="tcp" portid="80"><state state="open"/></port>
    </host>`);

  const parsed = parseNmapXml(cut, 'cut.xml');
  assert.equal(parsed.recovered, true);
  assert.equal(parsed.hosts.length, 1);
  assert.equal(parsed.hosts[0].ip, '10.0.0.5');
});

test('a bare & in a banner does not stop the parse', () => {
  const bare = scan(`
    <host><status state="up"/><address addr="10.0.0.9" addrtype="ipv4"/>
      <ports><port protocol="tcp" portid="8080"><state state="open"/>
        <service name="http" product="Tom & Jerry"/></port></ports></host>`);

  const [host] = parseNmapXml(bare, 'amp.xml').hosts;
  assert.equal(host.ports[0].product, 'Tom & Jerry', 'the ampersand reaches the card as it was written');
});

test('a file wrapped in its own root keeps its hosts', () => {
  const text = `<hosts><host><status state="up"/><address addr="10.0.0.5" addrtype="ipv4"/>
    <ports><port protocol="tcp" portid="80"><state state="open"/></port></ports></host>
    <host><status state="up"/><address addr="10.0.0.6" addrtype="ipv4"/></host></hosts>`;

  const parsed = parseNmapXml(text, 'wrapped.xml');
  assert.equal(parsed.recovered, true);
  assert.deepEqual(ips(parsed), ['10.0.0.5', '10.0.0.6']);
  assert.match(parsed.warnings[0], /host block/);
});

test('control characters from a truncated download are dropped', () => {
  const dirty = scan(HOSTS).replace('web-01.lab', 'web-01\u0007.lab');
  const parsed = parseNmapXml(dirty, 'dirty.xml');

  assert.equal(parsed.recovered, true);
  assert.equal(parsed.hosts[0].hostnames[0], 'web-01.lab');
});

test('a file cut inside a host keeps the hosts that were finished', () => {
  const text = scan(HOSTS);
  // Cut in the middle of the second host's port element.
  const cut = text.slice(0, text.indexOf('portid="22"') + 8);

  const parsed = parseNmapXml(cut, 'half.xml');
  assert.equal(parsed.recovered, true);
  assert.deepEqual(ips(parsed), ['10.0.0.5', '10.0.0.6'], 'the half-written host survives without its port table');
  assert.deepEqual(
    openPorts(parsed.hosts[0]).map((port) => port.port),
    [80],
    'the finished host keeps its port',
  );
  assert.deepEqual(openPorts(parsed.hosts[1]), [], 'the half-written host has no port to show');
  assert.match(parsed.warnings[0], /unfinished tag dropped/);
});

test('a block that parses is kept even when its neighbours are broken', () => {
  const text = scan(`
    <host><status state="up"/><address addr="10.0.0.5" addrtype="ipv4"/></host>
    <host><status state="up"/><address addr=/>  garbage </host>
    <host><status state="up"/><address addr="10.0.0.7" addrtype="ipv4"/></host>`);

  const parsed = parseNmapXml(text, 'mixed.xml');
  assert.equal(parsed.recovered, true);
  assert.deepEqual(ips(parsed), ['10.0.0.5', '10.0.0.7'], 'the readable blocks are kept, the junk one is not');
});

test('the whole import reports the recovery before committing', () => {
  const cut = scan(HOSTS).replace(/<\/nmaprun>$/, '');
  const result = runImport({ text: cut, fileName: 'cut.xml', mode: 'replace', doc: null });

  assert.equal(result.ok, true);
  assert.equal(result.format, 'xml');
  assert.equal(result.scan.recovered, true);
  assert.ok(
    result.warnings.some((warning) => /not well-formed XML/.test(warning)),
    `expected a recovery warning, saw ${JSON.stringify(result.warnings)}`,
  );
});

test('XML that is not nmap is still refused, with the reason', () => {
  assert.throws(() => parseNmapXml('<report><host>10.0.0.5</host></report>', 'other.xml'), /No <nmaprun> root element/);
  assert.throws(() => parseNmapXml('', 'empty.xml'), /not valid XML/);
  assert.throws(() => parseNmapXml('nmap -sS 10.0.0.0/24', 'text.xml'), /not valid XML/);

  // A root with nothing under it is an empty scan, not a broken file: the import
  // preview explains "no hosts" instead.
  const empty = runImport({ text: '<nmaprun scanner="nmap"><host', fileName: 'empty.xml', mode: 'replace', doc: null });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /0 hosts|found nothing|no hosts/i);
});

test('an entity declaration is still never expanded, even when salvaging', () => {
  const billion = `<?xml version="1.0"?><!DOCTYPE nmaprun [
    <!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">
    <!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;"><!ENTITY d "&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;">
  ]>
  <nmaprun scanner="nmap" args="nmap &d;"><host><status state="up"/>
    <address addr="10.0.0.5" addrtype="ipv4"/></host></nmaprun>`;

  const started = Date.now();
  const parsed = parseNmapXml(billion, 'entity.xml');
  assert.ok(Date.now() - started < 2000, 'the expansion never happens');
  assert.deepEqual(ips(parsed), ['10.0.0.5']);
});

test('salvage finds host blocks and ignores the lookalike elements', () => {
  const text = `<nmaprun scanner="masscan" args="masscan 10.0.0.0/24 -oX out.xml">
    <hostnames><hostname name="not-a-host"/></hostnames>
    <host><status state="up"/><address addr="10.0.0.5" addrtype="ipv4"/></host>
    <hostscript><script id="x" output="y"/></hostscript></nmaprun>`;

  const salvage = salvageHostBlocks(text);
  assert.equal(salvage.blocks.length, 1);
  assert.equal(salvage.dropped, 0);
  assert.equal(salvage.header.scanner, 'masscan');
  assert.equal(salvage.header.args, 'masscan 10.0.0.0/24 -oX out.xml');
});
