import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { waitForPendingWrites } from 'firebase/firestore';
import { db } from '../firebase';
import {
  flushPendingSupportNotifications,
  getPendingSupportNotificationCount,
} from '../services/supportService';

interface OfflineSyncContextValue {
  isOnline: boolean;
  pendingLedgerWrites: number;
  pendingSupportTickets: number;
  totalPendingWrites: number;
  isSyncing: boolean;
  syncStatusMessage: string | null;
  setPendingLedgerWrites: (count: number) => void;
  refreshPendingTickets: () => void;
  syncNow: () => Promise<void>;
}

const OfflineSyncContext = createContext<OfflineSyncContextValue>({
  isOnline: true,
  pendingLedgerWrites: 0,
  pendingSupportTickets: 0,
  totalPendingWrites: 0,
  isSyncing: false,
  syncStatusMessage: null,
  setPendingLedgerWrites: () => {},
  refreshPendingTickets: () => {},
  syncNow: async () => {},
});

export const OfflineSyncProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [pendingLedgerWrites, setPendingLedgerWrites] = useState<number>(0);
  const [pendingSupportTickets, setPendingSupportTickets] = useState<number>(() =>
    getPendingSupportNotificationCount()
  );
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [syncStatusMessage, setSyncStatusMessage] = useState<string | null>(null);

  const refreshPendingTickets = useCallback(() => {
    setPendingSupportTickets(getPendingSupportNotificationCount());
  }, []);

  const syncNow = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setSyncStatusMessage('Queued (Offline)');
      setTimeout(() => setSyncStatusMessage(null), 2500);
      return;
    }

    setIsSyncing(true);
    setSyncStatusMessage('Syncing...');
    try {
      await flushPendingSupportNotifications();
      refreshPendingTickets();
      if (db) {
        await Promise.race([
          waitForPendingWrites(db),
          new Promise((resolve) => setTimeout(resolve, 4000)),
        ]);
      }
      setSyncStatusMessage('Synced');
    } catch (error) {
      console.warn('Sync check warning:', error);
      setSyncStatusMessage('Retry Sync');
    } finally {
      setIsSyncing(false);
      setTimeout(() => setSyncStatusMessage(null), 2500);
    }
  }, [refreshPendingTickets]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleOnline = () => {
      setIsOnline(true);
      void syncNow();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    // Flush any pending support notifications if we start online
    if (navigator.onLine && getPendingSupportNotificationCount() > 0) {
      void flushPendingSupportNotifications().then(() => refreshPendingTickets());
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [refreshPendingTickets, syncNow]);

  const totalPendingWrites = pendingLedgerWrites + pendingSupportTickets;

  return (
    <OfflineSyncContext.Provider
      value={{
        isOnline,
        pendingLedgerWrites,
        pendingSupportTickets,
        totalPendingWrites,
        isSyncing,
        syncStatusMessage,
        setPendingLedgerWrites,
        refreshPendingTickets,
        syncNow,
      }}
    >
      {children}
    </OfflineSyncContext.Provider>
  );
};

export function useOfflineSync(): OfflineSyncContextValue {
  return useContext(OfflineSyncContext);
}
