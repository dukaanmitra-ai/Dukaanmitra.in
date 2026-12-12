import express from 'express';
import request from 'supertest';
import { createIntegrationRoutes } from '../src/api/routes/integration.routes';

describe('integration routes', () => {
  it('accepts and routes a valid event', async () => {
    const dispatchInternal = jest.fn().mockResolvedValue(undefined);
    const outboxService = {
      ingestEvent: jest.fn().mockResolvedValue({
        event: {
          id: 'evt_1',
          type: 'SALE_ADD',
          source: 'SYSTEM',
          payload: { amount: 450, mode: 'CASH' },
        },
        duplicate: false,
        outboxId: 'out_1',
      }),
      recordAudit: jest.fn().mockResolvedValue(undefined),
    };
    const app = express();
    app.use(express.json());
    app.use(
      '/api/integration',
      createIntegrationRoutes(
        { dispatchInternal } as any,
        outboxService as any,
        { serviceToken: 'test-service-token' }
      )
    );

    const response = await request(app)
      .post('/api/integration/events')
      .set('x-service-token', 'test-service-token')
      .set('x-actor-id', 'admin_1')
      .set('x-actor-role', 'super_admin')
      .send({
        type: 'SALE_ADD',
        payload: { amount: 450, mode: 'CASH' },
      });

    expect(response.status).toBe(202);
    expect(outboxService.ingestEvent).toHaveBeenCalledTimes(1);
    expect(dispatchInternal).toHaveBeenCalledTimes(1);
  });
});
