import { Job } from 'bull';
import { PrismaClient } from '@prisma/client';
import axios from 'axios';
import { BaseEvent, EventType, EventStatus } from '../../core/events/types';
import { EventStore } from '../../core/events/event-store';

export class WhatsAppSender {
  private prisma: PrismaClient;
  private eventStore: EventStore;
  private apiUrl: string;
  private accessToken: string;
  private phoneNumberId: string;
  private openWaUrl: string;

  constructor(
    prisma: PrismaClient,
    eventStore: EventStore,
    apiUrl: string,
    accessToken: string,
    phoneNumberId: string,
    openWaUrl: string = process.env.OPENWA_URL || 'http://localhost:2785'
  ) {
    this.prisma = prisma;
    this.eventStore = eventStore;
    this.apiUrl = apiUrl;
    this.accessToken = accessToken;
    this.phoneNumberId = phoneNumberId;
    this.openWaUrl = openWaUrl.replace(/\/+$/, '');
  }

  async process(job: Job<BaseEvent>): Promise<void> {
    const event = job.data;

    if (event.type !== EventType.OUTBOUND_MESSAGE_READY) {
      return;
    }

    const { phone, message } = event.payload;
    const channel = event.metadata?.channel;
    const session = event.metadata?.session || 'default';

    try {
      let messageId: string;

      if (channel === 'OPENWA') {
        const chatId = phone.includes('@c.us') ? phone : `${phone.replace(/\+/g, '')}@c.us`;
        const response = await axios.post(`${this.openWaUrl}/api/sendText`, {
          chatId,
          text: message,
          session,
        });
        messageId = response.data?.id;
        if (!messageId) {
          throw new Error('OpenWA gateway did not return a provider message ID');
        }
      } else {
        const response = await axios.post(
          `${this.apiUrl}/${this.phoneNumberId}/messages`,
          {
            messaging_product: 'whatsapp',
            to: phone,
            type: 'text',
            text: {
              body: message,
            },
          },
          {
            headers: {
              'Authorization': `Bearer ${this.accessToken}`,
              'Content-Type': 'application/json',
            },
          }
        );

        messageId = response.data?.messages?.[0]?.id;
        if (!messageId) {
          throw new Error('WhatsApp Cloud API did not return a provider message ID');
        }
      }

      await this.prisma.whatsAppMessage.create({
        data: {
          messageId,
          phone,
          direction: 'OUTBOUND',
          content: message,
          contentType: 'text',
          status: 'SENT',
          eventId: event.id,
        },
      });

      if (event.id) {
        await this.eventStore.updateStatus(event.id, EventStatus.COMPLETED);
      }

      console.log(`Message sent to ${phone}: ${messageId}`);
    } catch (error) {
      console.error(
        JSON.stringify({
          level: 'error',
          component: 'WhatsAppSender',
          operation: 'process',
          phone,
          channel: channel || 'META_CLOUD_API',
          error: error instanceof Error ? error.message : String(error),
          timestamp: new Date().toISOString(),
        })
      );

      if (event.id) {
        await this.eventStore.updateStatus(event.id, EventStatus.FAILED);
      }

      throw error;
    }
  }
}
