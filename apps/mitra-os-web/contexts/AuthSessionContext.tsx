import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { onAuthStateChanged, signOut, User } from "firebase/auth";
import {
  addDoc,
  collection,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
} from "firebase/firestore";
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
          // Verify superadmin status strictly via Firestore admins/{uid}
          const adminDoc = await getDoc(doc(db, "admins", firebaseUser.uid));
          if (adminDoc.exists()) {
            setFirebaseRole({ uid: firebaseUser.uid, role: "superadmin" });
          } else {
            const merchantDoc = await getDoc(
              doc(db, "merchants", firebaseUser.uid)
            );
            if (merchantDoc.exists()) {
              const storeId = merchantDoc.data().storeId as string | undefined;
              setFirebaseRole({
                uid: firebaseUser.uid,
                role: "merchant",
                storeId,
              });
            } else if (firebaseUser.emailVerified) {
              const storeRef = await addDoc(collection(db, "stores"), {
                name: `${firebaseUser.displayName || "Merchant"}'s Retail Store`,
                ownerUid: firebaseUser.uid,
                whatsappNumber: "+91 98765 43210",
                createdAt: serverTimestamp(),
                totalSales: 45200,
                totalUdhaar: 12500,
              });
              await setDoc(doc(db, "merchants", firebaseUser.uid), {
                storeId: storeRef.id,
              });
              setFirebaseRole({
                uid: firebaseUser.uid,
                role: "merchant",
                storeId: storeRef.id,
              });

              const txs = [
                {
                  type: "sale",
                  amount: 500,
                  items: "2kg Sugar, Milk",
                  date: "Just now",
                  timestamp: Date.now(),
                },
                {
                  type: "udhaar",
                  amount: 1500,
                  items: "Flour 10kg, Cooking Oil",
                  date: "2 hours ago",
                  timestamp: Date.now() - 7200000,
                },
                {
                  type: "payment",
                  amount: 800,
                  items: "Paid old udhaar",
                  date: "Yesterday",
                  timestamp: Date.now() - 86400000,
                },
              ];
              for (const tx of txs) {
                await addDoc(
                  collection(db, "stores", storeRef.id, "transactions"),
                  tx
                );
              }

              const custs = [
                {
                  phone: "9876543210",
                  name: "Ramesh Singh",
                  totalLTV: 4500,
                  balance: 2500,
                  lastSeen: "Today",
                },
                {
                  phone: "9876543211",
                  name: "Suresh Kumar",
                  totalLTV: 1500,
                  balance: 1500,
                  lastSeen: "Yesterday",
                },
                {
                  phone: "9876543212",
                  name: "Manoj Tiwari",
                  totalLTV: 3200,
                  balance: 1200,
                  lastSeen: "2 days ago",
                },
                {
                  phone: "9876543213",
                  name: "Anita Devi",
                  totalLTV: 5400,
                  balance: 800,
                  lastSeen: "Today",
                },
              ];
              for (const cust of custs) {
                await addDoc(
                  collection(db, "stores", storeRef.id, "customers"),
                  cust
                );
              }
            }
          }
        } catch (error) {
          console.error("Auth init error:", error);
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
