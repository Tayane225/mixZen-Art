import type { NextConfig } from 'next';

/**
 * Security headers. Next serves none by default, and two of them matter
 * concretely here: nosniff, because the market serves audio bytes that a
 * stranger published and a browser must never be talked into running one as a
 * page; and the CSP, which pins every kind of resource to where this app
 * really loads it from, so an injected tag has nowhere to phone.
 *
 * The policy is written from what the pages actually do — read before
 * editing: typefaces come from Google Fonts as a stylesheet link in
 * layout.tsx; a LIVE track's <audio> streams straight from the generation
 * Space, so media-src must name that origin or the player breaks the moment
 * generation succeeds, which is the worst possible moment.
 */

/** The origin a live track's audio streams from. Mirrors lib/generation. */
function spaceOrigin(): string {
  const fallback = 'https://ace-music-ace-step.hf.space';
  try {
    return new URL(process.env.MIXZEN_SPACE_URL ?? fallback).origin;
  } catch {
    return fallback;
  }
}

function contentSecurityPolicy(): string {
  // Turbopack's dev runtime needs eval and a websocket; a production build
  // needs neither. Granting them only in dev keeps the demo (next dev)
  // working without carrying unsafe-eval into a real deployment.
  const dev = process.env.NODE_ENV !== 'production';

  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    "img-src 'self' data:",
    `media-src 'self' ${spaceOrigin()}`,
    `connect-src 'self'${dev ? ' ws:' : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const config: NextConfig = {
  // packages/core is a Just-in-Time internal package shipping raw TypeScript.
  // Next 16 + Turbopack transpiles workspace packages automatically, but this
  // is stated explicitly so a webpack fallback build does not silently fail.
  transpilePackages: ['@repo/core'],

  // A native (.node) SVG rasterizer, used by the Claude video's scene designer:
  // loaded with Node's own require, never bundled.
  serverExternalPackages: ['@resvg/resvg-js'],

  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'Content-Security-Policy', value: contentSecurityPolicy() },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default config;
