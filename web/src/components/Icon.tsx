import type { ReactNode } from 'react';

export type IconName = 'handoff' | 'check' | 'checks' | 'review' | 'test' | 'subtask' | 'question' | 'compact' | 'hide' | 'show' | 'stop' | 'close' | 'chat' | 'folder' | 'code' | 'copy' | 'quote' | 'commit' | 'resume' | 'chevron' | 'edit' | 'magic' | 'note' | 'books' | 'pin' | 'trash' | 'wide' | 'unwide' | 'inbox' | 'projects' | 'board' | 'vote' | 'journal' | 'mic' | 'bell' | 'bell-off' | 'image' | 'coffee' | 'moon' | 'tune' | 'settings' | 'terminal' | 'doc' | 'speaker' | 'play' | 'pause';

const PATHS: Record<IconName, ReactNode> = {
  handoff: <path d="M2 13V9a4 4 0 0 1 4-4h8m-4-3.5L14 5l-4 3.5" />,
  speaker: <path d="M2 6h2.6L8 3v10l-3.4-3H2zM10.5 5.6a3.4 3.4 0 0 1 0 4.8M12.5 3.4a6.5 6.5 0 0 1 0 9.2" />,
  play: <path d="M4.5 2.5v11L13 8z" fill="currentColor" />,
  pause: <path d="M5.5 3.5v9m5-9v9" strokeWidth="3" />,
  inbox: (
    <>
      <path d="M1.5 9.5l2-6.5h9l2 6.5v4h-13z" />
      <path d="M1.5 9.5h4l1 1.5h3l1-1.5h4" />
    </>
  ),
  projects: (
    <>
      <rect x="2" y="2" width="5" height="5" rx="1" />
      <rect x="9" y="2" width="5" height="5" rx="1" />
      <rect x="2" y="9" width="5" height="5" rx="1" />
      <rect x="9" y="9" width="5" height="5" rx="1" />
    </>
  ),
  board: (
    <>
      <rect x="1.5" y="2" width="3.6" height="12" rx="1" />
      <rect x="6.2" y="2" width="3.6" height="8" rx="1" />
      <rect x="10.9" y="2" width="3.6" height="10" rx="1" />
    </>
  ),
  vote: (
    <>
      <rect x="2" y="2" width="12" height="12" rx="2" />
      <path d="M5 8l2 2 4-4.5" />
    </>
  ),
  journal: (
    <>
      <path d="M3.5 1.5h9v13h-9z" />
      <path d="M6 5h4M6 8h4M6 11h2.5" />
    </>
  ),
  check: <path d="M3.5 8.5l3 3 6-7" />,
  wide: (
    <>
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      <path d="M6 2.5v11M10.5 6L8.5 8l2 2" />
    </>
  ),
  unwide: (
    <>
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      <path d="M6 2.5v11M8.5 6l2 2-2 2" />
    </>
  ),
  pin: (
    <>
      <path d="M5.5 1.5h5M6.5 1.5v4.5L4 9h8L9.5 6V1.5" />
      <path d="M8 9v5.5" />
    </>
  ),
  chevron: <path d="M6 3.5l4.5 4.5L6 12.5" />,
  image: (
    <>
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
      <circle cx="5.5" cy="6.5" r="1.2" />
      <path d="M2 12l3.5-3.5 2.5 2.5 2.5-3 3.5 4" />
    </>
  ),
  bell: (
    <>
      <path d="M4 11V7a4 4 0 0 1 8 0v4l1.5 1.5h-11z" />
      <path d="M6.5 14a1.5 1.5 0 0 0 3 0" />
    </>
  ),
  'bell-off': (
    <>
      <path d="M4 11V7a4 4 0 0 1 8 0v4l1.5 1.5h-11z" />
      <path d="M6.5 14a1.5 1.5 0 0 0 3 0M2 2l12 12" />
    </>
  ),
  coffee: (
    <>
      <path d="M2.5 6.5h9v3.5a3.5 3.5 0 0 1-3.5 3.5h-2a3.5 3.5 0 0 1-3.5-3.5z" />
      <path d="M11.5 7.5h1a1.75 1.75 0 0 1 0 3.5h-1.2M5 1.5v2.5M8 1.5v2.5" />
    </>
  ),
  settings: (
    <>
      <path d="M6.8 1h2.4l.4 1.8 1 .4 1.6-1 1.6 1.6-1 1.6.4 1 1.8.4v2.4l-1.8.4-.4 1 1 1.6-1.6 1.6-1.6-1-1 .4-.4 1.8H6.8l-.4-1.8-1-.4-1.6 1-1.6-1.6 1-1.6-.4-1L1 9.2V6.8l1.8-.4.4-1-1-1.6 1.6-1.6 1.6 1 1-.4z" />
      <circle cx="8" cy="8" r="2.3" />
    </>
  ),
  tune: (
    <>
      <path d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7" />
      <circle cx="10.5" cy="4.5" r="1.5" />
      <circle cx="5.5" cy="11.5" r="1.5" />
    </>
  ),
  moon: <path d="M13.5 9.5A5.5 5.5 0 1 1 6.5 2.5a4.5 4.5 0 0 0 7 7z" />,
  mic: (
    <>
      <rect x="5.25" y="1" width="5.5" height="9" rx="2.75" fill="currentColor" stroke="none" />
      <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2" />
    </>
  ),
  edit: <path d="M10.5 2.5l3 3L6 13H3v-3z" />,
  magic: (
    <>
      <path d="M6.5 1.5l1.3 3.7 3.7 1.3-3.7 1.3-1.3 3.7-1.3-3.7-3.7-1.3 3.7-1.3z" />
      <path d="M12.5 9.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z" />
    </>
  ),
  note: (
    <>
      <path d="M4 1.5h5.5L12.5 4.5v10h-8.5z" />
      <path d="M6.5 7.5h4M6.5 10h4" />
    </>
  ),
  doc: (
    <>
      <path d="M4 1.5h5L12 4.5v10H4z" />
      <path d="M9 1.5v3h3" />
      <path d="M6 8h4M6 10.5h4M6 13h2.5" />
    </>
  ),
  books: (
    <>
      <rect x="2" y="2.5" width="3" height="11" rx=".5" />
      <rect x="5" y="4" width="3" height="9.5" rx=".5" />
      <path d="M9.2 5.2l2.6-.8 2.7 8.6-2.6.8z" />
      <path d="M2 11h3M5 11h3" />
    </>
  ),
  commit: (
    <>
      <circle cx="8" cy="8" r="2.5" />
      <path d="M1.5 8h4M10.5 8h4" />
    </>
  ),
  resume: (
    <>
      <path d="M13.2 8.5a5.2 5.2 0 1 1-1.6-4.2" />
      <path d="M12.5 1.8v3h-3" />
    </>
  ),
  quote: <path fill="currentColor" stroke="none" d="M1 3h6v5c0 3-1.8 5-5 5.5v-2.2c1.7-.4 2.5-1.4 2.5-2.8H1zm8 0h6v5c0 3-1.8 5-5 5.5v-2.2c1.7-.4 2.5-1.4 2.5-2.8H9z" />,
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
    </>
  ),
  checks: (
    <>
      <circle cx="6.8" cy="6.8" r="5.25" />
      <path d="M10.6 10.6l3.9 3.9M4.4 6.8l1.7 1.7 3.2-3.4" />
    </>
  ),
  review: (
    <>
      <path d="M1.5 8s2.3-4.5 6.5-4.5S14.5 8 14.5 8 12.2 12.5 8 12.5 1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="2" />
    </>
  ),
  test: (
    <>
      <path d="M6 2.5h4" />
      <path d="M6.8 2.5v4L3 12.6a1 1 0 0 0 .9 1.4h8.2a1 1 0 0 0 .9-1.4L9.2 6.5v-4" />
      <path d="M4.8 10h6.4" />
    </>
  ),
  subtask: (
    <>
      <circle cx="4" cy="3.5" r="1.5" />
      <circle cx="12" cy="12.5" r="1.5" />
      <path d="M4 5v4.5a3 3 0 0 0 3 3h3.5" />
    </>
  ),
  question: (
    <>
      <circle cx="8" cy="8" r="6.5" />
      <path d="M6.2 6.2a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1v.5" />
      <path d="M8 11.6v.1" />
    </>
  ),
  compact: (
    <>
      <path d="M2.5 6h11" />
      <path d="M2.5 10h11" />
      <path d="M8 1.5v3M6.5 3.5L8 5l1.5-1.5" />
      <path d="M8 14.5v-3M6.5 12.5L8 11l1.5 1.5" />
    </>
  ),
  folder: <path d="M1.5 4.5a1 1 0 0 1 1-1h3.2l1.5 1.8h6.3a1 1 0 0 1 1 1v5.7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />,
  code: <path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5M9 3l-2 10" />,
  chat: <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  stop: <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />,
  hide: (
    <>
      <path d="M2 2l12 12" />
      <path d="M6.5 4A6.6 6.6 0 0 1 8 3.5c4.2 0 6.5 4.5 6.5 4.5a11 11 0 0 1-1.9 2.4M4.2 5.2C2.7 6.4 1.5 8 1.5 8s2.3 4.5 6.5 4.5c1 0 1.9-.3 2.7-.7" />
      <path d="M6.6 6.6a2 2 0 0 0 2.8 2.8" />
    </>
  ),
  show: (
    <>
      <path d="M1.5 8s2.3-4.5 6.5-4.5S14.5 8 14.5 8 12.2 12.5 8 12.5 1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="2" />
    </>
  ),
  terminal: (
    <>
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      <path d="M4.5 6l2 2-2 2M8 10.5h3.5" />
    </>
  ),
  trash: (
    <g fill="none">
      <path d="M2.5 4.5h11M6.5 4.5V3h3v1.5" />
      <path d="M4 4.5l.7 9h6.6l.7-9M6.7 7v4.5M9.3 7v4.5" />
    </g>
  ),
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}
