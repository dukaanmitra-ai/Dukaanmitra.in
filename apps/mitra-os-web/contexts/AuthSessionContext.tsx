import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { onAuthStateChanged, signOut, User } from "firebase/auth";
import { extractClaims, isActiveStatus } from "@dukaanmitra/rbac-contract";
import { auth } from "../firebase";
import { UserRole } from "../types";

export interface AuthSessionContextValue {
  user: User | null;
  role: UserRole | null;
  loading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  logout: () => Promise<void>;
}

const AuthSessionContext = createContext<AuthSessionContextValue | undefined>(
  undefined
);

export const AuthSessionProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<UserRole | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      if (firebaseUser) {
        try {
          // Resolve 5-tier RBAC role, tenant, and status strictly from verified Firebase ID token claims
          const tokenResult = await firebaseUser.getIdTokenResult();
          const claims = extractClaims(
            tokenResult.claims as Record<string, unknown>
          );
          if (claims && isActiveStatus(claims.status)) {
            setRole({
              uid: firebaseUser.uid,
              role: claims.role,
              storeId: claims.shop_id ?? undefined,
              status: claims.status,
              emailVerified: claims.email_verified,
            });
          } else {
            setRole(null);
          }
        } catch (error) {
          console.error("Auth init error:", error);
          setRole(null);
        }
      } else {
        setRole(null);
      }
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const logout = useCallback(async (): Promise<void> => {
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Firebase signOut failed:", error);
    } finally {
      setRole(null);
      setUser(null);
    }
  }, []);

  const isAuthenticated = Boolean(user && role && isActiveStatus(role.status));
  const isAdmin = Boolean(isAuthenticated && role?.role === "super_admin");

  const value = useMemo<AuthSessionContextValue>(
    () => ({
      user,
      role,
      loading,
      isAuthenticated,
      isAdmin,
      logout,
    }),
    [user, role, loading, isAuthenticated, isAdmin, logout]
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
