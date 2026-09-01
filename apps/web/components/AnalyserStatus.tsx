'use client';

import { useEffect, useState } from 'react';

import type { AnalyserStatus as ServiceStatus } from '../lib/analysis/types';

/**
 * Whether the rhythm analyser is up, and what to do about it when it is not.
 *
 * Written for whoever is running the machine rather than for a visitor: the
 * four states have four different remedies, and one shared "something went
 * wrong" would hide which of them applies. `down` and `failed` stay separate
 * for the same reason — the first means start the service, the second means
 * read the sentence it left behind before starting it again.
 *
 * The type from lib/analysis owns the name `AnalyserStatus`, so it is imported
 * under another one here; the component is what a page reaches for.
 */

/**
 * How long to wait before asking again. Fast while warming, because those
 * numbers are the only thing moving; slow when ready, because nothing is.
 */
const POLL_MS: Record<ServiceStatus['state'], number> = {
  warming: 2_000,
  ready: 15_000,
  // Busy is a passing state by definition — the analysis it is busy with ends.
  busy: 5_000,
  failed: 5_000,
  down: 5_000,
};

const FALLBACK_POLL_MS = 5_000;

/**
 * Poll the status route.
 *
 * Returns null until the first answer arrives. That is not the same as `down`:
 * reporting a service as absent before anyone has asked it anything would put a
 * red line on the screen for the first second of every page load.
 */
export function useAnalyserStatus(): ServiceStatus | null {
  const [status, setStatus] = useState<ServiceStatus | null>(null);

  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    const controller = new AbortController();

    async function poll(): Promise<void> {
      let next: ServiceStatus;

      try {
        const response = await fetch('/api/rhythm/status', {
          cache: 'no-store',
          signal: controller.signal,
        });
        next = (await response.json()) as ServiceStatus;
      } catch {
        if (!live) return;
        // That route answers 200 even when the analyser is not running, so a
        // failure here is this app, not the service. Saying "the analyser is
        // down" would send someone to restart a process that is fine.
        next = {
          reachable: false,
          state: 'down',
          detail: 'The page could not reach its own status route.',
        };
      }

      if (!live) return;
      setStatus(next);
      timer = window.setTimeout(() => {
        void poll();
      }, POLL_MS[next.state] ?? FALLBACK_POLL_MS);
    }

    void poll();

    return () => {
      live = false;
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  return status;
}

function seconds(value: number | undefined): string | null {
  return value === undefined ? null : `${Math.round(value)}s`;
}

/**
 * The service writes its own `detail`, and the operator-grade ones end in a
 * port number rather than a full stop. Without this the remedy that follows
 * runs straight on from the diagnosis as one unreadable line.
 */
function sentence(text: string): string {
  return /[.!?:]$/.test(text.trimEnd()) ? text.trimEnd() : `${text.trimEnd()}.`;
}

function headline(status: ServiceStatus | null): string {
  if (status === null) return 'checking';
  return {
    warming: 'warming',
    ready: 'ready',
    busy: 'busy',
    failed: 'failed',
    down: 'not running',
  }[status.state];
}

function detail(status: ServiceStatus | null): string {
  if (status === null) return 'Asking the analyser whether it is up.';

  switch (status.state) {
    case 'ready': {
      const last = status.lastAnalysisSec;
      const busy = status.busy === true ? 'It is measuring a recording right now. ' : '';
      return last === undefined
        ? `${busy}A file takes about twenty seconds to measure on this machine.`
        : `${busy}The last file took ${last.toFixed(1)}s to measure.`;
    }

    case 'warming': {
      const elapsed = seconds(status.warmupElapsedSec);
      const expected = seconds(status.warmupExpectedSec);
      const progress =
        elapsed !== null && expected !== null
          ? `${elapsed} of about ${expected}. `
          : elapsed !== null
            ? `${elapsed} so far. `
            : '';
      // Not a guess about the endpoint's behaviour: /analyze answers 503 while
      // the models are loading, so an upload now really is refused.
      return `${progress}It loads its models once per start and refuses uploads until that finishes.`;
    }

    // Reachable via a refused upload rather than /readyz, which reports busy as
    // a flag beside `ready`. Nothing is wrong here, so the remedy is to wait,
    // not to go and restart anything.
    case 'busy':
      return 'It is measuring another recording. One at a time, because this machine has two cores.';

    case 'failed':
      return `${sentence(status.detail ?? 'The analyser did not say why')} It will not recover on its own; restart the service.`;

    case 'down':
      return `${sentence(status.detail ?? 'Nothing answered')} Start the rhythm service — this line changes on its own when it does.`;
  }
}

export function AnalyserStatus({ status }: { status: ServiceStatus | null }) {
  return (
    <div
      className="analyser"
      data-state={status?.state ?? 'checking'}
      role="status"
      aria-live="polite"
    >
      <span className="analyser-mark data">Analyser · {headline(status)}</span>
      <span className="analyser-detail">{detail(status)}</span>
    </div>
  );
}
