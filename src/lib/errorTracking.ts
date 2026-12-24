import type { ErrorEvent } from '@sentry/browser';

// Rebuild the event from an allowlist. Errors and URLs may contain customer records.
export function sanitizeBrowserError(event: ErrorEvent): ErrorEvent | null {
  const exceptions = event.exception?.values;
  if (!exceptions?.length) return null;
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: 'javascript',
    level: 'error',
    environment: 'production',
    exception: {
      values: exceptions.map(({ type, stacktrace }) => ({
        type: /^(Type|Syntax|Range|Reference|URI|Eval)?Error$/.test(type ?? '') ? type : 'Error',
        value: 'Unhandled browser exception',
        stacktrace: {
          frames: (stacktrace?.frames ?? []).map(({ filename, lineno, colno }) => ({
            filename: filename?.split(/[?#]/)[0].match(/\/assets\/[\w.-]+\.js$/)?.[0] ?? 'unknown',
            lineno,
            colno,
          })),
        },
      })),
    },
  };
}

let report: ((error: unknown) => void) | undefined;

export function reportPageError(error: unknown) {
  report?.(error);
}

export async function startErrorTracking(dsn?: string): Promise<void> {
  if (!dsn?.trim()) return;
  try {
    const Sentry = await import('@sentry/browser');
    Sentry.init({
      dsn: dsn.trim(),
      sendDefaultPii: false,
      defaultIntegrations: false,
      integrations: [Sentry.globalHandlersIntegration()],
      beforeSend: sanitizeBrowserError,
    });
    report = Sentry.captureException;
  } catch {
    console.warn('Browser error reporting could not start.');
  }
}
