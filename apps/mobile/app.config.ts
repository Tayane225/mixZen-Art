import type { ExpoConfig } from 'expo/config';

/**
 * The studio's address, baked into the bundle at dev-server start.
 *
 * A phone is not the machine running `pnpm dev`. "localhost" on a phone is the
 * phone, so the default below works only for the web target and the simulators;
 * a real device needs the laptop's LAN address, which changes with the network
 * and so is read from the environment rather than committed. README.md says how
 * to find it and where to put it.
 *
 * Expo CLI loads .env before evaluating this file, so MIXZEN_API_URL set there
 * arrives here. It is read once, at start — changing it means restarting the
 * dev server, which is why the app prints the address it ended up with.
 */
const DEFAULT_API_BASE_URL = 'http://localhost:3000';

const apiBaseUrl = (process.env['MIXZEN_API_URL'] ?? '').trim();

const config: ExpoConfig = {
  name: 'mixZen Art',
  slug: 'mixzen-art-mobile',
  version: '0.0.0',
  orientation: 'portrait',
  scheme: 'mixzen',
  userInterfaceStyle: 'dark',
  // The palette is dark indigo throughout; a white flash before the first paint
  // is the one place the app would look like a different product.
  backgroundColor: '#0b0f1c',
  ios: { supportsTablet: true },
  android: { adaptiveIcon: { backgroundColor: '#0b0f1c' } },
  web: { bundler: 'metro' },
  extra: {
    apiBaseUrl: apiBaseUrl === '' ? DEFAULT_API_BASE_URL : apiBaseUrl,
    // Whether the address above was chosen or fallen back to. The app says
    // which, because "cannot reach the studio" and "nobody set an address" look
    // identical on a phone and have different fixes.
    apiBaseUrlFromEnv: apiBaseUrl !== '',
  },
};

export default config;
