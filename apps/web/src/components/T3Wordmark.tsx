import type { SVGProps } from "react";

// Zerobit Code's mark (assets/zerobit/source/zerobit-glyph-mono.svg) in place of stock T3 Code's
// wordmark; the name stays so upstream's call sites merge cleanly.
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="200 140 624 744" xmlns="http://www.w3.org/2000/svg">
      <g fill="currentColor">
        <path d="M 708.79 168.19 A 224 224 0 0 0 600.00 140.00 L 424.00 140.00 A 224 224 0 0 0 200.00 364.00 L 200.00 660.00 A 224 224 0 0 0 258.63 811.09 L 328.76 710.93 A 108 108 0 0 1 316.00 660.00 L 316.00 364.00 A 108 108 0 0 1 424.00 256.00 L 600.00 256.00 A 108 108 0 0 1 641.50 264.29 Z" />
        <path d="M 315.21 855.81 A 224 224 0 0 0 424.00 884.00 L 600.00 884.00 A 224 224 0 0 0 824.00 660.00 L 824.00 364.00 A 224 224 0 0 0 765.37 212.91 L 695.24 313.07 A 108 108 0 0 1 708.00 364.00 L 708.00 660.00 A 108 108 0 0 1 600.00 768.00 L 424.00 768.00 A 108 108 0 0 1 382.50 759.71 Z" />
        <rect x="444" y="380" width="136" height="264" rx="20" />
      </g>
    </svg>
  );
}
