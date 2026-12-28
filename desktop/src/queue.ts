// Messages written while a chat is busy wait here and go out in order.
import { Turn } from "./providers";

export type Queued = { text: string; files: Turn["images"]; docs?: Doc[] };
/** A non-image file, read as text and inlined into the prompt. */
export type Doc = { name: string; text: string };
const all = new Map<string, Queued[]>();
/** Chats whose queue waits for a spent plan to come back, by assistant. */
export const waiting = new Map<string, string>();

export const queueOf = (chat: string) => all.get(chat) ?? [];
export function enqueue(chat: string, item: Queued, first = false) {
  const list = all.get(chat) ?? [];
  first ? list.unshift(item) : list.push(item);
  all.set(chat, list);
}
export function take(chat: string, index = 0): Queued | undefined {
  const list = all.get(chat);
  const [item] = list?.splice(index, 1) ?? [];
  if (list && !list.length) { all.delete(chat); waiting.delete(chat); }
  return item;
}
export function forget(chat: string) { all.delete(chat); waiting.delete(chat); }
