import { buildDesignFile, DESIGN_EXTENSION } from './core/app/doc/designFile';
import type { DiagramDoc } from './core/app/doc/types';
import { codeToDocument, type RenderFailure } from './render';

/**
 * The JSON the web app reads back. It is the app's own design file – the same
 * `format`/`formatVersion`/`doc` envelope its Import / Open dialog accepts and its
 * download writes – holding the one layer the code describes. Like `render.ts` this
 * has no `vscode` import, so the tests can check the round trip directly.
 */

export type DesignExport = {
  ok: true;
  json: string;
  /** `<name>.nmap2flowchart.json`, offered in the save dialog. */
  fileName: string;
  layerName: string;
  nodes: number;
  edges: number;
};

const baseName = (fileName: string) => fileName.replace(/\.[^.]+$/, '') || 'diagram';

/**
 * A fresh document also carries the empty "Notes & links" layer, which would show up
 * in the web app as a layer the code never described. Keep the layers that hold
 * something – what the code wrote.
 */
function filledLayers(doc: DiagramDoc): DiagramDoc {
  const used = new Set(doc.nodes.map((node) => node.layerId));
  const layers = doc.layers.filter((layer) => used.has(layer.id));
  if (layers.length === doc.layers.length || layers.length === 0) return doc;
  const keep = new Set(layers.map((layer) => layer.id));
  return {
    ...doc,
    layers,
    nodes: doc.nodes.filter((node) => keep.has(node.layerId)),
    edges: doc.edges,
    focusedLayerId: keep.has(doc.focusedLayerId ?? '') ? doc.focusedLayerId : null,
  };
}

export function designExport(text: string, fileName: string): DesignExport | RenderFailure {
  const converted = codeToDocument(text);
  if (!converted.ok) return converted;
  if (converted.empty) {
    return { ok: false, error: 'Nothing to export yet – the diagram is empty.', line: 0 };
  }

  const doc = filledLayers({ ...converted.doc, fileName });
  const design = buildDesignFile(doc);

  return {
    ok: true,
    json: `${JSON.stringify(design, null, 2)}\n`,
    fileName: `${baseName(fileName)}${DESIGN_EXTENSION}`,
    layerName: doc.layers[0]?.name ?? 'Layer',
    nodes: doc.nodes.length,
    edges: doc.edges.length,
  };
}
