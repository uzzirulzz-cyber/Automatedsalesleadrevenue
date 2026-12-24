import { Component, Suspense, type ReactNode } from 'react';

import { reportPageError } from '../lib/errorTracking';

/** A stale chunk or a render error must leave the sidebar available for navigation. */
export class WorkspacePage extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    reportPageError(error);
  }

  render() {
    if (this.state.failed) {
      return (
        <section role="alert" className="pb-card p-6">
          <h2 className="text-lg font-semibold">This page could not load</h2>
          <p className="mt-2">Open another page from the sidebar or reload to get the latest version.</p>
          <button
            type="button"
            className="mt-4 rounded-lg bg-sky-400 px-4 py-2 text-slate-950"
            onClick={() => window.location.reload()}
          >
            Reload workspace
          </button>
        </section>
      );
    }
    return (
      <Suspense
        fallback={
          <p className="p-6" role="status">
            Loading page...
          </p>
        }
      >
        {this.props.children}
      </Suspense>
    );
  }
}
