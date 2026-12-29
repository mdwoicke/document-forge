// A small, consistent line-icon set (16 px grid, 1.5 stroke). Add icons here, not inline in screens.
const P: Record<string, string> = {
  chevronDown: 'M4 6l4 4 4-4',
  chevronRight: 'M6 4l4 4-4 4',
  chevronLeft: 'M10 4L6 8l4 4',
  close: 'M4 4l8 8M12 4l-8 8',
  check: 'M3.5 8.5l3 3 6-7',
  search: 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM10.6 10.6L14 14',
  sun: 'M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1',
  moon: 'M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7z',
  upload: 'M8 11V2.5M4.5 6L8 2.5 11.5 6M2.5 11v2.5h11V11',
  file: 'M4 1.5h5l3.5 3.5v9.5h-8.5zM9 1.5V5h3.5',
  doc: 'M4 1.5h5l3.5 3.5v9.5h-8.5zM9 1.5V5h3.5M6 8.5h4.5M6 11h4.5',
  lock: 'M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3.5 7h9v7h-9z',
  shield: 'M8 1.5l5.5 2v4c0 3.3-2.4 5.8-5.5 7-3.1-1.2-5.5-3.7-5.5-7v-4z',
  info: 'M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM8 7.5V11M8 5v.5',
  alert: 'M8 2L1.5 13.5h13zM8 6.5v3.5M8 11.5v.5',
  question: 'M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM6 6.2a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.3v.4M8 11.5v.3',
  thread: 'M2 4h3M11 12h3M5 4c3 0 3 8 6 8M2 12h2.5',
  play: 'M5 3.5v9l7-4.5z',
  refresh: 'M13 3v3.5H9.5M13 6.5A5.5 5.5 0 1 0 13.5 9',
  edit: 'M10.5 2.5l3 3L6 13H3v-3zM9 4l3 3',
  split: 'M8 2v4M8 6L4 10v4M8 6l4 4v4',
  merge: 'M4 2v4l4 4v4M12 2v4l-4 4',
  plus: 'M8 3v10M3 8h10',
  copy: 'M5.5 5.5h8v8h-8zM2.5 10.5v-8h8',
  gear: 'M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4',
  change: 'M2 5h9.5M9 2.5L11.5 5 9 7.5M14 11H4.5M7 8.5L4.5 11 7 13.5',
  governance: 'M2 6l6-3.5L14 6M3.5 6.5v6M6.5 6.5v6M9.5 6.5v6M12.5 6.5v6M2 14h12',
  users: 'M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM1.5 14c0-2.5 2-4.5 4.5-4.5s4.5 2 4.5 4.5M11 2.8a2.5 2.5 0 0 1 0 4.7M12.5 9.8c1.2.6 2 2 2 3.7',
  network: 'M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM1.5 8h13M8 1.5c1.8 1.8 2.6 4 2.6 6.5S9.8 12.7 8 14.5C6.2 12.7 5.4 10.5 5.4 8S6.2 3.3 8 1.5',
  key: 'M5.5 10.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8 8.5h6.5M12 8.5v2.5M14 8.5v2',
  chip: 'M4.5 4.5h7v7h-7zM6.5 2v2.5M9.5 2v2.5M6.5 11.5V14M9.5 11.5V14M2 6.5h2.5M2 9.5h2.5M11.5 6.5H14M11.5 9.5H14',
  menu: 'M2.5 4h11M2.5 8h11M2.5 12h11',
  panelRight: 'M2 2.5h12v11H2zM10 2.5v11',
  panelLeft: 'M2 2.5h12v11H2zM6 2.5v11',
  keyboard: 'M1.5 4h13v8h-13zM4 6.5h.5M6.5 6.5h.5M9 6.5h.5M11.5 6.5h.5M4.5 9.5h7',
  command: 'M5.5 5.5h5v5h-5zM5.5 5.5H4a1.5 1.5 0 1 1 1.5-1.5zM10.5 5.5V4A1.5 1.5 0 1 1 12 5.5zM10.5 10.5H12a1.5 1.5 0 1 1-1.5 1.5zM5.5 10.5V12A1.5 1.5 0 1 1 4 10.5z',
  logout: 'M6 2.5H2.5v11H6M10 5l3 3-3 3M13 8H6',
  scrub: 'M2 13.5h12M4 11l6.5-6.5 2 2L6 13M9 6l2 2',
  outline: 'M2.5 3.5h11M4.5 7h9M6.5 10.5h7M2.5 3.5v0',
  arrowRight: 'M2.5 8h11M9.5 4l4 4-4 4',
  arrowLeft: 'M13.5 8h-11M6.5 4l-4 4 4 4',
  growUp: 'M4 9.5l4-4 4 4M2.5 13.5h11',
  shrinkDown: 'M4 6l4 4 4-4M2.5 13.5h11',
  maximize: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10',
  minimize: 'M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5',
  dot: 'M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  sparkle: 'M8 1.5l1.6 4.4 4.4 1.6-4.4 1.6L8 13.5 6.4 9.1 2 7.5l4.4-1.6zM12.5 11.5v3M11 13h3',
  sparkOff: 'M2 2l12 12M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3',
  rules: 'M2.5 3.5h7M2.5 8h11M2.5 12.5h5M12 2l1.5 1.5L12 5',
  jira: 'M8 1.5l6.5 6.5L8 14.5 1.5 8zM8 5.5L10.5 8 8 10.5 5.5 8z',
  trash: 'M2.5 4h11M6 4V2.5h4V4M3.8 4l.7 10h7l.7-10M6.5 6.5v5M9.5 6.5v5',
  restore: 'M2.5 3v3.5H6M2.9 6.3A5.5 5.5 0 1 1 3 10',
  rewind: 'M2.5 3v3.5H6M2.9 6.3A5.5 5.5 0 1 1 3 10M8 5.5V8l2 1.5',
  present: 'M1.5 2.5h13v8h-13zM8 10.5V13M5 13.5h6',
  pin: 'M6 2h4l-.5 4 2.5 2.5h-8L6.5 6zM8 8.5V14',
  target: 'M8 14.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM8 10.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  pause: 'M5.5 3.5v9M10.5 3.5v9',
  grip: 'M6 4v.01M10 4v.01M6 8v.01M10 8v.01M6 12v.01M10 12v.01',
};

export type IconName = keyof typeof P | string;

export function Icon({ name, size = 16, label, className }: { name: IconName; size?: number; label?: string; className?: string }) {
  const d = P[name] ?? P.dot;
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden={label ? undefined : true} role={label ? 'img' : undefined} aria-label={label} focusable="false">
      <path d={d} />
    </svg>
  );
}

export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="6" fill="var(--ink)" />
      <path d="M9 8h14v3H12.5v4H21v3h-8.5v6H9z" fill="var(--surface)" />
      <path d="M21 21.5h3" stroke="var(--teal)" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}
