// Coco aberto com canudo (mesmo desenho de scripts/icon.svg).
export function Logo({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="8 2 80 89" className={`shrink-0 ${className}`}>
      <path
        d="M13.5 40 L80 29 C84 35 86 42 86 50 C86 71 69 88 48 88 C27 88 10 71 10 50 C10 46.5 11 43 13.5 40 Z"
        fill="var(--color-lime)"
      />
      <ellipse cx="46.75" cy="34.5" rx="27" ry="6" transform="rotate(-9.4 46.75 34.5)" fill="var(--color-bg)" />
      <path
        d="M48 36 L62 8 L74 8"
        fill="none"
        stroke="var(--color-lime)"
        strokeWidth="7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
