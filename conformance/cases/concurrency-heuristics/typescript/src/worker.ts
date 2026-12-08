export let sharedCounter = 0;

export async function blockingAsync(fs: { readFileSync: (p: string) => string }): Promise<string> {
  return fs.readFileSync("a.txt");
}

export function fireAndForget(run: () => Promise<void>): void {
  run();
}

export async function sequentialLoop(items: string[], load: (id: string) => Promise<void>, signal?: AbortSignal): Promise<void> {
  for (const item of items) {
    await load(item);
  }
}

export function subscribeLeak(stream$: { subscribe: (fn: (v: number) => void) => { unsubscribe: () => void } }): void {
  stream$.subscribe((v) => { sharedCounter += v; });
}

export async function safeAsync(load: (s: AbortSignal) => Promise<void>, signal: AbortSignal): Promise<void> {
  await load(signal);
}
