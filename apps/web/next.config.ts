import type { NextConfig } from 'next';

const config: NextConfig = {
  // packages/core is a Just-in-Time internal package shipping raw TypeScript.
  // Next 16 + Turbopack transpiles workspace packages automatically, but this
  // is stated explicitly so a webpack fallback build does not silently fail.
  transpilePackages: ['@repo/core'],
};

export default config;
