// The last Jira connection test per project, kept in memory for this browser tab, so the Push to Jira tab can show
// it again without calling Jira. Opening the tab never runs a test; only the "Test the connection" button does.
// The server keeps no last result, so after a reload the tab says "Not tested yet" until someone tests again.

export interface LastTest<S> { state: S; at: string }

const store = new Map<string, LastTest<unknown>>();

export function rememberTest<S>(projectKey: string, state: S, at: Date = new Date()): void {
  store.set(projectKey, { state, at: at.toISOString() });
}

export function lastTest<S>(projectKey: string): LastTest<S> | undefined {
  return store.get(projectKey) as LastTest<S> | undefined;
}

export function forgetTests(): void { store.clear(); }

/** "Last tested at 9:41 AM" for a result from today, else with the date. */
export function testedWhen(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? `Last tested at ${time}` : `Last tested on ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} at ${time}`;
}
