import { lazy, type ComponentType } from "react";

/**
 * A lazily split component whose chunk starts loading at once (in parallel with the shell) and renders
 * without a Suspense fallback once it has loaded. React.lazy suspends on its first render even for a
 * promise that has already resolved; handing it a thenable that settles synchronously lets the first
 * render after the load use the component directly, so a dialog opened right after launch (Ctrl+K) shows
 * its content in the same frame instead of a loading placeholder.
 */
export function eagerLazy<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: { default: ComponentType<P> } | undefined;
  const pending = load().then((component) => (loaded = { default: component }));
  // A failed load surfaces when the component renders (through its error boundary), not as an unhandled rejection.
  pending.catch(() => undefined);
  return lazy(() => (loaded
    ? { then: (resolve: (value: { default: ComponentType<P> }) => void) => resolve(loaded as { default: ComponentType<P> }) }
    : pending) as Promise<{ default: ComponentType<P> }>);
}
