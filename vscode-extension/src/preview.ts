import { escapeXml } from './core/app/export/text';
import type { SvgTheme } from './core/app/export/svg';
import type { RenderPicture, RenderResult } from './render';

/**
 * The preview page. It is one self-contained HTML document – inline SVG, inline
 * style, one nonce-guarded inline script – so the webview needs no resource roots and
 * nothing from the extension host can be reached from it.
 *
 * The chrome and the picture share one theme, which is why the page carries
 * `data-theme` rather than borrowing the editor's colours: a dark diagram under a
 * forced-light preview has to sit on a light page, and vice versa.
 *
 * The Fit / 100% switch is a pair of radios and two CSS rules: a wide diagram can be
 * read at its own size by scrolling, without any script. The script exists for one
 * job – PNG export – because rasterising means drawing to a canvas, which only the
 * page can do; it answers a `png` message from the host and nothing else.
 */

export type PreviewOptions = {
  cspSource: string;
  fileName: string;
  /** The palette the picture was drawn with; the rest of the page follows it. */
  theme: SvgTheme;
  /** The last diagram that parsed, so a typo dims the picture instead of blanking it. */
  lastGood?: RenderPicture;
};

const STYLE = `
  :root {
    --pv-bg: #ffffff;
    --pv-fg: #1f2328;
    --pv-dim: #5b6675;
    --pv-border: #e2e6ec;
    --pv-sheet: #ffffff;
    --pv-code: #f2f4f7;
    --pv-error: #c32222;
    --pv-shadow: rgba(15, 23, 42, .18);
    color-scheme: light;
  }
  :root[data-theme='dark'] {
    --pv-bg: #1e1e1e;
    --pv-fg: #d4d4d4;
    --pv-dim: #9aa4b2;
    --pv-border: #2b3440;
    --pv-sheet: #0b1118;
    --pv-code: #262626;
    --pv-error: #f48771;
    --pv-shadow: rgba(0, 0, 0, .55);
    color-scheme: dark;
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--pv-fg);
    background: var(--pv-bg);
  }
  .bar {
    flex: none;
    z-index: 2;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px;
    border-bottom: 1px solid var(--pv-border);
    background: var(--pv-bg);
    font-size: 12px;
  }
  .bar .name { font-weight: 600; }
  .bar .meta { color: var(--pv-dim); margin-left: auto; white-space: nowrap; }
  .bar .theme { color: var(--pv-dim); white-space: nowrap; cursor: default; }
  .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
  .dot.ok { background: #2fd6a5; }
  .dot.bad { background: var(--pv-error); }
  .dot.empty { background: var(--pv-dim); opacity: .5; }

  /* The zoom switch: real radios, so it works from the keyboard and needs no script. */
  .zoom { display: inline-flex; gap: 2px; align-items: center; }
  .zoom-input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
  .zoom label {
    padding: 1px 7px;
    border: 1px solid var(--pv-border);
    border-radius: 5px;
    color: var(--pv-dim);
    font-size: 11px;
    line-height: 16px;
    cursor: pointer;
    user-select: none;
  }
  #pv-fit:checked ~ .bar label[for='pv-fit'],
  #pv-actual:checked ~ .bar label[for='pv-actual'] {
    background: var(--pv-code);
    color: var(--pv-fg);
    border-color: var(--pv-dim);
  }
  #pv-fit:focus-visible ~ .bar label[for='pv-fit'],
  #pv-actual:focus-visible ~ .bar label[for='pv-actual'] {
    outline: 2px solid var(--pv-fg);
    outline-offset: 1px;
  }

  .stage { flex: 1 1 auto; overflow: auto; padding: 18px; }
  .sheet {
    display: inline-block;
    padding: 6px;
    border-radius: 8px;
    background: var(--pv-sheet);
    box-shadow: 0 6px 24px var(--pv-shadow);
  }
  /* Fit is the default: the whole diagram, however small that makes it. */
  .sheet svg { display: block; height: auto; max-width: 100%; }
  /* 100%: the diagram at its own size, with the stage scrolling instead of clipping. */
  #pv-actual:checked ~ .stage .sheet svg { max-width: none; }
  .sheet.is-stale { opacity: .45; }
  .notice {
    margin: 0 0 16px;
    padding: 10px 12px;
    border-left: 3px solid var(--pv-error);
    border-radius: 4px;
    background: color-mix(in srgb, var(--pv-fg) 8%, transparent);
    font-size: 12.5px;
    line-height: 1.5;
    max-width: 72ch;
  }
  .notice b { color: var(--pv-error); }
  .notice code {
    font-family: var(--vscode-editor-font-family);
    background: var(--pv-code);
    padding: 1px 4px;
    border-radius: 3px;
  }
  .hint { color: var(--pv-dim); }
  .empty {
    padding: 24px;
    max-width: 60ch;
    color: var(--pv-dim);
    line-height: 1.6;
  }
  .empty code {
    font-family: var(--vscode-editor-font-family);
    background: var(--pv-code);
    padding: 1px 5px;
    border-radius: 3px;
    color: var(--pv-fg);
  }
`;

function summary(picture: RenderPicture): string {
  const bits = [`${picture.nodes} node${picture.nodes === 1 ? '' : 's'}`];
  bits.push(`${picture.edges} connection${picture.edges === 1 ? '' : 's'}`);
  if (picture.sections > 0) bits.push(`${picture.sections} section${picture.sections === 1 ? '' : 's'}`);
  return bits.join(' · ');
}

function sheet(picture: RenderPicture, stale: boolean): string {
  return `<div class="sheet${stale ? ' is-stale' : ''}">${picture.svg}</div>`;
}

/**
 * The zoom switch. The radios are body-level so the `.stage` can react to them with a
 * sibling selector – that is the whole mechanism, and it is why the page needs no
 * script and still works from the keyboard.
 */
const ZOOM_INPUTS = `<input class="zoom-input" type="radio" name="zoom" id="pv-fit" checked />
<input class="zoom-input" type="radio" name="zoom" id="pv-actual" />`;

const ZOOM_LABELS = `<span class="zoom"><label for="pv-fit" title="Fit: scale the diagram to the panel">Fit</label><label for="pv-actual" title="100%: draw at full size and scroll for the rest">100%</label></span>`;

/**
 * The only script in the page. A PNG has to be rasterised and only the webview has a
 * canvas, so this draws the SVG already on screen and hands back a data URL. `ready`
 * tells the host the page can be asked – a freshly set `html` runs the script after the
 * host's first message would have arrived – and no other message is accepted.
 */
const SCRIPT = `
  const vscode = acquireVsCodeApi();
  const post = (message) => vscode.postMessage(message);

  /** A canvas can only be so large: shrink the requested scale to stay inside it. */
  const MAX_PIXELS = 40e6;

  async function rasterize(requested) {
    const svg = document.querySelector('.sheet svg');
    if (!svg) throw new Error('nothing to draw');
    const width = Number(svg.getAttribute('width'));
    const height = Number(svg.getAttribute('height'));
    const scale = Math.min(Number(requested) || 1, Math.sqrt(MAX_PIXELS / (width * height)));
    const source = new XMLSerializer().serializeToString(svg);
    const url = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml;charset=utf-8' }));
    try {
      const image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error('the picture could not be drawn'));
        image.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return { dataUrl: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height, scale };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  window.addEventListener('message', async (event) => {
    const message = event.data;
    if (!message || message.type !== 'png') return;
    try {
      post({ type: 'png', ok: true, ...(await rasterize(message.scale)) });
    } catch (error) {
      post({ type: 'png', ok: false, error: String((error && error.message) || error) });
    }
  });

  post({ type: 'ready' });
`;

/** Per-render, so a page cannot run a script the host did not put there. */
function nonce(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}


export function previewHtml(result: RenderResult, options: PreviewOptions): string {
  const name = escapeXml(options.fileName);

  let state = 'empty';
  let meta = 'nothing to draw';
  let body = `<div class="empty">Nothing to draw yet. Add a line such as
      <code>web["Web server"] host: "10.0.0.10" ports: "80/http"</code>
      and the diagram appears here.</div>`;

  if (!result.ok) {
    state = 'bad';
    meta = 'not a valid diagram';
    const where = result.line > 0 ? `<b>Line ${result.line}</b> · ` : '';
    const last = options.lastGood
      ? `<p class="hint">Showing the last diagram that parsed.</p>${sheet(options.lastGood, true)}`
      : '';
    body = `<div class="notice">${where}${escapeXml(result.error)}</div>${last}`;
  } else if (!result.empty) {
    state = 'ok';
    meta = summary(result);
    body = sheet(result, false);
  }

  const drawn = !result.ok ? options.lastGood : result.empty ? undefined : result;
  const token = nonce();

  return `<!DOCTYPE html>
<html lang="en" data-theme="${options.theme}">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${options.cspSource} 'unsafe-inline'; img-src ${options.cspSource} data: blob:; script-src 'nonce-${token}';" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${name || 'Flowchart'}</title>
<style>${STYLE}</style>
</head>
<body>
${drawn ? ZOOM_INPUTS : ''}
<div class="bar"><span class="dot ${state}"></span><span class="name">${name || 'Flowchart'}</span><span class="theme" title="Preview theme: ${options.theme} · NMAP2Flowchart: Toggle Dark Preview">${
    options.theme === 'dark' ? '&#9789; dark' : '&#9788; light'
  }</span>${drawn ? ZOOM_LABELS : ''}<span class="meta">${meta}</span></div>
<div class="stage">${body}</div>
<script nonce="${token}">${SCRIPT}</script>
</body>
</html>`;
}
