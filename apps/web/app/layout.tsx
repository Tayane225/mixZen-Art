import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import './globals.css';

export const metadata: Metadata = {
  title: 'mixZen Art · generate music from the world’s rhythms',
  description:
    'Analyse a rhythm, generate a song that follows it, and render a music video cut to its own beats.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;700;800&family=Public+Sans:wght@400;500&family=JetBrains+Mono:wght@400;500&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <div className="shell">
          <header className="masthead">
            <a className="wordmark" href="/">
              mixZen<span>.</span>Art
            </a>
            <nav className="nav" aria-label="Main">
              <a href="/">Studio</a>
              <a href="/market">Market</a>
              <a href="/about">How it works</a>
            </nav>
          </header>

          {children}

          <footer className="foot">
            <span className="data">Rhythm analysis runs on this machine</span>
            <nav className="foot-links" aria-label="Small print">
              <a className="data" href="/terms">
                Terms
              </a>
              <a className="data" href="/privacy">
                Privacy
              </a>
            </nav>
            <span className="data">Final-year project · 2026</span>
          </footer>
        </div>
      </body>
    </html>
  );
}
