import { expect, it, vi, beforeEach } from 'vitest';
import { reportPageError, sanitizeBrowserError, startErrorTracking } from '../src/lib/errorTracking';

const init = vi.hoisted(() => vi.fn());
const captureException = vi.hoisted(() => vi.fn());
vi.mock('@sentry/browser', () => ({
  init,
  captureException,
  globalHandlersIntegration: () => ({ name: 'GlobalHandlers' }),
}));
beforeEach(() => {
  init.mockReset();
});

it('keeps tracking off until a DSN is supplied', async () => {
  await startErrorTracking(' ');
  expect(init).not.toHaveBeenCalled();
  const error = new TypeError('test');
  reportPageError(error);
  expect(captureException).not.toHaveBeenCalled();
  await startErrorTracking(' https://public@example.invalid/1 ');
  reportPageError(error);
  expect(captureException).toHaveBeenCalledWith(error);
  expect(init).toHaveBeenCalledWith(
    expect.objectContaining({
      dsn: 'https://public@example.invalid/1',
      sendDefaultPii: false,
      defaultIntegrations: false,
      beforeSend: sanitizeBrowserError,
    }),
  );
});

it('retains bundle coordinates and discards customer data and raw messages', () => {
  const result = sanitizeBrowserError({
    type: undefined,
    user: { email: 'private@example.invalid' },
    request: { url: 'https://private.invalid/' },
    breadcrumbs: [{ message: 'private' }],
    extra: { lead: 'private' },
    exception: {
      values: [
        {
          type: 'TypeError',
          value: 'private',
          stacktrace: {
            frames: [
              {
                filename: 'https://private.invalid/assets/main-a12.js?private',
                lineno: 8,
                colno: 4,
                vars: { x: 'private' },
              },
              { filename: '/client/private' },
            ],
          },
        },
        { type: 'private' },
      ],
    },
  });
  expect(JSON.stringify(result)).not.toContain('private');
  expect(result?.exception?.values?.[0]).toMatchObject({
    type: 'TypeError',
    stacktrace: {
      frames: [{ filename: '/assets/main-a12.js', lineno: 8, colno: 4 }, { filename: 'unknown' }],
    },
  });
  expect(sanitizeBrowserError({ type: undefined, message: 'private' })).toBeNull();
});

it('contains SDK startup failures without logging the supplied configuration', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    init.mockImplementationOnce(() => {
      throw new Error('private');
    });
    await startErrorTracking('private');
    expect(warn).toHaveBeenCalledWith('Browser error reporting could not start.');
  } finally {
    warn.mockRestore();
  }
});
