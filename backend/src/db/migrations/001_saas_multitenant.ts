import { DbExecutor } from '../client.js';

export const DEFAULT_TENANT_ID = 'tenant_manasvi';
export const DEFAULT_TENANT_SLUG = 'manasvi-foods';

export const migration001 = {
  version: '001',
  name: 'saas_multitenant_schema_and_rls',

  async upPostgres(tx: DbExecutor): Promise<void> {
    await tx.execute(`
      CREATE TABLE IF NOT EXISTS tenants (
        id TEXT PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        logo_url TEXT NOT NULL DEFAULT '',
        brand_color TEXT NOT NULL DEFAULT '#D97706',
        gst_number TEXT NOT NULL DEFAULT '',
        gst_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (gst_rate_bps >= 0 AND gst_rate_bps <= 2800),
        opening_hours_json TEXT NOT NULL DEFAULT '{"open":"08:00","close":"20:00"}',
        slot_rules_json TEXT NOT NULL DEFAULT '{"maxOrdersPerSlot":50}',
        avg_prep_minutes INTEGER NOT NULL DEFAULT 4,
        printer_config_json TEXT NOT NULL DEFAULT '{"paperWidth":80}',
        payment_config_encrypted TEXT,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      INSERT INTO tenants (id, slug, name, brand_color, avg_prep_minutes)
      VALUES ('tenant_manasvi', 'manasvi-foods', 'Manasvi Foods', '#D97706', 4)
      ON CONFLICT (id) DO NOTHING;

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        failed_login_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE(tenant_id, username)
      );

      ALTER TABLE users ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant_manasvi';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
      ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
      UPDATE users SET role = 'OWNER' WHERE role = 'ADMIN';
      ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('SUPER_ADMIN', 'OWNER', 'MANAGER', 'STAFF'));
      ALTER TABLE users DROP CONSTRAINT IF EXISTS users_username_key;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_tenant_username ON users(tenant_id, username);
      CREATE INDEX IF NOT EXISTS idx_users_tenant_id ON users(tenant_id);

      CREATE TABLE IF NOT EXISTS refresh_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT UNIQUE NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON refresh_tokens(user_id);

      CREATE TABLE IF NOT EXISTS students (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
        phone TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT 'Student',
        last_login_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE(tenant_id, phone)
      );
      ALTER TABLE students ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant_manasvi';
      ALTER TABLE students DROP CONSTRAINT IF EXISTS students_phone_key;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_students_tenant_phone ON students(tenant_id, phone);
      CREATE INDEX IF NOT EXISTS idx_students_tenant_id ON students(tenant_id);

      CREATE TABLE IF NOT EXISTS student_otps (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
        phone TEXT NOT NULL,
        otp_hash TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        consumed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE student_otps ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant_manasvi';
      CREATE INDEX IF NOT EXISTS idx_student_otps_phone ON student_otps(tenant_id, phone, created_at DESC);

      CREATE TABLE IF NOT EXISTS canteen_settings (
        id TEXT PRIMARY KEY,
        avg_prep_minutes INTEGER NOT NULL DEFAULT 4,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
        actor_user_id TEXT,
        actor_username TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        details_json TEXT,
        ip_address TEXT,
        request_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant_manasvi';
      CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_created ON audit_logs(tenant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);

      CREATE TABLE IF NOT EXISTS menu_items (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'Meals',
        price_paise INTEGER NOT NULL CHECK (price_paise > 0),
        is_available BOOLEAN NOT NULL DEFAULT TRUE,
        is_veg BOOLEAN NOT NULL DEFAULT TRUE,
        daily_stock_limit INTEGER,
        remaining_stock INTEGER,
        low_stock_threshold INTEGER NOT NULL DEFAULT 5,
        image_url TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant_manasvi';
      ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS is_veg BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS daily_stock_limit INTEGER;
      ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS remaining_stock INTEGER;
      ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS low_stock_threshold INTEGER NOT NULL DEFAULT 5;
      ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS image_url TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_menu_items_tenant_id ON menu_items(tenant_id);

      CREATE TABLE IF NOT EXISTS pickup_slots (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
        slot_date TEXT NOT NULL,
        label TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        max_orders INTEGER NOT NULL CHECK (max_orders > 0),
        booked_count INTEGER NOT NULL DEFAULT 0 CHECK (booked_count >= 0),
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE pickup_slots ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant_manasvi';
      ALTER TABLE pickup_slots DROP CONSTRAINT IF EXISTS pickup_slots_slot_date_start_time_end_time_key;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_pickup_slots_tenant_unique ON pickup_slots(tenant_id, slot_date, start_time, end_time);
      CREATE INDEX IF NOT EXISTS idx_pickup_slots_date ON pickup_slots(tenant_id, slot_date, start_time);

      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
        student_id TEXT REFERENCES students(id),
        student_name TEXT NOT NULL DEFAULT 'Student',
        student_phone TEXT,
        status TEXT NOT NULL CHECK (status IN ('PENDING_PAYMENT', 'PAID', 'PREPARING', 'READY', 'COLLECTED', 'CANCELLED')),
        subtotal_paise INTEGER NOT NULL DEFAULT 0,
        tax_paise INTEGER NOT NULL DEFAULT 0,
        cgst_paise INTEGER NOT NULL DEFAULT 0,
        sgst_paise INTEGER NOT NULL DEFAULT 0,
        gst_rate_bps INTEGER NOT NULL DEFAULT 0,
        total_paise INTEGER NOT NULL CHECK (total_paise >= 0),
        token_date TEXT,
        token_no INTEGER,
        pickup_slot_id TEXT REFERENCES pickup_slots(id),
        pickup_slot_label TEXT,
        estimated_ready_at TIMESTAMPTZ,
        ready_at TIMESTAMPTZ,
        cancelled_at TIMESTAMPTZ,
        cancel_reason TEXT,
        refund_status TEXT NOT NULL DEFAULT 'NONE' CHECK (refund_status IN ('NONE', 'PENDING', 'REFUNDED', 'FAILED')),
        refund_amount_paise INTEGER NOT NULL DEFAULT 0,
        gateway_refund_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        paid_at TIMESTAMPTZ,
        collected_at TIMESTAMPTZ
      );
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant_manasvi';
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS tax_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS cgst_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS sgst_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS gst_rate_bps INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_token_date_token_no_key;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_tenant_token_unique ON orders(tenant_id, token_date, token_no);
      CREATE INDEX IF NOT EXISTS idx_orders_tenant_status ON orders(tenant_id, status);
      CREATE INDEX IF NOT EXISTS idx_orders_tenant_date ON orders(tenant_id, token_date, token_no);

      CREATE TABLE IF NOT EXISTS order_items (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
        item_name TEXT NOT NULL,
        unit_price_paise INTEGER NOT NULL CHECK (unit_price_paise > 0),
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        line_total_paise INTEGER NOT NULL CHECK (line_total_paise > 0)
      );
      ALTER TABLE order_items ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant_manasvi';
      CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
      CREATE INDEX IF NOT EXISTS idx_order_items_tenant_id ON order_items(tenant_id);

      CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        gateway_order_id TEXT UNIQUE NOT NULL,
        gateway_payment_id TEXT UNIQUE,
        amount_paise INTEGER NOT NULL CHECK (amount_paise >= 0),
        currency TEXT NOT NULL DEFAULT 'INR',
        status TEXT NOT NULL CHECK (status IN ('CREATED', 'CAPTURED', 'FAILED', 'REFUNDED')),
        raw_payload TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE payments ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant_manasvi';
      ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
      ALTER TABLE payments ADD CONSTRAINT payments_status_check CHECK (status IN ('CREATED', 'CAPTURED', 'FAILED', 'REFUNDED'));
      CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments(order_id);
      CREATE INDEX IF NOT EXISTS idx_payments_tenant_id ON payments(tenant_id);

      CREATE TABLE IF NOT EXISTS daily_token_counters (
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
        token_date TEXT NOT NULL,
        last_token_no INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (tenant_id, token_date)
      );
      ALTER TABLE daily_token_counters ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant_manasvi';
      ALTER TABLE daily_token_counters DROP CONSTRAINT IF EXISTS daily_token_counters_pkey;
      ALTER TABLE daily_token_counters ADD PRIMARY KEY (tenant_id, token_date);

      CREATE TABLE IF NOT EXISTS coupons (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('ORDER', 'COLLECT')),
        token_date TEXT NOT NULL,
        token_no INTEGER NOT NULL,
        qr_code TEXT UNIQUE NOT NULL,
        printed_at TIMESTAMPTZ,
        invalidated_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE(order_id, type)
      );
      ALTER TABLE coupons ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant_manasvi';
      ALTER TABLE coupons ADD COLUMN IF NOT EXISTS invalidated_at TIMESTAMPTZ;
      CREATE INDEX IF NOT EXISTS idx_coupons_order_id ON coupons(order_id);
      CREATE INDEX IF NOT EXISTS idx_coupons_tenant_id ON coupons(tenant_id);

      CREATE TABLE IF NOT EXISTS print_jobs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        coupon_id TEXT NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
        coupon_type TEXT NOT NULL CHECK (coupon_type IN ('ORDER', 'COLLECT')),
        idempotency_key TEXT UNIQUE NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('PENDING', 'PRINTING', 'DONE', 'FAILED')),
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_error TEXT,
        printed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE print_jobs ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant_manasvi';
      CREATE INDEX IF NOT EXISTS idx_print_jobs_status_retry ON print_jobs(status, next_retry_at, created_at);
      CREATE INDEX IF NOT EXISTS idx_print_jobs_tenant_status ON print_jobs(tenant_id, status, next_retry_at);

      CREATE TABLE IF NOT EXISTS print_agents (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        api_key_hash TEXT UNIQUE NOT NULL,
        key_prefix TEXT NOT NULL,
        paper_width INTEGER NOT NULL DEFAULT 80,
        last_heartbeat_at TIMESTAMPTZ,
        last_status TEXT NOT NULL DEFAULT 'OFFLINE',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_print_agents_tenant ON print_agents(tenant_id);

      CREATE TABLE IF NOT EXISTS notification_logs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        channel TEXT NOT NULL,
        recipient TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT NOT NULL,
        provider TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE notification_logs ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'tenant_manasvi';
      CREATE INDEX IF NOT EXISTS idx_notification_logs_order_id ON notification_logs(order_id);
      CREATE INDEX IF NOT EXISTS idx_notification_logs_tenant_id ON notification_logs(tenant_id);
    `);

    const rlsTables = [
      'users',
      'students',
      'student_otps',
      'audit_logs',
      'menu_items',
      'pickup_slots',
      'orders',
      'order_items',
      'payments',
      'daily_token_counters',
      'coupons',
      'print_jobs',
      'print_agents',
      'notification_logs',
    ];

    for (const tbl of rlsTables) {
      await tx.execute(`
        ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;
        ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS tenant_isolation ON ${tbl};
        CREATE POLICY tenant_isolation ON ${tbl}
          USING (
            COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), '*') = '*'
            OR tenant_id = current_setting('app.current_tenant_id', true)
          )
          WITH CHECK (
            COALESCE(NULLIF(current_setting('app.current_tenant_id', true), ''), '*') = '*'
            OR tenant_id = current_setting('app.current_tenant_id', true)
          );
      `);
    }

    await tx.execute(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'manasvi_app') THEN
          CREATE ROLE manasvi_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
      END$$;
      GRANT USAGE ON SCHEMA public TO manasvi_app;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO manasvi_app;
    `);
  },

  sqliteSql: `
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      logo_url TEXT NOT NULL DEFAULT '',
      brand_color TEXT NOT NULL DEFAULT '#D97706',
      gst_number TEXT NOT NULL DEFAULT '',
      gst_rate_bps INTEGER NOT NULL DEFAULT 0,
      opening_hours_json TEXT NOT NULL DEFAULT '{"open":"08:00","close":"20:00"}',
      slot_rules_json TEXT NOT NULL DEFAULT '{"maxOrdersPerSlot":50}',
      avg_prep_minutes INTEGER NOT NULL DEFAULT 4,
      printer_config_json TEXT NOT NULL DEFAULT '{"paperWidth":80}',
      payment_config_encrypted TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    INSERT OR IGNORE INTO tenants (id, slug, name, brand_color, avg_prep_minutes, created_at, updated_at)
    VALUES ('tenant_manasvi', 'manasvi-foods', 'Manasvi Foods', '#D97706', 4, datetime('now'), datetime('now'));

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
      username TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN', 'OWNER', 'MANAGER', 'STAFF')),
      failed_login_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(tenant_id, username)
    );
    CREATE INDEX IF NOT EXISTS idx_users_tenant_id ON users(tenant_id);

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON refresh_tokens(user_id);

    CREATE TABLE IF NOT EXISTS students (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
      phone TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT 'Student',
      last_login_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(tenant_id, phone)
    );
    CREATE INDEX IF NOT EXISTS idx_students_tenant_id ON students(tenant_id);

    CREATE TABLE IF NOT EXISTS student_otps (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
      phone TEXT NOT NULL,
      otp_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      consumed_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_student_otps_phone ON student_otps(tenant_id, phone, created_at DESC);

    CREATE TABLE IF NOT EXISTS canteen_settings (
      id TEXT PRIMARY KEY,
      avg_prep_minutes INTEGER NOT NULL DEFAULT 4,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
      actor_user_id TEXT,
      actor_username TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details_json TEXT,
      ip_address TEXT,
      request_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_created ON audit_logs(tenant_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS menu_items (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'Meals',
      price_paise INTEGER NOT NULL CHECK (price_paise > 0),
      is_available INTEGER NOT NULL DEFAULT 1,
      is_veg INTEGER NOT NULL DEFAULT 1,
      daily_stock_limit INTEGER,
      remaining_stock INTEGER,
      low_stock_threshold INTEGER NOT NULL DEFAULT 5,
      image_url TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_menu_items_tenant_id ON menu_items(tenant_id);

    CREATE TABLE IF NOT EXISTS pickup_slots (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
      slot_date TEXT NOT NULL,
      label TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      max_orders INTEGER NOT NULL CHECK (max_orders > 0),
      booked_count INTEGER NOT NULL DEFAULT 0 CHECK (booked_count >= 0),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      UNIQUE(tenant_id, slot_date, start_time, end_time)
    );
    CREATE INDEX IF NOT EXISTS idx_pickup_slots_date ON pickup_slots(tenant_id, slot_date, start_time);

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
      student_id TEXT REFERENCES students(id),
      student_name TEXT NOT NULL DEFAULT 'Student',
      student_phone TEXT,
      status TEXT NOT NULL CHECK (status IN ('PENDING_PAYMENT', 'PAID', 'PREPARING', 'READY', 'COLLECTED', 'CANCELLED')),
      subtotal_paise INTEGER NOT NULL DEFAULT 0,
      tax_paise INTEGER NOT NULL DEFAULT 0,
      cgst_paise INTEGER NOT NULL DEFAULT 0,
      sgst_paise INTEGER NOT NULL DEFAULT 0,
      gst_rate_bps INTEGER NOT NULL DEFAULT 0,
      total_paise INTEGER NOT NULL CHECK (total_paise >= 0),
      token_date TEXT,
      token_no INTEGER,
      pickup_slot_id TEXT REFERENCES pickup_slots(id),
      pickup_slot_label TEXT,
      estimated_ready_at TEXT,
      ready_at TEXT,
      cancelled_at TEXT,
      cancel_reason TEXT,
      refund_status TEXT NOT NULL DEFAULT 'NONE' CHECK (refund_status IN ('NONE', 'PENDING', 'REFUNDED', 'FAILED')),
      refund_amount_paise INTEGER NOT NULL DEFAULT 0,
      gateway_refund_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      paid_at TEXT,
      collected_at TEXT,
      UNIQUE(tenant_id, token_date, token_no)
    );
    CREATE INDEX IF NOT EXISTS idx_orders_tenant_status ON orders(tenant_id, status);
    CREATE INDEX IF NOT EXISTS idx_orders_tenant_date ON orders(tenant_id, token_date, token_no);

    CREATE TABLE IF NOT EXISTS order_items (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
      item_name TEXT NOT NULL,
      unit_price_paise INTEGER NOT NULL CHECK (unit_price_paise > 0),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      line_total_paise INTEGER NOT NULL CHECK (line_total_paise > 0)
    );
    CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      gateway_order_id TEXT UNIQUE NOT NULL,
      gateway_payment_id TEXT UNIQUE,
      amount_paise INTEGER NOT NULL CHECK (amount_paise >= 0),
      currency TEXT NOT NULL DEFAULT 'INR',
      status TEXT NOT NULL CHECK (status IN ('CREATED', 'CAPTURED', 'FAILED', 'REFUNDED')),
      raw_payload TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments(order_id);

    CREATE TABLE IF NOT EXISTS daily_token_counters (
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
      token_date TEXT NOT NULL,
      last_token_no INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (tenant_id, token_date)
    );

    CREATE TABLE IF NOT EXISTS coupons (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('ORDER', 'COLLECT')),
      token_date TEXT NOT NULL,
      token_no INTEGER NOT NULL,
      qr_code TEXT UNIQUE NOT NULL,
      printed_at TEXT,
      invalidated_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(order_id, type)
    );
    CREATE INDEX IF NOT EXISTS idx_coupons_order_id ON coupons(order_id);

    CREATE TABLE IF NOT EXISTS print_jobs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      coupon_id TEXT NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
      coupon_type TEXT NOT NULL CHECK (coupon_type IN ('ORDER', 'COLLECT')),
      idempotency_key TEXT UNIQUE NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('PENDING', 'PRINTING', 'DONE', 'FAILED')),
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      next_retry_at TEXT NOT NULL,
      last_error TEXT,
      printed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_print_jobs_tenant_status ON print_jobs(tenant_id, status, next_retry_at);

    CREATE TABLE IF NOT EXISTS print_agents (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      api_key_hash TEXT UNIQUE NOT NULL,
      key_prefix TEXT NOT NULL,
      paper_width INTEGER NOT NULL DEFAULT 80,
      last_heartbeat_at TEXT,
      last_status TEXT NOT NULL DEFAULT 'OFFLINE',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_print_agents_tenant ON print_agents(tenant_id);

    CREATE TABLE IF NOT EXISTS notification_logs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE DEFAULT 'tenant_manasvi',
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      channel TEXT NOT NULL,
      recipient TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL,
      provider TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_notification_logs_order_id ON notification_logs(order_id);
  `,
};
