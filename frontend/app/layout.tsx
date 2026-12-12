import type { Metadata, Viewport } from 'next';
import { ReactNode } from 'react';
import '@fontsource-variable/plus-jakarta-sans';
import './globals.css';

export const metadata: Metadata = { title: 'DocIntel', description: 'AI-powered document intelligence' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#1a1a2e' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
