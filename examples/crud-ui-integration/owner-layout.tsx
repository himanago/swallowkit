import Link from 'next/link';
import type { ReactNode } from 'react';
import './owner.css';

// Application-owned: app/owner/layout.tsx
export default function OwnerLayout({ children }: { children: ReactNode }) {
  return <div className="editor-shell">
    <header><Link href="/owner">Rondine 編集室</Link></header>
    <nav aria-label="編集室"><Link href="/owner/editorial-brief">Editorial briefs</Link></nav>
    <main>{children}</main>
  </div>;
}
