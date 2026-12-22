import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MONOREPO_ROOT = path.resolve(__dirname, '../..');
dotenv.config({ path: path.join(MONOREPO_ROOT, '.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

function resolveFromRoot(p: string): string {
  return path.isAbsolute(p) ? p : path.resolve(MONOREPO_ROOT, p);
}

const EnvSchema = z.object({
  DB_CLIENT: z.enum(['auto', 'postgres', 'sqlite']).default('auto'),
  DATABASE_URL: z.string().default('postgresql://canteen:canteen_secret@localhost:5432/canteen_db'),
  SQLITE_PATH: z.string().default(path.join(MONOREPO_ROOT, 'data/canteen.db')).transform(resolveFromRoot),
  CANTEEN_TIMEZONE: z.string().default('Asia/Kolkata'),

  PRINTER_DRIVER: z.enum(['mock', 'network']).default('mock'),
  PRINTER_PAPER_WIDTH: z.coerce.number().refine((v) => v === 58 || v === 80, {
    message: 'PRINTER_PAPER_WIDTH must be 58 or 80',
  }).default(80),
  PRINTER_HOST: z.string().default('192.168.1.200'),
  PRINTER_PORT: z.coerce.number().int().positive().default(9100),
  PRINT_OUTPUT_DIR: z.string().default(path.join(MONOREPO_ROOT, 'print-output')).transform(resolveFromRoot),
  PRINT_POLL_INTERVAL_MS: z.coerce.number().int().min(100).default(1000),
  PRINT_BASE_BACKOFF_MS: z.coerce.number().int().min(100).default(2000),
  BACKEND_URL: z.string().default('http://127.0.0.1:4000'),
  PRINT_AGENT_KEY: z.string().default('mf_pa_dev_key_1'),
  PRINT_AGENT_TENANT_ID: z.string().default(''),
});

export const printEnv = EnvSchema.parse(process.env);
