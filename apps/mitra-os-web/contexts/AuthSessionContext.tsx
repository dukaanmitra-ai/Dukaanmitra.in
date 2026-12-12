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
import { coreApi } from "../services/coreApi";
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
  loading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isDemo: boolean;
  startDemoSession: () => DemoSession;
  syncDemoSession: () => DemoSession | null;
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
          // Read unified `users/{uid}` profile when Firestore is configured; legacy `stores`, `merchants`, and `admins` writes are retired.
          const userDoc = db
            ? await getDoc(doc(db, "users", firebaseUser.uid))
            : null;
          const profile = userDoc?.exists() ? userDoc.data() : null;

          if (profile?.role === "super_admin" || profile?.role === "superadmin") {
            setFirebaseRole({ uid: firebaseUser.uid, role: "superadmin" });
          } else {
            const authCtx = {
              actorId: firebaseUser.uid,
              role: "STORE_OWNER" as const,
            };
            const stores = await coreApi.listStores(authCtx);
            if (stores.length > 0) {
              setFirebaseRole({
                uid: firebaseUser.uid,
                role: "merchant",
                storeId: stores[0].id,
              });
            } else if (firebaseUser.emailVerified) {
              const store = await coreApi.createStore(
                {
                  name: `${firebaseUser.displayName || "Merchant"}'s Retail Store`,
                  phone:
                    firebaseUser.phoneNumber ||
                    `+91${String(Date.now()).slice(-10)}`,
                  ownerId: firebaseUser.uid,
                  type: "retail",
                },
                authCtx
              );
              setFirebaseRole({
                uid: firebaseUser.uid,
                role: "merchant",
                storeId: store.id,
              });
            } else {
              setFirebaseRole({
                uid: firebaseUser.uid,
                role: "merchant",
                storeId: profile?.shopId as string | undefined,
              });
            }
          }
        } catch (error) {
          console.error("Unified auth init error:", error);
          setFirebaseRole(null);
        }
      } else {
        setFirebaseRole(null);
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

  const logout = useCallback(async (): Promise<void> => {
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Firebase signOut failed:", error);
    } finally {
      clearDemoSession();
      setDemoSession(null);
      setFirebaseRole(null);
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
      loading,
      isAuthenticated,
      isAdmin,
      isDemo,
      startDemoSession,
      syncDemoSession,
      logout,
    }),
    [
      user,
      demoSession,
      role,
      loading,
      isAuthenticated,
      isAdmin,
      isDemo,
      startDemoSession,
      syncDemoSession,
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
