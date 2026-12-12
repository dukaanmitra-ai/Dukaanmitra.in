// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";
import http from "http";
import { createApp, LeadPersistence } from "../../server";

async function startTestServer(app: ReturnType<typeof createApp>) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe("Express Lead & Standee API endpoints", () => {
  let closeServer: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (closeServer) {
      await closeServer();
      closeServer = null;
    }
  });

  it("POST /api/waitlist persists a valid lead and returns 201", async () => {
    const persistence: LeadPersistence = {
      saveWaitlistLead: vi.fn().mockResolvedValue({ id: "lead_123" }),
      saveContactInquiry: vi.fn().mockResolvedValue({ id: "inq_123" }),
      saveStandeeOrder: vi.fn().mockResolvedValue({ id: "ord_123" }),
    };

    const app = createApp({ persistence });
    const srv = await startTestServer(app);
    closeServer = srv.close;

    const res = await fetch(`${srv.baseUrl}/api/waitlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Ramesh Kumar",
        phone: "9876543210",
        shopName: "Sharma Kirana",
      }),
    });

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.id).toBe("lead_123");
    expect(persistence.saveWaitlistLead).toHaveBeenCalledWith({
      fullName: "Ramesh Kumar",
      phone: "+919876543210",
      shopName: "Sharma Kirana",
    });
  });

  it("POST /api/waitlist rejects invalid phone with 400", async () => {
    const persistence: LeadPersistence = {
      saveWaitlistLead: vi.fn(),
      saveContactInquiry: vi.fn(),
      saveStandeeOrder: vi.fn(),
    };

    const app = createApp({ persistence });
    const srv = await startTestServer(app);
    closeServer = srv.close;

    const res = await fetch(`${srv.baseUrl}/api/waitlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Ramesh",
        phone: "123",
        shopName: "Sharma Kirana",
      }),
    });

    expect(res.status).toBe(400);
    expect(persistence.saveWaitlistLead).not.toHaveBeenCalled();
  });

  it("POST /api/contact persists a valid inquiry and returns 201", async () => {
    const persistence: LeadPersistence = {
      saveWaitlistLead: vi.fn(),
      saveContactInquiry: vi.fn().mockResolvedValue({ id: "inq_999" }),
      saveStandeeOrder: vi.fn(),
    };

    const app = createApp({ persistence });
    const srv = await startTestServer(app);
    closeServer = srv.close;

    const res = await fetch(`${srv.baseUrl}/api/contact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Suresh Supermart",
        phone: "+91 9876543211",
        message: "Need help setting up WhatsApp Munim",
      }),
    });

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.id).toBe("inq_999");
    expect(persistence.saveContactInquiry).toHaveBeenCalledWith({
      name: "Suresh Supermart",
      phone: "+919876543211",
      message: "Need help setting up WhatsApp Munim",
    });
  });

  it("POST /api/standee-orders persists a valid order and returns 201", async () => {
    const persistence: LeadPersistence = {
      saveWaitlistLead: vi.fn(),
      saveContactInquiry: vi.fn(),
      saveStandeeOrder: vi.fn().mockResolvedValue({ id: "ord_777" }),
    };

    const app = createApp({ persistence });
    const srv = await startTestServer(app);
    closeServer = srv.close;

    const res = await fetch(`${srv.baseUrl}/api/standee-orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        shopName: "Sharma Kirana",
        upiId: "sharma@upi",
        phone: "9876543210",
        storeId: "store-1",
      }),
    });

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.id).toBe("ord_777");
  });

  it("enforces rate limiting and returns 429 after maxRequests", async () => {
    const persistence: LeadPersistence = {
      saveWaitlistLead: vi.fn().mockResolvedValue({ id: "lead_1" }),
      saveContactInquiry: vi.fn(),
      saveStandeeOrder: vi.fn(),
    };

    const app = createApp({
      persistence,
      rateLimit: { windowMs: 60_000, maxRequests: 2 },
    });
    const srv = await startTestServer(app);
    closeServer = srv.close;

    const payload = JSON.stringify({
      fullName: "Ramesh Kumar",
      phone: "9876543210",
      shopName: "Sharma Kirana",
    });

    const r1 = await fetch(`${srv.baseUrl}/api/waitlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
    });
    const r2 = await fetch(`${srv.baseUrl}/api/waitlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
    });
    const r3 = await fetch(`${srv.baseUrl}/api/waitlist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
    });

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r3.status).toBe(429);
  });
});
