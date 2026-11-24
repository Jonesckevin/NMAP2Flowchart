import assert from 'node:assert/strict';
import test from 'node:test';

import { EMPTY_FILTER, compileFilter, isFilterEmpty, matchesFilter } from '../src/graph/filter';
import { defaultRiskPolicy } from '../src/doc/risk';
import { MAIN_LAYER } from '../src/doc/types';

const policy = defaultRiskPolicy();

const host = (ip, { names = [], ports = [], label } = {}) => ({
  id: `host:${ip}`,
  kind: 'host',
  layerId: MAIN_LAYER,
  position: { x: 0, y: 0 },
  ...(label ? { label } : {}),
  host: {
    id: `h-${ip}`,
    ip,
    hostnames: names,
    status: 'up',
    os: [],
    ports: ports.map((port) =>
      typeof port === 'number' ? { port, protocol: 'tcp', state: 'open', scripts: [] } : port,
    ),
    portsScanned: true,
    scripts: [],
    hops: [],
  },
});

const section = (cidr) => ({
  id: `section:${cidr}`,
  kind: 'section',
  layerId: MAIN_LAYER,
  position: { x: 0, y: 0 },
  cidr,
});

const compiled = (query, regex = false) => {
  const result = compileFilter(query, { regex });
  assert.equal(result.ok, true, result.ok ? '' : result.error.message);
  return result.filter;
};

const matches = (node, query, regex = false) => matchesFilter(node, compiled(query, regex), policy);

const web = host('10.0.0.5', {
  names: ['web-01.lab.internal'],
  ports: [80, 8080, 443],
  label: 'web-01',
});
const db = host('10.0.0.20', {
  names: ['db-01.lab.internal'],
  ports: [
    { port: 22, protocol: 'tcp', state: 'open', service: 'ssh', scripts: [] },
    { port: 3306, protocol: 'tcp', state: 'open', service: 'mysql', product: 'MySQL 8.0', scripts: [] },
  ],
});

test('literal filtering behaves exactly as before', () => {
  assert.equal(matches(web, 'ip:10.0.0'), true);
  assert.equal(matches(db, 'ip:10.0.0.5'), false);
  assert.equal(matches(db, 'port:3306'), true);
  assert.equal(matches(db, 'service:mysql'), true);
  assert.equal(matches(db, 'host:db-01'), true);
  assert.equal(matches(section('10.0.0.0/24'), 'subnet:10.0.0.0/24'), true);
  assert.equal(matches(web, ''), true);
  assert.equal(isFilterEmpty(compiled('')), true);

  // Terms are ANDed, and an unknown prefix is just text.
  assert.equal(matches(db, 'ip:10.0.0 port:3306'), true);
  assert.equal(matches(db, 'ip:10.0.0 port:80'), false);
  assert.equal(matches(web, 'ip:10.0.0.5'), true);
});

test('regex mode treats each value as a case-insensitive pattern', () => {
  assert.equal(matches(web, String.raw`ip:^10\.0\.0\.5$`, true), true);
  assert.equal(matches(web, String.raw`ip:^10\.0\.0\.6$`, true), false);
  assert.equal(matches(web, 'host:WEB-\\d+', true), true, 'the pattern is case-insensitive');
  assert.equal(matches(web, String.raw`port:^8\d{3}$`, true), true, '8080 matches, 80 and 443 do not');
  assert.equal(matches(web, String.raw`port:^8\d{2}$`, true), false);
  assert.equal(matches(db, 'service:^my', true), true);
  assert.equal(matches(db, String.raw`service:mysql\s+8`, true), true);

  // A dot is a wildcard in regex mode and a literal in the other mode.
  assert.equal(matches(web, 'web.01', true), true);
  assert.equal(matches(web, 'web\\.01', true), false);
  assert.equal(matches(host('10.0.0.66', { label: 'web-01' }), 'web.01'), false, 'literal mode keeps the dash');
  assert.equal(matches(host('10.0.0.66', { label: 'web-01' }), String.raw`web.01`, true), true);
});

test('an invalid pattern is reported, never thrown', () => {
  const broken = compileFilter('ip:[', { regex: true });
  assert.equal(broken.ok, false);
  assert.match(broken.error.term, /ip:\[/);
  assert.ok(broken.error.message.length > 0, 'the RegExp message is passed on');

  // The literal mode accepts the same text: brackets are just characters.
  assert.equal(matches(host('10.0.0.1', { label: 'a[1]' }), 'a[1]'), true);
});

test('risk: stays a policy lookup and a bare risk: means any finding', () => {
  assert.equal(matches(db, 'risk:critical'), true, '3306 is a critical port in the default policy');
  assert.equal(matches(web, 'risk:critical'), false, '80, 8080 and 443 are never critical here');
  assert.equal(matches(web, 'risk:low'), true);
  assert.equal(matches(host('10.0.0.9', { ports: [12345] }), 'risk:critical'), false);
  assert.equal(matches(host('10.0.0.9', { ports: [12345] }), 'risk:'), false);
  assert.equal(matches(db, 'risk:'), true, 'a bare risk: flags every host with a matched port');
  assert.equal(matches(db, 'risk:any'), true);
  assert.equal(matches(db, 'risk:high'), true, 'high is shorthand for the first enabled level, which 3306 hits');
  assert.equal(matches(db, 'risk:medium'), true, '22 is medium in the default policy');
  assert.equal(matches(db, 'risk:low'), false, '3306 outranks the low ports, and 443 is not open here');
});

test('the query is capped instead of becoming a stress test', () => {
  const long = compileFilter(`ip:${'a'.repeat(400)}`, { regex: false });
  assert.equal(long.ok, true);
  assert.equal(long.filter.raw.length, 200, 'the query is cut at 200 characters');

  const many = compileFilter(Array.from({ length: 20 }, (_, index) => `x${index}`).join(' '));
  assert.equal(many.ok, true);
  assert.equal(many.filter.terms.length, 12, 'at most 12 terms are compiled');
});

test('a large diagram still filters in a reasonable time', () => {
  const nodes = Array.from({ length: 2000 }, (_, index) =>
    host(`10.${Math.floor(index / 250)}.0.${(index % 250) + 1}`, {
      names: [`host-${index}.lab.internal`],
      ports: Array.from({ length: 30 }, (_, offset) => 1 + ((index + offset) % 9000)),
    }),
  );

  const started = Date.now();
  const filter = compiled(String.raw`ip:^10\.\d+\.0\.|host:host-1\d\d|port:^8|service:none|risk:any`, true);
  const hits = nodes.filter((node) => matchesFilter(node, filter, policy)).length;
  const elapsed = Date.now() - started;

  assert.ok(hits > 0);
  assert.ok(elapsed < 1500, `filtering 2,000 hosts took ${elapsed} ms`);
});

test('an empty filter never dims anything', () => {
  assert.equal(matchesFilter(web, EMPTY_FILTER, policy), true);
  assert.equal(matchesFilter(section('10.0.0.0/24'), EMPTY_FILTER, policy), true);
});
