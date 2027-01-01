// Expo starts NWPathMonitor for its first listener, so a second listener
// can miss the initial offline state. Share the latest route only while
// the queue or a failed renewal actually needs it. No timer or probe.
type Route = { isConnected: boolean };
type Handler = (route: Route) => void;
const listeners = new Set<Handler>();
let subscription: { remove(): void } | undefined;
let current: Route | undefined;
let generation = 0;

export function observeIPhoneNetwork(listener: Handler) {
  if (!subscription) {
    const { addNetworkStateListener } = require('expo-network') as typeof import('expo-network');
    const version = ++generation;
    try {
      subscription = addNetworkStateListener(state => {
        if (version !== generation || state.isConnected == null || current?.isConnected === state.isConnected) return;
        const route = { isConnected: state.isConnected };
        current = route;
        for (const notify of listeners) notify(route);
      });
    } catch (error) {
      generation++;
      current = undefined;
      throw error;
    }
  }

  const notify: Handler = route => listener(route);
  listeners.add(notify);
  const initial = current;
  // Let the caller install the removal handle. A newer route supersedes
  // this one, even if the original value was delivered synchronously.
  if (initial) void Promise.resolve().then(() => {
    if (current === initial && listeners.has(notify)) notify(initial);
  });

  return { remove() {
    if (!listeners.delete(notify) || listeners.size) return;
    generation++;
    current = undefined;
    const previous = subscription;
    subscription = undefined;
    previous?.remove();
  } };
}
