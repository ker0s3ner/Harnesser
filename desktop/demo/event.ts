// Stands in for Tauri's events in the web demo.
type Handler = (e: { payload: any }) => void;
const handlers = new Map<string, Handler[]>();
export async function listen(name: string, fn: Handler) {
  handlers.set(name, [...(handlers.get(name) ?? []), fn]);
  return () => {};
}
export const emit = (name: string, payload: any) => handlers.get(name)?.forEach((fn) => fn({ payload }));
