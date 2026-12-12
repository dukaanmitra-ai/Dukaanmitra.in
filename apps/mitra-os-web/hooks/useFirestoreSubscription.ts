import { useCallback, useEffect, useRef, useState } from "react";
import {
  DocumentData,
  DocumentReference,
  DocumentSnapshot,
  FirestoreError,
  Query,
  QuerySnapshot,
  onSnapshot,
} from "firebase/firestore";

export type FirestoreTarget = DocumentReference<DocumentData> | Query<DocumentData> | null;

export interface UseFirestoreSubscriptionOptions<T> {
  /** Whether the subscription should be active. Defaults to true. */
  enabled?: boolean;
  /** Initial value before the first snapshot resolves. */
  initialData: T;
  /** Maps a Firestore DocumentSnapshot or QuerySnapshot into domain data. */
  transform: (snapshot: DocumentSnapshot<DocumentData> | QuerySnapshot<DocumentData>) => T;
  /** Optional dependency key so callers can pass memoized or freshly constructed refs/queries safely. */
  key?: string;
}

export interface UseFirestoreSubscriptionResult<T> {
  data: T;
  loading: boolean;
  error: Error | null;
  retry: () => void;
}

function isDocumentReference(
  target: DocumentReference<DocumentData> | Query<DocumentData>
): target is DocumentReference<DocumentData> {
  return target.type === "document";
}

function normalizeFirestoreError(err: unknown): Error {
  if (err instanceof Error) {
    return err;
  }
  return new Error(
    typeof err === "string" ? err : "Unable to sync live data from Firestore. Please try again."
  );
}

/**
 * Subscribes to a Firestore DocumentReference or Query with a mandatory
 * onSnapshot error callback, loading/error state tracking, and a retry() trigger.
 */
export function useFirestoreSubscription<T>(
  getTarget: () => FirestoreTarget,
  options: UseFirestoreSubscriptionOptions<T>
): UseFirestoreSubscriptionResult<T> {
  const { enabled = true, initialData, transform, key } = options;

  const [data, setData] = useState<T>(initialData);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [error, setError] = useState<Error | null>(null);
  const [retryCount, setRetryCount] = useState<number>(0);

  const getTargetRef = useRef(getTarget);
  const transformRef = useRef(transform);

  useEffect(() => {
    getTargetRef.current = getTarget;
    transformRef.current = transform;
  });

  const retry = useCallback(() => {
    setError(null);
    setLoading(true);
    setRetryCount((prev) => prev + 1);
  }, []);

  useEffect(() => {
    let isActive = true;

    if (!enabled) {
      queueMicrotask(() => {
        if (!isActive) return;
        setLoading(false);
        setError(null);
      });
      return () => {
        isActive = false;
      };
    }

    let target: FirestoreTarget = null;
    try {
      target = getTargetRef.current();
    } catch (err) {
      queueMicrotask(() => {
        if (!isActive) return;
        setError(normalizeFirestoreError(err));
        setLoading(false);
      });
      return () => {
        isActive = false;
      };
    }

    if (!target) {
      queueMicrotask(() => {
        if (!isActive) return;
        setLoading(false);
        setError(null);
      });
      return () => {
        isActive = false;
      };
    }

    let settled = false;
    queueMicrotask(() => {
      if (!isActive || settled) return;
      setLoading(true);
      setError(null);
    });

    const handleNext = (snapshot: DocumentSnapshot<DocumentData> | QuerySnapshot<DocumentData>) => {
      settled = true;
      if (!isActive) return;
      try {
        const mapped = transformRef.current(snapshot);
        setData(mapped);
        setError(null);
      } catch (err) {
        setError(normalizeFirestoreError(err));
      } finally {
        setLoading(false);
      }
    };

    const handleError = (err: FirestoreError) => {
      settled = true;
      if (!isActive) return;
      setError(normalizeFirestoreError(err));
      setLoading(false);
    };

    const unsubscribe = isDocumentReference(target)
      ? onSnapshot(target, handleNext, handleError)
      : onSnapshot(target, handleNext, handleError);

    return () => {
      isActive = false;
      unsubscribe();
    };
  }, [enabled, key, retryCount]);

  return { data, loading, error, retry };
}
