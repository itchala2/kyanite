import { type Accent, drifting, turned, useLiveAccent } from "../lib/accent";
import { BASE, BLADES, type Blade, GAP, type Point, SHARD, scaled } from "../lib/logo";

// Kyanite's crystal spray. The geometry lives in lib/logo.ts.
function points(shape: Point[], blade: Blade) {
  return scaled(shape, blade).map((p) => p.join(",")).join(" ");
}

/** The logo, in the app's colour unless another is asked for. */
export function Logo({ size = 22, accent }: { size?: number; accent?: Accent }) {
  const current = useLiveAccent();
  // Asked for in a drifting colour (its swatch in Settings): shown as it is this moment.
  const ink = (hex: string) => turned(hex, accent?.cycle ? (current.cycle ? current : drifting()) : (accent ?? current));
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <g transform={`translate(${BASE[0]} ${BASE[1]})`}>
        {BLADES.map((blade) => (
          <g key={blade.angle} transform={`rotate(${blade.angle})`}>
            <polygon
              points={points(SHARD.outline, blade)}
              fill={ink(GAP)}
              stroke={ink(GAP)}
              strokeWidth={2}
              strokeLinejoin="round"
            />
            <polygon points={points(SHARD.dark, blade)} fill={ink(blade.faces[0])} />
            <polygon points={points(SHARD.light, blade)} fill={ink(blade.faces[1])} />
            <polygon points={points(SHARD.tip, blade)} fill={ink(blade.faces[2])} />
          </g>
        ))}
      </g>
    </svg>
  );
}
