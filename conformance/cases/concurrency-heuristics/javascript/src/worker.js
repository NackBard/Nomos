export let sharedCounter = 0;

export async function blockingAsync(fs) {
  return fs.readFileSync("a.txt");
}

export async function sequentialLoop(items, load, signal) {
  for (const item of items) {
    await load(item);
  }
}

export function subscribeLeak(stream$) {
  stream$.subscribe((v) => { sharedCounter += v; });
}

export async function safeAsync(load, signal) {
  await load(signal);
}
