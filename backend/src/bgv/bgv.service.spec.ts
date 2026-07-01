import { ConfigService } from '@nestjs/config';
import { Prisma, Verification, VerificationStatus } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { BgvService } from './bgv.service';

/**
 * In-memory fake of the slice of PrismaService that BgvService uses. Crucially,
 * findMany/create/updateMany respect the `tenantId` in the where-clause, so this
 * test genuinely exercises tenant scoping rather than mocking it away.
 */
class FakePrisma {
  private rows: Verification[] = [];
  private seq = 0;

  verification = {
    create: async ({ data }: { data: any }): Promise<Verification> => {
      const dup = this.rows.find(
        (r) => r.tenantId === data.tenantId && r.externalId === data.externalId,
      );
      if (dup) {
        // Emulate the unique (tenantId, externalId) constraint.
        throw new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: 'test',
        });
      }
      const row: Verification = {
        id: `v${++this.seq}`,
        tenantId: data.tenantId,
        externalId: data.externalId,
        status: data.status ?? VerificationStatus.PENDING_CONSENT,
        candidate: data.candidate,
        consentToken: data.consentToken ?? null,
        consentAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      this.rows.push(row);
      return row;
    },
    findMany: async ({
      where,
    }: {
      where: { tenantId: string };
    }): Promise<Verification[]> => {
      return this.rows.filter((r) => r.tenantId === where.tenantId);
    },
    findUnique: async ({
      where,
    }: {
      where: { consentToken?: string };
    }): Promise<Verification | null> => {
      return (
        this.rows.find((r) => r.consentToken && r.consentToken === where.consentToken) ??
        null
      );
    },
    updateMany: async ({ where, data }: { where: any; data: any }) => {
      let count = 0;
      for (const r of this.rows) {
        if (
          r.id === where.id &&
          r.status === where.status &&
          r.consentToken === where.consentToken
        ) {
          Object.assign(r, data);
          count++;
        }
      }
      return { count };
    },
  };
}

function makeService(prisma: FakePrisma): BgvService {
  const audit = { record: async () => undefined } as unknown as AuditService;
  const config = {
    get: () => 'http://localhost:3000',
  } as unknown as ConfigService;
  return new BgvService(prisma as unknown as PrismaService, audit, config);
}

describe('BgvService — tenant isolation & idempotency', () => {
  it('tenant A cannot read tenant B’s verifications', async () => {
    const prisma = new FakePrisma();
    const bgv = makeService(prisma);

    await bgv.trigger('tenant-A', { externalId: 'E1', name: 'Alice' });
    await bgv.trigger('tenant-B', { externalId: 'E2', name: 'Bob' });

    const aList = await bgv.listForTenant('tenant-A');
    const bList = await bgv.listForTenant('tenant-B');

    expect(aList).toHaveLength(1);
    expect(aList[0].externalId).toBe('E1');
    // The critical assertion: A's view contains none of B's rows.
    expect(aList.some((v) => v.tenantId === 'tenant-B')).toBe(false);
    expect(bList).toHaveLength(1);
    expect(bList[0].externalId).toBe('E2');
  });

  it('two tenants may share an externalId without collision', async () => {
    const prisma = new FakePrisma();
    const bgv = makeService(prisma);

    // Same greytHR employeeId in two different companies — must not clash.
    await bgv.trigger('tenant-A', { externalId: 'SAME', name: 'A-person' });
    await bgv.trigger('tenant-B', { externalId: 'SAME', name: 'B-person' });

    expect(await bgv.listForTenant('tenant-A')).toHaveLength(1);
    expect(await bgv.listForTenant('tenant-B')).toHaveLength(1);
  });

  it('re-triggering the same employee is idempotent (no duplicate)', async () => {
    const prisma = new FakePrisma();
    const bgv = makeService(prisma);

    await bgv.trigger('tenant-A', { externalId: 'E1', name: 'Alice' });
    await bgv.trigger('tenant-A', { externalId: 'E1', name: 'Alice' }); // re-poll

    expect(await bgv.listForTenant('tenant-A')).toHaveLength(1);
  });

  it('consent advances PENDING_CONSENT -> READY and burns the token (single-use)', async () => {
    const prisma = new FakePrisma();
    const bgv = makeService(prisma);

    await bgv.trigger('tenant-A', { externalId: 'E1', name: 'Alice' });
    const [v] = await bgv.listForTenant('tenant-A');
    // Grab the token via the fake store (consentToken is masked out of listForTenant? no — it's present on the row)
    const token = v.consentToken!;
    expect(token).toBeTruthy();

    const first = await bgv.confirmConsent(token);
    expect(first).toBe('ok');
    const [after] = await bgv.listForTenant('tenant-A');
    expect(after.status).toBe(VerificationStatus.READY);
    expect(after.consentAt).toBeTruthy();

    // Single-use: replaying the same token no longer works.
    const second = await bgv.confirmConsent(token);
    expect(second).toBe('not_found');
  });
});
