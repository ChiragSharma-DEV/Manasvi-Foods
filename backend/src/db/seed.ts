import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { env } from '../config/env.js';
import { hashPassword, sha256Hex } from '../utils/crypto.js';
import { getCanteenDateString, nowIso } from '../utils/time.js';
import { createDbClient, DbClient } from './client.js';
import { DEFAULT_TENANT_ID, DEFAULT_TENANT_SLUG } from './migrations/001_saas_multitenant.js';
import { initializeSchema } from './schema.js';

const SAMPLE_MENU = [
  {
    name: 'Masala Dosa',
    description: 'Crispy rice crepe stuffed with spiced potato masala, served with sambar & chutney',
    category: 'South Indian',
    pricePaise: 5500,
    isAvailable: true,
    isVeg: true,
    dailyStockLimit: null as number | null,
    lowStockThreshold: 5,
    imageUrl: '/images/menu/masala-dosa.png',
  },
  {
    name: 'Idli Vada Combo',
    description: '2 steamed idlis + 1 medu vada with hot sambar and coconut chutney',
    category: 'South Indian',
    pricePaise: 4500,
    isAvailable: true,
    isVeg: true,
    dailyStockLimit: null as number | null,
    lowStockThreshold: 5,
    imageUrl: '/images/menu/idli-vada.png',
  },
  {
    name: 'Samosa Plate (2 pcs)',
    description: 'Crispy golden samosas with tamarind and mint chutneys',
    category: 'Snacks',
    pricePaise: 3000,
    isAvailable: true,
    isVeg: true,
    dailyStockLimit: 80,
    lowStockThreshold: 10,
    imageUrl: '/images/menu/samosa-plate.png',
  },
  {
    name: 'Veg Cheese Sandwich',
    description: 'Grilled sandwich with cucumber, tomato, capsicum, cheese & green chutney',
    category: 'Snacks',
    pricePaise: 5000,
    isAvailable: true,
    isVeg: true,
    dailyStockLimit: 60,
    lowStockThreshold: 8,
    imageUrl: '/images/menu/veg-cheese-sandwich.png',
  },
  {
    name: 'Paneer Tikka Roll',
    description: 'Flaky paratha wrapped around smoky paneer tikka & pickled onions',
    category: 'Rolls & Combos',
    pricePaise: 7500,
    isAvailable: true,
    isVeg: true,
    dailyStockLimit: 40,
    lowStockThreshold: 5,
    imageUrl: '/images/menu/paneer-tikka-roll.png',
  },
  {
    name: 'Veg Fried Rice + Manchurian',
    description: 'Wok-tossed veg fried rice paired with spicy veg manchurian gravy',
    category: 'Meals',
    pricePaise: 9000,
    isAvailable: true,
    isVeg: true,
    dailyStockLimit: null as number | null,
    lowStockThreshold: 5,
    imageUrl: '/images/menu/veg-fried-rice-manchurian.png',
  },
  {
    name: 'Chole Bhature',
    description: '2 fluffy bhaturas served with rich Amritsari chole & pickle',
    category: 'Meals',
    pricePaise: 8000,
    isAvailable: true,
    isVeg: true,
    dailyStockLimit: 50,
    lowStockThreshold: 6,
    imageUrl: '/images/menu/chole-bhature.png',
  },
  {
    name: 'Masala Chai',
    description: 'Freshly brewed cardamom & ginger milk tea',
    category: 'Beverages',
    pricePaise: 1500,
    isAvailable: true,
    isVeg: true,
    dailyStockLimit: null as number | null,
    lowStockThreshold: 10,
    imageUrl: '/images/menu/masala-chai.png',
  },
  {
    name: 'Cold Coffee',
    description: 'Chilled blended espresso with milk and chocolate drizzle',
    category: 'Beverages',
    pricePaise: 4500,
    isAvailable: true,
    isVeg: true,
    dailyStockLimit: 50,
    lowStockThreshold: 5,
    imageUrl: '/images/menu/cold-coffee.png',
  },
  {
    name: 'Fresh Lime Soda',
    description: 'Sparkling sweet-salted nimbu pani with mint',
    category: 'Beverages',
    pricePaise: 2500,
    isAvailable: true,
    isVeg: true,
    dailyStockLimit: null as number | null,
    lowStockThreshold: 5,
    imageUrl: '/images/menu/fresh-lime-soda.png',
  },
];

export const DEFAULT_SLOTS = [
  { label: '10:30 – 10:45 Morning Break', startTime: '10:30', endTime: '10:45', maxOrders: 40 },
  { label: '12:30 – 13:00 Lunch Rush 1', startTime: '12:30', endTime: '13:00', maxOrders: 60 },
  { label: '13:00 – 13:30 Lunch Rush 2', startTime: '13:00', endTime: '13:30', maxOrders: 60 },
  { label: '16:00 – 16:15 Evening Tea Break', startTime: '16:00', endTime: '16:15', maxOrders: 40 },
];

export async function ensureTodayPickupSlots(
  db: DbClient,
  date = getCanteenDateString(),
  tenantId = DEFAULT_TENANT_ID
): Promise<void> {
  const existing = await db.query<{ cnt: string | number }>(
    'SELECT COUNT(*) AS cnt FROM pickup_slots WHERE tenant_id = $1 AND slot_date = $2',
    [tenantId, date]
  );
  if (Number(existing.rows[0]?.cnt ?? 0) > 0) return;

  const now = nowIso();
  for (const s of DEFAULT_SLOTS) {
    await db.execute(
      `INSERT INTO pickup_slots (
         id, tenant_id, slot_date, label, start_time, end_time, max_orders, booked_count, is_active, created_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9)
       ON CONFLICT (tenant_id, slot_date, start_time, end_time) DO NOTHING`,
      [crypto.randomUUID(), tenantId, date, s.label, s.startTime, s.endTime, s.maxOrders, true, now]
    );
  }
}

export async function seedDatabase(db: DbClient): Promise<{ usersCreated: number; menuItemsCreated: number }> {
  const now = nowIso();
  let usersCreated = 0;
  let menuItemsCreated = 0;

  await db.execute(
    `INSERT INTO tenants (id, slug, name, brand_color, avg_prep_minutes, created_at, updated_at)
     VALUES ($1, $2, $3, '#D97706', 4, $4, $4)
     ON CONFLICT (id) DO NOTHING`,
    [DEFAULT_TENANT_ID, DEFAULT_TENANT_SLUG, env.CANTEEN_NAME, now]
  );

  const defaultUsers = [
    { username: 'superadmin', password: env.SUPER_ADMIN_DEFAULT_PASSWORD, role: 'SUPER_ADMIN' as const },
    { username: 'admin', password: env.ADMIN_DEFAULT_PASSWORD, role: 'OWNER' as const },
    { username: 'manager', password: env.ADMIN_DEFAULT_PASSWORD, role: 'MANAGER' as const },
    { username: 'staff', password: env.STAFF_DEFAULT_PASSWORD, role: 'STAFF' as const },
  ];

  for (const u of defaultUsers) {
    const existing = await db.query<{ id: string }>(
      'SELECT id FROM users WHERE tenant_id = $1 AND username = $2',
      [DEFAULT_TENANT_ID, u.username]
    );
    if (existing.rowCount === 0) {
      await db.execute(
        'INSERT INTO users (id, tenant_id, username, password_hash, role, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [crypto.randomUUID(), DEFAULT_TENANT_ID, u.username, hashPassword(u.password), u.role, now]
      );
      usersCreated++;
    }
  }

  // Seed default print agent key for Manasvi Foods
  const agentKeyHash = sha256Hex(env.PRINT_AGENT_DEFAULT_KEY);
  const existingAgent = await db.query<{ id: string }>(
    'SELECT id FROM print_agents WHERE tenant_id = $1 LIMIT 1',
    [DEFAULT_TENANT_ID]
  );
  if (existingAgent.rowCount === 0) {
    await db.execute(
      `INSERT INTO print_agents (id, tenant_id, name, api_key_hash, key_prefix, paper_width, last_status, is_active, created_at)
       VALUES ($1, $2, $3, $4, $5, 80, 'OFFLINE', $6, $7)`,
      [
        crypto.randomUUID(),
        DEFAULT_TENANT_ID,
        'Counter Thermal Printer #1',
        agentKeyHash,
        env.PRINT_AGENT_DEFAULT_KEY.slice(0, 10),
        true,
        now,
      ]
    );
  }

  const menuCount = await db.query<{ count: string | number }>(
    'SELECT COUNT(*) AS count FROM menu_items WHERE tenant_id = $1',
    [DEFAULT_TENANT_ID]
  );
  const existingMenuCount = Number(menuCount.rows[0]?.count ?? 0);

  if (existingMenuCount === 0) {
    for (const item of SAMPLE_MENU) {
      await db.execute(
        `INSERT INTO menu_items (
           id, tenant_id, name, description, category, price_paise, is_available,
           is_veg, daily_stock_limit, remaining_stock, low_stock_threshold, image_url, created_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          crypto.randomUUID(),
          DEFAULT_TENANT_ID,
          item.name,
          item.description,
          item.category,
          item.pricePaise,
          item.isAvailable,
          item.isVeg,
          item.dailyStockLimit,
          item.dailyStockLimit,
          item.lowStockThreshold,
          item.imageUrl ?? '',
          now,
          now,
        ]
      );
      menuItemsCreated++;
    }
  }

  await ensureTodayPickupSlots(db, getCanteenDateString(), DEFAULT_TENANT_ID);

  return { usersCreated, menuItemsCreated };
}

async function runCli(): Promise<void> {
  const db = await createDbClient();
  try {
    await initializeSchema(db);
    const result = await seedDatabase(db);
    console.log(
      `[Seed] Complete (${db.dialect}). Users added: ${result.usersCreated}, Menu items added: ${result.menuItemsCreated}`
    );
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    console.error('[Seed] Failed:', err);
    process.exit(1);
  });
}
