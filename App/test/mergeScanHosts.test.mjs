import assert from 'node:assert/strict';
import test from 'node:test';

import { mergeHostList, mergeHostRecords } from '../src/nmap/mergeScanHosts';
import { parseNmapXml } from '../src/nmap/parseNmapXml';
import { openPorts } from '../src/model/types';

const port = (port, overrides = {}) => ({ port, protocol: 'tcp', state: 'open', scripts: [], ...overrides });

const host = (ip, overrides = {}) => ({
  id: `host-${ip}`,
  ip,
  hostnames: [],
  status: 'up',
  os: [],
  ports: [],
  scripts: [],
  hops: [],
  ...overrides,
});

test('ports are unioned per protocol and port, with open winning', () => {
  const merged = mergeHostRecords(
    host('10.0.0.5', { ports: [port(80), port(443, { state: 'filtered' })] }),
    host('10.0.0.5', { ports: [port(443), port(8080, { protocol: 'tcp' }), port(53, { protocol: 'udp' })] }),
  );

  assert.deepEqual(
    merged.ports.map((entry) => `${entry.protocol}:${entry.port}:${entry.state}`),
    ['udp:53:open', 'tcp:80:open', 'tcp:443:open', 'tcp:8080:open'],
  );
});

test('the record with more to say about a service wins field by field', () => {
  const merged = mergeHostRecords(
    host('10.0.0.5', { ports: [port(80, { service: 'http', scripts: [] })] }),
    host('10.0.0.5', {
      ports: [port(80, { product: 'nginx', version: '1.24.0', cpe: ['cpe:/a:igor_sysoev:nginx:1.24.0'] })],
    }),
  );

  const [http] = merged.ports;
  assert.equal(http.service, 'http');
  assert.equal(http.product, 'nginx');
  assert.equal(http.version, '1.24.0');
  assert.deepEqual(http.cpe, ['cpe:/a:igor_sysoev:nginx:1.24.0']);
});

test('empty masscan attributes are not values', () => {
  const merged = mergeHostRecords(
    host('10.0.0.5', { ports: [port(80, { service: '', product: '', version: '' })] }),
    host('10.0.0.5', { ports: [port(80, { service: 'http' })] }),
  );
  assert.equal(merged.ports[0].service, 'http');
  assert.equal(merged.ports[0].product, undefined);
  assert.equal(merged.ports[0].version, undefined);
});

test('hostnames, MACs and script output are unioned without duplicates', () => {
  const merged = mergeHostRecords(
    host('10.0.0.5', { hostnames: ['web.lab'], mac: 'AA:BB:CC:DD:EE:FF', scripts: [{ id: 'ssl-cert', output: '' }] }),
    host('10.0.0.5', {
      hostnames: ['web.lab', 'web-01.lab'],
      vendor: 'Acme',
      scripts: [{ id: 'ssl-cert', output: 'subject=web.lab' }, { id: 'http-title', output: 'Intranet' }],
    }),
  );

  assert.deepEqual(merged.hostnames, ['web.lab', 'web-01.lab']);
  assert.equal(merged.vendor, 'Acme');
  assert.equal(merged.mac, 'AA:BB:CC:DD:EE:FF');
  assert.deepEqual(
    merged.scripts.map((script) => script.id),
    ['ssl-cert', 'http-title'],
  );
  assert.equal(merged.scripts[0].output, 'subject=web.lab', 'the empty copy gives way to the one with output');
});

test('a port-scanned record outranks a discovered one, and a down host never beats an up one', () => {
  const merged = mergeHostRecords(
    host('10.0.0.5', { portsScanned: false, status: 'down' }),
    host('10.0.0.5', { portsScanned: true, ports: [port(22)], status: 'up' }),
  );

  assert.equal(merged.portsScanned, true);
  assert.equal(merged.status, 'up');
  assert.deepEqual(openPorts(merged).map((entry) => entry.port), [22]);
});

test('a list collapses to one entry per address, keeping the first-seen order', () => {
  const merged = mergeHostList([
    host('10.0.0.9', { ports: [port(80)] }),
    host('10.0.0.5', { ports: [port(22)] }),
    host('10.0.0.9', { ports: [port(443)] }),
  ]);

  assert.deepEqual(
    merged.map((entry) => entry.ip),
    ['10.0.0.9', '10.0.0.5'],
  );
  assert.deepEqual(openPorts(merged[0]).map((entry) => entry.port), [80, 443]);
  assert.equal(merged[0].id, 'host-10.0.0.9', 'the first record keeps its id, so the card is stable');
});

test('nmap XML that repeats an address keeps every port it reports', () => {
  const xml = `<nmaprun scanner="nmap" args="nmap -sV -oX scan.xml 10.0.0.0/24">
    <hosthint><status state="up"/><address addr="10.0.0.5" addrtype="ipv4"/></hosthint>
    <host><status state="up"/><address addr="10.0.0.5" addrtype="ipv4"/>
      <ports><port protocol="tcp" portid="80"><state state="open"/><service name="http"/></port></ports></host>
    <host><status state="up"/><address addr="10.0.0.5" addrtype="ipv4"/>
      <hostnames><hostname name="web.lab"/></hostnames>
      <ports><port protocol="tcp" portid="443"><state state="open"/><service name="https"/></port></ports></host>
  </nmaprun>`;

  const parsed = parseNmapXml(xml, 'dup.xml');
  assert.equal(parsed.hosts.length, 1);
  assert.deepEqual(parsed.hosts[0].hostnames, ['web.lab']);
  assert.deepEqual(openPorts(parsed.hosts[0]).map((entry) => entry.port), [80, 443]);
  assert.equal(parsed.hosts[0].portsScanned, true, 'the real host wins over the hint');
});
