import axios from 'axios';
import { PrismaClient } from '@prisma/client';

export interface PushTokenRecord {
  id: string;
  userId: string;
  role: string;
  storeId?: string;
  platform: 'android' | 'desktop' | 'web';
  token: string;
  createdAt: Date;
}

export interface PushNotificationPayload {
  token: string;
  platform: string;
  title: string;
  body: string;
  data: {
    proposalId: string;
    deepLink: string;
    actionType: string;
    storeId: string;
  };
}

export class PushService {
  private prisma?: PrismaClient;
  private memoryTokens: Map<string, PushTokenRecord> = new Map();
  private sentNotifications: PushNotificationPayload[] = [];

  constructor(prisma?: PrismaClient) {
    this.prisma = prisma;
  }

  private useDb(): boolean {
    return Boolean(this.prisma && process.env.DB_MODE !== 'memory' && process.env.DATABASE_URL);
  }

  async registerToken(input: {
    userId: string;
    role: string;
    storeId?: string;
    platform: 'android' | 'desktop' | 'web';
    token: string;
  }): Promise<PushTokenRecord> {
    if (this.useDb()) {
      try {
        const saved = await this.prisma!.devicePushToken.upsert({
          where: { token: input.token },
          update: {
            userId: input.userId,
            role: input.role,
            storeId: input.storeId || null,
            platform: input.platform,
          },
          create: {
            userId: input.userId,
            role: input.role,
            storeId: input.storeId || null,
            platform: input.platform,
            token: input.token,
          },
        });
        return {
          id: saved.id,
          userId: saved.userId,
          role: saved.role,
          storeId: saved.storeId ?? undefined,
          platform: saved.platform as 'android' | 'desktop' | 'web',
          token: saved.token,
          createdAt: saved.createdAt,
        };
      } catch (_err) {
        // fallback
      }
    }

    const existing = this.memoryTokens.get(input.token);
    const record: PushTokenRecord = {
      id: existing?.id || 'tok_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      userId: input.userId,
      role: input.role,
      storeId: input.storeId,
      platform: input.platform,
      token: input.token,
      createdAt: existing?.createdAt || new Date(),
    };
    this.memoryTokens.set(input.token, record);
    return record;
  }

  async listTokensByRole(role: string): Promise<PushTokenRecord[]> {
    if (this.useDb()) {
      try {
        const rows = await this.prisma!.devicePushToken.findMany({
          where: { role },
        });
        return rows.map((r) => ({
          id: r.id,
          userId: r.userId,
          role: r.role,
          storeId: r.storeId ?? undefined,
          platform: r.platform as 'android' | 'desktop' | 'web',
          token: r.token,
          createdAt: r.createdAt,
        }));
      } catch (_err) {
        // fallback
      }
    }
    return Array.from(this.memoryTokens.values()).filter((t) => t.role === role);
  }

  async notifyPendingApproval(proposal: {
    id: string;
    storeId: string;
    actionType: string;
    requiredRole: string;
    payload: Record<string, any>;
  }): Promise<PushNotificationPayload[]> {
    const targets = await this.listTokensByRole(proposal.requiredRole);
    const delivered: PushNotificationPayload[] = [];

    for (const device of targets) {
      const amount = proposal.payload?.amount ? ` ₹${proposal.payload.amount}` : '';
      const customer = proposal.payload?.customerName ? ` (${proposal.payload.customerName})` : '';
      const notification: PushNotificationPayload = {
        token: device.token,
        platform: device.platform,
        title: `Approval Required: ${proposal.actionType}`,
        body: `Pending approval${customer}${amount} for store ${proposal.storeId}`,
        data: {
          proposalId: proposal.id,
          deepLink: `dukaanmitra://approvals/${proposal.id}`,
          actionType: proposal.actionType,
          storeId: proposal.storeId,
        },
      };

      this.sentNotifications.push(notification);
      delivered.push(notification);

      if (process.env.FCM_SERVER_KEY && device.platform === 'android') {
        try {
          await axios.post(
            'https://fcm.googleapis.com/fcm/send',
            {
              to: device.token,
              notification: { title: notification.title, body: notification.body },
              data: notification.data,
            },
            {
              headers: {
                Authorization: `key=${process.env.FCM_SERVER_KEY}`,
                'Content-Type': 'application/json',
              },
              timeout: 5000,
            }
          );
        } catch (_err) {
          // Best-effort push delivery; never fail proposal creation
        }
      }
    }

    return delivered;
  }

  getSentNotifications(): PushNotificationPayload[] {
    return this.sentNotifications;
  }
}
