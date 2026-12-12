// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  deleteDoc,
  doc,
  getDoc,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";

const PROJECT_ID = "demo-dukaanmitra";
const HAS_EMULATOR = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

function getEmulatorHostAndPort(): { host: string; port: number } {
  const raw = process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080";
  const [host, portStr] = raw.split(":");
  return { host, port: Number(portStr) || 8080 };
}

describe.runIf(HAS_EMULATOR)("Firestore Security Rules (Five-Tier Custom Claims)", () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    const rulesPath = path.resolve(process.cwd(), "firestore.rules");
    const rules = readFileSync(rulesPath, "utf8");
    const { host, port } = getEmulatorHostAndPort();

    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        host,
        port,
        rules,
      },
    });
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();

    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, "users", "owner-a"), {
        uid: "owner-a",
        role: "client",
        status: "active",
        shopId: "store-a",
        tenantIds: ["store-a"],
      });
      await setDoc(doc(db, "users", "owner-b"), {
        uid: "owner-b",
        role: "client",
        status: "active",
        shopId: "store-b",
        tenantIds: ["store-b"],
      });
      await setDoc(doc(db, "shops", "store-a"), {
        id: "store-a",
        name: "Sharma Kirana",
        owner_id: "owner-a",
        phone: "+919876543210",
      });
      await setDoc(doc(db, "shops", "store-b"), {
        id: "store-b",
        name: "Verma Traders",
        owner_id: "owner-b",
        phone: "+919876543211",
      });
      await setDoc(doc(db, "shops", "store-a", "ledger", "entry-1"), {
        shop_id: "store-a",
        amount: 250,
      });
      await setDoc(doc(db, "memory_nodes", "node-store-a"), {
        storeId: "store-a",
        entity: "ramesh",
        type: "customer",
      });
      await setDoc(doc(db, "memory_relations", "rel-store-a"), {
        storeId: "store-a",
        sourceId: "node-store-a",
        targetId: "node-pref-a",
        relationship: "prefers",
        strength: 1,
      });
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  describe("Hardcoded Gmail & users/{uid} immutability", () => {
    it("denies former hardcoded personal Gmail without super_admin custom claim", async () => {
      const db = testEnv
        .authenticatedContext("random-user", {
          email: "AMITSHARMA99976@gmail.com",
          email_verified: true,
        })
        .firestore();

      await assertFails(deleteDoc(doc(db, "shops", "store-a")));
      await assertFails(getDoc(doc(db, "shops", "store-a")));
      await assertFails(
        setDoc(doc(db, "memory_nodes", "gmail-injected"), {
          storeId: "store-a",
          entity: "poison",
        }),
      );
    });

    it("denies client mutations to shopId, role, status, and sessionRevokedAt", async () => {
      const db = testEnv
        .authenticatedContext("owner-a", {
          role: "client",
          tenantIds: ["store-a"],
        })
        .firestore();

      await assertFails(updateDoc(doc(db, "users", "owner-a"), { shopId: "store-b" }));
      await assertFails(updateDoc(doc(db, "users", "owner-a"), { role: "super_admin" }));
      await assertFails(updateDoc(doc(db, "users", "owner-a"), { status: "suspended" }));
      await assertFails(updateDoc(doc(db, "users", "owner-a"), { sessionRevokedAt: 0 }));
    });
  });

  describe("Five-tier custom claims access", () => {
    it("allows super_admin custom claim across shops and memory collections", async () => {
      const db = testEnv
        .authenticatedContext("verified-super-admin", {
          role: "super_admin",
        })
        .firestore();

      await assertSucceeds(getDoc(doc(db, "shops", "store-a")));
      await assertSucceeds(deleteDoc(doc(db, "shops", "store-a")));
      await assertSucceeds(
        setDoc(doc(db, "memory_nodes", "admin-node"), {
          storeId: "store-b",
          entity: "curated",
          type: "preference",
        }),
      );
    });

    it("allows finance custom claim to read ledger while blocking mutations", async () => {
      const db = testEnv
        .authenticatedContext("finance-user", {
          role: "finance",
          tenantIds: ["store-a"],
        })
        .firestore();

      await assertSucceeds(getDoc(doc(db, "shops", "store-a", "ledger", "entry-1")));
      await assertFails(updateDoc(doc(db, "shops", "store-a"), { name: "Tampered" }));
      await assertFails(
        setDoc(doc(db, "memory_nodes", "fin-node"), {
          storeId: "store-a",
          entity: "blocked",
        }),
      );
    });
  });

  describe("memory_nodes and memory_relations ownership isolation", () => {
    it("allows verified store client to create, read, and update their own memory docs", async () => {
      const db = testEnv
        .authenticatedContext("owner-a", {
          role: "client",
          tenantIds: ["store-a"],
        })
        .firestore();

      await assertSucceeds(
        setDoc(doc(db, "memory_nodes", "node-new-a"), {
          storeId: "store-a",
          entity: "amul milk",
          type: "preference",
        }),
      );
      await assertSucceeds(getDoc(doc(db, "memory_nodes", "node-store-a")));
      await assertSucceeds(
        updateDoc(doc(db, "memory_nodes", "node-store-a"), {
          entity: "ramesh kumar",
        }),
      );
      await assertSucceeds(
        setDoc(doc(db, "memory_relations", "rel-new-a"), {
          storeId: "store-a",
          sourceId: "node-store-a",
          targetId: "node-new-a",
          relationship: "prefers",
          strength: 1,
        }),
      );
    });

    it("denies cross-tenant user from reading or writing another store's memory docs", async () => {
      const db = testEnv
        .authenticatedContext("owner-b", {
          role: "client",
          tenantIds: ["store-b"],
        })
        .firestore();

      await assertFails(
        setDoc(doc(db, "memory_nodes", "injected-node"), {
          storeId: "store-a",
          entity: "poisoned-price",
          type: "preference",
        }),
      );
      await assertFails(getDoc(doc(db, "memory_nodes", "node-store-a")));
      await assertFails(
        updateDoc(doc(db, "memory_nodes", "node-store-a"), {
          entity: "tampered",
        }),
      );
      await assertFails(
        setDoc(doc(db, "memory_relations", "injected-rel"), {
          storeId: "store-a",
          sourceId: "node-store-a",
          targetId: "injected-node",
          relationship: "prefers",
          strength: 99,
        }),
      );
    });

    it("denies reassigning storeId when updating memory_nodes or memory_relations", async () => {
      const db = testEnv
        .authenticatedContext("owner-a", {
          role: "client",
          tenantIds: ["store-a"],
        })
        .firestore();

      await assertFails(
        updateDoc(doc(db, "memory_nodes", "node-store-a"), {
          storeId: "store-b",
        }),
      );
      await assertFails(
        updateDoc(doc(db, "memory_relations", "rel-store-a"), {
          storeId: "store-b",
        }),
      );
    });
  });
});
