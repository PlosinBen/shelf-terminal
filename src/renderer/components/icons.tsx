import React from 'react';

// Original hand-authored line icons (no third-party assets / licenses).
// 24x24 viewBox, stroke = currentColor so they inherit the host element's
// text color (hover / active states just change `color`).

type IconProps = { size?: number };

// Generic Agent fallback; deliberately not a provider brand mark.
export function AgentIcon({ size }: IconProps) {
  return <Svg size={size}>
    <rect x="4" y="7" width="16" height="14" rx="4" />
    <path d="M12 3v4M2 12v4M22 12v4M9 17h6" />
    <circle cx="9" cy="12" r="1" />
    <circle cx="15" cy="12" r="1" />
  </Svg>;
}

export function GearIcon({ size }: IconProps) {
  return <Svg size={size}>
    <path d="M10.3 2h3.4l.5 2.25 1.4.6 1.95-1.23 2.4 2.4-1.23 1.95.6 1.4L22 10.3v3.4l-2.25.5-.6 1.4 1.23 1.95-2.4 2.4-1.95-1.23-1.4.6L13.7 22h-3.4l-.5-2.25-1.4-.6-1.95 1.23-2.4-2.4 1.23-1.95-.6-1.4L2 13.7v-3.4l2.25-.5.6-1.4-1.23-1.95 2.4-2.4 1.95 1.23 1.4-.6z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>;
}

export function PauseIcon({ size }: IconProps) {
  return <Svg size={size}><path d="M9 5v14M15 5v14" /></Svg>;
}

export function PlayIcon({ size }: IconProps) {
  return <Svg size={size}><path d="m8 5 11 7-11 7z" /></Svg>;
}

function Svg({ size = 14, children }: { size?: number; children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

// Left panel — toggles the project list sidebar.
export function PanelLeftIcon({ size }: IconProps) {
  return (
    <Svg size={size}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <line x1="9" y1="4" x2="9" y2="20" />
    </Svg>
  );
}

export function PinIcon({ size }: IconProps) {
  return (
    <Svg size={size}>
      <path d="m15 3 6 6-3 1-4 5v3l-8-8h3l5-4z" />
      <path d="m10 14-7 7" />
    </Svg>
  );
}

// Funnel — connected-only project filter.
export function FilterIcon({ size }: IconProps) {
  return (
    <Svg size={size}>
      <path d="M4 5h16l-6 7v5l-4 2v-7z" />
    </Svg>
  );
}

export function SearchIcon({ size }: IconProps) {
  return (
    <Svg size={size}>
      <circle cx="11" cy="11" r="7" />
      <line x1="16.5" y1="16.5" x2="21" y2="21" />
    </Svg>
  );
}

// Pencil — Notes (user-authored scratch; paired with the Skills "book" the
// agent reads, the pencil reads as "what I write").
export function NoteIcon({ size }: IconProps) {
  return (
    <Svg size={size}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" />
    </Svg>
  );
}

// Angle brackets — DevTools.
export function CodeIcon({ size }: IconProps) {
  return (
    <Svg size={size}>
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </Svg>
  );
}

// Closed book — Skills (a reusable capability playbook the agent reads).
export function SkillIcon({ size }: IconProps) {
  return (
    <Svg size={size}>
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
    </Svg>
  );
}

// Plug — MCP (external servers that "plug into" the agent). The two prongs +
// the body read as a connector at 14px without crowding the line-icon row.
export function McpIcon({ size }: IconProps) {
  return (
    <Svg size={size}>
      <path d="M12 22v-5" />
      <path d="M9 8V2" />
      <path d="M15 8V2" />
      <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z" />
    </Svg>
  );
}

// Archive tray with a downward copy arrow — app config Backup / Import.
export function BackupIcon({ size }: IconProps) {
  return (
    <Svg size={size}>
      <path d="M4 14v5h16v-5" />
      <path d="M12 3v11" />
      <polyline points="8 10 12 14 16 10" />
    </Svg>
  );
}

// Closed padlock — a skill locked against agent edits.
export function LockIcon({ size }: IconProps) {
  return (
    <Svg size={size}>
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </Svg>
  );
}

// Open padlock — an unlocked skill (the shackle springs open on one side).
export function UnlockIcon({ size }: IconProps) {
  return (
    <Svg size={size}>
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 9.9-1" />
    </Svg>
  );
}

// Power symbol — a skill's enabled/disabled mount toggle (on = mounted into the
// projected tree, off = excluded so its description leaves agent context).
export function ConnectionPlugIcon({ size = 14, disconnected }: IconProps & { disconnected: boolean }) {
  return (
    <Svg size={size}>
      <path d={disconnected
        ? 'M14 5V2m5 3V2m-7 4h9v2a5 5 0 0 1-4 5M3 15h8a4 4 0 0 1-4 4v3m-4-11 2-2m2 4 3-3'
        : 'M8 7V3m8 4V3M6 8h12v3a6 6 0 0 1-12 0zm6 9v4'} />
    </Svg>
  );
}

export function PowerIcon({ size }: IconProps) {
  return (
    <Svg size={size}>
      <path d="M12 3v9" />
      <path d="M6.4 6.4a8 8 0 1 0 11.2 0" />
    </Svg>
  );
}

export function FolderIcon({ size }: IconProps) {
  return <Svg size={size}><path d="M3 6h7l2 3h9v11H3z" /></Svg>;
}

export function CheckIcon({ size }: IconProps) {
  return <Svg size={size}><path d="m5 12 4 4L19 6" /></Svg>;
}

export function CloseIcon({ size }: IconProps) {
  return <Svg size={size}><path d="m6 6 12 12M18 6 6 18" /></Svg>;
}

export function ArrowLeftIcon({ size }: IconProps) {
  return <Svg size={size}><path d="M20 12H4m7-7-7 7 7 7" /></Svg>;
}

export function PlusIcon({ size }: IconProps) {
  return <Svg size={size}><path d="M4 12h16M12 4v16" /></Svg>;
}

export function TrashIcon({ size }: IconProps) {
  return <Svg size={size}><path d="M3 6h18M9 6V3h6v3M5 6l1.5 15h11L19 6M10 10v7m4-7v7" /></Svg>;
}

export function ImportIcon({ size }: IconProps) {
  return <Svg size={size}><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5" /></Svg>;
}

export function HelpIcon({ size }: IconProps) {
  return <Svg size={size}>
    <circle cx="12" cy="12" r="9" />
    <path d="M9.5 9a2.6 2.6 0 1 1 4 2.3c-1 .7-1.5 1-1.5 2.3M12 17h.01" />
  </Svg>;
}

export function InfoIcon({ size }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v6m0-10v1" />
  </svg>;
}

export function ChevronDownIcon({ size }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
    <path d="m6 9 6 6 6-6" />
  </svg>;
}

export function EditIcon({ size }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
    <path d="m4 16 12-12a2.8 2.8 0 0 1 4 4L8 20l-5 1 1-5Zm10-10 4 4" />
  </svg>;
}

export function FileIcon({ size }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
    <path d="M6 3h8l5 5v13H6zM14 3v6h5" />
  </svg>;
}

export function MoreIcon({ size }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" />
  </svg>;
}

export function SendIcon({ size }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" aria-hidden="true">
    <path d="m21 3-7 18-4-7-7-4 18-7ZM10 14 21 3" />
  </svg>;
}

export function CopyIcon({ size }: IconProps) {
  return <Svg size={size}><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 4H4v12" /></Svg>;
}

export function WarningIcon({ size }: IconProps) {
  return <Svg size={size}><path d="M12 3 2 21h20L12 3Zm0 6v5m0 3v1" /></Svg>;
}

export function KeyIcon({ size }: IconProps) {
  return <Svg size={size}><circle cx="8" cy="8" r="5" /><path d="m12 12 8 8m-3-3 3-3" /></Svg>;
}

export function RefreshIcon({ size }: IconProps) {
  return <Svg size={size}><path d="M20 10a8 8 0 1 0-1 7m1-12v5h-5" /></Svg>;
}

export function DiffIcon({ size }: IconProps) {
  return <Svg size={size}><path d="M4 3h16v18H4zM9 6v6m-3-3h6m0 7h6" /></Svg>;
}

export function CheckboxIcon({ size, checked }: IconProps & { checked: boolean }) {
  return <Svg size={size}><rect x="3" y="3" width="18" height="18" rx="2" />{checked && <path d="m7 12 3 3 7-7" />}</Svg>;
}

export function WebIcon({ size }: IconProps) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <ellipse cx="12" cy="12" rx="4" ry="9" />
    <path d="M3 12h18" />
  </svg>;
}
