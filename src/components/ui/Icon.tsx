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
export const GithubIcon = ({ size = 18, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path
      fill="currentColor"
      d="M12 2C6.48 2 2 6.58 2 12.25c0 4.53 2.87 8.37 6.84 9.73.5.1.68-.22.68-.49l-.01-1.72c-2.78.62-3.37-1.37-3.37-1.37-.46-1.18-1.11-1.5-1.11-1.5-.9-.63.07-.62.07-.62 1 .07 1.53 1.06 1.53 1.06.89 1.56 2.34 1.11 2.91.85.09-.66.35-1.11.63-1.37-2.22-.26-4.56-1.14-4.56-5.06 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05a9.35 9.35 0 0 1 5 0c1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.93-2.34 4.8-4.57 5.05.36.32.68.94.68 1.9l-.01 2.82c0 .27.18.6.69.49A10.02 10.02 0 0 0 22 12.25C22 6.58 17.52 2 12 2Z"
    />
  </svg>
);
// A rising line over a baseline — the strategies shelf (task_223).
export const StrategyIcon = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <path d="M4 19.5h16" {...stroke} />
    <path d="M5 15.5l4.2-4.4 3.3 2.9L19 7" {...stroke} />
    <path d="M15.2 7H19v3.8" {...stroke} />
  </svg>
);
// A small agent head with a spark — the AI agents page (task_223 header).
export const AgentIcon = ({ size, ...p }: P) => (
  <svg {...base(size)} {...p}>
    <rect x="4.5" y="8" width="15" height="11" rx="3.2" {...stroke} />
    <path d="M12 8V5.2M10.2 4.4h3.6" {...stroke} />
    <circle cx="9.3" cy="13.4" r="1.1" fill="currentColor" />
    <circle cx="14.7" cy="13.4" r="1.1" fill="currentColor" />
  </svg>
);
