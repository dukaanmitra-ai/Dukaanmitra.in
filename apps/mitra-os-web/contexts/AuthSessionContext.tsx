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
import {
  normalizeRole,
  type AccountStatus,
} from "@dukaanmitra/rbac";
import { auth, db } from "../firebase";
import { UserRole } from "../types";
import {
  clearDemoSession,
  DemoSession,
  DEMO_AUTH_STORAGE_KEY,
} from "../lib/demoSessionStorage";

export interface AuthSessionContextValue {
  user: User | null;
  demoSession: DemoSession | null;
  role: UserRole | null;
  loading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isDemo: boolean;
  startDemoSession: () => DemoSession | null;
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
  const [loading, setLoading] = useState<boolean>(true);

  const syncDemoSession = useCallback((): DemoSession | null => {
    clearDemoSession();
    return null;
  }, []);

  useEffect(() => {
    // Clear any legacy spoofable localStorage demo auth token on startup
    try {
      if (typeof window !== "undefined") {
        window.localStorage.removeItem(DEMO_AUTH_STORAGE_KEY);
      }
    } catch {
      // Ignore storage access errors in restricted contexts
    }

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      if (firebaseUser) {
        try {
          // 1. Primary source of truth: verified Firebase ID token custom claims
          const tokenResult =
            typeof firebaseUser.getIdTokenResult === "function"
              ? await firebaseUser.getIdTokenResult()
              : { claims: {} as Record<string, unknown> };
          const claims = tokenResult.claims || {};
          const claimRole = normalizeRole(claims.role);
          const claimStatus =
            claims.status === "active" ||
            claims.status === "pending" ||
            claims.status === "suspended"
              ? (claims.status as AccountStatus)
              : undefined;
          const claimShopId =
            typeof claims.shopId === "string" && claims.shopId.trim().length > 0
              ? claims.shopId.trim()
              : undefined;

          if (claimRole) {
            if (claimStatus && claimStatus !== "active") {
              setFirebaseRole(null);
            } else {
              setFirebaseRole({
                uid: firebaseUser.uid,
                role: claimRole,
                status: claimStatus ?? "active",
                storeId: claimShopId,
              });
            }
          } else {
            // 2. Rollout compatibility fallback for existing Firestore records
            //    (strictly authenticated Firebase users only; never localStorage)
            const userDoc = await getDoc(doc(db, "users", firebaseUser.uid));
            if (userDoc.exists()) {
              const userData = userDoc.data();
              const migratedRole = normalizeRole(userData.role, {
                allowLegacy: true,
              });
              const userStatus =
                userData.status === "active" ||
                userData.status === "pending" ||
                userData.status === "suspended"
                  ? (userData.status as AccountStatus)
                  : "active";
              if (migratedRole && userStatus === "active") {
                setFirebaseRole({
                  uid: firebaseUser.uid,
                  role: migratedRole,
                  status: userStatus,
                  storeId:
                    typeof userData.shopId === "string"
                      ? userData.shopId
                      : undefined,
                });
              } else {
                setFirebaseRole(null);
              }
            } else {
              const adminDoc = await getDoc(
                doc(db, "admins", firebaseUser.uid)
              );
              if (adminDoc.exists()) {
                setFirebaseRole({
                  uid: firebaseUser.uid,
                  role: "super_admin",
                  status: "active",
                });
              } else {
                const merchantDoc = await getDoc(
                  doc(db, "merchants", firebaseUser.uid)
                );
                if (merchantDoc.exists()) {
                  const storeId = merchantDoc.data().storeId as
                    | string
                    | undefined;
                  setFirebaseRole({
                    uid: firebaseUser.uid,
                    role: "client",
                    status: "active",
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
                    role: "client",
                    status: "active",
                    storeId: storeRef.id,
                  });
                } else {
                  setFirebaseRole(null);
                }
              }
            }
          }
        } catch (error) {
          console.error("Auth init error:", error);
          setFirebaseRole(null);
        }
      } else {
        setFirebaseRole(null);
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const startDemoSession = useCallback((): DemoSession | null => {
    clearDemoSession();
    return null;
  }, []);

  const logout = useCallback(async (): Promise<void> => {
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Firebase signOut failed:", error);
    } finally {
      clearDemoSession();
      setFirebaseRole(null);
      setUser(null);
    }
  }, []);

  const role: UserRole | null = user ? firebaseRole : null;
  const isAdmin = Boolean(
    user && role?.role === "super_admin" && role?.status === "active"
  );
  const isDemo = false;
  const isAuthenticated = Boolean(user && role && role.status === "active");

  const value = useMemo<AuthSessionContextValue>(
    () => ({
      user,
      demoSession: null,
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
