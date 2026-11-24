import * as vscode from 'vscode';

import { designExport } from './design';
import type { SvgTheme } from './core/app/export/svg';
import { previewHtml } from './preview';
import { renderCode, type RenderPicture } from './render';
import { MAX_SCAN_BYTES, scanToCode } from './scan';

/**
 * The extension host side: one preview panel that follows a `.n2f` document, the scan
 * import that creates one, and the three exports (SVG, PNG, design file). Everything
 * that turns text into a picture lives in `render.ts`, `design.ts` and `scan.ts`,
 * which have no `vscode` import and are covered by the tests.
 */

const VIEW_TYPE = 'n2f.preview';
const LANGUAGE = 'n2f';
/** Long enough that typing does not re-render per keystroke, short enough to feel live. */
const DEBOUNCE_MS = 250;

let panel: vscode.WebviewPanel | undefined;
let watching: vscode.TextDocument | undefined;
/** The last text that parsed, and the picture drawn from it in each palette. */
let lastGood: { text: string; themes: Partial<Record<SvgTheme, RenderPicture>> } | undefined;
let timer: NodeJS.Timeout | undefined;
/** A theme the user picked when the settings file could not be written. */
let forcedTheme: SvgTheme | undefined;

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('n2f.openPreview', () => {
      const editor = activeN2fEditor();
      if (!editor) {
        void vscode.window.showInformationMessage(
          'Open a .n2f diagram first – the preview follows the editor.',
        );
        return;
      }
      openPreview(editor.document);
    }),

    vscode.commands.registerCommand('n2f.export', () => exportDiagram()),

    vscode.commands.registerCommand('n2f.exportSvg', () => exportSvg()),

    vscode.commands.registerCommand('n2f.exportPng', () => exportPng()),

    vscode.commands.registerCommand('n2f.exportJson', () => exportDesign()),

    vscode.commands.registerCommand('n2f.importNmap', (uri?: unknown) => importScan(uri)),

    vscode.commands.registerCommand('n2f.togglePreviewTheme', () => void toggleTheme()),

    vscode.workspace.onDidChangeTextDocument((event) => {
      if (!panel || !watching || event.document.uri.toString() !== watching.uri.toString()) return;
      schedule();
    }),

    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('n2f.preview.theme')) return;
      forcedTheme = undefined;
      render();
    }),

    // Under `auto` the diagram follows the editor, so its theme change is ours too.
    vscode.window.onDidChangeActiveColorTheme(() => {
      if (themeSetting() === 'auto') render();
    }),

    // Following the active editor is what makes the panel feel attached to the file.
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (!editor || editor.document.languageId !== LANGUAGE) return;
      if (panel) {
        if (watching && editor.document.uri.toString() === watching.uri.toString()) return;
        watching = editor.document;
        render();
        return;
      }
      if (autoOpen()) openPreview(editor.document);
    }),

    vscode.workspace.onDidCloseTextDocument((document) => {
      if (!watching || document.uri.toString() !== watching.uri.toString()) return;
      watching = undefined;
      if (panel) {
        panel.webview.html = previewHtml(
          { ok: true, empty: true, svg: '', width: 0, height: 0, nodes: 0, edges: 0, sections: 0 },
          { cspSource: panel.webview.cspSource, fileName: 'no file', theme: previewTheme() },
        );
        panel.title = 'Flowchart Preview';
      }
    }),
  );

  const opened = activeN2fEditor();
  if (opened && autoOpen()) openPreview(opened.document);
}

/** `n2f.preview.autoOpen`: open the panel when a diagram becomes active. */
function autoOpen(): boolean {
  return vscode.workspace.getConfiguration('n2f.preview').get<boolean>('autoOpen', false);
}

/** `n2f.preview.theme`, with an unwritable settings file falling back to the toggle. */
function themeSetting(): 'auto' | SvgTheme {
  if (forcedTheme) return forcedTheme;
  const value = vscode.workspace.getConfiguration('n2f.preview').get<string>('theme', 'auto');
  return value === 'light' || value === 'dark' ? value : 'auto';
}

/** `auto` means the diagram follows the editor, which is the default. */
function previewTheme(): SvgTheme {
  const setting = themeSetting();
  if (setting !== 'auto') return setting;
  const kind = vscode.window.activeColorTheme.kind;
  return kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast
    ? 'dark'
    : 'light';
}

/** The title-bar button and any keybinding a user adds point here. */
async function toggleTheme(): Promise<void> {
  const next: SvgTheme = previewTheme() === 'dark' ? 'light' : 'dark';
  try {
    await vscode.workspace
      .getConfiguration('n2f.preview')
      .update('theme', next, vscode.ConfigurationTarget.Global);
  } catch {
    forcedTheme = next;
  }

  // With no panel there is nothing to re-draw: the button lives on a `.n2f`
  // editor's title bar, so the click is asking for the preview as well.
  if (!panel) {
    const editor = activeN2fEditor();
    if (editor) openPreview(editor.document);
    return;
  }
  render();
}

export function deactivate(): void {
  if (timer) clearTimeout(timer);
  panel?.dispose();
  panel = undefined;
}

function activeN2fEditor(): vscode.TextEditor | undefined {
  const editor = vscode.window.activeTextEditor;
  return editor?.document.languageId === LANGUAGE ? editor : undefined;
}

function openPreview(document: vscode.TextDocument): void {
  watching = document;
  if (panel) {
    panel.reveal(undefined, true);
    render();
    return;
  }

  panel = vscode.window.createWebviewPanel(
    VIEW_TYPE,
    'Flowchart Preview',
    { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
  );
  // The page's one script exists for PNG export (a canvas is the only rasteriser we
  // have) and for saying it is ready to be asked.
  panel.webview.onDidReceiveMessage(onPageMessage);
  panel.onDidDispose(() => {
    panel = undefined;
    watching = undefined;
    lastGood = undefined;
    pageReady = false;
    failPngRequest(new Error('the preview was closed'));
    if (timer) clearTimeout(timer);
  });
  render();
}

function schedule(): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(render, DEBOUNCE_MS);
}

function render(): void {
  if (!panel || !watching) return;

  const theme = previewTheme();
  const text = watching.getText();
  const result = renderCode(text, theme);

  let stale: RenderPicture | undefined;
  if (result.ok && result.empty) {
    lastGood = undefined;
  } else if (result.ok) {
    const themes: Partial<Record<SvgTheme, RenderPicture>> = {};
    themes[theme] = result;
    lastGood = { text, themes };
  } else {
    stale = lastGoodFor(theme);
  }

  // A new document means a new script: it has not run yet, and a rasterise request
  // already in flight will never be answered.
  pageReady = false;
  failPngRequest(new Error('the diagram changed while the picture was being exported'));
  panel.webview.html = previewHtml(result, {
    cspSource: panel.webview.cspSource,
    fileName: fileNameOf(watching.uri),
    theme,
    ...(stale ? { lastGood: stale } : {}),
  });
  panel.title = `Flowchart · ${fileNameOf(watching.uri)}`;
}

type PngReply =
  | { ok: true; dataUrl: string; width: number; height: number; scale: number }
  | { ok: false; error: string };

type PngRequest = {
  scale: number;
  resolve: (reply: PngReply) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

let pageReady = false;
let pngRequest: PngRequest | null = null;

/** The page says when it can be asked, and answers with a PNG data URL. */
function onPageMessage(message: unknown): void {
  const type = (message as { type?: string } | undefined)?.type;
  if (type === 'ready') {
    pageReady = true;
    sendPngRequest();
    return;
  }
  if (type !== 'png' || !pngRequest) return;
  const reply = message as PngReply;
  const pending = pngRequest;
  pngRequest = null;
  clearTimeout(pending.timer);
  pending.resolve(reply);
}

/** Only one rasterise runs at a time, and only once the page has said it is ready. */
function sendPngRequest(): void {
  if (!panel || !pageReady || !pngRequest) return;
  void panel.webview.postMessage({ type: 'png', scale: pngRequest.scale });
}

function failPngRequest(error: Error): void {
  if (!pngRequest) return;
  const pending = pngRequest;
  pngRequest = null;
  clearTimeout(pending.timer);
  pending.reject(error);
}

function requestPng(scale: number): Promise<PngReply> {
  return new Promise<PngReply>((resolve, reject) => {
    if (!panel) {
      reject(new Error('the preview is not open'));
      return;
    }
    failPngRequest(new Error('a newer export replaced this one'));
    pngRequest = {
      scale,
      resolve,
      reject,
      timer: setTimeout(() => failPngRequest(new Error('the preview did not answer')), 20000),
    };
    sendPngRequest();
  });
}

/** The dimmed picture under a syntax error, in the palette that is on screen now. */
function lastGoodFor(theme: SvgTheme): RenderPicture | undefined {
  if (!lastGood) return undefined;
  const cached = lastGood.themes[theme];
  if (cached) return cached;
  const picture = renderCode(lastGood.text, theme);
  if (!picture.ok || picture.empty) return undefined;
  lastGood.themes[theme] = picture;
  return picture;
}

function fileNameOf(uri: vscode.Uri): string {
  return uri.path.split('/').pop() ?? uri.path;
}

/** Menu commands can arrive with a resource, a document or nothing at all. */
function looksLikeUri(value: unknown): value is vscode.Uri {
  const candidate = value as vscode.Uri | undefined;
  return Boolean(candidate && typeof candidate.path === 'string' && typeof candidate.scheme === 'string');
}

/**
 * Nmap `-oX` output to a `.n2f` editor. The result is untitled on purpose: the scan
 * is left untouched and the user decides where the diagram lives.
 */
async function importScan(target?: unknown): Promise<void> {
  const picked = looksLikeUri(target)
    ? target
    : (
        await vscode.window.showOpenDialog({
          title: 'Import an nmap scan',
          openLabel: 'Import',
          canSelectMany: false,
          filters: { 'nmap XML': ['xml'], 'All files': ['*'] },
        })
      )?.[0];
  if (!picked) return;

  const name = fileNameOf(picked);
  const { size } = await vscode.workspace.fs.stat(picked);
  if (size > MAX_SCAN_BYTES) {
    void vscode.window.showErrorMessage(
      `${name} is ${Math.round(size / (1024 * 1024))} MB – too large to import.`,
    );
    return;
  }

  const xml = new TextDecoder().decode(await vscode.workspace.fs.readFile(picked));
  const result = scanToCode(xml, name);
  if (!result.ok) {
    void vscode.window.showErrorMessage(`Nothing imported from ${name}: ${result.error}`);
    return;
  }

  const document = await vscode.workspace.openTextDocument({ language: LANGUAGE, content: result.code });
  await vscode.window.showTextDocument(document, { preview: false });

  if (result.hosts === 0) {
    void vscode.window.showWarningMessage(
      `No hosts in ${name} – the diagram starts empty. Save the file as .n2f to keep it.`,
    );
  } else {
    const hosts = `${result.hosts} host${result.hosts === 1 ? '' : 's'}`;
    const ports = `${result.openPorts} open port${result.openPorts === 1 ? '' : 's'}`;
    void vscode.window.showInformationMessage(
      `Imported ${hosts} · ${ports} from ${name} – save it as a .n2f file.`,
    );
  }

  // The import is only useful if you can see the picture it produced.
  openPreview(document);
}

type ExportFormat = 'svg' | 'png' | 'json';

/** 3× is sharp enough for a slide and still inside the canvas on a big diagram. */
const PNG_SCALE = 3;

const FORMATS: (vscode.QuickPickItem & { format: ExportFormat })[] = [
  {
    label: 'SVG',
    description: 'vector, light palette – wikis, tickets, print',
    format: 'svg',
  },
  {
    label: 'PNG',
    description: `${PNG_SCALE}× raster in the preview's palette`,
    format: 'png',
  },
  {
    label: 'Design file (JSON)',
    description: 'opens in NMAP2Flowchart, the layer the code describes',
    format: 'json',
  },
];

async function exportDiagram(): Promise<void> {
  const editor = activeN2fEditor();
  if (!editor) {
    void vscode.window.showInformationMessage('Open a .n2f diagram to export it.');
    return;
  }
  const picked = await vscode.window.showQuickPick(FORMATS, {
    placeHolder: 'Export the diagram as…',
    title: fileNameOf(editor.document.uri),
  });
  if (!picked) return;
  if (picked.format === 'svg') await exportSvg();
  else if (picked.format === 'png') await exportPng();
  else await exportDesign();
}

/** A `file:` sibling of the diagram with a new extension; an untitled one has none. */
function suggestedTarget(uri: vscode.Uri, extension: string): vscode.Uri | undefined {
  if (uri.scheme !== 'file') return undefined;
  return uri.with({ path: uri.path.replace(/\.[^/.]+$/, '') + extension });
}

/** The editor, or a message saying which one to open. */
function diagramEditor(): vscode.TextEditor | undefined {
  const editor = activeN2fEditor();
  if (!editor) void vscode.window.showInformationMessage('Open a .n2f diagram to export it.');
  return editor;
}

async function exportSvg(): Promise<void> {
  const editor = diagramEditor();
  if (!editor) return;

  const result = renderCode(editor.document.getText());
  if (!result.ok) {
    void vscode.window.showErrorMessage(`Nothing exported: line ${result.line} – ${result.error}`);
    return;
  }
  if (result.empty) {
    void vscode.window.showInformationMessage('Nothing to export yet – the diagram is empty.');
    return;
  }

  const target = await vscode.window.showSaveDialog({
    saveLabel: 'Export SVG',
    filters: { 'Scalable Vector Graphics': ['svg'] },
    ...(suggestedTarget(editor.document.uri, '.svg')
      ? { defaultUri: suggestedTarget(editor.document.uri, '.svg')! }
      : {}),
  });
  if (!target) return;

  await vscode.workspace.fs.writeFile(target, Buffer.from(result.svg, 'utf8'));
  await reportExported(target, fileNameOf(editor.document.uri));
}

/**
 * PNG comes from the preview page: the only canvas available to us lives in a webview,
 * so the picture is rasterised where it is already drawn and sent back as a data URL.
 */
async function exportPng(): Promise<void> {
  const editor = diagramEditor();
  if (!editor) return;

  const picture = renderCode(editor.document.getText());
  if (!picture.ok) {
    void vscode.window.showErrorMessage(`Nothing exported: line ${picture.line} – ${picture.error}`);
    return;
  }
  if (picture.empty) {
    void vscode.window.showInformationMessage('Nothing to export yet – the diagram is empty.');
    return;
  }

  const target = await vscode.window.showSaveDialog({
    saveLabel: 'Export PNG',
    filters: { 'PNG image': ['png'] },
    ...(suggestedTarget(editor.document.uri, '.png')
      ? { defaultUri: suggestedTarget(editor.document.uri, '.png')! }
      : {}),
  });
  if (!target) return;

  // The page has to be showing this document before it can rasterise it.
  if (!panel || !watching || watching.uri.toString() !== editor.document.uri.toString()) {
    openPreview(editor.document);
  }

  let reply: PngReply;
  try {
    reply = await requestPng(PNG_SCALE);
  } catch (error) {
    void vscode.window.showErrorMessage(`Nothing exported: ${(error as Error).message}.`);
    return;
  }
  if (!reply.ok) {
    void vscode.window.showErrorMessage(`Nothing exported: ${reply.error}.`);
    return;
  }

  const base64 = reply.dataUrl.slice(reply.dataUrl.indexOf(',') + 1);
  await vscode.workspace.fs.writeFile(target, Buffer.from(base64, 'base64'));
  const scale = `${Math.round(reply.scale * 100) / 100}×`;
  await reportExported(target, fileNameOf(editor.document.uri), `${reply.width} × ${reply.height} px at ${scale}`);
}

/** The web app's design file: one layer, ready to upload into NMAP2Flowchart. */
async function exportDesign(): Promise<void> {
  const editor = diagramEditor();
  if (!editor) return;

  const result = designExport(editor.document.getText(), fileNameOf(editor.document.uri));
  if (!result.ok) {
    void vscode.window.showErrorMessage(
      result.line > 0 ? `Nothing exported: line ${result.line} – ${result.error}` : `Nothing exported: ${result.error}`,
    );
    return;
  }

  const target = await vscode.window.showSaveDialog({
    saveLabel: 'Export design file',
    filters: { 'NMAP2Flowchart design': ['json'] },
    ...(suggestedTarget(editor.document.uri, '.nmap2flowchart.json')
      ? { defaultUri: suggestedTarget(editor.document.uri, '.nmap2flowchart.json')! }
      : {}),
  });
  if (!target) return;

  await vscode.workspace.fs.writeFile(target, Buffer.from(result.json, 'utf8'));
  await reportExported(
    target,
    fileNameOf(editor.document.uri),
    `layer “${result.layerName}” · ${result.nodes} nodes · ${result.edges} connections`,
  );
}

async function reportExported(target: vscode.Uri, source: string, detail?: string): Promise<void> {
  const base = fileNameOf(target);
  const open = 'Open';
  const choice = await vscode.window.showInformationMessage(
    `Exported ${base} from ${source}${detail ? ` – ${detail}` : ''}`,
    open,
  );
  if (choice === open) await vscode.env.openExternal(target);
}
