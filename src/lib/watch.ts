import {
  onSnapshot,
  type DocumentReference,
  type DocumentSnapshot,
  type Query,
  type QuerySnapshot,
} from "firebase/firestore";

/** Waits before listening again after an error, longer each time. */
const BACKOFF_MS = [2000, 5000, 10_000, 30_000];

/**
 * onSnapshot that keeps listening. A Firestore listener that hits an error stops for good, and
 * the page would quietly stop updating until a reload. This one listens again after a pause.
 * Returns a function that stops it.
 */
function keepWatching<T>(listen: (next: (snap: T) => void, fail: (e: Error) => void) => () => void, next: (snap: T) => void): () => void {
  let stopped = false;
  let attempt = 0;
  let unsubscribe: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const start = () => {
    unsubscribe = listen(
      (snap) => {
        attempt = 0;
        next(snap);
      },
      (e) => {
        if (stopped) return;
        console.warn("Firestore listener stopped, listening again", e);
        unsubscribe = null;
        const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
        attempt++;
        timer = setTimeout(start, wait);
      }
    );
  };
  start();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    unsubscribe?.();
  };
}

export function watchQuery<T>(q: Query<T>, next: (snap: QuerySnapshot<T>) => void): () => void {
  return keepWatching<QuerySnapshot<T>>((onNext, onError) => onSnapshot(q, onNext, onError), next);
}

export function watchDoc<T>(ref: DocumentReference<T>, next: (snap: DocumentSnapshot<T>) => void): () => void {
  return keepWatching<DocumentSnapshot<T>>((onNext, onError) => onSnapshot(ref, onNext, onError), next);
}
