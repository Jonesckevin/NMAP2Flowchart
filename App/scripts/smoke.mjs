#!/usr/bin/env node
/**
 * Browser smoke test: the flow a user takes from an empty tab to an exported
 * report, driven in a real Chromium so the wiring between the panels is exercised
 * – props, focus, the import worker, the risk filter, the download path.
 *
 *   npm run smoke                                   the app in ./dist
 *   npm run smoke -- --dist ../n2f/dist --base /n2f/  the static edition
 *
 * Any assertion failure, page error or console error exits 1. Debug logs are
 * expected to be noisy about `/api` in the static build, so those are ignored.
 */
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = argv.indexOf(name);
  return index === -1 ? fallback : argv[index + 1];
};

const DIST = path.resolve(APP_ROOT, flag('--dist', 'dist'));
const BASE = flag('--base', '/');
const PORT = Number(flag('--port', 0)) || 0;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
};

const SCAN = `<?xml version="1.0" encoding="UTF-8"?>
<nmaprun scanner="nmap" args="nmap -sV -oX smoke.xml 192.168.60.0/29" start="1700000000" version="7.94">
  <host><status state="up" reason="echo-reply"/><address addr="192.168.60.1" addrtype="ipv4"/>
    <ports><port protocol="tcp" portid="22"><state state="open"/><service name="ssh"/></port></ports></host>
  <host><status state="up" reason="echo-reply"/><address addr="192.168.60.2" addrtype="ipv4"/>
    <ports><port protocol="tcp" portid="3389"><state state="open"/><service name="ms-wbt-server"/></port></ports></host>
  <runstats><finished time="1700000020"/><hosts up="2" down="0" total="2"/></runstats>
</nmaprun>
`;

const DRAWIO = `<?xml version="1.0" encoding="UTF-8"?>
<mxfile host="app.diagrams.net" version="24.7.8" type="device">
  <diagram id="smoke" name="Page-1">
    <mxGraphModel dx="800" dy="600" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="827" pageHeight="1169" math="0" shadow="0">
      <root>
        <mxCell id="0"/>
        <mxCell id="1" parent="0"/>
        <mxCell id="lan" value="&lt;b&gt;10.20.0.0/24&lt;/b&gt;" style="rounded=0;verticalAlign=top;align=left;fillColor=#f6f8fb;strokeColor=#b6c1d1;" vertex="1" parent="1">
          <mxGeometry x="40" y="120" width="520" height="300" as="geometry"/>
        </mxCell>
        <mxCell id="gw" value="&lt;b&gt;📡 10.20.0.1&lt;/b&gt;&lt;br&gt;gw.smoke.internal" style="rounded=1;fillColor=#ffffff;strokeColor=#c3ccd9;" vertex="1" parent="1">
          <mxGeometry x="40" y="20" width="200" height="70" as="geometry"/>
        </mxCell>
        <mxCell id="pc" value="&lt;b&gt;🖥️ workstation&lt;/b&gt;&lt;br&gt;10.20.0.5&lt;br&gt;445/microsoft-ds" style="rounded=1;fillColor=#ffffff;strokeColor=#c3ccd9;" vertex="1" parent="lan">
          <mxGeometry x="24" y="60" width="200" height="80" as="geometry"/>
        </mxCell>
        <mxCell id="wire" value="" style="edgeStyle=orthogonalEdgeStyle;rounded=1;strokeColor=#8ba1b8;dashed=1;dashPattern=9 5;" edge="1" parent="1" source="gw" target="pc">
          <mxGeometry relative="1" as="geometry"/>
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
`;

const failures = [];
const step = async (name, run) => {  try {
    await run();
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
    console.error(`  FAIL ${name}\n       ${error.message}`);
  }
};

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

function serve(root, base) {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (base !== '/' && !url.pathname.startsWith(base)) {
      response.writeHead(404).end('outside base');
      return;
    }
    const rel = decodeURIComponent(url.pathname.slice(base === '/' ? 1 : base.length)) || 'index.html';
    const file = path.join(root, rel.endsWith('/') ? `${rel}index.html` : rel);
    try {
      const body = await readFile(file);
      response.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
      response.end(body);
    } catch {
      response.writeHead(404).end('missing');
    }
  });
  return new Promise((resolve) => {
    server.listen(PORT, '127.0.0.1', () =>
      resolve({ server, port: server.address().port }),
    );
  });
}

async function main() {
  const { server, port } = await serve(DIST, BASE);
  const origin = `http://127.0.0.1:${port}${BASE}`;
  const workDir = await mkdtemp(path.join(tmpdir(), 'n2f-smoke-'));
  const scanPath = path.join(workDir, 'smoke-scan.xml');
  await writeFile(scanPath, SCAN, 'utf8');

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    const text = message.text();
    if (message.type() !== 'error') return;
    // The static build refuses `/api` on purpose; the app treats that as offline.
    if (/\/api|\b502\b|Failed to load resource/.test(text)) return;
    errors.push(text);
  });

  const clickButton = (label) =>
    page.evaluate((name) => {
      const button = Array.from(document.querySelectorAll('button')).find(
        (element) => element.textContent.trim() === name,
      );
      if (!button) throw new Error(`no button labelled “${name}”`);
      button.click();
    }, label);

  const countNodes = () => page.locator('.react-flow__node').count();

  // The accent button prints “Import / Export” on wide screens and “File” on a
  // phone, so target the class instead of the label.
  const openFileHub = () => page.locator('.file-action').click();

  console.log(`smoke: ${DIST} at ${origin}`);

  await page.goto(origin);
  await step('the editor loads', async () => {
    await page.locator('#root button', { hasText: 'Sample scan' }).first().waitFor({ timeout: 10_000 });
    assert(await page.title() !== '', 'the page has a title');
  });

  await step('the bundled sample renders a diagram', async () => {
    await page.getByRole('button', { name: 'Sample scan' }).click({ force: true });
    await page.waitForTimeout(1200);
    const nodes = await countNodes();
    assert(nodes > 5, `expected a populated canvas, saw ${nodes} nodes`);
  });

  await step('the save chip pins its panel open', async () => {
    const chip = page.locator('.save-status__chip');
    if ((await chip.count()) === 0) return; // account/shared mode shows another chip
    await chip.click();
    await page.waitForTimeout(250);
    const panel = page.locator('.save-status__panel');
    assert(await panel.isVisible(), 'clicking the save chip opens its panel');

    // The panel floats 8px below the chip; walking that gap used to close it, so
    // the values and the download button inside could never be reached.
    const box = await panel.boundingBox();
    await page.mouse.move(box.x + 30, box.y + 16, { steps: 8 });
    await page.waitForTimeout(400);
    assert(await panel.isVisible(), 'the panel stays open while the pointer crosses to it');
    await page.mouse.click(box.x + 30, box.y + 16);
    await page.waitForTimeout(300);
    assert(await panel.isVisible(), 'a click inside the panel keeps it open');

    // Pinned: the pointer leaving does not close it either.
    await page.mouse.move(900, 600, { steps: 6 });
    await page.waitForTimeout(400);
    assert(await panel.isVisible(), 'a pinned panel survives the pointer leaving');

    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    assert((await page.locator('.save-status__panel').count()) === 0, 'Escape closes the panel');
  });

  await step('the code panel rebuilds a layer from text', async () => {
    await page.getByRole('button', { name: 'Show code panel' }).click();
    const area = page.locator('.code-panel__area');
    await area.waitFor({ timeout: 5000 });
    const text = await area.inputValue();
    assert(/^flowchart /m.test(text), 'the panel shows the layer as code');
    assert(/subgraph /.test(text), 'sections are written as subgraphs');

    // The highlighted copy sits under the real textarea, so it has to be identical.
    const overlay = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.code-panel__highlight .code-line'))
        .map((line) => (line.textContent ?? '').replace(/\u200b/g, ''))
        .join('\n'),
    );
    assert(overlay === text, 'the syntax layer matches the text character for character');

    // The gutter numbers every logical line.
    const numbered = await page.locator('.code-panel__highlight .code-line[data-line]').count();
    assert(numbered === text.split('\n').length, `the gutter numbers every line (${numbered})`);

    // Expand wraps attributes onto indented continuation lines; Compact puts them back.
    const compactText = await area.inputValue();
    await page.locator('.code-panel__toolbar button[aria-label="Expand the code"]').click();
    await page.waitForTimeout(350);
    const expandedText = await area.inputValue();
    assert(
      expandedText.split('\n').length > compactText.split('\n').length,
      'Expand adds continuation lines',
    );
    assert(/^ +\w+: /m.test(expandedText), 'continuations are indented under their statement');
    assert((await page.locator('.code-panel__error').count()) === 0, 'the wrapped code still parses');
    await page.locator('.code-panel__toolbar button[aria-label="Compact the code"]').click();
    await page.waitForTimeout(350);
    assert(
      (await area.inputValue()).trim() === compactText.trim(),
      'Compact restores one line per statement',
    );

    // Typing is undoable on its own, without touching the document history.
    await area.fill('a["A"]\nb["B"]');
    await page.waitForTimeout(150);
    await area.press('Control+z');
    await page.waitForTimeout(250);
    assert(
      (await area.inputValue()).includes('flowchart'),
      'Ctrl+Z restores the text that was there before the edit',
    );
    await area.press('Control+Shift+z');
    await page.waitForTimeout(250);
    assert(
      (await area.inputValue()).trim() === 'a["A"]\nb["B"]',
      'Ctrl+Shift+Z redoes it',
    );

    // Back to the canvas text for the checks that follow.
    await page.getByRole('button', { name: 'Revert' }).click();
    await page.waitForTimeout(300);
    assert((await area.inputValue()).includes('flowchart'), 'Revert follows the canvas again');

    // Find, its own text size, and the colour under the caret.
    await page.locator('.code-panel__toolbar button[title^="Find"]').click();
    await page.locator('input[aria-label="Find in code"]').fill('subgraph');
    await page.waitForTimeout(250);
    const count = await page.locator('.code-panel__find-count').textContent();
    assert(/^1\/\d+$/.test((count ?? '').trim()), `find reports the match it is on (${count})`);
    await page.locator('button[aria-label="Close find"]').click();

    const before = await area.evaluate((element) => getComputedStyle(element).fontSize);
    await page.locator('button[aria-label="Larger text"]').click();
    const after = await area.evaluate((element) => getComputedStyle(element).fontSize);
    assert(Number.parseFloat(after) > Number.parseFloat(before), `Larger text resizes only the editor (${before} → ${after})`);

    const swatch = await page.evaluate(async () => {
      const input = document.querySelector('.code-panel__area');
      const at = input.value.indexOf('#4b9fff');
      if (at < 0) return 'no colour in the sample';
      input.focus();
      input.setSelectionRange(at + 2, at + 2);
      await new Promise((resolve) => setTimeout(resolve, 120));
      return document.querySelector('.code-panel__swatch-text')?.textContent ?? '';
    });
    assert(/#4b9fff/.test(swatch), `the swatch reads the colour under the caret (${swatch})`);

    // A syntax error is reported, and the diagram keeps its cards.
    await area.fill('subgraph s["S"]\n  a["A"]');
    await page.getByRole('button', { name: 'Apply' }).click();
    await page.waitForTimeout(300);
    assert(
      /never closed/.test((await page.locator('.code-panel__error').textContent()) ?? ''),
      'the panel names the problem',
    );
    assert((await countNodes()) > 5, 'a failed apply leaves the canvas alone');

    await area.fill('web["Web"] host: "10.9.9.9" ports: "80/http"\ndb["Db"]\nweb -->|SQL| db');
    await page.getByRole('button', { name: 'Apply' }).click();
    await page.waitForTimeout(700);

    const header = await page.locator('.code-panel__head').textContent();
    assert(/2 nodes/.test(header ?? ''), `the header counts the rebuilt layer (${header ?? ''})`);
    assert((await countNodes()) <= 3, 'the rest of the layer went away');
    assert(
      /following the canvas/.test((await page.locator('.code-panel__state').textContent()) ?? ''),
      'the code follows the new document',
    );

    // Put the sample back for the steps that follow, then close the panel.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.waitForTimeout(600);
    assert((await countNodes()) > 5, 'one undo restored the layer');
    await page.getByRole('button', { name: 'Hide code panel' }).click();
    await page.waitForTimeout(200);
  });

  await step('an XML import is reviewed before it lands', async () => {
    const before = await countNodes();
    await page.locator('input[type="file"]').first().setInputFiles(scanPath);
    await page.locator('[aria-modal="true"]').first().waitFor({ timeout: 10_000 });
    const preview = await page.locator('[aria-modal="true"]').first().textContent();
    assert(/2\s*hosts/.test(preview ?? ''), 'the preview counts the hosts in the scan');
    await page.getByRole('button', { name: /Merge scan/ }).click();
    await page.waitForTimeout(900);
    const after = await countNodes();
    assert(after > before, `the merge added cards (${before} → ${after})`);
  });

  await step('Import / Export offers every file choice', async () => {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await openFileHub();
    await page.waitForTimeout(400);
    const labels = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.file-hub .file-format__body strong')).map((node) => node.textContent),
    );
    assert(labels.length === 8, `expected 8 export rows, saw ${labels.length}`);
    assert(
      labels.some((label) => label.includes('draw.io')) && labels.some((label) => label.includes('Mermaid')),
      'the diagram formats are offered',
    );
    assert(
      labels.some((label) => label.includes('Inventory · Markdown')) &&
        labels.some((label) => label.includes('Inventory · CSV')),
      'the host inventory is offered',
    );
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  });

  await step('the risk panel exports the filtered view as CSV', async () => {
    await clickButton('Risk');
    await page.waitForTimeout(400);
    await page.getByRole('searchbox', { name: 'Filter risk summary' }).fill('22');
    await page.waitForTimeout(250);
    const note = await page.locator('.risk-summary__footnote').textContent();
    assert(/22/.test(note ?? ''), 'the footer says which filter the export follows');

    await page.evaluate(() => {
      window.__smokeBlobs = [];
      URL.createObjectURL = (blob) => {
        window.__smokeBlobs.push(blob);
        return 'blob:smoke';
      };
      HTMLAnchorElement.prototype.click = function capture() {};
    });
    await page.getByRole('button', { name: 'Export current view' }).click();
    await page.waitForTimeout(400);
    const csv = await page.evaluate(async () => {
      const blob = window.__smokeBlobs?.at(-1);
      return blob ? await blob.text() : '';
    });
    assert(csv.includes('filter “22”'), 'the report records the filter it was built from');
    assert(/,\s*22,/.test(csv), 'only the filtered port is in the report');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  });

  await step('Ctrl-K opens the command palette', async () => {
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(300);
    const rows = await page.locator('.command-row').count();
    assert(rows > 5, `expected a list of commands, saw ${rows}`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  });

  await step('the diagram filter shows how many cards match', async () => {
    const field = page.getByRole('textbox', { name: 'Filter diagram' });
    await field.fill('22');
    await page.waitForTimeout(450);
    const text = (await page.locator('.search__count').textContent())?.trim() ?? '';
    assert(/^\d+\/\d+$/.test(text), `the count reads matches of total, saw “${text}”`);

    // The count and the clear button are laid out beside the text, never on top of it.
    const laidOut = await page.evaluate(() => {
      const box = (selector) => document.querySelector(selector)?.getBoundingClientRect();
      const input = box('.search__field input');
      const count = box('.search__count');
      const clear = box('.search__clear');
      const pill = box('.search__field');
      if (!input || !count || !clear || !pill) return 'missing';
      return input.right <= count.left && count.right <= clear.left && clear.right <= pill.right + 1;
    });
    assert(laidOut === true, 'the count and the clear button sit beside the text inside the field');

    // The .* toggle turns every value into a case-insensitive regular expression.
    const regexToggle = page.getByRole('button', { name: 'Regular expression filter' });
    await regexToggle.click();
    await page.waitForTimeout(200);
    assert((await regexToggle.getAttribute('aria-pressed')) === 'true', 'the toggle reports it is on');
    await field.fill(String.raw`ip:^10\.\d+\.0\.5$`);
    await page.waitForTimeout(400);
    const regexCount = (await page.locator('.search__count').textContent())?.trim() ?? '';
    assert(/^\d+\/\d+$/.test(regexCount), `a pattern counts matches too, saw “${regexCount}”`);

    // A broken pattern is named instead of thrown, and the last good filter stays on.
    await field.fill('ip:[');
    await page.waitForTimeout(400);
    const broken = (await page.locator('.search__count--error').textContent())?.trim() ?? '';
    assert(broken === '!', `an invalid pattern is flagged, saw “${broken}”`);
    assert(
      (await field.getAttribute('aria-invalid')) === 'true',
      'the field says why it is unhappy so a screen reader hears it',
    );
    await field.fill('');
    await regexToggle.click();
    await page.waitForTimeout(300);

    // Below 1000px the field gives way to the full-width search bar.
    await page.setViewportSize({ width: 900, height: 800 });
    await page.waitForTimeout(450);
    assert(!(await page.locator('.search').isVisible()), 'the inline field is hidden on a narrow window');
    await page.keyboard.press('/');
    await page.waitForTimeout(400);
    assert(await page.locator('.mobile-search').isVisible(), 'the search shortcut opens the full-width bar');
    await field.fill('10.0.0');
    await page.waitForTimeout(350);
    const overlay = (await page.locator('.mobile-search__count').textContent())?.trim() ?? '';
    assert(/\d+ of \d+ match/.test(overlay), `the full-width bar counts too, saw “${overlay}”`);
    await field.fill('');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(500);
  });

  await step('a phone viewport keeps the canvas usable', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(700);

    // Nothing may push the layout viewport wider than the screen: phones answer
    // that by zooming the whole app out.
    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      inner: window.innerWidth,
    }));
    assert(
      widths.scroll <= widths.inner,
      `the page does not scroll sideways on a phone (${widths.scroll} > ${widths.inner})`,
    );

    // Import/export has to stay reachable without opening a menu.
    assert(await page.locator('.file-action').isVisible(), 'the file action stays in the topbar');

    // A panel that was open at desktop width becomes a drawer with a scrim here.
    // Close it the way a phone user would, then check the canvas is reachable.
    const scrim = page.locator('.mobile-drawer-backdrop').first();
    if (await scrim.isVisible()) {
      await scrim.click({ force: true });
      await page.waitForTimeout(450);
    }
    assert(
      (await page.locator('.mobile-inspector-backdrop:visible').count()) === 0,
      'no inspector scrim covers the canvas before a selection exists',
    );

    // Dismiss the quick-start hint: it sits over the top of the diagram.
    const dismiss = page.locator('.onboarding__close');
    if (await dismiss.count()) {
      await dismiss.click();
      await page.waitForTimeout(400);
    }

    const node = page.locator('.react-flow__node').first();
    const box = await node.boundingBox();
    assert(box !== null, 'a node can be hit-tested on a phone');
    await page.mouse.click(box.x + Math.min(40, box.width / 2), box.y + 12);
    await page.waitForTimeout(600);
    assert(await page.locator('.inspector').isVisible(), 'tapping a node opens the inspector');
    assert(
      (await page.locator('.mobile-inspector-backdrop').isVisible()),
      'the inspector draws its own scrim so a tap outside closes it',
    );

    const closeInspector = page.locator('.inspector .icon-button').first();
    await closeInspector.click({ force: true });
    await page.waitForTimeout(400);
    assert((await page.locator('.inspector').count()) === 0, 'closing the inspector clears the overlay');

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(600);
    // Leave the desktop layout as the following steps expect it: panel open.
    if ((await page.locator('.layer-panel').count()) === 0) {
      await page.locator('button[aria-label*="layers" i]').first().click();
      await page.waitForTimeout(400);
    }
  });

  await step('Try to connect builds a map layer that undo removes', async () => {
    await page.locator('button[aria-label="More actions"]').click();
    await page.getByRole('menuitem', { name: /Try to connect/ }).click();
    const dialog = page.locator('[aria-modal="true"]').first();
    await dialog.waitFor({ timeout: 10_000 });
    const preview = await dialog.textContent();
    assert(/routers/.test(preview ?? ''), 'the preview counts the routers it found');
    await page.getByRole('button', { name: 'Create map layer' }).click();
    await page.waitForTimeout(900);
    const mapLayers = page.locator('[data-layer-id]', { hasText: 'Network map' });
    assert((await mapLayers.count()) > 0, 'the map lands on its own layer');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(700);
    assert(
      (await page.locator('[data-layer-id]', { hasText: 'Network map' }).count()) === 0,
      'undo removes the map layer again',
    );
  });

  await step('a card stays on the canvas while it is dragged to the edge', async () => {
    // The canvas culls nodes outside the viewport; a card dropped at the edge used
    // to vanish until a reload. Dragging one out there is the regression check.
    const card = page.locator('.react-flow__node[data-id^="host:"]').first();
    const box = await card.boundingBox();
    const canvas = await page.locator('.react-flow').boundingBox();
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const target = { x: canvas.x + canvas.width - 60, y: canvas.y + canvas.height - 60 };

    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let move = 1; move <= 6; move += 1) {
      await page.mouse.move(
        start.x + ((target.x - start.x) * move) / 6,
        start.y + ((target.y - start.y) * move) / 6,
      );
    }
    await page.waitForTimeout(150);
    const duringDrag = await card.count();
    await page.mouse.up();
    await page.waitForTimeout(350);

    assert(duringDrag === 1, 'the dragged card is still mounted at the edge of the viewport');
    assert((await card.count()) === 1, 'the card is still on the canvas after the drop');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(400);
  });

  await step('a connection offers four sides and four arrowheads', async () => {
    // Dragging near the edge auto-pans the canvas, so put the diagram back in view.
    await page.locator('.react-flow__controls-fitview').click();
    await page.waitForTimeout(600);

    const card = page.locator('.react-flow__node[data-id^="host:"]').first();
    await card.hover();
    const handles = await card.locator('.react-flow__handle').count();
    assert(handles === 4, `expected four connector points on a card, saw ${handles}`);
    const handleTargets = await card.locator('.react-flow__handle').evaluateAll((elements) =>
      elements.map((element) => {
        return {
          width: Number.parseFloat(getComputedStyle(element).width),
          height: Number.parseFloat(getComputedStyle(element).height),
          dot: getComputedStyle(element, '::after').width,
        };
      }),
    );
    assert(
      handleTargets.every((target) => target.width >= 24 && target.height >= 24 && target.dot === '10px'),
      'each connector has a 24px handle box around its 10px visible dot',
    );

    const middle = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.react-flow__edge .react-flow__edge-path')).map((path) => {
        const point = path.getPointAtLength(path.getTotalLength() / 2);
        const ct = path.getScreenCTM();
        return { x: point.x * ct.a + point.y * ct.c + ct.e, y: point.x * ct.b + point.y * ct.d + ct.f };
      }),
    );
    assert(middle.length > 0, 'the sample draws at least one connection');

    let selected = 0;
    for (const point of middle) {
      await page.mouse.click(point.x, point.y);
      await page.waitForTimeout(150);
      selected = await page.locator('.react-flow__edge.selected').count();
      if (selected > 0) break;
    }
    assert(selected === 1, 'clicking a connection selects it');

    await page.getByRole('button', { name: 'Point both ways' }).click();
    await page.waitForTimeout(350);
    const markers = await page.evaluate(() => {
      const path = document.querySelector('.react-flow__edge.selected .react-flow__edge-path');
      return path
        ? { start: path.getAttribute('marker-start'), end: path.getAttribute('marker-end') }
        : null;
    });
    assert(markers?.start && markers?.end, 'both ends of the edge draw an arrowhead');

    await page.getByRole('button', { name: 'Leave bottom' }).click();
    await page.waitForTimeout(300);
    const active = await page.getByRole('button', { name: 'Leave bottom' }).getAttribute('class');
    assert(/is-active/.test(active ?? ''), 'the side picker remembers the side the line leaves');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  });

  await step('a MAC address can be typed onto a card', async () => {
    // A card with no MAC used to swallow + Add MAC: the blank row was dropped from
    // the document before it could be drawn, so no text box ever appeared.
    const cards = page.locator('.react-flow__node[data-id^="host:"]');
    let picked = false;
    for (let index = 0; index < (await cards.count()); index += 1) {
      await cards.nth(index).click({ force: true, position: { x: 30, y: 12 } });
      await page.waitForTimeout(150);
      if ((await page.locator('input[aria-label^="MAC "]').count()) === 0) {
        picked = true;
        break;
      }
    }
    assert(picked, 'a card without a MAC is selected');

    await page.getByRole('button', { name: '+ Add MAC' }).click();
    await page.waitForTimeout(250);
    const box = page.locator('input[aria-label="MAC 1"]');
    assert((await box.count()) === 1, 'adding a MAC opens a text box for it');
    await box.fill('AA:BB:CC:DD:EE:FF');
    await page.waitForTimeout(300);
    assert((await box.inputValue()) === 'AA:BB:CC:DD:EE:FF', 'the address can be typed into it');
    await box.fill('');
    await page.waitForTimeout(300);
    assert((await box.count()) === 1, 'the row stays while it is empty');
  });

  await step('an address can be added to a card with none', async () => {
    // A card whose address rows were removed used to swallow + Add address: the
    // blank row collapsed back to no rows, so no text box ever appeared.
    const removeRow = page.getByRole('button', { name: 'Remove Address 1' });
    for (let guard = 0; guard < 5 && (await removeRow.count()) > 0; guard += 1) {
      await removeRow.first().click();
      await page.waitForTimeout(200);
    }
    assert((await page.locator('input[aria-label^="Address "]').count()) === 0, 'the address list is empty');

    await page.getByRole('button', { name: '+ Add address' }).click();
    await page.waitForTimeout(250);
    const address = page.locator('input[aria-label="Address 1"]');
    assert((await address.count()) === 1, 'adding an address opens a text box for it');
    await address.fill('10.9.9.9');
    await page.waitForTimeout(300);
    assert((await address.inputValue()) === '10.9.9.9', 'the address can be typed into it');
    const card = await page.locator('.react-flow__node.selected').first().innerText();
    assert(card.includes('10.9.9.9'), 'the card shows the address');
  });

  await step('the design switch keeps each selected icon', async () => {
    await page.locator('.react-flow__controls-fitview').click();
    await page.waitForTimeout(500);
    // Capture the actual icon artwork and colour so the basic map must keep both.
    const iconsDetailed = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.react-flow__node[data-id^="host:"]')).map((node) => {
        const icon = node.querySelector('.host-node__head .node-icon');
        return {
          id: node.getAttribute('data-id'),
          color: icon ? getComputedStyle(icon).color : '',
          artwork: icon?.querySelector('svg')?.innerHTML ?? icon?.textContent?.trim() ?? '',
        };
      }),
    );
    await page.locator('button[aria-label="Switch to the basic diagram design"]').click();
    await page.waitForTimeout(400);
    const basic = await page.evaluate(() => ({
      design: document.documentElement.dataset.design,
      badges: getComputedStyle(document.querySelector('.host-node__badges')).display,
      symbol: (() => {
        const holder = document.querySelector('.host-node__symbol');
        const icon = holder?.querySelector('.node-icon');
        return { display: holder ? getComputedStyle(holder).display : 'missing', iconDisplay: icon ? getComputedStyle(icon).display : 'missing' };
      })(),
      icons: Array.from(document.querySelectorAll('.react-flow__node[data-id^="host:"]')).map((node) => {
        const icon = node.querySelector('.host-node__symbol .node-icon');
        return {
          id: node.getAttribute('data-id'),
          color: icon ? getComputedStyle(icon).color : '',
          artwork: icon?.querySelector('svg')?.innerHTML ?? icon?.textContent?.trim() ?? '',
        };
      }),
    }));
    assert(basic.design === 'basic', `expected the basic design, saw ${basic.design}`);
    assert(basic.badges === 'none', 'the port chips are gone');
    assert(basic.symbol.display === 'flex' && basic.symbol.iconDisplay !== 'none', 'the selected icon is visible in the map');

    const detailedIcons = new Map(iconsDetailed.map((entry) => [entry.id, entry]));
    assert(basic.icons.length === iconsDetailed.length, 'every card keeps its icon');
    for (const card of basic.icons) {
      const detailed = detailedIcons.get(card.id);
      assert(detailed, `${card.id} exists in detailed view`);
      assert(card.artwork && card.artwork === detailed.artwork, `${card.id} keeps the selected icon artwork`);
      assert(card.color === detailed.color, `${card.id} keeps the selected icon colour`);
    }

    await page.locator('button[aria-label="Switch to the detailed design"]').click();
    await page.waitForTimeout(300);
    assert(
      (await page.evaluate(() => document.documentElement.dataset.design)) === 'detailed',
      'the switch goes both ways',
    );
  });

  await step('node borders and backgrounds can be hidden without losing node data', async () => {
    await page.locator('button[aria-label="Hide node borders and backgrounds"]').click();
    await page.waitForTimeout(250);
    const hidden = await page.evaluate(() => {
      const card = document.querySelector('.host-node');
      const section = document.querySelector('.section-node');
      return {
        mode: document.documentElement.dataset.nodeChrome,
        saved: localStorage.getItem('nmap2flowchart.nodeChrome'),
        cardBackground: card ? getComputedStyle(card).backgroundColor : '',
        cardBorder: card ? getComputedStyle(card).borderTopColor : '',
        icon: Boolean(card?.querySelector('.host-node__head .node-icon')),
        title: card?.querySelector('.host-node__title')?.textContent?.trim() ?? '',
        sectionBackground: section ? getComputedStyle(section).backgroundColor : '',
        sectionBorder: section ? getComputedStyle(section).borderTopColor : '',
        sectionTitle: section?.querySelector('.section-node__title')?.textContent?.trim() ?? '',
      };
    });
    assert(hidden.mode === 'hidden' && hidden.saved === 'hidden', 'the borderless preference is active and saved');
    assert(hidden.cardBackground === 'rgba(0, 0, 0, 0)', 'card fill is transparent');
    assert(hidden.cardBorder === 'rgba(0, 0, 0, 0)', 'card border is transparent');
    // A frame groups the cards, so it stays drawn while the cards go borderless.
    assert(hidden.sectionBackground !== 'rgba(0, 0, 0, 0)', 'section frame keeps its surface');
    assert(hidden.sectionBorder !== 'rgba(0, 0, 0, 0)', 'section frame keeps its outline');
    assert(hidden.sectionTitle.length > 0, 'the section label stays readable');
    assert(hidden.icon && hidden.title, 'the selected icon and node label remain visible');

    const measureConnectorDistances = async () =>
      page.locator('.react-flow__node[data-id^="host:"]').first().evaluate((card) => {
        const root = card.querySelector('.host-node');
        if (!root) return null;
        const content = [
          '.node-icon',
          '.host-node__title',
          '.host-node__sub',
          '.host-node__meta',
          '.host-node__flags .tag',
          '.host-node__badges .badge',
        ];
        const hidden = document.documentElement.dataset.nodeChrome === 'hidden';
        const bounds = hidden ? [] : [root.getBoundingClientRect()];
        for (const element of hidden ? root.querySelectorAll(content.join(',')) : []) {
          if (!element.getClientRects().length || getComputedStyle(element).visibility === 'hidden') continue;
          const rects = element.matches('.node-icon, .badge, .tag')
            ? [element.getBoundingClientRect()]
            : (() => {
                const range = document.createRange();
                range.selectNodeContents(element);
                return Array.from(range.getClientRects());
              })();
          for (const rect of rects) {
            if (rect.width <= 0 || rect.height <= 0) continue;
            bounds.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
          }
        }
        if (bounds.length === 0) return null;
        const leftmost = bounds.reduce((a, b) => (a.left <= b.left ? a : b));
        const rightmost = bounds.reduce((a, b) => (a.right >= b.right ? a : b));
        const topmost = bounds.reduce((a, b) => (a.top <= b.top ? a : b));
        const bottommost = bounds.reduce((a, b) => (a.bottom >= b.bottom ? a : b));
        const distances = Array.from(card.querySelectorAll('.react-flow__handle')).map((handle) => {
          const rect = handle.getBoundingClientRect();
          const side = ['left', 'right', 'top', 'bottom'].find((name) => handle.classList.contains(`react-flow__handle-${name}`));
          const expected = {
            left: { x: leftmost.left, y: (leftmost.top + leftmost.bottom) / 2 },
            right: { x: rightmost.right, y: (rightmost.top + rightmost.bottom) / 2 },
            top: { x: (topmost.left + topmost.right) / 2, y: topmost.top },
            bottom: { x: (bottommost.left + bottommost.right) / 2, y: bottommost.bottom },
          }[side];
          const actual = {
            left: { x: rect.left, y: rect.top + rect.height / 2 },
            right: { x: rect.right, y: rect.top + rect.height / 2 },
            top: { x: rect.left + rect.width / 2, y: rect.top },
            bottom: { x: rect.left + rect.width / 2, y: rect.bottom },
          }[side];
          return expected ? Math.hypot(actual.x - expected.x, actual.y - expected.y) : Infinity;
        });
        return { design: document.documentElement.dataset.design, distances };
      });
    const anchors = await measureConnectorDistances();
    assert(
      anchors?.distances.length === 4 && anchors.distances.every((distance) => distance <= 5),
      `borderless connectors meet the visible content edge (${JSON.stringify(anchors)})`,
    );

    const measureEdgeEndpointDistances = async () =>
      page.evaluate(() => {
        const handles = Array.from(document.querySelectorAll('.react-flow__handle')).map((handle) => {
          const rect = handle.getBoundingClientRect();
          return {
            x: handle.classList.contains('react-flow__handle-left')
              ? rect.left
              : handle.classList.contains('react-flow__handle-right')
                ? rect.right
                : rect.left + rect.width / 2,
            y: handle.classList.contains('react-flow__handle-top')
              ? rect.top
              : handle.classList.contains('react-flow__handle-bottom')
                ? rect.bottom
                : rect.top + rect.height / 2,
            id: handle.getAttribute('data-handleid'),
            node: handle.closest('.react-flow__node')?.getAttribute('data-id'),
            rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
            style: { left: handle.style.left, top: handle.style.top },
          };
        });
        return Array.from(document.querySelectorAll('.react-flow__edge-path')).flatMap((path) => {
          const length = path.getTotalLength();
          const matrix = path.getScreenCTM();
          if (!matrix || length <= 0) return [];
          return [0, length].map((distance) => {
            const point = path.getPointAtLength(distance);
            const x = point.x * matrix.a + point.y * matrix.c + matrix.e;
            const y = point.x * matrix.b + point.y * matrix.d + matrix.f;
            return handles.reduce((nearest, handle) => {
              const distance = Math.hypot(handle.x - x, handle.y - y);
              return distance < nearest.distance ? { distance, handle, endpoint: { x, y } } : nearest;
            }, { distance: Infinity, handle: null, endpoint: null });
          });
        });
      });
    const detailedEndpointDistances = await measureEdgeEndpointDistances();

    await page.locator('button[aria-label="Switch to the basic diagram design"]').click();
    await page.waitForTimeout(250);
    const basicAnchors = await measureConnectorDistances();
    const basicEndpointDistances = await measureEdgeEndpointDistances();
    await page.locator('button[aria-label="Switch to the detailed design"]').click();
    await page.waitForTimeout(250);

    await page.locator('button[aria-label="Show node borders and backgrounds"]').click();
    await page.waitForTimeout(250);
    const visibleAnchors = await measureConnectorDistances();
    const visibleEndpointDistances = await measureEdgeEndpointDistances();
    await page.locator('button[aria-label="Switch to the basic diagram design"]').click();
    await page.waitForTimeout(250);
    const visibleBasicAnchors = await measureConnectorDistances();
    const visibleBasicEndpointDistances = await measureEdgeEndpointDistances();
    await page.locator('button[aria-label="Switch to the detailed design"]').click();
    await page.waitForTimeout(250);
    assert(
      basicAnchors?.design === 'basic' && basicAnchors.distances.length === 4 && basicAnchors.distances.every((distance) => distance <= 5),
      `basic-design connectors also meet the visible content edge (${JSON.stringify(basicAnchors)})`,
    );
    for (const [design, distances] of [
      ['detailed', detailedEndpointDistances],
      ['basic', basicEndpointDistances],
    ]) {
      assert(
        distances.length > 0 && distances.every((result) => result.distance <= 1),
        `${design} connection endpoints meet their connector points (${JSON.stringify(distances)})`,
      );
    }
    assert(
      visibleAnchors?.distances.length === 4 && visibleAnchors.distances.every((distance) => distance <= 1),
      `visible connectors meet the node border (${JSON.stringify(visibleAnchors)})`,
    );
    assert(
      visibleEndpointDistances.length > 0 && visibleEndpointDistances.every((result) => result.distance <= 1),
      `visible-mode connection endpoints meet their connector points (${JSON.stringify(visibleEndpointDistances)})`,
    );
    assert(
      visibleBasicAnchors?.design === 'basic' &&
        visibleBasicAnchors.distances.length === 4 &&
        visibleBasicAnchors.distances.every((distance) => distance <= 1),
      `basic visible-mode connectors meet the node border (${JSON.stringify(visibleBasicAnchors)})`,
    );
    assert(
      visibleBasicEndpointDistances.length > 0 &&
        visibleBasicEndpointDistances.every((result) => result.distance <= 1),
      `basic visible-mode connection endpoints meet their connector points (${JSON.stringify(visibleBasicEndpointDistances)})`,
    );
    assert(
      (await page.evaluate(() => document.documentElement.dataset.nodeChrome)) === 'visible',
      'the surfaces can be restored',
    );
  });

  await step('a section title can be sized to read from a distance', async () => {
    const frame = page.locator('.react-flow__node-section').first();
    const box = await frame.boundingBox();
    // The header band is the frame's own label, so clicking it selects the section.
    await page.mouse.click(box.x + 24, box.y + 18);
    await page.waitForTimeout(350);

    const picker = page.locator('select[aria-label="Header size"]');
    assert((await picker.count()) === 1, 'a section offers a header size');
    await picker.selectOption('26');
    await page.waitForTimeout(400);

    const sized = await page.evaluate(() => {
      const node = document.querySelector('.react-flow__node-section');
      return {
        title: getComputedStyle(node.querySelector('.section-node__title')).fontSize,
        head: node.querySelector('.section-node__head').offsetHeight,
      };
    });
    assert(sized.title === '26px', `the title is drawn at the chosen size, saw ${sized.title}`);
    assert(sized.head > 44, `the header band grew with the title, saw ${sized.head}px`);

    // A− / A+ step it without going back to the menu.
    await page.locator('button[aria-label="Increase section title size"]').click();
    await page.waitForTimeout(350);
    const stepped = await page.evaluate(() => {
      const node = document.querySelector('.react-flow__node-section');
      return {
        title: getComputedStyle(node.querySelector('.section-node__title')).fontSize,
        head: node.querySelector('.section-node__head').offsetHeight,
      };
    });
    assert(stepped.title === '28px', `A+ grows the title by 2px, saw ${stepped.title}`);
    assert(stepped.head > sized.head, 'the header band follows the stepped size');

    await page.locator('button[aria-label="Decrease section title size"]').click();
    await page.waitForTimeout(350);
    const back = await page.evaluate(() =>
      getComputedStyle(document.querySelector('.react-flow__node-section .section-node__title')).fontSize,
    );
    assert(back === '26px', `A− shrinks it again, saw ${back}`);

    // Three steps to undo: the preset, then A+, then A−.
    for (let step = 0; step < 3; step += 1) {
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(300);
    }
    const reset = await page.evaluate(() =>
      getComputedStyle(document.querySelector('.react-flow__node-section .section-node__title')).fontSize,
    );
    assert(reset === '13px', `undo restores the standard header, saw ${reset}`);
  });

  await step('a card title is the same control, and the card keeps its box', async () => {
    const card = page.locator('.react-flow__node[data-id^="host:"]').first();
    const box = await card.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + 14);
    await page.waitForTimeout(350);

    const picker = page.locator('select[aria-label="Header size"]');
    assert((await picker.count()) === 1, 'a host card offers a header size');
    await picker.selectOption('26');
    await page.waitForTimeout(450);

    const sized = await page.evaluate(() => {
      const node = document.querySelector('.react-flow__node[data-id^="host:"]');
      return {
        title: getComputedStyle(node.querySelector('.host-node__title')).fontSize,
        badges: getComputedStyle(node.querySelector('.host-node__badges')).display,
        width: node.style.width,
        height: node.style.height,
      };
    });
    assert(sized.title === '26px', `the card title follows the choice, saw ${sized.title}`);
    assert(sized.badges === 'none', 'the port chips make room for the title');
    assert(sized.width === '240px' && sized.height === '108px', 'the card keeps its box – nothing else moves');

    await picker.selectOption('standard');
    await page.waitForTimeout(400);
    const backToStandard = await page.evaluate(() => {
      const node = document.querySelector('.react-flow__node[data-id^="host:"]');
      return {
        title: getComputedStyle(node.querySelector('.host-node__title')).fontSize,
        badges: getComputedStyle(node.querySelector('.host-node__badges')).display,
      };
    });
    assert(backToStandard.title === '11.5px', `Standard restores the default, saw ${backToStandard.title}`);
    assert(backToStandard.badges !== 'none', 'the port chips come back');
  });

  await step('a card can be painted, and the text stays readable', async () => {
    const card = page.locator('.react-flow__node[data-id^="host:"]').first();
    const box = await card.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + 14);
    await page.waitForTimeout(350);

    const before = await page.evaluate(() =>
      getComputedStyle(document.querySelector('.react-flow__node[data-id^="host:"] .host-node')).backgroundColor,
    );
    await page.locator('button[aria-label="blue background"]').click();
    await page.waitForTimeout(400);
    const painted = await page.evaluate(() => {
      const node = document.querySelector('.react-flow__node[data-id^="host:"] .host-node');
      const title = node.querySelector('.host-node__title');
      return {
        fill: node.getAttribute('data-fill'),
        background: getComputedStyle(node).backgroundColor,
        ink: getComputedStyle(title).color,
      };
    });
    assert(painted.fill === '#4b9fff', `the card records the colour, saw ${painted.fill}`);
    assert(painted.background === 'rgb(75, 159, 255)', `the card is painted, saw ${painted.background}`);
    assert(painted.background !== before, 'and the background actually changed');
    assert(painted.ink === 'rgb(16, 24, 32)', `pale fills take dark ink, saw ${painted.ink}`);

    // A dark fill flips the ink, so a navy card is not black-on-black. React tracks
    // the input's value, so drive it through the native setter before the event.
    await page.evaluate(() => {
      const input = document.querySelector('input[aria-label="Custom background colour"]');
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setValue.call(input, '#132a4a');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForTimeout(400);
    const dark = await page.evaluate(() => {
      const node = document.querySelector('.react-flow__node[data-id^="host:"] .host-node');
      return {
        fill: node.getAttribute('data-fill'),
        ink: getComputedStyle(node.querySelector('.host-node__title')).color,
      };
    });
    assert(dark.fill === '#132a4a', `the custom colour lands on the card, saw ${dark.fill}`);
    assert(dark.ink === 'rgb(246, 249, 252)', `dark fills take white ink, saw ${dark.ink}`);

    await page.locator('button[aria-label="Default background"]').click();
    await page.waitForTimeout(400);
    const cleared = await page.evaluate(() =>
      document.querySelector('.react-flow__node[data-id^="host:"] .host-node').getAttribute('data-fill'),
    );
    assert(cleared === null, 'Default background clears the colour');
  });

  await step('a colour can be faded, and the accent wheel picks any hue', async () => {
    const card = page.locator('.react-flow__node[data-id^="host:"]').first();
    const box = await card.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + 14);
    await page.waitForTimeout(350);

    await page.locator('button[aria-label="blue background"]').click();
    await page.waitForTimeout(300);
    const solid = await page.evaluate(() =>
      document.querySelector('.react-flow__node[data-id^="host:"] .host-node').getAttribute('data-fill-ink'),
    );
    assert(solid === 'true', 'a solid fill decides the card ink');

    // Ten 5 % steps left from 100 % is half faded. The slider previews while it moves
    // and commits on release, so the arrows are what lands in the document.
    const fade = page.locator('input[aria-label="Background opacity"]');
    await fade.focus();
    for (let press = 0; press < 10; press += 1) await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(400);
    const faded = await page.evaluate(() => {
      const node = document.querySelector('.react-flow__node[data-id^="host:"] .host-node');
      const row = document.querySelector('input[aria-label="Background opacity"]').closest('.alpha-row');
      return {
        fill: node.getAttribute('data-fill'),
        ink: node.getAttribute('data-fill-ink'),
        background: getComputedStyle(node).backgroundColor,
        value: row.querySelector('.alpha-row__value').textContent,
      };
    });
    assert(faded.fill === '#4b9fff', 'the colour is still recorded beside its fade');
    assert(faded.ink === null, 'a faded fill leaves the ink to the theme');
    assert(faded.background === 'rgba(75, 159, 255, 0.5)', `the card is half faded, saw ${faded.background}`);
    assert(faded.value === '50%', `the row reports the fade, saw ${faded.value}`);

    // The accent field takes any colour, not only the seven presets.
    await page.evaluate(() => {
      const input = document.querySelector('input[aria-label="Custom accent colour"]');
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setValue.call(input, '#ff00aa');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForTimeout(400);
    const accent = await page.evaluate(() =>
      document.querySelector('.react-flow__node[data-id^="host:"] .host-node').style.getPropertyValue('--node-accent'),
    );
    assert(accent === '#ff00aa', `the wheel sets any accent, saw ${accent || '(none)'}`);

    // Put the card back, so the steps after this one see a plain diagram.
    await page.locator('button[aria-label="No accent"]').click();
    await page.locator('button[aria-label="Default background"]').click();
    await page.waitForTimeout(400);
    const reset = await page.evaluate(() => {
      const node = document.querySelector('.react-flow__node[data-id^="host:"] .host-node');
      return { fill: node.getAttribute('data-fill'), accent: node.style.getPropertyValue('--node-accent') };
    });
    assert(reset.fill === null && reset.accent === '', 'clearing the colour clears its fade too');
  });

  await step('field explanations wait in a tooltip', async () => {
    const card = page.locator('.react-flow__node[data-id^="host:"]').first();
    const box = await card.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + 14);
    await page.waitForTimeout(350);

    const hints = page.locator('.inspector .field__hint');
    assert((await hints.count()) >= 3, 'the inspector keeps its explanations behind ℹ marks');
    const inline = await page.locator('.inspector .inspector__note').allInnerTexts();
    assert(
      !inline.some((text) => /accent colours the card edge/i.test(text)),
      'the accent explanation is no longer a paragraph in the panel',
    );

    const hint = hints.first();
    const hb = await hint.boundingBox();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.waitForTimeout(400);
    assert((await page.locator('.field__tip').count()) === 0, 'nothing appears on the way past');
    await page.waitForTimeout(900);
    const tip = page.locator('.field__tip');
    assert(await tip.isVisible(), 'a second of hover opens the explanation');
    assert((await tip.innerText()).length > 20, 'the bubble carries the text');

    await page.mouse.move(10, 10);
    await page.waitForTimeout(250);
    assert((await page.locator('.field__tip').count()) === 0, 'leaving closes it again');
  });

  await step('a note is resized by its corner', async () => {
    await page.locator('.canvas-dock .dock-btn', { hasText: 'Note' }).first().click({ force: true });
    await page.waitForTimeout(600);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

    const note = page.locator('.react-flow__node-note').first();
    const before = await note.evaluate((element) => element.style.width);
    const handle = await note.locator('.react-flow__resize-control.bottom.right').boundingBox();
    assert(handle, 'a selected note offers a corner handle');
    const start = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let move = 1; move <= 8; move += 1) {
      await page.mouse.move(start.x - (70 * move) / 8, start.y - (50 * move) / 8);
    }
    await page.mouse.up();
    await page.waitForTimeout(400);
    const after = await note.evaluate((element) => element.style.width);
    assert(after !== before, `the note kept its size (${before} → ${after})`);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(400);
  });

  await step('two cards group into a section', async () => {
    const cards = page.locator('.react-flow__node[data-id^="host:"]');
    const firstCard = await cards.first().boundingBox();
    await page.mouse.click(firstCard.x + firstCard.width / 2, firstCard.y + 18);
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      const second = document.querySelectorAll('.react-flow__node[data-id^="host:"]')[1];
      second?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    });
    await page.waitForTimeout(400);

    const sections = await page.locator('.react-flow__node-section').count();
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(300);
    await page.getByRole('textbox', { name: 'Search commands' }).fill('group');
    await page.waitForTimeout(300);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(700);

    assert(
      (await page.locator('.react-flow__node-section').count()) === sections + 1,
      'the selection is wrapped in its own section',
    );
    assert(
      (await page.locator('.section-node__title', { hasText: 'New section' }).count()) === 1,
      'the new frame is named and selected',
    );
  });
  await step('a draw.io diagram opens as cards and sections', async () => {
    const drawioPath = path.join(workDir, 'smoke.drawio');
    await writeFile(drawioPath, DRAWIO, 'utf8');

    // Dropping the file works the same as picking it: the content decides.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await page.evaluate((xml) => {
      const data = new DataTransfer();
      data.items.add(new File([xml], 'dropped.drawio', { type: 'application/xml' }));
      const target = document.querySelector('.react-flow') ?? document.body;
      for (const type of ['dragover', 'drop']) {
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
      }
    }, DRAWIO);
    await page.locator('.design-open').waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForTimeout(400);

    await openFileHub();
    await page.waitForTimeout(400);
    await page.getByRole('tab', { name: 'Import / Open' }).click();
    await page.waitForTimeout(300);

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: /draw\.io diagram \(\.drawio\)/ }).click(),
    ]);
    await chooser.setFiles(drawioPath);

    const dialog = page.locator('.design-open');
    await dialog.waitFor({ timeout: 10_000 });
    const text = await dialog.textContent();
    assert(/draw\.io diagram/.test(text ?? ''), 'the preview names the format it read');
    assert(/2 hosts/.test(text ?? '') && /1 section/.test(text ?? ''), 'the preview counts the cards it found');
    await page.getByRole('button', { name: 'Replace diagram' }).click();
    await page.waitForTimeout(900);

    assert(
      (await page.locator('.react-flow__node', { hasText: 'workstation' }).count()) > 0,
      'the imported card is on the canvas',
    );
    assert(
      (await page.locator('.react-flow__node', { hasText: '10.20.0.0/24' }).count()) > 0,
      'the frame the drawing held is a section',
    );
    assert(
      (await page.locator('.react-flow__node', { hasText: '10.0.0.40' }).count()) === 0,
      'the diagram it replaced is gone',
    );
  });

  await step('the console stays clean', async () => {
    assert(errors.length === 0, errors.join(' | '));
  });

  await browser.close();
  server.close();

  if (failures.length > 0) {
    console.error(`\n${failures.length} step(s) failed`);
    process.exit(1);
  }
  console.log('\nall smoke steps passed');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exit(1);
});
