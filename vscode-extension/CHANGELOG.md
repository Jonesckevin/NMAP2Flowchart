# Changelog

## 0.1.0

- Syntax highlighting for `.n2f` / `.n2fcode` files: directives, attribute names, strings, numbers,
  connection arrows, edge labels and colours.
- Live flowchart preview beside the editor, following the active diagram and re-rendering as you type.
- Parse errors reported with their line, keeping the last valid diagram on screen.
- Multi-line cards: an indented `key: value` line continues the statement above it.
- Snippets for the header, host, section, note, connection, route and risk levels.
- `n2f.preview.autoOpen` opens the preview whenever a diagram becomes the active editor.
- Light and dark preview: `n2f.preview.theme` follows the editor by default, and
  **NMAP2Flowchart: Toggle Dark Preview** (the ☀/☾ title-bar button) flips it.
- **NMAP2Flowchart: Import Nmap Scan (XML)…** turns `nmap -oX` output into an editable `.n2f`
  document and opens its preview – from the ☁ title-bar button, the command palette, an open scan's
  title bar, or an `.xml` file's context menu.
- Preview zoom: **Fit** (the whole diagram) or **100%** (its own size, scrolling), switched from the
  preview's own bar without a script.
- **Export SVG, PNG or the web app's design file (JSON)** from one **Export…** picker on the title bar;
  the JSON carries the diagram as a layer and opens in NMAP2Flowchart.
- The origin card shows the scan's flags rather than the path nmap was started from
  (`"C:\Program Files\Nmap\nmap.exe" -sV …` becomes `nmap -sV …`).
- Fixed: a connection or a card outside the picture was drawn off the page and clipped – a
  right-to-left curve bent the wrong way, and content left of or above the origin was cut off.
- **NMAP2Flowchart: Export Diagram as SVG…**
