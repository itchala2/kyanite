import { useId } from "react";
import { type Accent, turned, useLiveAccent } from "../lib/accent";
import { BASE, BLADES, type Blade, GAP, type Point, SHARD, scaled } from "../lib/logo";

// Kyanite's crystal spray. The geometry lives in lib/logo.ts.
function points(shape: Point[], blade: Blade) {
  return scaled(shape, blade).map((p) => p.join(",")).join(" ");
}

/** Opal's own look: white, with a rainbow running up the dark face of each blade. */
const RAINBOW = ["#ff9fc0", "#ffd08a", "#a9efc0", "#8fd6ff", "#c3a6ff"];
const WHITE = "#fbfbff";

/** The logo, in the app's colour unless another is asked for. */
export function Logo({ size = 22, accent }: { size?: number; accent?: Accent }) {
  const current = useLiveAccent();
  // Asked for by name (its swatch in Settings), the drifting colour is shown as the gem and not as wherever it is now.
  const opal = !!accent?.cycle;
  const rainbow = useId();
  const ink = (hex: string) => turned(hex, opal ? current : (accent ?? current));
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      {opal && (
        <linearGradient id={rainbow} x1="0" y1="1" x2="0" y2="0">
          {RAINBOW.map((colour, i) => (
            <stop key={colour} offset={[0, 0.3, 0.55, 0.8, 1][i]} stopColor={colour} />
          ))}
        </linearGradient>
      )}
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
            <polygon points={points(SHARD.dark, blade)} fill={opal ? `url(#${rainbow})` : ink(blade.faces[0])} />
            <polygon points={points(SHARD.light, blade)} fill={opal ? WHITE : ink(blade.faces[1])} />
            <polygon points={points(SHARD.tip, blade)} fill={opal ? "#ffffff" : ink(blade.faces[2])} />
          </g>
        ))}
      </g>
    </svg>
  );
}
