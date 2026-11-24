import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { runImport } from '../src/nmap/runImport';
import { parseGrepable, parseNormal } from '../src/nmap/parseNmapText';
import { detectScanFormat } from '../src/nmap/scanFormat';
import { parseTargets, suggestGrouping } from '../src/nmap/targets';
import { openPorts } from '../src/model/types';
import { fixture } from './helpers.mjs';

const grepable = readFileSync(fixture('scan.gnmap'), 'utf8');
const normal = readFileSync(fixture('scan.nmap'), 'utf8');

const byAddress = (scan, ip) => scan.hosts.find((host) => host.ip === ip);

test('a scan format is recognised by content', () => {
  assert.equal(detectScanFormat('<?xml version="1.0"?><nmaprun></nmaprun>'), 'xml');
  assert.equal(detectScanFormat(grepable), 'grepable');
  assert.equal(detectScanFormat(normal), 'normal');
  assert.equal(detectScanFormat('hello\nworld'), 'unknown');
  assert.equal(detectScanFormat('{"doc":{}}'), 'unknown');
});

test('grepable output becomes hosts, ports and scan metadata', () => {
  const { scan, warnings } = parseGrepable(grepable, 'scan.gnmap');

  assert.equal(scan.version, '7.95');
  assert.equal(scan.args, 'nmap -sV -O --traceroute -oG - 10.0.0.0/24');
  assert.deepEqual(scan.targets, ['10.0.0.0/24']);
  assert.match(scan.summary, /3 hosts up/);
  assert.equal(scan.hosts.length, 3);
  assert.deepEqual(warnings, [], 'nothing in this fixture is unreadable');

  const gateway = byAddress(scan, '10.0.0.1');
  assert.deepEqual(gateway.hostnames, ['gw.lab.internal']);
  assert.equal(gateway.status, 'up');
  assert.deepEqual(openPorts(gateway).map((port) => port.port), [22]);
  assert.equal(gateway.ports[0].service, 'ssh');
  assert.equal(gateway.ports[0].product, 'OpenSSH');
  assert.equal(gateway.ports[0].version, '9.6');
  assert.equal(gateway.os[0].name, 'Linux 5.15');
  assert.equal(gateway.seenAt, scan.startedAt, 'the scan time is stamped on every host');

  const files = byAddress(scan, '10.0.0.20');
  assert.equal(files.mac, 'AA:BB:CC:00:11:22');
  assert.equal(files.vendor, 'Acme Storage');
  assert.deepEqual(openPorts(files).map((port) => port.port), [22, 445]);
  assert.equal(files.ports.find((port) => port.port === 445).product, 'Samba');
});

test('normal output becomes hosts, ports, scripts and traces', () => {
  const { scan, warnings } = parseNormal(normal, 'scan.nmap');

  assert.equal(scan.version, '7.95');
  assert.match(scan.summary, /3 hosts up/);
  assert.equal(scan.hosts.length, 3);
  assert.deepEqual(warnings, []);

  const gateway = byAddress(scan, '10.0.0.1');
  assert.deepEqual(gateway.hostnames, ['gw.lab.internal']);
  assert.deepEqual(gateway.hops, ['10.0.0.1'], 'the TRACEROUTE block is read');
  assert.equal(gateway.os[0].name, 'Linux 5.15');
  assert.equal(gateway.ports[0].product, 'OpenSSH');
  assert.equal(gateway.ports[0].version, '9.6');
  assert.equal(gateway.ports[0].scripts[0]?.id, 'ssh-hostkey');

  const files = byAddress(scan, '10.0.0.20');
  assert.equal(files.mac, 'AA:BB:CC:00:11:22');
  assert.equal(files.vendor, 'Acme Storage');
  assert.equal(files.ports.find((port) => port.port === 445).product, 'Samba');

  const anonymous = byAddress(scan, '10.0.0.30');
  assert.deepEqual(anonymous.hostnames, []);
  assert.equal(anonymous.ports[0].service, 'https');
});

test('all three readers agree about the same scan', () => {
  const fromGrepable = parseGrepable(grepable, 'scan.gnmap').scan;
  const fromNormal = parseNormal(normal, 'scan.nmap').scan;

  const shape = (scan) =>
    scan.hosts
      .map((host) => [
        host.ip,
        host.hostnames.join(','),
        openPorts(host)
          .map((port) => `${port.port}/${port.state}/${port.service ?? ''}`)
          .join(' '),
      ])
      .sort();

  assert.deepEqual(shape(fromGrepable), shape(fromNormal));
});

test('the import pipeline accepts a text scan and says which format it read', () => {
  for (const [text, format] of [
    [grepable, 'grepable'],
    [normal, 'normal'],
  ]) {
    const result = runImport({ text, fileName: 'scan.txt', mode: 'replace', doc: null });
    assert.equal(result.ok, true, result.ok ? '' : result.error);
    assert.equal(result.format, format);
    assert.equal(result.doc.nodes.filter((node) => node.kind === 'host').length, 3);
    assert.equal(result.doc.nodes.find((node) => node.kind === 'origin').subtitle, '3 hosts');
  }

  // -oG records the command line, so the range names the grouping; -oN does not
  // record it at all, and the diagram falls back to the usual /24.
  const tracked = runImport({ text: grepable, fileName: 'scan.gnmap', mode: 'replace', doc: null });
  assert.deepEqual(tracked.doc.grouping, { ipv4: 24 });
  const untracked = runImport({ text: normal, fileName: 'scan.nmap', mode: 'replace', doc: null });
  assert.equal(untracked.doc.grouping, undefined);
});

test('a file that is not a scan is refused with a message', () => {
  for (const text of ['hello there', '{"doc":{}}', '']) {
    const result = runImport({ text, fileName: 'notes.txt', mode: 'replace', doc: null });
    assert.equal(result.ok, false);
    assert.match(result.error, /not an nmap scan|No </);
  }
});

test('masscan records for one address become one host with every port', () => {
  const masscan = readFileSync(fixture('scan-masscan.xml'), 'utf8');
  assert.equal(detectScanFormat(masscan), 'xml');

  const result = runImport({ text: masscan, fileName: 'masscan.xml', mode: 'replace', doc: null });
  assert.equal(result.ok, true, result.ok ? '' : result.error);
  assert.equal(result.scan.scanner, 'masscan');
  assert.equal(result.scan.hosts.length, 3, 'six records, three addresses');

  const windows = byAddress(result.scan, '10.0.0.40');
  assert.deepEqual(
    openPorts(windows).map((port) => port.port),
    [135, 445, 3389],
    'the three single-port records are one host',
  );
  assert.equal(windows.ports[0].service, undefined, 'masscan writes name="" – that is not a service');
  assert.deepEqual(
    byAddress(result.scan, '10.0.0.42').ports.map((port) => port.port),
    [80, 8080],
  );
  assert.equal(
    result.doc.nodes.filter((node) => node.kind === 'host').length,
    3,
    'one card per address, not per record',
  );
  assert.equal(result.doc.nodes.find((node) => node.kind === 'origin').subtitle, '3 hosts · masscan');
  assert.deepEqual(result.warnings, [], 'a masscan file is a normal import');
});

test('masscan flags do not become targets', () => {
  assert.deepEqual(parseTargets('masscan 10.0.0.0/24 -p445,3389 --rate 1000 --adapter eth0 -oX out.xml'), [
    '10.0.0.0/24',
  ]);
  assert.deepEqual(parseTargets('masscan --range 10.0.0.0/24 --rate=5000'), ['10.0.0.0/24']);
  assert.deepEqual(parseTargets('"C:\\tools\\masscan.exe" -p80 --output-format xml 192.168.1.0/24'), [
    '192.168.1.0/24',
  ]);
  assert.equal(suggestGrouping(parseTargets('masscan 10.0.0.0/22 -p80')), 22);
});

test('targets are read from the command line without mistaking flag values', () => {
  assert.deepEqual(parseTargets('nmap -sV -oX scan.xml 10.1.2.0/24'), ['10.1.2.0/24']);
  assert.deepEqual(parseTargets('"C:\\Program Files (x86)\\Nmap\\nmap.exe" -sS -oG out.txt 10.0.0.1-50'), ['10.0.0.1-50']);
  assert.deepEqual(parseTargets('nmap -p 80,443 --script default 10.0.0.1,2,3 host.lab.example'), [
    '10.0.0.1,2,3',
    'host.lab.example',
  ]);
  assert.deepEqual(parseTargets('nmap -6 2001:db8::/64'), ['2001:db8::/64']);
  assert.deepEqual(parseTargets(undefined), []);
  assert.equal(suggestGrouping(['10.1.2.0/22']), 22);
  assert.equal(suggestGrouping(['10.1.2.0/24', '10.9.0.0/24']), 24);
  assert.equal(suggestGrouping(['10.1.2.0/8', '10.1.2.0/24']), 24, 'mixed sizes take the narrower frame');
  assert.equal(suggestGrouping(['host.example']), undefined);
});
