import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Geist, Geist_Mono } from 'next/font/google';
import { ClientToaster } from '@/components/client-toaster';
import { SiteHeader } from '@/components/site-header';
import './globals.css';

const sans = Geist({ variable: '--font-geist-sans', subsets: ['latin'] });
const mono = Geist_Mono({ variable: '--font-geist-mono', subsets: ['latin'] });

export const metadata: Metadata = { title: 'Makers Market', description: 'Multi-vendor marketplace on Stripe Connect (showcase)' };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body className="min-h-screen bg-muted/30 antialiased">
        {/* Every page reads the session cookie: render-time data, streamed inside Suspense (Cache Components). */}
        <Suspense fallback={<div className="h-14 border-b bg-background" />}><SiteHeader /></Suspense>
        <main className="mx-auto max-w-6xl px-4 py-8"><Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>{children}</Suspense></main>
        <ClientToaster />
      </body>
    </html>
  );
}
