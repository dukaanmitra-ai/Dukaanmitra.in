import { PrismaClient } from '@prisma/client';
import { seedCanonicalPlans } from '../src/core/services/plan.service';

const prisma = new PrismaClient();

async function main() {
  await seedCanonicalPlans(prisma);
  console.log('Seeded canonical DukaanMitra plans: khata_basic, merchant_pro, growth_supply');
}

main()
  .catch((err) => {
    console.error('Failed to seed plans:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
