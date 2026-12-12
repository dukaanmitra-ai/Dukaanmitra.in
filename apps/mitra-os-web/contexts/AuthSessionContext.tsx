import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { onAuthStateChanged, signOut, User } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { auth, db } from "../firebase";
import { UserRole } from "../types";
import {
  clearDemoSession,
  DemoSession,
  DEMO_AUTH_STORAGE_KEY,
  readDemoSession,
  writeDemoSession,
} from "../lib/demoSessionStorage";

export interface AuthSessionContextValue {
  user: User | null;
  demoSession: DemoSession | null;
  role: UserRole | null;
  needsShopSetup: boolean;
  loading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isDemo: boolean;
  startDemoSession: () => DemoSession;
  syncDemoSession: () => DemoSession | null;
  completeShopSetup: (storeId: string) => void;
  logout: () => Promise<void>;
}

const AuthSessionContext = createContext<AuthSessionContextValue | undefined>(
  undefined
);

export const AuthSessionProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [user, setUser] = useState<User | null>(null);
  const [firebaseRole, setFirebaseRole] = useState<UserRole | null>(null);
  const [needsShopSetup, setNeedsShopSetup] = useState<boolean>(false);
  const [demoSession, setDemoSession] = useState<DemoSession | null>(() =>
    readDemoSession()
  );
  const [loading, setLoading] = useState<boolean>(true);

  const syncDemoSession = useCallback((): DemoSession | null => {
    const validated = readDemoSession();
    setDemoSession((prev) => {
      if (!validated && !prev) return prev;
      if (
        validated &&
        prev &&
        validated.storeId === prev.storeId &&
        validated.user.uid === prev.user.uid
      ) {
        return prev;
      }
      return validated;
    });
    return validated;
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      if (firebaseUser) {
        try {
          // Verify superadmin status strictly via Firestore admins/{uid}
          const adminDoc = await getDoc(doc(db, "admins", firebaseUser.uid));
          if (adminDoc.exists()) {
            setFirebaseRole({ uid: firebaseUser.uid, role: "superadmin" });
            setNeedsShopSetup(false);
          } else {
            const merchantDoc = await getDoc(
              doc(db, "merchants", firebaseUser.uid)
            );
            if (merchantDoc.exists() && merchantDoc.data()?.storeId) {
              const storeId = merchantDoc.data().storeId as string;
              setFirebaseRole({
                uid: firebaseUser.uid,
                role: "merchant",
                storeId,
              });
              setNeedsShopSetup(false);
            } else {
              // Brand-new merchant: launch guided two-step shop setup wizard
              // instead of silently writing fake revenue/udhaar/customer records.
              setFirebaseRole({
                uid: firebaseUser.uid,
                role: "merchant",
              });
              setNeedsShopSetup(true);
            }
          }
        } catch (error) {
          console.error("Auth init error:", error);
          setFirebaseRole(null);
          setNeedsShopSetup(false);
        }
      } else {
        setFirebaseRole(null);
        setNeedsShopSetup(false);
        // Re-hydrate validated demo session if present so demo reloads never stall
        setDemoSession(readDemoSession());
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === DEMO_AUTH_STORAGE_KEY) {
        syncDemoSession();
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [syncDemoSession]);

  const startDemoSession = useCallback((): DemoSession => {
    const session = writeDemoSession();
    setDemoSession(session);
    return session;
  }, []);

  const completeShopSetup = useCallback(
    (storeId: string) => {
      if (user) {
        setFirebaseRole({ uid: user.uid, role: "merchant", storeId });
      }
      setNeedsShopSetup(false);
    },
    [user]
  );

  const logout = useCallback(async (): Promise<void> => {
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Firebase signOut failed:", error);
    } finally {
      clearDemoSession();
      setDemoSession(null);
      setFirebaseRole(null);
      setNeedsShopSetup(false);
      setUser(null);
    }
  }, []);

  const role: UserRole | null = useMemo(() => {
    if (user) {
      return firebaseRole;
    }
    if (demoSession) {
      return {
        uid: demoSession.user.uid,
        role: "merchant",
        storeId: demoSession.storeId,
      };
    }
    return null;
  }, [user, firebaseRole, demoSession]);

  // Superadmin access requires an authenticated Firebase user with verified admins/{uid} doc
  const isAdmin = Boolean(user && firebaseRole?.role === "superadmin");
  const isDemo = Boolean(!user && demoSession);
  const isAuthenticated = Boolean(user || demoSession);

  const value = useMemo<AuthSessionContextValue>(
    () => ({
      user,
      demoSession,
      role,
      needsShopSetup,
      loading,
      isAuthenticated,
      isAdmin,
      isDemo,
      startDemoSession,
      syncDemoSession,
      completeShopSetup,
      logout,
    }),
    [
      user,
      demoSession,
      role,
      needsShopSetup,
      loading,
      isAuthenticated,
      isAdmin,
      isDemo,
      startDemoSession,
      syncDemoSession,
      completeShopSetup,
      logout,
    ]
  );

  return (
    <AuthSessionContext.Provider value={value}>
      {children}
    </AuthSessionContext.Provider>
  );
};

export function useAuthSession(): AuthSessionContextValue {
  const context = useContext(AuthSessionContext);
  if (!context) {
    throw new Error(
      "useAuthSession must be used within an AuthSessionProvider"
    );
  }
  return context;
}
