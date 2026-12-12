import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from "@firebase/rules-unit-testing";
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  deleteField,
} from "firebase/firestore";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const RULES_PATH = path.resolve(__dirname, "../firestore.rules");
const PROJECT_ID = "dukaanmitra-rules-test";

let testEnv;

function getFirestoreHostPort() {
  const hostEnv = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
  const [host, portStr] = hostEnv.split(":");
  return { host, port: Number(portStr) };
}

before(async () => {
  const { host, port } = getFirestoreHostPort();
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host,
      port,
      rules: fs.readFileSync(RULES_PATH, "utf8"),
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

async function seedShopAAndUsers({ userBHasShopA = false } = {}) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "users", "userA"), {
      uid: "userA",
      role: "owner",
      status: "active",
      shopId: "shopA",
    });
    await setDoc(doc(db, "users", "userB"), {
      uid: "userB",
      role: "owner",
      status: "active",
      ...(userBHasShopA ? { shopId: "shopA" } : {}),
    });
    await setDoc(doc(db, "shops", "shopA"), {
      id: "shopA",
      owner_id: "userA",
      name: "Shop A",
      phone: "9999999999",
    });
    await setDoc(doc(db, "shops", "shopA", "customers", "cust1"), {
      name: "Customer 1",
      phone: "8888888888",
    });
    await setDoc(doc(db, "shops", "shopA", "ledger", "entry1"), {
      shop_id: "shopA",
      amount: 100,
    });
    await setDoc(doc(db, "shops", "shopA", "insights", "insight1"), {
      summary: "Daily insight",
    });
    await setDoc(doc(db, "notifications", "notifA"), {
      shopId: "shopA",
      message: "Payment received",
    });
  });
}

describe("Firestore Security Rules - Shop Ownership & Multi-Tenant Isolation", () => {
  describe("/users/{userId} profile creation and shopId binding", () => {
    it("denies userB creating /users/userB with shopId set to shopA", async () => {
      const dbB = testEnv.authenticatedContext("userB").firestore();
      await assertFails(
        setDoc(doc(dbB, "users", "userB"), {
          role: "owner",
          status: "active",
          shopId: "shopA",
        })
      );
    });

    it("allows a new user to create their own /users/{uid} profile without shopId", async () => {
      const dbB = testEnv.authenticatedContext("userB").firestore();
      await assertSucceeds(
        setDoc(doc(dbB, "users", "userB"), {
          uid: "userB",
          role: "owner",
          status: "active",
        })
      );
    });

    it("denies userB updating /users/userB to set shopId to another merchant's shopA", async () => {
      await seedShopAAndUsers();
      const dbB = testEnv.authenticatedContext("userB").firestore();
      await assertFails(
        updateDoc(doc(dbB, "users", "userB"), { shopId: "shopA" })
      );
    });

    it("denies userB updating /users/userB to set shopId to a non-existent shop", async () => {
      await seedShopAAndUsers();
      const dbB = testEnv.authenticatedContext("userB").firestore();
      await assertFails(
        updateDoc(doc(dbB, "users", "userB"), { shopId: "nonexistentShop" })
      );
    });

    it("denies userB updating role or status on /users/userB", async () => {
      await seedShopAAndUsers();
      const dbB = testEnv.authenticatedContext("userB").firestore();
      await assertFails(
        updateDoc(doc(dbB, "users", "userB"), { role: "super_admin" })
      );
      await assertFails(
        updateDoc(doc(dbB, "users", "userB"), { status: "suspended" })
      );
    });

    it("allows userB to update non-sensitive profile fields like lastLogin", async () => {
      await seedShopAAndUsers();
      const dbB = testEnv.authenticatedContext("userB").firestore();
      await assertSucceeds(
        updateDoc(doc(dbB, "users", "userB"), { lastLogin: "2026-01-01T00:00:00Z" })
      );
    });

    it("denies userA from overwriting shopId once already bound", async () => {
      await seedShopAAndUsers();
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), "shops", "shopA2"), {
          id: "shopA2",
          owner_id: "userA",
          name: "Second Shop",
        });
      });

      const dbA = testEnv.authenticatedContext("userA").firestore();
      await assertFails(
        updateDoc(doc(dbA, "users", "userA"), { shopId: "shopA2" })
      );
      await assertFails(
        updateDoc(doc(dbA, "users", "userA"), { shopId: null })
      );
    });
  });

  describe("Cross-tenant isolation when userB previously had shopId: 'shopA'", () => {
    beforeEach(async () => {
      await seedShopAAndUsers({ userBHasShopA: true });
    });

    it("denies userB reading or writing /shops/shopA", async () => {
      const dbB = testEnv.authenticatedContext("userB").firestore();
      const shopRef = doc(dbB, "shops", "shopA");

      await assertFails(getDoc(shopRef));
      await assertFails(updateDoc(shopRef, { name: "Hijacked" }));
      await assertFails(deleteDoc(shopRef));
    });

    it("denies userB reading or writing /shops/shopA/customers", async () => {
      const dbB = testEnv.authenticatedContext("userB").firestore();
      const existingCustomerRef = doc(dbB, "shops", "shopA", "customers", "cust1");
      const newCustomerRef = doc(dbB, "shops", "shopA", "customers", "cust2");

      await assertFails(getDoc(existingCustomerRef));
      await assertFails(setDoc(newCustomerRef, { name: "Evil" }));
      await assertFails(updateDoc(existingCustomerRef, { name: "Tampered" }));
      await assertFails(deleteDoc(existingCustomerRef));
    });

    it("denies userB reading or writing /shops/shopA/ledger", async () => {
      const dbB = testEnv.authenticatedContext("userB").firestore();
      const existingLedgerRef = doc(dbB, "shops", "shopA", "ledger", "entry1");
      const newLedgerRef = doc(dbB, "shops", "shopA", "ledger", "entry2");

      await assertFails(getDoc(existingLedgerRef));
      await assertFails(setDoc(newLedgerRef, { shop_id: "shopA", amount: 999 }));
    });

    it("denies userB reading, writing, or deleting /shops/shopA/insights", async () => {
      const dbB = testEnv.authenticatedContext("userB").firestore();
      const insightRef = doc(dbB, "shops", "shopA", "insights", "insight1");

      await assertFails(getDoc(insightRef));
      await assertFails(setDoc(insightRef, { summary: "Fake" }));
      await assertFails(deleteDoc(insightRef));
    });

    it("denies userB reading or writing /notifications for shopA", async () => {
      const dbB = testEnv.authenticatedContext("userB").firestore();
      const notifRef = doc(dbB, "notifications", "notifA");

      await assertFails(getDoc(notifRef));
      await assertFails(updateDoc(notifRef, { message: "Tampered" }));
    });
  });

  describe("Atomic merchant onboarding batch (create-shop-form.tsx flow)", () => {
    it("allows userA to create shopA with owner_id: userA and bind /users/userA.shopId in one batch, then access all subcollections", async () => {
      // Simulate post-signup user profile created by login-form.tsx (no shopId yet)
      const dbA = testEnv.authenticatedContext("userA").firestore();
      await assertSucceeds(
        setDoc(doc(dbA, "users", "userA"), {
          uid: "userA",
          role: "owner",
          status: "active",
        })
      );

      // Simulate atomic batch from create-shop-form.tsx
      const batch = writeBatch(dbA);
      const shopRef = doc(dbA, "shops", "shopA");
      batch.set(shopRef, {
        id: "shopA",
        owner_id: "userA",
        name: "Gupta General Store",
        phone: "9876543210",
        plan: "free",
        status: "trial",
      });
      batch.set(
        doc(dbA, "users", "userA"),
        { shopId: "shopA" },
        { merge: true }
      );
      await assertSucceeds(batch.commit());

      // Seed a ledger entry, insight, and notification as system/backend for shopA
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = ctx.firestore();
        await setDoc(doc(adminDb, "shops", "shopA", "ledger", "l1"), {
          shop_id: "shopA",
          amount: 250,
        });
        await setDoc(doc(adminDb, "shops", "shopA", "insights", "ins1"), {
          summary: "Sales up 10%",
        });
        await setDoc(doc(adminDb, "notifications", "notifA"), {
          shopId: "shopA",
          message: "Welcome!",
        });
      });

      // Verify userA can access shopA and all subcollections + notifications
      const shopSnap = await assertSucceeds(getDoc(shopRef));
      assert.equal(shopSnap.data().owner_id, "userA");

      await assertSucceeds(
        setDoc(doc(dbA, "shops", "shopA", "customers", "c1"), {
          name: "Ramesh",
          phone: "9111111111",
        })
      );
      await assertSucceeds(
        getDoc(doc(dbA, "shops", "shopA", "customers", "c1"))
      );

      // Direct client ledger creation is blocked; reads of server-created entries succeed
      await assertFails(
        setDoc(doc(dbA, "shops", "shopA", "ledger", "lDirect"), {
          shop_id: "shopA",
          amount: 250,
        })
      );
      await assertSucceeds(getDoc(doc(dbA, "shops", "shopA", "ledger", "l1")));

      await assertSucceeds(
        getDoc(doc(dbA, "shops", "shopA", "insights", "ins1"))
      );
      await assertSucceeds(
        deleteDoc(doc(dbA, "shops", "shopA", "insights", "ins1"))
      );

      await assertSucceeds(getDoc(doc(dbA, "notifications", "notifA")));
    });
  });

  describe("/shops/{shopId} owner_id immutability", () => {
    it("prevents shop owner from modifying or deleting owner_id while allowing normal updates", async () => {
      await seedShopAAndUsers();
      const dbA = testEnv.authenticatedContext("userA").firestore();
      const shopRef = doc(dbA, "shops", "shopA");

      await assertSucceeds(updateDoc(shopRef, { name: "Updated Shop A" }));
      await assertFails(updateDoc(shopRef, { owner_id: "userB" }));
      await assertFails(updateDoc(shopRef, { owner_id: deleteField() }));
    });
  });

  describe("Verified shop membership (/shops/{shopId}/members/{uid})", () => {
    it("allows active verified members to access shop and subcollections, denies inactive members and non-owner member writes", async () => {
      await seedShopAAndUsers();
      const dbA = testEnv.authenticatedContext("userA").firestore();
      const dbB = testEnv.authenticatedContext("userB").firestore();
      const dbStaff = testEnv.authenticatedContext("staffUser").firestore();
      const dbInactive = testEnv.authenticatedContext("inactiveStaff").firestore();

      // Non-owner cannot self-register as a shop member
      await assertFails(
        setDoc(doc(dbB, "shops", "shopA", "members", "userB"), {
          status: "active",
          role: "staff",
        })
      );

      // Shop owner can add active and inactive members
      await assertSucceeds(
        setDoc(doc(dbA, "shops", "shopA", "members", "staffUser"), {
          status: "active",
          role: "staff",
        })
      );
      await assertSucceeds(
        setDoc(doc(dbA, "shops", "shopA", "members", "inactiveStaff"), {
          status: "inactive",
          role: "staff",
        })
      );

      // Active member can read shop, access subcollections, and read notifications,
      // but cannot update/delete the shop itself (owner-only).
      await assertSucceeds(getDoc(doc(dbStaff, "shops", "shopA")));
      await assertSucceeds(
        getDoc(doc(dbStaff, "shops", "shopA", "customers", "cust1"))
      );
      await assertFails(
        setDoc(doc(dbStaff, "shops", "shopA", "ledger", "lStaff"), {
          shop_id: "shopA",
          amount: 50,
        })
      );
      await assertSucceeds(
        getDoc(doc(dbStaff, "shops", "shopA", "ledger", "entry1"))
      );
      await assertSucceeds(
        getDoc(doc(dbStaff, "shops", "shopA", "insights", "insight1"))
      );
      await assertSucceeds(getDoc(doc(dbStaff, "notifications", "notifA")));
      await assertFails(
        updateDoc(doc(dbStaff, "shops", "shopA"), { name: "Staff Rename" })
      );

      // Inactive member is denied
      await assertFails(getDoc(doc(dbInactive, "shops", "shopA")));
      await assertFails(
        getDoc(doc(dbInactive, "shops", "shopA", "customers", "cust1"))
      );
      await assertFails(getDoc(doc(dbInactive, "notifications", "notifA")));
    });
  });

  describe("Super-admin and franchise-admin access paths", () => {
    it("preserves super_admin and franchise-scoped franchise_admin read/write access", async () => {
      await seedShopAAndUsers();
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(
          doc(db, "users", "userA"),
          { franchiseId: "franchise1" },
          { merge: true }
        );
        await setDoc(
          doc(db, "shops", "shopA"),
          { franchiseId: "franchise1" },
          { merge: true }
        );
        await setDoc(doc(db, "shops", "shopOtherFranchise"), {
          id: "shopOtherFranchise",
          owner_id: "userOther",
          franchiseId: "franchise2",
          name: "Other Franchise Shop",
        });
        await setDoc(doc(db, "users", "userOther"), {
          uid: "userOther",
          role: "owner",
          status: "active",
          franchiseId: "franchise2",
        });
        await setDoc(doc(db, "users", "superAdmin"), {
          uid: "superAdmin",
          role: "super_admin",
          status: "active",
        });
        await setDoc(doc(db, "users", "franchiseAdmin"), {
          uid: "franchiseAdmin",
          role: "franchise_admin",
          status: "active",
          franchiseId: "franchise1",
        });
      });

      const dbSuper = testEnv.authenticatedContext("superAdmin").firestore();
      const dbFranchise = testEnv
        .authenticatedContext("franchiseAdmin")
        .firestore();

      // Super admin can read/update shops, users, and read notifications
      await assertSucceeds(getDoc(doc(dbSuper, "shops", "shopA")));
      await assertSucceeds(
        updateDoc(doc(dbSuper, "shops", "shopA"), { name: "Admin Updated" })
      );
      await assertSucceeds(
        updateDoc(doc(dbSuper, "users", "userB"), {
          role: "franchise_admin",
          status: "active",
        })
      );
      await assertSucceeds(getDoc(doc(dbSuper, "notifications", "notifA")));

      // Franchise admin can read shops, customers, ledger, and users within their franchise,
      // cannot mutate shops, and cannot read shops/users from another franchise
      await assertSucceeds(getDoc(doc(dbFranchise, "shops", "shopA")));
      await assertSucceeds(
        getDoc(doc(dbFranchise, "shops", "shopA", "customers", "cust1"))
      );
      await assertSucceeds(
        getDoc(doc(dbFranchise, "shops", "shopA", "ledger", "entry1"))
      );
      await assertSucceeds(getDoc(doc(dbFranchise, "users", "userA")));
      await assertFails(
        updateDoc(doc(dbFranchise, "shops", "shopA"), { name: "No Write" })
      );
      await assertFails(
        getDoc(doc(dbFranchise, "shops", "shopOtherFranchise"))
      );
      await assertFails(getDoc(doc(dbFranchise, "users", "userOther")));
    });
  });
});
