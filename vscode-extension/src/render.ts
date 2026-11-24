import { applyLayerCode } from './core/app/code/codeToDoc';
import { parseCode } from './core/app/code/dsl';
import { emptyDoc } from './core/app/doc/docFromScan';
import { defaultRiskPolicy, normalizeDiagramRisk } from './core/app/doc/risk';
import { MAIN_LAYER, type DiagramDoc } from './core/app/doc/types';
import { toSvg, type SvgTheme } from './core/app/export/svg';

/**
 * Code in, picture out. This is the whole preview pipeline and it is deliberately
 * free of `vscode`: the tests import it directly, and the extension host only has
 * to turn the answer into a webview.
 *
 * It reuses the web app's parser, layout and SVG writer, so the preview shows the
 * same diagram the app would export for the same text. `codeToDocument` exposes the
 * document as well, which is what the design-file export hands to the web app.
 */

export type RenderPicture = {
  ok: true;
  /** Nothing to draw yet – a new file, or only comments. */
  empty: boolean;
  svg: string;
  width: number;
  height: number;
  nodes: number;
  edges: number;
  sections: number;
  /** The layer name from a `layer:` directive, if the code set one. */
  layerName?: string;
};

export type RenderFailure = { ok: false; error: string; line: number };

export type RenderResult = RenderPicture | RenderFailure;

/** The document the code describes: one layer, exactly as the picture draws it. */
export type CodeDocument = {
  ok: true;
  doc: DiagramDoc;
  empty: boolean;
  layerName?: string;
};

export function codeToDocument(text: string): CodeDocument | RenderFailure {
  const parsed = parseCode(text);
  if (!parsed.ok) return { ok: false, error: parsed.error, line: parsed.line };

  const layerName = parsed.model.layerName;
  if (parsed.model.items.length === 0) {
    return { ok: true, doc: emptyDoc(), empty: true, ...(layerName ? { layerName } : {}) };
  }

  const result = applyLayerCode(emptyDoc(), MAIN_LAYER, text);
  if (!result.ok) return { ok: false, error: result.error, line: result.line };

  return { ok: true, doc: result.doc, empty: false, ...(layerName ? { layerName } : {}) };
}

export function renderCode(text: string, theme: SvgTheme = 'light'): RenderResult {
  const converted = codeToDocument(text);
  if (!converted.ok) return converted;
  if (converted.empty) {
    return { ok: true, empty: true, svg: '', width: 0, height: 0, nodes: 0, edges: 0, sections: 0 };
  }

  const doc = converted.doc;
  const policy = normalizeDiagramRisk(doc.risk) ?? defaultRiskPolicy();
  const picture = toSvg(doc, policy, theme);

  return {
    ok: true,
    empty: false,
    svg: picture.svg,
    width: picture.width,
    height: picture.height,
    nodes: doc.nodes.length,
    edges: doc.edges.length,
    sections: doc.nodes.filter((node) => node.kind === 'section').length,
    ...(converted.layerName ? { layerName: converted.layerName } : {}),
  };
}
