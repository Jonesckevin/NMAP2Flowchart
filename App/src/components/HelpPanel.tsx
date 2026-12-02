import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

type Tip = { keys: string; what: string };

const TIP_GROUPS: { title: string; tips: Tip[] }[] = [
  {
    title: 'Selecting',
    tips: [
      {
        keys: 'Hover a card',
        what: 'A floating summary shows its scan data – address, OS, ports and scripts – without selecting anything.',
      },
      {
        keys: 'Shift + drag',
        what: 'Marquee-select and add to the selection. A subnet frame joins in when the box covers the whole frame.',
      },
      { keys: 'Shift- or Ctrl-click', what: 'Add or remove a single node from the selection.' },
      {
        keys: 'Ctrl + A',
        what: 'Select everything drawn on the canvas, subnet frames included. Delete then clears the diagram.',
      },
      { keys: 'Right-click', what: 'Add a note, host, hop or section here; duplicate, delete or fit the view.' },
      {
        keys: '+ Host / Hop / Section / Note',
        what: 'The dock at the bottom of the canvas is always there. With a frame selected, every click adds another host into it and the frame stays selected – click the canvas to stop.',
      },
    ],
  },
  {
    title: 'Editing nodes',
    tips: [
      {
        keys: 'Select a frame, drag a corner',
        what: 'Resize a section by hand – smaller than its cards if you like. Moving a card inside hands the frame back to auto-size.' +
          ' A note resizes the same way: select it and drag a corner (160 × 100 is the floor).',
      },
      {
        keys: 'Frame head → arrange',
        what: 'Snap every card in the section into an even grid and fit the frame to it.',
      },
      {
        keys: 'Inspector → Stacking',
        what: 'Front / Forward / Backward / Back restack a node inside its own layer. The layer list decides which layer sits on top.',
      },
      {
        keys: 'Drag a card into a frame',
        what: 'Drop it on a section to join that section; drag it out to leave. Cards stay inside the frame.',
      },
      {
        keys: 'Drag a frame onto another frame',
        what: 'Sections hold sections. Drop one frame inside another to make a bigger one, or select several nodes and run Group the selection into a section (Ctrl-K). Collapsing the outer frame hides everything inside it, at any depth.',
      },
      {
        keys: 'Inspector → Section inside',
        what: 'Move a frame into another one, or back out to the free canvas. A frame is never offered the frames it already contains.',
      },
      {
        keys: 'Inspector → ℹ',
        what: 'Every field keeps its explanation behind a small ℹ beside its label: hover for a second (or tab to it) and the note appears, so the panel stays short. Notes that describe the current state – risk levels, a discovery-only scan, the role the evidence supports – stay on the panel.',
      },
      {
        keys: 'Inspector → Background',
        what: 'Paints a node: seven presets or the rainbow chip for any colour. The text switches to an ink that reads on the fill, so a dark card keeps a legible address; a section frame is painted as a light wash so its cards still read. The accent still owns the edge. The canvas and picture exports show the fill when node borders and backgrounds are visible.',
      },
      {
        keys: 'Inspector → Fade',
        what: 'The slider under Background (and under Accent) fades the colour from solid down to 10 %. A faded card lets the grid – or a frame\'s wash – show through, which is how a group of cards reads as background. Below about 70 % the fill stops deciding the text colour, because a faded colour reads as the surface under it. draw.io cannot store an alpha, so there the colour is pre-blended toward the page and looks the same.',
      },
      {
        keys: 'Inspector → Header size',
        what: 'Make a title readable from across the room: 18, 26, 36 or 48 px, or the A− / A+ buttons beside the list for steps of 2 px. A section\'s header band grows with the title and its cards move down with it; on a card the port chips, tags and second line make room instead, so the card keeps its box. The SVG, PNG and PDF exports use the same size.',
      },
      { keys: 'Select → Section', what: 'Move a host to another /24 frame, or back to the free canvas.' },
      {
        keys: 'Inspector → Scan data',
        what: 'Addresses, hostnames, MACs, OS and ports are all editable – add as many of each as the host has.',
      },
      { keys: 'Select → Connect', what: 'Click a node, hit Connect, then click the second node. Esc cancels.' },
      {
        keys: 'Import a scan',
        what: 'Drop an nmap file anywhere, or use Import / open. `-oX` XML, `-oG` grepable, `-oN` text and masscan XML are recognised by content. The preview lists what the import changes – new hosts, refreshed ones, ports this scan no longer saw, a scan pointed at a different range – before anything is committed, and undo takes it back.',
      },
      {
        keys: 'Import a damaged file',
        what: 'A scan cut off by Ctrl+C, a truncated download or an unescaped & in a banner is repaired and read as far as it goes instead of being refused: unclosed tags are closed, a half-written element is dropped, and if the tree still cannot be built each host block is read on its own. The preview then says “partially recovered”, names the parser’s complaint with its line, and lists the repairs – so you can check the diagram before committing. Masscan writes one record per port; those become one card with every port.',
      },
      {
        keys: 'Import preview → Group hosts by',
        what: 'Subnet frames follow the range the scan was pointed at (a /22 scan draws /22 frames). Override it per diagram here; section frames the importer drew are rebuilt, and frames you renamed or resized by hand stay where they are.',
      },
      {
        keys: 'Inspector → Regroup all subnet frames',
        what: 'Change the grouping of an open diagram without re-importing. Hosts keep their cards and data; only the frame and the slot inside it change, in one undoable step.',
      },
      {
        keys: 'Inspector → Change icon',
        what: 'Imports read the scan in the order nmap trusts: the device category nmap assigned (osclass), the service devicetype/ostype, CPE identifiers and NSE output, then the model or hostname, then the fingerprinted platform, the NIC vendor and the open ports. Detected network equipment defaults to a custom shaded 3D icon with drawn device faces; the icon picker keeps both 3D and flat network symbols. A router on OpenWrt stays a router, and Change icon overrides the detection.',
      },
      {
        keys: 'Inspector → Accent',
        what: 'Give any card, note or frame its own colour: it becomes the border. Seven presets, or the rainbow chip for any colour at all. Selecting a card turns the border green while it is selected, and a risk level colour always outranks the accent – then the accent shows as a stripe on the left edge instead.',
      },
      {
        keys: 'Risk',
        what: 'Opens the risk summary: every level, the ports that raised it and the hosts listening on them. Switch between the current view and the whole diagram, filter the tree, then export JSON or CSV for a report. The CSV carries a column of the CVEs the scan found on each host.',
      },
      {
        keys: 'Card tags',
        what: 'Short tags say what a box does – DC, HV, DNS, DB, MAIL, VPN – from the ports and scripts the scan reported, and `CVE n` counts the findings its scripts reported. The hover card and the inspector show the evidence and the full list with scores.',
      },
      {
        keys: 'Export → Inventory',
        what: 'Markdown or CSV table of every host card in the exported scope: address, names, role, OS, open ports, risk level, findings and layer, grouped by section.',
      },
      {
        keys: 'Drag a node by a connector',
        what: 'Every card and section has a connector point on each of its four sides, shown while you hover or select it. The dots have a larger, invisible hit area to make them easier to grab. Drag from one to any point of another node: the line leaves the side you started from and arrives at the side you dropped on. With node borders hidden, the points move to the visible content edge. Sections have connectors too, so you can link subnets.',
      },
      {
        keys: 'Select a link',
        what: 'Pick a Path (Curve, Straight, Step, Square), a Line (Solid, Dashed, Dotted) and an Arrow – at the target, at the source, at both ends or none – in the inspector, or the path and line from the right-click menu. A single selected link also lets you move the side it leaves and arrives on.',
      },
      {
        keys: 'Add → Hop',
        what: 'Hops come from traceroute. Nmap only reports an address and a TTL per hop, so hops carry no ports or OS.',
      },
    ],
  },
  {
    title: 'Notes & layers',
    tips: [
      { keys: 'Double-click canvas', what: 'New sticky note where you clicked – it is focused, just start typing.' },
      { keys: 'Double-click a note', what: 'Open it for typing. Esc leaves editing – the note stays selected.' },
      {
        keys: 'Drag node → layer row',
        what: 'Drop a node (or a whole section) on the layers panel to move it. Sections take their hosts.',
      },
      {
        keys: 'Layer ▴ / ▾',
        what: 'Shift a layer up or down. The list is the stacking order: the top row draws over everything below it, and new layers arrive on top.',
      },
      {
        keys: 'Double-click a layer name',
        what: 'Rename it. The eye hides it, ◎ focuses it, and exports follow the focus.',
      },
      {
        keys: 'Drag the panel edge',
        what: 'Resize the layers panel – double-click the edge to go back to the default width. The width is remembered in this browser.',
      },
      {
        keys: 'Layers panel → counts',
        what: 'Under the hint, above the credit: the ports sitting at the worst risk level, host cards, open ports and layers. They live in the panel at every window width – the toolbar itself only carries Overview and Risk.',
      },
      {
        keys: '⋯ → Add scan as new layer',
        what: 'Drop in another scan file and it lands on its own layer. Pick several files to get one layer each; the newest becomes active. The import preview opens with New layer already selected.',
      },
      {
        keys: '⋯ → Try to connect',
        what: 'Reads every layer – traceroute hops, MAC addresses, PTR names and /24s – and copies the diagram onto a new layer as a map: origin → router → subnet, with dashed routes for traced paths and dotted links for hosts joined only by their subnet. Routers and switches it can name are kept outside the subnet frames and chained in front of them, so a frame hangs behind the hardware that serves it. The preview lists the gateways, the devices and the inferred links first; the source layers do not move, and undo removes the whole map.',
      },
    ],
  },
  {
    title: 'Canvas & output',
    tips: [
      { keys: 'Drag, middle-drag', what: 'Pan with the left or middle mouse button. Scroll to pan, Ctrl+scroll to zoom, Fit to reset.' },
      {
        keys: 'Grid ▾ (bottom right)',
        what: 'Snap dragged cards to a 8 / 16 / 32 / 64 px grid, or turn snapping off for free placement. Sits next to Legend.',
      },
      { keys: 'Delete / Ctrl+Z', what: 'Remove the selection (several nodes at once) / undo. Ctrl+Shift+Z redoes.' },
      {
        keys: '⋯ → Risk levels',
        what: 'Decide which ports count as risky: per level a name, a colour and a list of ports or ranges (8000-8100). The list is the hierarchy – the top level wins, so a red port outranks an orange one. Save to this diagram, to your account, or leave the diagram inheriting the server default. Common ports… opens a reference of well-known service ports with the level each one falls into.',
      },
      {
        keys: 'Filter “risk:…”',
        what: 'risk:any (or risk:) flags every host with a matched port, risk:high the ones at the top level, and risk:critical / risk:medium / risk:low a level by name.',
      },
      {
        keys: 'Filter → .*',
        what: 'The .* button in the filter field switches every value to a case-insensitive regular expression: ip:^10\\.0\\.0\\. keeps one subnet, port:^(80|443)$ the two web ports, host:^(web|db)- a naming scheme. The prefixes (ip:, host:, subnet:, port:, service:, risk:) still work and risk: stays a lookup rather than a pattern. A pattern that does not compile is named in the tooltip and the last valid filter keeps running, so a half-typed bracket never blanks the diagram. The preference is remembered per browser.',
      },
      {
        keys: 'Filter field',
        what: 'Type in the field at the top right (or press /) to dim everything that does not match. The count inside the field shows how many cards match out of the whole diagram, so “0/24” tells you the filter is too narrow; × clears it. Below 1000 px the same field opens full width from the ⌕ button.',
      },
      {
        keys: '⋯ → Export SVG / PNG / PDF',
        what: 'Print-ready output on a white page: vector SVG, 300 dpi PNG, or one PDF page sized to the diagram for plotter prints.',
      },
      {
        keys: 'Import / Export',
        what: 'One panel for files. Import / Open takes an nmap XML scan (reviewed before it lands, then Merge, Replace or New layer), adds scans as new layers, reopens a design file, opens a draw.io diagram, starts a blank diagram, or loads the sample scan. Export writes the design file, Mermaid, draw.io, SVG, PNG or PDF, and states the scope first. On an empty canvas the button opens on Import; with a diagram open it opens on Export.',
      },
      {
        keys: 'Import → draw.io diagram',
        what: 'Opens a .drawio file, recognised by its content rather than its name, so a drawing made in diagrams.net or one exported from here and edited there comes back as cards. A shape with an address in its label becomes a host card (ports, MAC, hostname and the emblem above the title are read from it), a shape drawn around other shapes becomes a section, a shape with neither becomes a note, and lines become connections with their sides and arrowheads. The preview counts what it found; opening it replaces the diagram, and undo brings the previous one back.',
      },
      {
        keys: '</> (code panel)',
        what: 'Edits the active layer as text. The panel follows the canvas until you type; Apply (Ctrl+Enter) rebuilds that layer from the code as one undoable step and centres it where the layer was. Nodes, sections (subgraphs), notes, connections, icons, accents, host details and risk levels all round-trip.',
      },
      {
        keys: 'Code panel → tools',
        what: 'The code is colour-highlighted, with a numbered gutter and a tinted current line. The toolbar carries A− / A+ for the editor’s own text size (Ctrl with +, − or 0; remembered per browser), ↶ ↷ for the panel’s own undo and redo (Ctrl+Z / Ctrl+Shift+Z – the diagram has its own history), Find (Ctrl+F: match count, previous/next, match case, regular expressions, replace one or all), Expand / Compact to reflow attributes onto indented continuation lines, and a colour swatch that appears when the caret is on a #hex or rgb(…) value. Drag the panel’s left edge to widen it: it grows to the middle of the window, and the width is remembered.',
      },
      {
        keys: 'Code panel → multi-line cards',
        what: 'An indented key: value line continues the statement above it, so a card can spread its attributes over several lines for a cleaner look: web["Web"] kind: host, then icon: on its own line, then host: / hostname:, then ports:. Blank lines and comments do not break the join, and Expand writes the wrapped form for you.',
      },
      {
        keys: 'Code syntax',
        what: 'flowchart LR | TB | RL | BT sets the flow direction. Each line is one node: web["Web server"] host: "10.0.0.5" ports: "80/http,443/https", memo>Note] notes: "free text", or just web for a bare card. subgraph dmz["DMZ"] … end groups cards into a section, and an id used before it is declared is created for you. Edges use Mermaid arrows (-->, -.->, <-->, ---) with |labels| and optional style:, path:, from:, to:, arrow: and kind:. risk: Critical = 21, 23 ; High = 445 sets the diagram’s risk levels, and # or %% starts a comment.',
      },
      {
        keys: 'Save a copy',
        what: 'The whole diagram – layers, positions, notes, connections and its risk levels – saves as one design file another instance can open. It lives in ⋯ → Export design file (.json), in Import / Export → Design file, in the command palette (“Download a design file”) and on the Save status chip, whose panel has Download a copy of this diagram.',
      },
      {
        keys: 'Export → design file',
        what: 'The first row of the Export tab saves the whole diagram – layers, positions, notes, connections and its risk levels – as one file another instance can open.',
      },
      {
        keys: 'Export tab',
        what: 'The note at the top states the picture scope before you pick a format – the focused layer, hidden nodes, and whether the canvas filter is ignored.',
      },
      {
        keys: 'Risk panel → Export',
        what: 'The Risk panel lists the ports behind each level and honours its filter. Export current view writes exactly the rows the search left, and Export all writes every card in the diagram (hidden ones included), as CSV or JSON.',
      },
      {
        keys: 'Mermaid / draw.io',
        what: 'Export a text diagram you can paste into a wiki or open in draw.io – and read a .drawio file back in through Import / Open.',
      },
      {
        keys: 'Live chip (shared server)',
        what: 'Only on a server started with --shared: the chip counts the browsers on the diagram, lists who they are with their address, and lets you rename yourself. Everyone edits the same drawing – changes and pointers show up on the other screens as you go.',
      },
      {
        keys: 'Share (account project)',
        what: 'Publish a project as a link – from ⋯ → Share “project”…, or from the Share action on a row in the project list. “Can edit” makes it a live room – everyone on the link sees your changes and you see theirs, with pointers and presence. “View only” gives the same room with the editor locked: no add buttons, no layer edits, exports only. New link retires the old one; Stop sharing switches it off.',
      },
      {
        keys: 'Ctrl / Cmd + K',
        what: 'Command palette: type what you want to do – add a host or note, focus a layer, fit, toggle snap or the legend, undo, open the risk summary or the export panel – and press Enter. Arrow keys move, Escape closes.',
      },
      {
        keys: 'Drag a card',
        what: 'Thin guides appear when the card’s left, centre or right edge (and its top, middle or bottom) lines up with another card, so a row of hosts can be straightened by eye. ⋯ → Re-flow positions redoes the whole layout.',
      },
      {
        keys: 'Logo',
        what: 'Click the logo to cycle the accent colour: green (the default), orange, then purple. It repaints the buttons, focus rings, links, the save meter, the canvas arrows and the logo itself, and the choice is remembered in this browser.',
      },
      {
        keys: 'Sun / moon icon',
        what: 'Switches the whole editor between the dark theme (default) and a light one whose diagram matches the white page the exports print. The icon shows the theme it switches to and the choice is remembered in this browser.',
      },
      {
        keys: 'Node outline icon',
        what: 'Hides or restores the borders and backgrounds of cards, notes, hops and the scan origin, leaving their icons and data visible directly on the canvas. Section frames keep their outline and wash, because the frame is what shows which cards belong together. SVG, PNG and PDF exports follow this view. The choice is remembered in this browser.',
      },
      {
        keys: 'Card / boxes icon',
        what: 'Switches between the detailed cards – icons, port chips, role and risk tags – and a basic network map: every card keeps the exact selected icon artwork, enlarged above the address, with one line of detail and a thin frame, drawn the same way in the SVG, PNG and PDF exports. The icon does not change when you switch designs. With it on, the legend lists the selected icons used on the diagram. The data is untouched either way: the inspector, the inventory and the risk report still see every port. The choice is remembered in this browser, and ⋯ carries the same switch.',
      },
      {
        keys: 'Recoverable error',
        what: 'If the editor throws, it shows a page that names the failure and offers the last autosaved copy as a design file, a reload, or an empty canvas – so a broken panel cannot strand a diagram in browser storage.',
      },
      {
        keys: 'Saved locally',
        what: 'The chip beside the filter says whether this diagram is safe in this browser and opens a panel with the detail: where it is kept (IndexedDB, or the small localStorage fallback), how big the diagram is, how much room the site has left, and when it last saved. Hovering previews the panel; clicking the chip keeps it open until you click the chip again or anywhere else, so its button is easy to reach. If a write cannot be made, the panel says so and offers the diagram as a download instead. Nothing is uploaded – Import / Export → Design file is how a copy leaves the machine.',
      },
      {
        keys: 'Account chip → Projects',
        what: 'When the server enables accounts, sign in or continue as a guest to save diagrams to the account. The chip shows the open project – click it for the project list, where Open switches the editor to another project, Share publishes a row with a link, and Save as new project stores the diagram you have open. The dot shows the save state; without accounts everything stays in this browser.',
      },
    ],
  },
];

export function HelpButton({ shared = false }: { shared?: boolean }) {
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const toggleGroup = (title: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(title)) next.delete(title);
      else next.add(title);
      return next;
    });

  useEffect(() => {
    const showHelp = () => setOpen(true);
    window.addEventListener('nmap2flowchart:help', showHelp);
    return () => window.removeEventListener('nmap2flowchart:help', showHelp);
  }, []);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    dialog?.querySelector<HTMLButtonElement>('button')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      (previous ?? triggerRef.current)?.focus();
    };
  }, [open]);

  return (
    <div className="menu-wrap">
      <button
        ref={triggerRef}
        type="button"
        className="btn btn--ghost btn--icon help-button"
        title="How to edit"
        data-tooltip="How to edit"
        aria-label="How to edit"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        ?
      </button>
      {open &&
        createPortal(
          <div className="help-modal" role="dialog" aria-modal="true" aria-labelledby="help-title">
            <div className="help-modal__scrim" onClick={() => setOpen(false)} />
            <div
              ref={dialogRef}
              className="help-modal__card"
              onKeyDown={(event) => {
                if (event.key !== 'Tab') return;
                const focusable = [...dialogRef.current?.querySelectorAll<HTMLElement>(
                  'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
                ) ?? []];
                if (focusable.length === 0) return;
                const first = focusable[0];
                const last = focusable[focusable.length - 1];
                if (event.shiftKey && document.activeElement === first) {
                  event.preventDefault();
                  last.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                  event.preventDefault();
                  first.focus();
                }
              }}
            >
              <header className="help-modal__head">
                <div>
                  <span className="help-modal__eyebrow">Cheat sheet</span>
                  <h2 id="help-title">How to edit</h2>
                </div>
                <button type="button" className="icon-button" onClick={() => setOpen(false)} aria-label="Close help">
                  ✕
                </button>
              </header>
              <div className="help-modal__body">
                {TIP_GROUPS.map((group) => {
                  const isCollapsed = collapsed.has(group.title);
                  return (
                    <section
                      key={group.title}
                      className={`help-section${isCollapsed ? ' is-collapsed' : ''}`}
                    >
                      <button
                        type="button"
                        className="help-section__head"
                        aria-expanded={!isCollapsed}
                        onClick={() => toggleGroup(group.title)}
                      >
                        <span className="help-section__caret" aria-hidden="true">
                          ▸
                        </span>
                        <span className="help-section__title">{group.title}</span>
                        <span className="help-section__count">{group.tips.length}</span>
                      </button>
                      {!isCollapsed && (
                        <ul className="help-section__list">
                          {group.tips.map((tip) => (
                            <li key={tip.keys}>
                              <span className="help-panel__keys">{tip.keys}</span>
                              <span>{tip.what}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                  );
                })}
              </div>
              <p className="help-panel__foot">
                {shared ? (
                  <>
                    This server keeps the diagram and shares it with everyone connected. Save a{' '}
                    <code>.nmap2flowchart.json</code> design file to keep a copy.
                  </>
                ) : (
                  <>
                    Everything is stored in this browser tab. Save a <code>.nmap2flowchart.json</code> design
                    file to keep a copy or open it in another instance.
                  </>
                )}
              </p>            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
