import Constants from 'expo-constants';
import { Platform } from 'react-native';

/**
 * Which machine this app talks to, and whether that address can work here.
 *
 * The studio's API is a Next.js server on somebody's laptop. The phone running
 * this app is a different machine on the same wifi, so the address has to be
 * the laptop's LAN address and nothing else — and LAN addresses change when the
 * network does. app.config.ts reads it from MIXZEN_API_URL at dev-server start.
 *
 * The `loopback` flag is here because that one mistake accounts for most of the
 * failures this app can have. A phone asked to reach "localhost:3000" asks
 * itself, finds nothing listening, and reports a network error indistinguishable
 * from the laptop being asleep. Naming the condition up front turns a confusing
 * failure into an instruction.
 */

const LOOPBACK_HOST = /^https?:\/\/(?:localhost|127(?:\.\d+){3}|\[?::1\]?)(?::\d+)?(?:\/|$)/i;

export interface ApiTarget {
  /** No trailing slash, so paths can be appended directly. */
  readonly baseUrl: string;
  /** False means nobody set MIXZEN_API_URL and this is app.config.ts's default. */
  readonly fromEnv: boolean;
  /**
   * A loopback address on a real device. Harmless on the web target and in the
   * simulators, which share the laptop's loopback; fatal on hardware.
   */
  readonly loopback: boolean;
}

function readExtra(key: string): string | null {
  const extra: unknown = Constants.expoConfig?.extra;
  if (typeof extra !== 'object' || extra === null) return null;
  const value: unknown = (extra as Record<string, unknown>)[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

function readExtraFlag(key: string): boolean {
  const extra: unknown = Constants.expoConfig?.extra;
  if (typeof extra !== 'object' || extra === null) return false;
  return (extra as Record<string, unknown>)[key] === true;
}

function resolve(): ApiTarget {
  // Falling back here as well as in app.config.ts, because expoConfig is null
  // in a production build made without the config being read back in. A wrong
  // address gives a clear error; a crash on startup gives nothing.
  const baseUrl = (readExtra('apiBaseUrl') ?? 'http://localhost:3000').replace(/\/+$/, '');

  return {
    baseUrl,
    fromEnv: readExtraFlag('apiBaseUrlFromEnv'),
    loopback: LOOPBACK_HOST.test(baseUrl) && Platform.OS !== 'web',
  };
}

export const API_TARGET: ApiTarget = resolve();
