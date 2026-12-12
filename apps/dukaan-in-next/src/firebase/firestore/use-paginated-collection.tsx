'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Query,
  CollectionReference,
  DocumentData,
  FirestoreError,
  QueryDocumentSnapshot,
  getDocs,
  query,
  limit,
  startAfter,
} from 'firebase/firestore';
import { errorEmitter } from '@/firebase/error-emitter';
import { FirestorePermissionError } from '@/firebase/errors';
import type { WithId, InternalQuery } from './use-collection';

export const DEFAULT_PAGE_SIZE = 50;

export interface UsePaginatedCollectionResult<T> {
  data: WithId<T>[] | null;
  isLoading: boolean;
  error: FirestoreError | Error | null;
  hasNextPage: boolean;
  hasPrevPage: boolean;
  nextPage: () => void;
  prevPage: () => void;
  refresh: (resetToFirstPage?: boolean) => void;
}

type MemoizedTargetRefOrQuery =
  | ((CollectionReference<DocumentData> | Query<DocumentData>) & { __memo?: boolean })
  | null
  | undefined;

/**
 * React hook to fetch a Firestore collection or query in cursor-paginated pages
 * using getDocs, limit(pageSize), and startAfter cursor stacks.
 *
 * IMPORTANT: Memoize memoizedTargetRefOrQuery with useMemoFirebase.
 */
export function usePaginatedCollection<T = any>(
  memoizedTargetRefOrQuery: MemoizedTargetRefOrQuery,
  pageSize: number = DEFAULT_PAGE_SIZE,
): UsePaginatedCollectionResult<T> {
  const [data, setData] = useState<WithId<T>[] | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<FirestoreError | Error | null>(null);
  const [hasNextPage, setHasNextPage] = useState<boolean>(false);
  const [refreshToken, setRefreshToken] = useState<number>(0);

  const [paginationState, setPaginationState] = useState<{
    queryRef: MemoizedTargetRefOrQuery;
    cursorStack: QueryDocumentSnapshot<DocumentData>[];
  }>({
    queryRef: memoizedTargetRefOrQuery,
    cursorStack: [],
  });

  const lastVisibleDocRef = useRef<QueryDocumentSnapshot<DocumentData> | null>(null);

  if (memoizedTargetRefOrQuery && !memoizedTargetRefOrQuery.__memo) {
    throw new Error(
      memoizedTargetRefOrQuery + ' was not properly memoized using useMemoFirebase',
    );
  }

  // Ensure cursor stack is always empty immediately when the base query changes
  const effectiveCursorStack =
    paginationState.queryRef === memoizedTargetRefOrQuery
      ? paginationState.cursorStack
      : [];

  useEffect(() => {
    if (paginationState.queryRef !== memoizedTargetRefOrQuery) {
      lastVisibleDocRef.current = null;
      setPaginationState({
        queryRef: memoizedTargetRefOrQuery,
        cursorStack: [],
      });
    }
  }, [memoizedTargetRefOrQuery, paginationState.queryRef]);

  useEffect(() => {
    if (!memoizedTargetRefOrQuery) {
      setData(null);
      setIsLoading(false);
      setError(null);
      setHasNextPage(false);
      lastVisibleDocRef.current = null;
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setError(null);

    const activeCursor =
      effectiveCursorStack.length > 0
        ? effectiveCursorStack[effectiveCursorStack.length - 1]
        : null;

    const paginatedQuery = activeCursor
      ? query(memoizedTargetRefOrQuery, startAfter(activeCursor), limit(pageSize))
      : query(memoizedTargetRefOrQuery, limit(pageSize));

    getDocs(paginatedQuery)
      .then((snapshot) => {
        if (cancelled) return;

        const results: WithId<T>[] = snapshot.docs.map((doc) => ({
          ...(doc.data() as T),
          id: doc.id,
        }));

        lastVisibleDocRef.current =
          snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null;
        setData(results);
        setHasNextPage(snapshot.docs.length === pageSize);
        setError(null);
        setIsLoading(false);
      })
      .catch((err: FirestoreError) => {
        if (cancelled) return;

        if (err?.code === 'permission-denied') {
          const path: string =
            memoizedTargetRefOrQuery.type === 'collection'
              ? (memoizedTargetRefOrQuery as CollectionReference).path
              : (memoizedTargetRefOrQuery as unknown as InternalQuery)._query.path.canonicalString();

          const contextualError = new FirestorePermissionError({
            operation: 'list',
            path,
          });
          setError(contextualError);
          errorEmitter.emit('permission-error', contextualError);
        } else {
          setError(err);
        }

        setData(null);
        setHasNextPage(false);
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [memoizedTargetRefOrQuery, effectiveCursorStack, pageSize, refreshToken]);

  const hasPrevPage = effectiveCursorStack.length > 0;

  const nextPage = useCallback(() => {
    const cursor = lastVisibleDocRef.current;
    if (!hasNextPage || isLoading || !cursor) return;
    setPaginationState((prev) => {
      const baseStack =
        prev.queryRef === memoizedTargetRefOrQuery ? prev.cursorStack : [];
      return {
        queryRef: memoizedTargetRefOrQuery,
        cursorStack: [...baseStack, cursor],
      };
    });
  }, [hasNextPage, isLoading, memoizedTargetRefOrQuery]);

  const prevPage = useCallback(() => {
    if (isLoading) return;
    setPaginationState((prev) => {
      const baseStack =
        prev.queryRef === memoizedTargetRefOrQuery ? prev.cursorStack : [];
      if (baseStack.length === 0) return prev;
      return {
        queryRef: memoizedTargetRefOrQuery,
        cursorStack: baseStack.slice(0, -1),
      };
    });
  }, [isLoading, memoizedTargetRefOrQuery]);

  const refresh = useCallback(
    (resetToFirstPage: boolean = false) => {
      if (resetToFirstPage) {
        lastVisibleDocRef.current = null;
        setPaginationState({
          queryRef: memoizedTargetRefOrQuery,
          cursorStack: [],
        });
      }
      setRefreshToken((token) => token + 1);
    },
    [memoizedTargetRefOrQuery],
  );

  return {
    data,
    isLoading,
    error,
    hasNextPage,
    hasPrevPage,
    nextPage,
    prevPage,
    refresh,
  };
}
