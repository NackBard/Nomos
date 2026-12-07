// A model that answers an agent through the language model API of VS Code (D-063, D-073).

export interface Cancellation { readonly isCancellationRequested: boolean; onCancellationRequested(listener: () => void): { dispose(): void } }

export interface Backend {
  /** Streams the answer; the system text goes first, the context after it. */
  send(system: string, user: string, onText: (text: string) => void, cancellation: Cancellation): Promise<void>;
}

/** A problem the person can fix (no model, no key); shown as is, without a stack. */
export class BackendError extends Error {}
