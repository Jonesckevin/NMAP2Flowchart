type Faces = {
  top: string;
  front: string;
  side: string;
  edge: string;
  detail: string;
};

type BoxKind = 'switch' | 'hub' | 'firewall' | 'repeater' | 'modem' | 'gateway' | 'balancer' | 'ids' | 'tap' | 'span-port' | 'panel';

/**
 * The top face is a rhombus, so a flat symbol is projected onto it rather than drawn
 * at hand-picked coordinates: `0,0` lands on the back corner and `24,24` on the front
 * one. Symbols stay on the face because they use the same 24-unit space as the flat
 * icons.
 */
const BOX_TOP = 'matrix(0.42 0.21 -0.42 0.21 12 2.96)';
/** The front face is a parallelogram: 10 units across, 8 down. */
const BOX_FRONT = 'matrix(0.4167 0.2083 0 0.3333 2 8)';
/** An appliance lid is an ellipse 18 wide and 7.2 tall, centred on (12, 8). */
const BOX_LID = 'matrix(0.75 0 0 0.3 3 4.4)';
/** The access point is a flat disc, so its lid is squashed further. */
const DISC_LID = 'matrix(0.7083 0 0 0.2917 3.5 8.9)';

function mix(hex: string, target: string, amount: number): string {
  const channel = (value: string, index: number) => Number.parseInt(value.slice(index, index + 2), 16);
  const from = hex.replace('#', '');
  const to = target.replace('#', '');
  const mixed = [0, 2, 4]
    .map((index) => Math.round(channel(from, index) * (1 - amount) + channel(to, index) * amount))
    .map((value) => value.toString(16).padStart(2, '0'));
  return `#${mixed.join('')}`;
}

function faces(color: string): Faces {
  return {
    top: mix(color, '#ffffff', 0.32),
    front: color,
    side: mix(color, '#071522', 0.5),
    edge: mix(color, '#ffffff', 0.8),
    detail: '#f7fcff',
  };
}

/** A symbol is drawn inside a projected frame, so its strokes are widened to match. */
function line(f: Faces) {
  return {
    fill: 'none',
    stroke: f.detail,
    strokeWidth: 3.2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
}

function dot(f: Faces, cx: number, cy: number, r = 1.5) {
  return <circle cx={cx} cy={cy} r={r} fill={f.detail} />;
}

function artwork(children: React.ReactNode): React.ReactNode {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      {children}
    </svg>
  );
}

function box(f: Faces): React.ReactNode {
  return (
    <>
      <polygon points="12,3 22,8 12,13 2,8" fill={f.top} stroke={f.edge} strokeWidth="0.7" />
      <polygon points="2,8 12,13 12,21 2,16" fill={f.front} stroke={f.edge} strokeWidth="0.7" />
      <polygon points="12,13 22,8 22,16 12,21" fill={f.side} stroke={f.edge} strokeWidth="0.7" />
      <path d="m2 8 10 5 10-5M12 13v8" fill="none" stroke={f.edge} strokeWidth="0.7" />
    </>
  );
}

/** Vent grooves on the front face, which is what makes the box read as hardware. */
function vents(f: Faces): React.ReactNode {
  return (
    <g transform={BOX_FRONT}>
      <path d="M5 13.5h8M5 15.4h8M5 17.3h8" fill="none" stroke={f.side} strokeWidth="1.4" opacity="0.75" strokeLinecap="round" />
    </g>
  );
}

function symbol(children: React.ReactNode): React.ReactNode {
  return <g transform={BOX_TOP}>{children}</g>;
}

const SYMBOLS: Record<BoxKind, (f: Faces) => React.ReactNode> = {
  switch: (f) => (
    <>
      <rect x="3.5" y="6" width="17" height="12" rx="2" {...line(f)} />
      <path d="M7 9.6h10m-2.2-2.2L17 9.6l-2.2 2.2" {...line(f)} />
      <path d="M17 14.4H7m2.2-2.2L7 14.4l2.2 2.2" {...line(f)} />
    </>
  ),
  hub: (f) => (
    <>
      <circle cx="12" cy="12" r="3.4" {...line(f)} />
      <path d="M12 8.6V5.6M12 15.4v3M8.6 12H5.6M15.4 12h3" {...line(f)} />
      {dot(f, 12, 4)}
      {dot(f, 12, 20)}
      {dot(f, 4, 12)}
      {dot(f, 20, 12)}
    </>
  ),
  firewall: (f) => (
    <>
      <rect x="3.5" y="5.5" width="17" height="13" rx="1.4" {...line(f)} />
      <path d="M3.5 9.8h17M3.5 14.2h17M9 5.5v4.3M15 9.8v4.4M9 14.2v4.3" {...line(f)} />
    </>
  ),
  repeater: (f) => (
    <>
      <path d="M4 12h16" {...line(f)} />
      <path d="M8 8l-4 4 4 4" {...line(f)} />
      <path d="M16 8l4 4-4 4" {...line(f)} />
      <path d="M9.5 6.6v10.8M14.5 6.6v10.8" {...line(f)} />
    </>
  ),
  modem: (f) => (
    <>
      <rect x="3" y="12" width="18" height="7.4" rx="1.8" {...line(f)} />
      <path d="M6.4 15.8h.01M9.8 15.8h.01M13.2 15.8h.01" {...line(f)} />
      <path d="M12 12V8.2" {...line(f)} />
      <path d="M9.7 5.8a3.3 3.3 0 0 1 4.6 0" {...line(f)} />
    </>
  ),
  gateway: (f) => (
    <>
      <path d="M4.2 5.6v12.8M19.8 5.6v12.8" {...line(f)} />
      <path d="M6.6 12h10.8" {...line(f)} />
      <path d="M14.6 9 17.6 12l-3 3" {...line(f)} />
    </>
  ),
  balancer: (f) => (
    <>
      {dot(f, 4.4, 12, 1.7)}
      {dot(f, 19.6, 5.6, 1.7)}
      {dot(f, 19.6, 12, 1.7)}
      {dot(f, 19.6, 18.4, 1.7)}
      <path d="M6.1 12h4.6M10.7 12l7.2-5.9M10.7 12h7.2M10.7 12l7.2 5.9" {...line(f)} />
    </>
  ),
  ids: (f) => (
    <>
      <path d="M2.6 12h4.3l2.5-5 4 10 2.5-5h6.1" {...line(f)} />
      {dot(f, 19.3, 12, 1.2)}
    </>
  ),
  tap: (f) => (
    <>
      <rect x="8" y="8" width="8" height="8" rx="1.4" {...line(f)} />
      <path d="M4 10.4h4M4 13.6h4M16 10.4h4M16 13.6h4" {...line(f)} />
      {dot(f, 3.2, 10.4, 1.1)}
      {dot(f, 3.2, 13.6, 1.1)}
      {dot(f, 20.8, 10.4, 1.1)}
      {dot(f, 20.8, 13.6, 1.1)}
    </>
  ),
  'span-port': (f) => (
    <>
      <rect x="3.4" y="9.2" width="17.2" height="9.6" rx="1.8" {...line(f)} />
      <path d="M7.4 14h.01M11.2 14h.01M15 14h.01M18.6 14h.01" {...line(f)} />
      <path d="M12 9.2V5.6h5.4m-1.8-1.6 1.8 1.6-1.8 1.6" {...line(f)} />
    </>
  ),
  panel: (f) => (
    <>
      <rect x="3" y="8" width="18" height="9.4" rx="1.6" {...line(f)} />
      {dot(f, 6, 11, 1.15)}
      {dot(f, 9.4, 11, 1.15)}
      {dot(f, 13, 11, 1.15)}
      {dot(f, 16.4, 11, 1.15)}
      {dot(f, 6, 14.6, 1.15)}
      {dot(f, 9.4, 14.6, 1.15)}
      {dot(f, 13, 14.6, 1.15)}
      {dot(f, 16.4, 14.6, 1.15)}
    </>
  ),
};

function router(color: string): React.ReactNode {
  const f = faces(color);
  return artwork(
    <>
      <path d="M3 8v8.2c0 2 4 3.6 9 3.6s9-1.6 9-3.6V8" fill={f.front} stroke={f.edge} strokeWidth="0.8" />
      <path d="M3 8c0 2 4 3.6 9 3.6s9-1.6 9-3.6v8.2c0 2-4 3.6-9 3.6s-9-1.6-9-3.6z" fill={f.side} opacity="0.5" />
      <ellipse cx="12" cy="8" rx="9" ry="3.6" fill={f.top} stroke={f.edge} strokeWidth="0.8" />
      <g transform={BOX_LID}>
        <circle cx="12" cy="12" r="8.6" {...line(f)} />
        <path d="M12 12V3.4M9.9 5.5 12 3.4l2.1 2.1" {...line(f)} />
        <path d="M12 12v8.6m-2.1-2.1L12 20.6l2.1-2.1" {...line(f)} />
        <path d="M12 12H3.4m2.1-2.1L3.4 12l2.1 2.1" {...line(f)} />
        <path d="M12 12h8.6m-2.1-2.1 2.1 2.1-2.1 2.1" {...line(f)} />
      </g>
    </>
  );
}

function accessPoint(color: string): React.ReactNode {
  const f = faces(color);
  return artwork(
    <>
      <path d="M3.5 13.8v2.4c0 1.9 3.8 3.5 8.5 3.5s8.5-1.6 8.5-3.5v-2.4" fill={f.side} stroke={f.edge} strokeWidth="0.7" />
      <ellipse cx="12" cy="13.8" rx="8.5" ry="3.5" fill={f.front} stroke={f.edge} strokeWidth="0.7" />
      <ellipse cx="12" cy="12.4" rx="8.5" ry="3.5" fill={f.top} stroke={f.edge} strokeWidth="0.7" />
      <g transform={DISC_LID}>
        <circle cx="12" cy="18" r="2.4" fill={f.detail} />
        <path d="M8.9 15.1a4.6 4.6 0 0 1 6.2 0" {...line(f)} />
        <path d="M6.3 12.4a8.2 8.2 0 0 1 11.4 0" {...line(f)} />
        <path d="M3.7 9.7a11.8 11.8 0 0 1 16.6 0" {...line(f)} />
      </g>
    </>
  );
}

function wirelessRouter(color: string): React.ReactNode {
  const f = faces(color);
  return artwork(
    <>
      <path d="M6.5 7.5 5.4 2.9M17.5 7.5l1.1-4.6" stroke={f.edge} strokeWidth="1" strokeLinecap="round" />
      <path d="M3.6 5.6a3.4 3.4 0 0 1 3.6-.4M16.8 5.2a3.4 3.4 0 0 1 3.6.4" fill="none" stroke={f.detail} strokeWidth="0.7" strokeLinecap="round" />
      {box(f)}
      {vents(f)}
      {symbol(
        <>
          <rect x="4" y="9" width="16" height="9" rx="1.8" {...line(f)} />
          <path d="M12 9V4.6" {...line(f)} />
          <path d="M9.4 6.4a3.6 3.6 0 0 1 5.2 0" {...line(f)} />
          <path d="M7.1 4.2a6.8 6.8 0 0 1 9.8 0" {...line(f)} />
        </>,
      )}
    </>
  );
}

function bridge(color: string): React.ReactNode {
  const f = faces(color);
  return artwork(
    <>
      {box(f)}
      {vents(f)}
      {symbol(
        <>
          <path d="M3 17.4h18" {...line(f)} />
          <path d="M6.4 17.4v-3.4a5.6 5.6 0 0 1 11.2 0v3.4" {...line(f)} />
          <path d="M12 17.4V9.8" {...line(f)} />
          <path d="M6.4 13.6h11.2" {...line(f)} />
        </>,
      )}
    </>
  );
}

function appliance(color: string, kind: BoxKind): React.ReactNode {
  const f = faces(color);
  return artwork(
    <>
      {box(f)}
      {vents(f)}
      {symbol(SYMBOLS[kind](f))}
    </>
  );
}

function glyph(id: string, color: string): React.ReactNode {
  switch (id) {
    case 'router':
      return router(color);
    case 'wrouter':
      return wirelessRouter(color);
    case 'ap':
      return accessPoint(color);
    case 'bridge':
      return bridge(color);
    case 'switch':
    case 'hub':
    case 'firewall':
    case 'repeater':
    case 'modem':
    case 'gateway':
    case 'balancer':
    case 'ids':
    case 'tap':
    case 'span-port':
    case 'panel':
      return appliance(color, id);
    default:
      throw new Error(`Missing 3D network icon geometry for "${id}".`);
  }
}

export function networkEquipment3dGlyph(id: string, color: string): React.ReactNode {
  return glyph(id, color);
}
