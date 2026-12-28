import { execSync } from 'node:child_process';

export default function migrateTestDatabase() {
  execSync('pnpm exec prisma migrate deploy', { stdio: 'inherit' });
}
