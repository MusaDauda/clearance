import { cn } from '@/lib/utils';

export function BrandMark({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <span
        aria-hidden="true"
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] bg-primary text-primary-foreground"
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path
            d="M12.5 3.5H3.5V12.5H12.5M6.5 8H12.5"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="square"
          />
        </svg>
      </span>
      <span className="text-[14px] font-semibold tracking-tight text-foreground">Clearance</span>
    </span>
  );
}

export function MonoSplineChart({
  values,
  labels,
  height = 148,
  ariaLabel,
}: {
  values: readonly number[];
  labels?: readonly string[];
  height?: number;
  ariaLabel: string;
}) {
  const safe = values.length >= 2 ? values : [100, 100];
  const width = 640;
  const padX = 8;
  const padY = 14;
  const maxV = Math.max(...safe, 1);
  const minV = Math.min(...safe, 0);
  const span = Math.max(maxV - minV, 1);
  const uw = width - padX * 2;
  const uh = height - padY * 2;

  const coords = safe.map((v, i) => ({
    x: Math.round(padX + (i / Math.max(safe.length - 1, 1)) * uw),
    y: Math.round(padY + uh - ((v - minV) / span) * uh),
  }));

  let lineD = `M ${coords[0]!.x} ${coords[0]!.y}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i]!;
    const p1 = coords[i + 1]!;
    const cx = Math.round((p0.x + p1.x) / 2);
    lineD += ` C ${cx} ${p0.y}, ${cx} ${p1.y}, ${p1.x} ${p1.y}`;
  }
  const areaD = `${lineD} L ${coords[coords.length - 1]!.x} ${height - 2} L ${coords[0]!.x} ${height - 2} Z`;
  const midY = Math.round(height * 0.52);

  return (
    <div className="w-full space-y-2">
      <svg
        role="img"
        aria-label={ariaLabel}
        viewBox={`0 0 ${width} ${height}`}
        className="w-full overflow-visible"
        style={{ height }}
      >
        <line
          x1={0}
          y1={Math.round(height * 0.22)}
          x2={width}
          y2={Math.round(height * 0.22)}
          stroke="var(--border)"
          strokeWidth="1"
        />
        <line
          x1={0}
          y1={Math.round(height * 0.82)}
          x2={width}
          y2={Math.round(height * 0.82)}
          stroke="var(--border)"
          strokeWidth="1"
        />
        <path d={areaD} fill="var(--secondary)" fillOpacity="0.85" />
        <line
          x1={0}
          y1={midY}
          x2={width}
          y2={midY}
          stroke="var(--muted-foreground)"
          strokeOpacity="0.45"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
        <path
          d={lineD}
          fill="none"
          stroke="var(--foreground)"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
      {labels && labels.length > 0 && (
        <div className="flex items-center justify-between font-mono-tabular text-[10px] text-muted-foreground">
          {labels.map((lbl, idx) => (
            <span key={`${lbl}-${idx}`}>{lbl}</span>
          ))}
        </div>
      )}
    </div>
  );
}
