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

async function seedFixtures() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "users", "userA"), {
      uid: "userA",
      role: "client",
      status: "active",
      shopId: "shopA",
      tenantIds: ["shopA"],
    });
    await setDoc(doc(db, "users", "userB"), {
      uid: "userB",
      role: "client",
      status: "active",
      shopId: "shopB",
      tenantIds: ["shopB"],
    });
    await setDoc(doc(db, "shops", "shopA"), {
      id: "shopA",
      owner_id: "userA",
      name: "Shop A",
      phone: "9999999999",
    });
    await setDoc(doc(db, "shops", "shopB"), {
      id: "shopB",
      owner_id: "userB",
      name: "Shop B",
      phone: "8888888888",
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
    await setDoc(doc(db, "memory_nodes", "nodeA"), {
      storeId: "shopA",
      entity: "ramesh",
      type: "customer",
    });
    await setDoc(doc(db, "memory_relations", "relA"), {
      storeId: "shopA",
      sourceId: "nodeA",
      targetId: "nodePref",
      relationship: "prefers",
    });
  });
}

describe("Firestore Security Rules - Five-Tier Custom Claims & Tenant Isolation", () => {
  describe("Hardcoded Gmail rejection & locked users/{uid} fields", () => {
    it("denies hardcoded Gmail address without super_admin custom claim", async () => {
      await seedFixtures();
      const dbGmail = testEnv
        .authenticatedContext("random-gmail-user", {
          email: "AMITSHARMA99976@gmail.com",
          email_verified: true,
        })
        .firestore();

      await assertFails(getDoc(doc(dbGmail, "shops", "shopA")));
      await assertFails(deleteDoc(doc(dbGmail, "shops", "shopA")));
      await assertFails(updateDoc(doc(dbGmail, "users", "userB"), { role: "super_admin" }));
    });

    it("denies client creating /users/{uid} with shopId, non-client role, or sessionRevokedAt", async () => {
      const dbNew = testEnv.authenticatedContext("newUser", { role: "client" }).firestore();

      await assertFails(
        setDoc(doc(dbNew, "users", "newUser"), {
          uid: "newUser",
          role: "client",
          status: "active",
          shopId: "shopA",
        })
      );
      await assertFails(
        setDoc(doc(dbNew, "users", "newUser"), {
          uid: "newUser",
          role: "super_admin",
          status: "active",
        })
      );
      await assertFails(
        setDoc(doc(dbNew, "users", "newUser"), {
          uid: "newUser",
          role: "client",
          status: "active",
          sessionRevokedAt: 0,
        })
      );
      await assertSucceeds(
        setDoc(doc(dbNew, "users", "newUser"), {
          uid: "newUser",
          role: "client",
          status: "active",
        })
      );
    });

    it("denies client edits to role, status, shopId, tenantIds, territoryIds, and sessionRevokedAt", async () => {
      await seedFixtures();
      const dbA = testEnv
        .authenticatedContext("userA", { role: "client", tenantIds: ["shopA"] })
        .firestore();

      await assertFails(updateDoc(doc(dbA, "users", "userA"), { role: "super_admin" }));
      await assertFails(updateDoc(doc(dbA, "users", "userA"), { status: "suspended" }));
      await assertFails(updateDoc(doc(dbA, "users", "userA"), { shopId: "shopB" }));
      await assertFails(updateDoc(doc(dbA, "users", "userA"), { tenantIds: ["shopA", "shopB"] }));
      await assertFails(updateDoc(doc(dbA, "users", "userA"), { territoryIds: ["west"] }));
      await assertFails(updateDoc(doc(dbA, "users", "userA"), { sessionRevokedAt: 0 }));

      // Non-sensitive profile update remains allowed
      await assertSucceeds(
        updateDoc(doc(dbA, "users", "userA"), { lastLogin: "2026-12-11T00:00:00Z" })
      );
    });
  });

  describe("Five-tier role permissions (client, finance, delivery_lead, sales_rep, super_admin)", () => {
    it("enforces tenant isolation for client and prevents direct ledger writes", async () => {
      await seedFixtures();
      const dbA = testEnv
        .authenticatedContext("userA", { role: "client", tenantIds: ["shopA"] })
        .firestore();

      await assertSucceeds(getDoc(doc(dbA, "shops", "shopA")));
      await assertSucceeds(getDoc(doc(dbA, "shops", "shopA", "ledger", "entry1")));
      await assertFails(
        setDoc(doc(dbA, "shops", "shopA", "ledger", "entryDirect"), {
          shop_id: "shopA",
          amount: 500,
        })
      );
      await assertFails(getDoc(doc(dbA, "shops", "shopB")));
      await assertFails(updateDoc(doc(dbA, "shops", "shopA"), { owner_id: "userB" }));
      await assertFails(updateDoc(doc(dbA, "shops", "shopA"), { owner_id: deleteField() }));
    });

    it("grants finance read access to ledger while blocking customer/shop/role mutations", async () => {
      await seedFixtures();
      const dbFinance = testEnv
        .authenticatedContext("finUser", { role: "finance", tenantIds: ["shopA"] })
        .firestore();

      await assertSucceeds(getDoc(doc(dbFinance, "shops", "shopA")));
      await assertSucceeds(getDoc(doc(dbFinance, "shops", "shopA", "ledger", "entry1")));
      await assertFails(getDoc(doc(dbFinance, "shops", "shopB", "ledger", "entry1")));
      await assertFails(updateDoc(doc(dbFinance, "shops", "shopA"), { name: "Tampered" }));
      await assertFails(
        setDoc(doc(dbFinance, "shops", "shopA", "customers", "c2"), { name: "No Write" })
      );
      await assertFails(updateDoc(doc(dbFinance, "users", "userA"), { role: "super_admin" }));
    });

    it("grants super_admin cross-tenant read/write and user management", async () => {
      await seedFixtures();
      const dbSuper = testEnv
        .authenticatedContext("superAdmin", { role: "super_admin" })
        .firestore();

      await assertSucceeds(getDoc(doc(dbSuper, "shops", "shopA")));
      await assertSucceeds(getDoc(doc(dbSuper, "shops", "shopB")));
      await assertSucceeds(updateDoc(doc(dbSuper, "shops", "shopA"), { name: "Admin Updated" }));
      await assertSucceeds(updateDoc(doc(dbSuper, "users", "userB"), { role: "sales_rep" }));
    });
  });

  describe("memory_nodes and memory_relations tenant isolation", () => {
    it("allows store members and super_admin to write own memory_nodes/relations, blocks cross-tenant and finance writes", async () => {
      await seedFixtures();
      const dbA = testEnv
        .authenticatedContext("userA", { role: "client", tenantIds: ["shopA"] })
        .firestore();
      const dbB = testEnv
        .authenticatedContext("userB", { role: "client", tenantIds: ["shopB"] })
        .firestore();
      const dbFinance = testEnv
        .authenticatedContext("finUser", { role: "finance", tenantIds: ["shopA"] })
        .firestore();
      const dbSuper = testEnv
        .authenticatedContext("superAdmin", { role: "super_admin" })
        .firestore();

      // Store A client can create/read/update store A memory docs
      await assertSucceeds(
        setDoc(doc(dbA, "memory_nodes", "nodeA2"), { storeId: "shopA", entity: "milk" })
      );
      await assertSucceeds(getDoc(doc(dbA, "memory_nodes", "nodeA")));
      await assertSucceeds(updateDoc(doc(dbA, "memory_nodes", "nodeA"), { entity: "ramesh k" }));
      await assertSucceeds(
        setDoc(doc(dbA, "memory_relations", "relA2"), { storeId: "shopA", sourceId: "nodeA", targetId: "nodeA2" })
      );

      // Cannot reassign storeId
      await assertFails(updateDoc(doc(dbA, "memory_nodes", "nodeA"), { storeId: "shopB" }));
      await assertFails(updateDoc(doc(dbA, "memory_relations", "relA"), { storeId: "shopB" }));

      // Store B client cannot read/write store A memory docs
      await assertFails(getDoc(doc(dbB, "memory_nodes", "nodeA")));
      await assertFails(
        setDoc(doc(dbB, "memory_nodes", "injected"), { storeId: "shopA", entity: "poison" })
      );
      await assertFails(
        setDoc(doc(dbB, "memory_relations", "injectedRel"), { storeId: "shopA", sourceId: "x", targetId: "y" })
      );

      // Finance cannot create memory_nodes
      await assertFails(
        setDoc(doc(dbFinance, "memory_nodes", "finNode"), { storeId: "shopA", entity: "audit" })
      );

      // Super admin can write memory_nodes
      await assertSucceeds(
        setDoc(doc(dbSuper, "memory_nodes", "adminNode"), { storeId: "shopA", entity: "curated" })
      );
    });
  });
});
