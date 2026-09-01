import { NextResponse } from 'next/server';

import { analyserStatus } from '../../../../lib/analysis/service.ts';
import type { AnalyserStatus } from '../../../../lib/analysis/types.ts';

/**
 * Whether the analyser is up, and how far through warming it is.
 *
 * This answers 200 even when the analyser is not running. The page polls it to
 * decide whether to offer an upload at all, so a 500 here would take the page
 * down along with the service it is reporting on — and the answer "it is not
 * running" is a successful reading, not a server error.
 */

export const runtime = 'nodejs';

/**
 * Without this Next would prerender the GET at build time and serve a
 * readiness answer measured on a build machine, forever.
 */
export const dynamic = 'force-dynamic';

export async function GET() {
  let status: AnalyserStatus;

  try {
    status = await analyserStatus();
  } catch (cause) {
    // analyserStatus is written not to throw, so reaching this means a bug in
    // this app rather than an absent analyser. Say that, instead of quietly
    // filing our own fault under "the service is down".
    console.error('[rhythm] the readiness check itself failed:', cause);
    status = {
      reachable: false,
      state: 'down',
      detail: 'The web app could not complete its own readiness check.',
    };
  }

  return NextResponse.json(status, { headers: { 'cache-control': 'no-store' } });
}
