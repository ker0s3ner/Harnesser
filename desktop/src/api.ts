import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type ProcEvent = { id: string; kind: "out" | "err" | "exit" | "memory"; data: string };
const procHandlers = new Map<string, (e: ProcEvent) => void>();
const ptyHandlers = new Map<string, (data: Uint8Array | null) => void>();
const navHandlers = new Map<string, (url: string, loading: boolean) => void>();

export const uid = () => Math.random().toString(36).slice(2, 10);

export async function initEvents() {
  await listen<ProcEvent>("proc", ({ payload }) => {
    procHandlers.get(payload.id)?.(payload);
    if (payload.kind === "exit") procHandlers.delete(payload.id);
  });
  await listen<{ id: string; data: string | null }>("pty", ({ payload }) => {
    const bytes = payload.data === null ? null : Uint8Array.from(atob(payload.data), (c) => c.charCodeAt(0));
    ptyHandlers.get(payload.id)?.(bytes);
  });
  await listen<{ id: string; url: string; loading: boolean }>("nav", ({ payload }) =>
    navHandlers.get(payload.id)?.(payload.url, payload.loading));
}

export const onProc = (id: string, fn: (e: ProcEvent) => void) => procHandlers.set(id, fn);
export const onPty = (id: string, fn: (d: Uint8Array | null) => void) => ptyHandlers.set(id, fn);
export const offPty = (id: string) => ptyHandlers.delete(id);
export const onNav = (id: string, fn: (url: string, loading: boolean) => void) => navHandlers.set(id, fn);
export { invoke };
