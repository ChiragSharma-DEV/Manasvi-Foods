import { createApp } from './app.js';
import { env } from './config/env.js';
import { createDbClient } from './db/client.js';
import { initializeSchema } from './db/schema.js';
import { seedDatabase } from './db/seed.js';
import { createPaymentAdapter } from './payments/index.js';
import { createNotificationAdapter } from './notifications/notificationAdapter.js';
import { createOtpAdapter } from './notifications/otpAdapter.js';

async function main(): Promise<void> {
  const db = await createDbClient();
  await initializeSchema(db);
  await seedDatabase(db);

  const paymentAdapter = createPaymentAdapter();
  const otpAdapter = createOtpAdapter();
  const notificationAdapter = createNotificationAdapter(db);
  const { app } = createApp({ db, paymentAdapter, otpAdapter, notificationAdapter });

  const server = app.listen(env.PORT, () => {
    console.log(
      `[Backend] Listening on http://localhost:${env.PORT} | DB=${db.dialect} | Payment=${paymentAdapter.providerName}`
    );
  });

  const shutdown = async () => {
    console.log('[Backend] Shutting down...');
    server.close();
    await db.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[Backend] Startup failed:', err);
  process.exit(1);
});
