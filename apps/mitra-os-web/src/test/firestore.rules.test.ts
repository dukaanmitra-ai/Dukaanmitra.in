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

describe.runIf(HAS_EMULATOR)("Firestore Security Rules", () => {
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
      await setDoc(doc(db, "stores", "store-a"), {
        id: "store-a",
        name: "Sharma Kirana",
        ownerUid: "owner-a",
        whatsappNumber: "+919876543210",
      });
      await setDoc(doc(db, "stores", "store-b"), {
        id: "store-b",
        name: "Verma Traders",
        ownerUid: "owner-b",
        whatsappNumber: "+919876543211",
      });
      await setDoc(doc(db, "admins", "admin-doc-user"), {
        uid: "admin-doc-user",
        email: "ops@dukaanmitra.in",
        role: "superadmin",
      });
      await setDoc(doc(db, "admins", "unverified-admin-doc-user"), {
        uid: "unverified-admin-doc-user",
        email: "unverified-ops@dukaanmitra.in",
        role: "superadmin",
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
      await setDoc(doc(db, "memory_nodes", "node-demo"), {
        storeId: "demo-mode",
        entity: "demo-customer",
        type: "customer",
      });
      await setDoc(doc(db, "memory_relations", "rel-demo"), {
        storeId: "demo-mode",
        sourceId: "node-demo",
        targetId: "node-demo-target",
        relationship: "prefers",
        strength: 1,
      });
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  describe("isEmailVerified()", () => {
    it("denies store creation when email_verified is false", async () => {
      const db = testEnv
        .authenticatedContext("unverified-user", {
          email: "unverified@example.com",
          email_verified: false,
        })
        .firestore();

      await assertFails(
        setDoc(doc(db, "stores", "store-unverified"), {
          name: "Unverified Store",
          ownerUid: "unverified-user",
          whatsappNumber: "+919876543212",
        }),
      );
    });

    it("denies store creation when email_verified is absent from token", async () => {
      const db = testEnv
        .authenticatedContext("missing-claim-user", {
          email: "missing@example.com",
        })
        .firestore();

      await assertFails(
        setDoc(doc(db, "stores", "store-missing-claim"), {
          name: "Missing Claim Store",
          ownerUid: "missing-claim-user",
          whatsappNumber: "+919876543213",
        }),
      );
    });

    it("allows store creation when email_verified is true", async () => {
      const db = testEnv
        .authenticatedContext("verified-user", {
          email: "verified@example.com",
          email_verified: true,
        })
        .firestore();

      await assertSucceeds(
        setDoc(doc(db, "stores", "store-verified"), {
          name: "Verified Store",
          ownerUid: "verified-user",
          whatsappNumber: "+919876543214",
        }),
      );
    });
  });

  describe("isAdmin()", () => {
    it("denies former hardcoded personal email without admins doc or custom claim", async () => {
      const db = testEnv
        .authenticatedContext("random-user", {
          email: "AMITSHARMA99976@gmail.com",
          email_verified: true,
        })
        .firestore();

      await assertFails(deleteDoc(doc(db, "stores", "store-a")));
      await assertFails(
        setDoc(doc(db, "admins", "random-user"), {
          uid: "random-user",
          role: "superadmin",
        }),
      );
    });

    it("denies unverified user even with an admins/{uid} document", async () => {
      const db = testEnv
        .authenticatedContext("unverified-admin-doc-user", {
          email: "unverified-ops@dukaanmitra.in",
          email_verified: false,
        })
        .firestore();

      await assertFails(deleteDoc(doc(db, "stores", "store-a")));
    });

    it("denies unverified user even with an admin custom claim", async () => {
      const db = testEnv
        .authenticatedContext("unverified-claim-admin", {
          email: "claim-admin@dukaanmitra.in",
          email_verified: false,
          admin: true,
        })
        .firestore();

      await assertFails(deleteDoc(doc(db, "stores", "store-a")));
    });

    it("allows verified user with an admins/{uid} document", async () => {
      const db = testEnv
        .authenticatedContext("admin-doc-user", {
          email: "ops@dukaanmitra.in",
          email_verified: true,
        })
        .firestore();

      await assertSucceeds(deleteDoc(doc(db, "stores", "store-a")));
    });

    it("allows verified user with admin custom claim", async () => {
      const db = testEnv
        .authenticatedContext("verified-claim-admin", {
          email: "claim-admin@dukaanmitra.in",
          email_verified: true,
          admin: true,
        })
        .firestore();

      await assertSucceeds(deleteDoc(doc(db, "stores", "store-a")));
    });

    it("allows verified user with superadmin role custom claim", async () => {
      const db = testEnv
        .authenticatedContext("verified-role-admin", {
          email: "role-admin@dukaanmitra.in",
          email_verified: true,
          role: "superadmin",
        })
        .firestore();

      await assertSucceeds(deleteDoc(doc(db, "stores", "store-a")));
    });
  });

  describe("memory_nodes and memory_relations ownership isolation", () => {
    it("allows verified store owner to create, read, and update their own memory_nodes and memory_relations", async () => {
      const db = testEnv
        .authenticatedContext("owner-a", {
          email: "owner-a@example.com",
          email_verified: true,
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
      await assertSucceeds(getDoc(doc(db, "memory_relations", "rel-store-a")));
      await assertSucceeds(
        updateDoc(doc(db, "memory_relations", "rel-store-a"), {
          strength: 2,
        }),
      );
    });

    it("denies non-owner authenticated user from creating, reading, or updating another store's memory_nodes and memory_relations", async () => {
      const db = testEnv
        .authenticatedContext("owner-b", {
          email: "owner-b@example.com",
          email_verified: true,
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
      await assertFails(getDoc(doc(db, "memory_relations", "rel-store-a")));
      await assertFails(
        updateDoc(doc(db, "memory_relations", "rel-store-a"), {
          strength: 99,
        }),
      );
    });

    it("denies reassigning storeId when updating memory_nodes or memory_relations", async () => {
      const db = testEnv
        .authenticatedContext("owner-a", {
          email: "owner-a@example.com",
          email_verified: true,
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

    it("allows authenticated users to read demo-mode memory docs but denies create and update", async () => {
      const db = testEnv
        .authenticatedContext("owner-b", {
          email: "owner-b@example.com",
          email_verified: true,
        })
        .firestore();

      await assertSucceeds(getDoc(doc(db, "memory_nodes", "node-demo")));
      await assertSucceeds(getDoc(doc(db, "memory_relations", "rel-demo")));

      await assertFails(
        setDoc(doc(db, "memory_nodes", "node-demo-new"), {
          storeId: "demo-mode",
          entity: "injected",
          type: "preference",
        }),
      );
      await assertFails(
        updateDoc(doc(db, "memory_nodes", "node-demo"), {
          entity: "tampered",
        }),
      );
      await assertFails(
        setDoc(doc(db, "memory_relations", "rel-demo-new"), {
          storeId: "demo-mode",
          sourceId: "node-demo",
          targetId: "node-demo-target",
          relationship: "prefers",
          strength: 1,
        }),
      );
      await assertFails(
        updateDoc(doc(db, "memory_relations", "rel-demo"), {
          strength: 5,
        }),
      );
    });

    it("allows verified admin to create and update memory_nodes and memory_relations", async () => {
      const db = testEnv
        .authenticatedContext("verified-claim-admin", {
          email: "claim-admin@dukaanmitra.in",
          email_verified: true,
          admin: true,
        })
        .firestore();

      await assertSucceeds(
        setDoc(doc(db, "memory_nodes", "admin-demo-node"), {
          storeId: "demo-mode",
          entity: "curated-demo-item",
          type: "preference",
        }),
      );
      await assertSucceeds(
        updateDoc(doc(db, "memory_nodes", "node-store-a"), {
          entity: "admin-updated",
        }),
      );
      await assertSucceeds(
        setDoc(doc(db, "memory_relations", "admin-demo-rel"), {
          storeId: "demo-mode",
          sourceId: "node-demo",
          targetId: "admin-demo-node",
          relationship: "prefers",
          strength: 1,
        }),
      );
    });
  });
});
