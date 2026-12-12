'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ReactNode, useEffect, useState } from 'react';
import { api } from '@/lib/api';

const LINKS = [['/', 'Dashboard'], ['/documents', 'Documents'], ['/search', 'Search'], ['/compare', 'Cross-check']];

export default function Shell({ eyebrow, title, intro, slim, children }:
  { eyebrow: string; title: string; intro?: string; slim?: boolean; children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<{ email: string; role: string } | null>(null);
  useEffect(() => { api('/auth/me').then(setUser).catch(() => {}); }, []);

  return (
    <>
      <header className="nav">
        <div className="wrap">
          <Link href="/" className="logo"><i aria-hidden />DocIntel</Link>
          <nav className="links">
            {LINKS.map(([href, name]) => (
              <Link key={href} href={href} className={(href === '/' ? path === '/' : path.startsWith(href)) ? 'active' : ''}>{name}</Link>
            ))}
          </nav>
          {user && <span className="muted">{user.email}</span>}
          <button className="small" onClick={async () => { await api('/auth/logout', { method: 'POST' }); router.push('/login'); }}>Sign out</button>
        </div>
      </header>
      <section className={`hero ${slim ? 'slim' : ''}`}>
        <div className="wrap">
          <span className="eyebrow">{eyebrow}</span>
          <h1>{title}</h1>
          {intro && <p>{intro}</p>}
        </div>
      </section>
      <main className="wrap lift">{children}</main>
      <footer><div className="wrap">DocIntel · AI-powered document intelligence</div></footer>
    </>
  );
}
