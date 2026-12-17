/**
 * CompIntel AI - Explicit Development Sample Competitor Seeder
 *
 * Usage (opt-in only, never auto-run on server startup):
 *   npm run db:seed --workspace=server
 *
 * Populates optional sample competitor profiles clearly labeled with `isDemo: true`.
 * Never fabricates competitive events, statistics, or research evidence.
 */

import dotenv from 'dotenv';
dotenv.config();

import { PrismaClient } from '@prisma/client';

const SAMPLE_COMPETITORS = [
  {
    id: 'novastack',
    slug: 'novastack',
    name: 'NovaStack (Demo)',
    website: 'https://novastack.io',
    industry: 'Cloud Infrastructure & Enterprise AI',
    tagline: 'Sample demo competitor profile for local evaluation',
    description: 'Sample demo competitor profile illustrating cloud-native enterprise orchestration and developer platform tracking.',
    strategicFocus: ['Enterprise Cloud', 'Multi-Cloud Routing', 'Developer Platforms'],
    techStack: ['Kubernetes', 'TypeScript', 'PostgreSQL'],
    headquarters: 'San Francisco, CA',
    threatLevel: 'MEDIUM',
    threatScore: 50,
    isDemo: true
  },
  {
    id: 'cloudforge',
    slug: 'cloudforge',
    name: 'CloudForge (Demo)',
    website: 'https://cloudforge.dev',
    industry: 'CI/CD & DevSecOps Pipelines',
    tagline: 'Sample demo competitor profile for local evaluation',
    description: 'Sample demo competitor profile representing automated cloud delivery and security pipeline tooling.',
    strategicFocus: ['DevSecOps', 'Build Automation', 'Container Security'],
    techStack: ['Go', 'Rust', 'Docker'],
    headquarters: 'Austin, TX',
    threatLevel: 'MEDIUM',
    threatScore: 50,
    isDemo: true
  },
  {
    id: 'datapilot',
    slug: 'datapilot',
    name: 'DataPilot (Demo)',
    website: 'https://datapilot.ai',
    industry: 'Predictive Analytics & BI Co-pilots',
    tagline: 'Sample demo competitor profile for local evaluation',
    description: 'Sample demo competitor profile representing analytics workflow and executive intelligence tooling.',
    strategicFocus: ['Analytics Workflows', 'Data Pipelines', 'Enterprise BI'],
    techStack: ['Python', 'SQL', 'React'],
    headquarters: 'New York, NY',
    threatLevel: 'MEDIUM',
    threatScore: 50,
    isDemo: true
  }
];

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('Error: DATABASE_URL is not configured in server/.env.');
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    for (const comp of SAMPLE_COMPETITORS) {
      await prisma.competitor.upsert({
        where: { id: comp.id },
        update: {
          isDemo: true
        },
        create: comp
      });
    }
    console.log(`Seeded ${SAMPLE_COMPETITORS.length} demo competitor profile(s) (isDemo=true, 0 fabricated events).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Database seed failed:', err);
  process.exit(1);
});
