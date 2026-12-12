import assert from "node:assert/strict";
import nodeModule from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type { NextRequest as NextRequestType } from "next/server";

const registerHooks = (
  nodeModule as unknown as {
    registerHooks?: (hooks: {
      resolve: (
        specifier: string,
        context: unknown,
        nextResolve: (s: string, c: unknown) => unknown
      ) => unknown;
    }) => void;
  }
).registerHooks;

if (registerHooks) {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "next/server") {
        return nextResolve("next/server.js", context);
      }
      if (specifier === "./route") {
        return nextResolve("./route.ts", context);
      }
      if (specifier === "@/ai/flows/self-healing-flow") {
        return {
          url: new URL("../../../../ai/flows/self-healing-flow.ts", import.meta.url).href,
          shortCircuit: true,
        };
      }
      return nextResolve(specifier, context);
    },
  });
}

const runSelfHealingMock = mock.fn(async () => ({
  healedInteractions: 2,
  healedOutbox: 1,
}));

mock.module("@/ai/flows/self-healing-flow", {
  namedExports: {
    runSelfHealing: runSelfHealingMock,
  },
});

const { NextRequest } = (await import("next/server")) as {
  NextRequest: typeof NextRequestType;
};
const { GET } = await import("./route");

describe("GET /api/cron/self-healing", () => {
  const originalCronSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    runSelfHealingMock.mock.resetCalls();
  });

  afterEach(() => {
    if (originalCronSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = originalCronSecret;
    }
  });

  it("returns 500 when CRON_SECRET is missing", async () => {
    delete process.env.CRON_SECRET;
    const req = new NextRequest("http://127.0.0.1/api/cron/self-healing");

    const res = await GET(req);
    const body = await res.json();

    assert.equal(res.status, 500);
    assert.equal(body.success, false);
    assert.equal(runSelfHealingMock.mock.callCount(), 0);
  });

  it("returns 500 when CRON_SECRET is empty or whitespace-only", async () => {
    process.env.CRON_SECRET = "   ";
    const req = new NextRequest("http://127.0.0.1/api/cron/self-healing", {
      headers: { authorization: "Bearer    " },
    });

    const res = await GET(req);
    const body = await res.json();

    assert.equal(res.status, 500);
    assert.equal(body.success, false);
    assert.equal(runSelfHealingMock.mock.callCount(), 0);
  });

  it("returns 401 when Authorization header is missing", async () => {
    process.env.CRON_SECRET = "test-cron-secret-marker";
    const req = new NextRequest("http://127.0.0.1/api/cron/self-healing");

    const res = await GET(req);
    const body = await res.json();

    assert.equal(res.status, 401);
    assert.equal(body.success, false);
    assert.equal(runSelfHealingMock.mock.callCount(), 0);
  });

  it("returns 401 when Authorization header has wrong token or different length", async () => {
    process.env.CRON_SECRET = "test-cron-secret-marker";

    for (const header of [
      "Bearer wrong",
      "Bearer test-cron-secret-markeX",
      "Bearer test-cron-secret-markeé",
      "Bearer test-cron-secret-marker-extra",
      "Basic dGVzdDp0ZXN0",
      "test-cron-secret-marker",
    ]) {
      const req = new NextRequest("http://127.0.0.1/api/cron/self-healing", {
        headers: { authorization: header },
      });

      const res = await GET(req);
      const body = await res.json();

      assert.equal(res.status, 401, `expected 401 for header: ${header}`);
      assert.equal(body.success, false);
    }

    assert.equal(runSelfHealingMock.mock.callCount(), 0);
  });

  it("calls runSelfHealing and returns 200 when Authorization header matches CRON_SECRET", async () => {
    process.env.CRON_SECRET = "test-cron-secret-marker";
    const req = new NextRequest("http://127.0.0.1/api/cron/self-healing", {
      headers: { authorization: "Bearer test-cron-secret-marker" },
    });

    const res = await GET(req);
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.deepEqual(body, {
      success: true,
      result: { healedInteractions: 2, healedOutbox: 1 },
    });
    assert.equal(runSelfHealingMock.mock.callCount(), 1);
  });
});
