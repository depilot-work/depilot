// Inline stroke SVGs from the design handoff. color = currentColor unless noted.
import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };
const base = (size = 19) => ({ width: size, height: size, viewBox: "0 0 24 24", fill: "none" });
const stroke = { stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

export const LogoMark = ({ size = 34 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 40 40" fill="none">
    <circle cx="20" cy="20" r="18.5" stroke="currentColor" strokeWidth="1.4" opacity="0.45" />
    <circle cx="20" cy="20" r="12.5" stroke="currentColor" strokeWidth="1.6" opacity="0.8" />
    <circle cx="20" cy="20" r="4.4" fill="currentColor" />
  </svg>
);

export const WalletIcon = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M3 8.5A2.5 2.5 0 0 1 5.5 6H18a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5.5A2.5 2.5 0 0 1 3 15.5z" {...stroke} />
    <circle cx="16.5" cy="12" r="1" fill="currentColor" />
  </svg>
);
export const ShieldPlusIcon = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M12 3l7 3v5c0 4-3 7-7 8.5C8 18 5 15 5 11V6z" {...stroke} />
    <path d="M12 9.2v4.6M9.7 11.5h4.6" {...stroke} />
  </svg>
);
export const ShareNodesIcon = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <circle cx="6" cy="12" r="2.1" {...stroke} />
    <circle cx="18" cy="6" r="2.1" {...stroke} />
    <circle cx="18" cy="18" r="2.1" {...stroke} />
    <path d="M7.9 11l8.2-3.9M7.9 13l8.2 3.9" {...stroke} />
  </svg>
);
export const RefreshIcon = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" {...stroke} />
    <path d="M19.7 4.4v4.2h-4.2" {...stroke} />
  </svg>
);
export const ExitIcon = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M14 4h4.5a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H14" {...stroke} />
    <path d="M3.5 12h10.5M10 8l4 4-4 4" {...stroke} />
  </svg>
);
export const CopyIcon = ({ size = 14, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <rect x="9" y="9" width="11" height="11" rx="2.5" stroke="currentColor" strokeWidth="1.7" />
    <path d="M5 15V6a2 2 0 0 1 2-2h8" stroke="currentColor" strokeWidth="1.7" />
  </svg>
);
export const CheckIcon = ({ size = 18, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M5 12.5l4.5 4.5L19 7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
export const WarnIcon = ({ size = 18, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M12 8v5M12 16.5v .5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.6" />
  </svg>
);
export const ChevronRight = ({ size = 16, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M9 6l6 6-6 6" {...stroke} />
  </svg>
);
