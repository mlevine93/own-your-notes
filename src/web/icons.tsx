// The few small icons the app draws itself, as plain line drawings in the text color. No emoji in the interface:
// they look different on every device. Emoji people pick for their own pages are theirs and stay.
import type { ReactNode } from 'react';

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg className="ico" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

export const TableIcon = () => <Icon><path d="M2 3h12v10H2zM2 6.5h12M6.5 6.5V13" /></Icon>;
export const CommentIcon = () => <Icon><path d="M2 3h12v8H7l-3 2.5V11H2z" /></Icon>;
export const LockIcon = () => <Icon><path d="M3 7h10v6.5H3zM5 7V5a3 3 0 0 1 6 0v2" /></Icon>;
export const ClockIcon = () => <Icon><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.5 1.5" /></Icon>;
export const CalloutIcon = () => <Icon><path d="M2 3h12v10H2zM5 6.5h6M5 9.5h4" /></Icon>;
export const FrameIcon = () => <Icon><path d="M2 3h12v10H2zM6.5 5.8v4.4L10 8z" /></Icon>;
export const BookmarkIcon = () => <Icon><path d="M4 2h8v12l-4-3.2L4 14z" /></Icon>;
export const MicIcon = () => <Icon><path d="M6 2.5h4v6H6zM3.5 7.5V11h9V7.5M8 11v3" /></Icon>;
export const PenIcon = () => <Icon><path d="M3 13l.7-3L11 2.7 13.3 5 6 12.3zM9.3 4.4l2.3 2.3" /></Icon>;
