export interface DashboardSparklineProps {
  id: string;
  values: readonly number[];
  dark?: boolean;
}

/**
 * Mini courbe SVG strictement dérivée des valeurs réelles de la timeline serveur.
 * N'affiche rien s'il y a moins de 2 points ou uniquement des zéros (zéro courbe factice).
 */
export function DashboardSparkline({ id, values, dark = false }: DashboardSparklineProps) {
  if (values.length < 2) return null;
  const max = Math.max(...values);
  if (max <= 0) return null;

  const width = 76;
  const height = 42;
  const padX = 2;
  const padTop = 5;
  const padBottom = 4;
  const usableW = width - padX * 2;
  const usableH = height - padTop - padBottom;

  const coords = values.map((val, idx) => {
    const x = padX + (idx / (values.length - 1)) * usableW;
    const y = padTop + usableH - (val / max) * usableH;
    return [Number(x.toFixed(1)), Number(y.toFixed(1))] as const;
  });

  const linePath = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join(" ");
  const lastX = coords[coords.length - 1]![0];
  const firstX = coords[0]![0];
  const areaPath = `${linePath} L${lastX} ${height} H${firstX} Z`;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
      className="h-11 w-[76px]"
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={dark ? "#F59E0B" : "#F59E0B"} stopOpacity={dark ? 0.45 : 0.3} />
          <stop offset="100%" stopColor="#F59E0B" stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${id})`} className="ros-anim-area-fade" />
      <path
        d={linePath}
        pathLength={1}
        fill="none"
        stroke={dark ? "#FBBF24" : "#E69B19"}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="ros-anim-line-draw"
      />
    </svg>
  );
}
