import crypto from 'crypto';
import { PrismaClient, StaffRole } from '@prisma/client';
import { EventRouter } from '../events/event-router';
import { EventSource, EventType } from '../events/types';
import { getCanonicalPlan } from './plan.service';
import { signStaffToken, StaffRoleType } from '../../api/middleware/rbac.middleware';

export interface InviteStaffInput {
  name: string;
  phone: string;
  role: StaffRoleType;
}

export class StaffService {
  constructor(
    private prisma: PrismaClient,
    private eventRouter?: EventRouter
  ) {}

  private normalizePhone(phone: string): string {
    return phone.replace(/\s+/g, '').trim();
  }

  private async getMaxStaffSeats(storeId: string): Promise<{ maxSeats: number; planKey: string }> {
    const subscription = await this.prisma.subscription.findUnique({
      where: { storeId },
      include: { plan: true },
    });

    const isActive =
      subscription &&
      (subscription.status === 'ACTIVE' || subscription.status === 'TRIALING') &&
      (!subscription.currentPeriodEnd || subscription.currentPeriodEnd > new Date());

    if (isActive && subscription.plan) {
      return {
        maxSeats: subscription.plan.maxStaffSeats,
        planKey: subscription.plan.key,
      };
    }

    const basic = getCanonicalPlan('khata_basic')!;
    return {
      maxSeats: basic.maxStaffSeats,
      planKey: basic.key,
    };
  }

  async listStaff(storeId: string) {
    const [members, seatInfo] = await Promise.all([
      this.prisma.staffMember.findMany({
        where: { storeId, status: { not: 'REVOKED' } },
        orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
      }),
      this.getMaxStaffSeats(storeId),
    ]);

    return {
      staff: members,
      seatCount: members.length,
      maxSeats: seatInfo.maxSeats,
      planKey: seatInfo.planKey,
    };
  }

  async inviteStaff(storeId: string, input: InviteStaffInput) {
    const phone = this.normalizePhone(input.phone);
    const name = input.name.trim();
    if (!name || !phone) {
      throw new Error('Staff name and phone number are required');
    }

    const validRoles: StaffRoleType[] = ['OWNER', 'MANAGER', 'CASHIER', 'VIEWER'];
    if (!validRoles.includes(input.role)) {
      throw new Error(`Invalid staff role: ${input.role}`);
    }

    const [{ maxSeats, planKey }, activeCount, existing] = await Promise.all([
      this.getMaxStaffSeats(storeId),
      this.prisma.staffMember.count({
        where: { storeId, status: { in: ['ACTIVE', 'INVITED'] } },
      }),
      this.prisma.staffMember.findUnique({
        where: { storeId_phone: { storeId, phone } },
      }),
    ]);

    const alreadyOccupyingSeat =
      existing && (existing.status === 'ACTIVE' || existing.status === 'INVITED');

    if (!alreadyOccupyingSeat && activeCount >= maxSeats) {
      const err: any = new Error(
        `Seat limit reached (${activeCount}/${maxSeats} seats on ${planKey}). Upgrade your plan to invite more staff.`
      );
      err.statusCode = 402;
      err.code = 'SEAT_LIMIT_REACHED';
      throw err;
    }

    const inviteToken = crypto.randomBytes(20).toString('hex');
    const now = new Date();

    const staff = await this.prisma.staffMember.upsert({
      where: { storeId_phone: { storeId, phone } },
      update: {
        name,
        role: input.role as StaffRole,
        status: 'INVITED',
        inviteToken,
        inviteSentAt: now,
        revokedAt: null,
      },
      create: {
        storeId,
        name,
        phone,
        role: input.role as StaffRole,
        status: 'INVITED',
        inviteToken,
        inviteSentAt: now,
      },
    });

    const appBaseUrl = process.env.APP_BASE_URL || 'https://dukaanmitra.in';
    const inviteLink = `${appBaseUrl}/invite/${inviteToken}`;

    // Dispatch WhatsApp invite via WhatsAppSender queue (OUTBOUND_MESSAGE_READY)
    if (this.eventRouter) {
      const roleLabel = input.role.charAt(0) + input.role.slice(1).toLowerCase();
      await this.eventRouter.route({
        type: EventType.OUTBOUND_MESSAGE_READY,
        source: EventSource.SYSTEM,
        payload: {
          phone,
          message: `Namaste ${name}! You have been invited to join DukaanMitra as ${roleLabel}. Tap to accept your store access: ${inviteLink}`,
        },
        metadata: {
          storeId,
          staffId: staff.id,
          purpose: 'STAFF_INVITE',
        },
      });
    }

    return {
      staff,
      inviteLink,
    };
  }

  async acceptInvite(inviteToken: string, phone?: string) {
    if (!inviteToken) {
      throw new Error('Invite token is required');
    }

    const staff = await this.prisma.staffMember.findUnique({
      where: { inviteToken },
    });

    if (!staff) {
      const err: any = new Error('Invalid or expired invite link');
      err.statusCode = 404;
      throw err;
    }

    if (staff.status === 'REVOKED') {
      const err: any = new Error('This staff invitation has been revoked');
      err.statusCode = 403;
      throw err;
    }

    if (phone && this.normalizePhone(phone) !== this.normalizePhone(staff.phone)) {
      const err: any = new Error('Phone number does not match the invited staff member');
      err.statusCode = 403;
      throw err;
    }

    const updated = await this.prisma.staffMember.update({
      where: { id: staff.id },
      data: {
        status: 'ACTIVE',
        acceptedAt: new Date(),
        inviteToken: null,
      },
    });

    const token = signStaffToken({
      staffId: updated.id,
      storeId: updated.storeId,
      phone: updated.phone,
      role: updated.role as StaffRoleType,
    });

    return {
      staff: updated,
      token,
    };
  }

  async updateStaffRole(storeId: string, staffId: string, role: StaffRoleType) {
    const validRoles: StaffRoleType[] = ['OWNER', 'MANAGER', 'CASHIER', 'VIEWER'];
    if (!validRoles.includes(role)) {
      throw new Error(`Invalid staff role: ${role}`);
    }

    const existing = await this.prisma.staffMember.findFirst({
      where: { id: staffId, storeId },
    });
    if (!existing) {
      const err: any = new Error('Staff member not found');
      err.statusCode = 404;
      throw err;
    }

    return this.prisma.staffMember.update({
      where: { id: staffId },
      data: { role: role as StaffRole },
    });
  }

  async revokeStaff(storeId: string, staffId: string) {
    const existing = await this.prisma.staffMember.findFirst({
      where: { id: staffId, storeId },
    });
    if (!existing) {
      const err: any = new Error('Staff member not found');
      err.statusCode = 404;
      throw err;
    }
    if (existing.role === 'OWNER') {
      const err: any = new Error('Cannot revoke the primary store owner');
      err.statusCode = 400;
      throw err;
    }

    return this.prisma.staffMember.update({
      where: { id: staffId },
      data: {
        status: 'REVOKED',
        revokedAt: new Date(),
        inviteToken: null,
      },
    });
  }
}
