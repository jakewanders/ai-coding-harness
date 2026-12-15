import type { HarnessEvent } from '../../src/store/events.js';
import { withWriteLock } from '../../src/store/log.js';

/** Commit events and docs as they are, under the store write lock: no claim check and no screen. */
export function appendEvents(root: string, events: HarnessEvent[], docs: Array<{ rel: string; content: string }> = [], message?: string): void {
  if (events.length === 0) return;
  withWriteLock(root, (append) => append(events, docs, message));
}
