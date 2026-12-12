import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { hashPin } from './services/auth.js';

const { Pool } = pg;

function convertPlaceholders(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

async function createSqliteAdapter(dbPath) {
  const { DatabaseSync } = await import('node:sqlite');
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const raw = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    raw.exec('PRAGMA journal_mode = WAL;');
  }
  raw.exec('PRAGMA foreign_keys = ON;');

  const wrap = (conn) => ({
    isPostgres: false,
    raw: conn,
    async get(sql, params = []) {
      return conn.prepare(sql).get(...params);
    },
    async all(sql, params = []) {
      return conn.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      const info = conn.prepare(sql).run(...params);
      return {
        lastInsertRowid: info.lastInsertRowid !== undefined ? Number(info.lastInsertRowid) : null,
        changes: info.changes ?? 0,
      };
    },
    async exec(sql) {
      conn.exec(sql);
    },
    async transaction(fn) {
      conn.exec('BEGIN');
      try {
        const res = await fn(wrap(conn));
        conn.exec('COMMIT');
        return res;
      } catch (err) {
        conn.exec('ROLLBACK');
        throw err;
      }
    },
    async close() {
      conn.close();
    },
  });

  return wrap(raw);
}

function createPostgresAdapter(connectionString) {
  const pool = new Pool({
    connectionString,
    ssl: connectionString.includes('localhost') || connectionString.includes('127.0.0.1')
      ? false
      : { rejectUnauthorized: false },
  });

  const makeRunner = (client) => ({
    isPostgres: true,
    raw: pool,
    async get(sql, params = []) {
      const res = await client.query(convertPlaceholders(sql), params);
      return res.rows[0];
    },
    async all(sql, params = []) {
      const res = await client.query(convertPlaceholders(sql), params);
      return res.rows;
    },
    async run(sql, params = []) {
      let pgSql = convertPlaceholders(sql).trim();
      const isInsert = /^INSERT\s+INTO\s+/i.test(pgSql);
      const hasReturning = /\bRETURNING\b/i.test(pgSql);
      const isSettingsOrConflictNoId = /^INSERT\s+INTO\s+settings\b/i.test(pgSql);
      if (isInsert && !hasReturning && !isSettingsOrConflictNoId) {
        pgSql = `${pgSql.replace(/;$/, '')} RETURNING id`;
      }
      const res = await client.query(pgSql, params);
      return {
        lastInsertRowid: res.rows?.[0]?.id !== undefined ? Number(res.rows[0].id) : null,
        changes: res.rowCount ?? 0,
      };
    },
    async exec(sql) {
      await client.query(sql);
    },
    async transaction(fn) {
      if (client !== pool) {
        return fn(makeRunner(client));
      }
      const txClient = await pool.connect();
      try {
        await txClient.query('BEGIN');
        const res = await fn(makeRunner(txClient));
        await txClient.query('COMMIT');
        return res;
      } catch (err) {
        await txClient.query('ROLLBACK');
        throw err;
      } finally {
        txClient.release();
      }
    },
    async close() {
      await pool.end();
    },
  });

  return makeRunner(pool);
}

/**
 * Initialize SQLite or PostgreSQL (Supabase) database with schema, migrations, and d&b cafe seed data.
 */
export async function createDatabase(
  dbPath = process.env.POS_DB_PATH || path.join(process.cwd(), 'data', 'pos.db')
) {
  const pgUrl = dbPath === ':memory:' ? null : process.env.DATABASE_URL;
  const db = pgUrl ? createPostgresAdapter(pgUrl) : await createSqliteAdapter(dbPath);

  // Fast path for existing cloud/local databases already on current schema & seed
  try {
    const ver = await db.get("SELECT value FROM settings WHERE key = 'menu_version'");
    if (ver?.value === 'dnb_official_v5') {
      return db;
    }
  } catch {
    // Table does not exist yet — proceed with full schema creation & seed
  }

  const idCol = db.isPostgres ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
  const numCol = db.isPostgres ? 'DOUBLE PRECISION' : 'REAL';
  const tsDefault = db.isPostgres ? 'TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP' : "TEXT NOT NULL DEFAULT (datetime('now'))";

  await db.exec(`
    CREATE TABLE IF NOT EXISTS menu_items (
      id ${idCol},
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      price ${numCol} NOT NULL,
      tax_rate ${numCol} NOT NULL DEFAULT 5.0,
      is_veg INTEGER NOT NULL DEFAULT 1,
      is_available INTEGER NOT NULL DEFAULT 1,
      station TEXT NOT NULL DEFAULT 'KITCHEN',
      variants_json TEXT NOT NULL DEFAULT '[]',
      addons_json TEXT NOT NULL DEFAULT '[]',
      created_at ${tsDefault}
    );

    CREATE TABLE IF NOT EXISTS dining_tables (
      id ${idCol},
      name TEXT NOT NULL UNIQUE,
      capacity INTEGER NOT NULL DEFAULT 4,
      status TEXT NOT NULL DEFAULT 'AVAILABLE',
      active_order_id INTEGER
    );

    CREATE TABLE IF NOT EXISTS orders (
      id ${idCol},
      order_number TEXT NOT NULL UNIQUE,
      channel TEXT NOT NULL,
      table_id INTEGER,
      table_name TEXT,
      status TEXT NOT NULL DEFAULT 'OPEN',
      subtotal ${numCol} NOT NULL DEFAULT 0,
      cgst ${numCol} NOT NULL DEFAULT 0,
      sgst ${numCol} NOT NULL DEFAULT 0,
      discount ${numCol} NOT NULL DEFAULT 0,
      total ${numCol} NOT NULL DEFAULT 0,
      payment_mode TEXT,
      payment_split_json TEXT,
      payment_status TEXT NOT NULL DEFAULT 'UNPAID',
      customer_name TEXT,
      customer_phone TEXT,
      aggregator_order_id TEXT,
      void_reason TEXT,
      created_at ${tsDefault},
      billed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id ${idCol},
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      menu_item_id INTEGER,
      name TEXT NOT NULL,
      qty INTEGER NOT NULL,
      unit_price ${numCol} NOT NULL,
      tax_rate ${numCol} NOT NULL DEFAULT 5.0,
      notes TEXT DEFAULT '',
      station TEXT NOT NULL DEFAULT 'KITCHEN'
    );

    CREATE TABLE IF NOT EXISTS kot_tickets (
      id ${idCol},
      kot_number TEXT NOT NULL,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      order_number TEXT NOT NULL,
      channel TEXT NOT NULL,
      table_name TEXT,
      station TEXT NOT NULL DEFAULT 'KITCHEN',
      items_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      created_at ${tsDefault},
      updated_at ${tsDefault}
    );

    CREATE TABLE IF NOT EXISTS ingredients (
      id ${idCol},
      name TEXT NOT NULL UNIQUE,
      unit TEXT NOT NULL,
      current_stock ${numCol} NOT NULL DEFAULT 0,
      min_stock ${numCol} NOT NULL DEFAULT 0,
      cost_per_unit ${numCol} NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS recipes (
      id ${idCol},
      menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
      ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
      qty_used ${numCol} NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id ${idCol},
      ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
      change_qty ${numCol} NOT NULL,
      type TEXT NOT NULL,
      note TEXT DEFAULT '',
      created_at ${tsDefault}
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_outbox (
      id ${idCol},
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      synced INTEGER NOT NULL DEFAULT 0,
      created_at ${tsDefault}
    );

    CREATE TABLE IF NOT EXISTS direct_coupons (
      id ${idCol},
      code TEXT NOT NULL UNIQUE,
      source_channel TEXT NOT NULL,
      source_order_id INTEGER,
      discount_amount ${numCol} NOT NULL DEFAULT 50,
      redeemed INTEGER NOT NULL DEFAULT 0,
      redeemed_order_id INTEGER,
      created_at ${tsDefault}
    );

    CREATE TABLE IF NOT EXISTS staff_users (
      id ${idCol},
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      pin_hash TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at ${tsDefault}
    );

    CREATE TABLE IF NOT EXISTS addons (
      id ${idCol},
      name TEXT NOT NULL UNIQUE,
      price ${numCol} NOT NULL,
      ingredient_name TEXT DEFAULT '',
      deduct_qty ${numCol} DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1
    );
  `);

  if (!db.isPostgres) {
    await ensureColumn(db, 'menu_items', 'variants_json', "TEXT NOT NULL DEFAULT '[]'");
    await ensureColumn(db, 'menu_items', 'addons_json', "TEXT NOT NULL DEFAULT '[]'");
    await ensureColumn(db, 'orders', 'payment_split_json', 'TEXT');
    await ensureColumn(db, 'orders', 'void_reason', 'TEXT');
    await ensureColumn(db, 'orders', 'customer_name', 'TEXT');

    await db.exec(`
      DELETE FROM menu_items
      WHERE id NOT IN (
        SELECT MIN(id) FROM menu_items GROUP BY LOWER(TRIM(name))
      );
    `);
  } else {
    await db.exec('ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_name TEXT;');
  }

  await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_menu_items_name ON menu_items(LOWER(TRIM(name)));');

  await seedIfEmpty(db);
  return db;
}

async function ensureColumn(db, table, column, definition) {
  const cols = await db.all(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === column)) {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

async function seedIfEmpty(db) {
  const versionRow = await db.get("SELECT value FROM settings WHERE key = 'menu_version'");
  if (!versionRow || versionRow.value !== 'dnb_official_v5') {
    const hasOldItems = (
      await db.get(
        "SELECT COUNT(*) AS cnt FROM menu_items WHERE name IN ('Dirty Matcha', 'Chocolate Brownie', 'Espresso (Solo)', 'Masala Chai')"
      )
    ).cnt;
    if (Number(hasOldItems) > 0) {
      await db.exec(`
        DELETE FROM recipes;
        DELETE FROM stock_movements;
        DELETE FROM order_items;
        DELETE FROM kot_tickets;
        DELETE FROM orders;
        DELETE FROM menu_items;
        DELETE FROM ingredients;
      `);
    }

    // Add newly confirmed client items safely if menu already exists
    const existingMenuCount = Number((await db.get('SELECT COUNT(*) AS cnt FROM menu_items')).cnt);
    if (existingMenuCount > 0) {
      const extraItems = [
        ['Chocochip Cookie', 'Indulgence', 25, 5, 1, 'BAKERY', '[]', '[]'],
        ['Choconut Cookie', 'Indulgence', 25, 5, 1, 'BAKERY', '[]', '[]'],
        ['Oats & Raisins Cookie', 'Indulgence', 25, 5, 1, 'BAKERY', '[]', '[]'],
        ['Water Bottle', 'd & b Classics', 10, 18, 1, 'BEVERAGE', '[]', '[]'],
        ['Choco Walnut Brownie', 'Indulgence', 135, 5, 1, 'BAKERY', '[]', '[]'],
        ['Choco Lava Cake', 'Indulgence', 110, 5, 1, 'BAKERY', '[]', '[]'],
        ['Choco Fudge Brownie', 'Indulgence', 110, 5, 1, 'BAKERY', '[]', '[]'],
        ['Double Chocolate Muffin', 'Indulgence', 145, 5, 1, 'BAKERY', '[]', '[]'],
        ['Blueberry Muffin', 'Indulgence', 135, 5, 1, 'BAKERY', '[]', '[]'],
        ['Blue-Pea', 'Infusions', 109, 5, 1, 'BEVERAGE', '[]', '[]'],
      ];
      for (const item of extraItems) {
        const exists = await db.get('SELECT id FROM menu_items WHERE LOWER(TRIM(name)) = LOWER(?)', [item[0]]);
        if (!exists) {
          await db.run(
            'INSERT INTO menu_items (name, category, price, tax_rate, is_veg, is_available, station, variants_json, addons_json) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)',
            item
          );
        }
      }
      // Move all Cookies & Savoury items into Indulgence and align Blueberry Muffin price to 135
      await db.run("UPDATE menu_items SET category = 'Indulgence' WHERE category = 'Cookies & Savoury'");
      await db.run("UPDATE menu_items SET price = 135 WHERE LOWER(TRIM(name)) = 'blueberry muffin'");
      await db.run(
        'INSERT INTO ingredients (name, unit, current_stock, min_stock, cost_per_unit) VALUES (?, ?, ?, ?, ?) ON CONFLICT(name) DO NOTHING',
        ['Tissues', 'pcs', 200, 40, 1]
      );

      // Link Blue-Pea to Herbal Infusion Blend & Takeaway Cups if not already linked
      const bluePea = await db.get("SELECT id FROM menu_items WHERE LOWER(TRIM(name)) = 'blue-pea'");
      if (bluePea) {
        const existingRec = await db.get('SELECT COUNT(*) AS cnt FROM recipes WHERE menu_item_id = ?', [bluePea.id]);
        if (Number(existingRec?.cnt) === 0) {
          for (const [ingName, qty] of [
            ['Herbal Infusion Blend', 5],
            ['Takeaway Cups & Lids', 1],
          ]) {
            const ing = await db.get('SELECT id FROM ingredients WHERE name = ?', [ingName]);
            if (ing) {
              await db.run('INSERT INTO recipes (menu_item_id, ingredient_id, qty_used) VALUES (?, ?, ?)', [
                bluePea.id,
                ing.id,
                qty,
              ]);
            }
          }
        }
      }
    }

    await db.run(
      "INSERT INTO settings (key, value) VALUES ('menu_version', 'dnb_official_v5') ON CONFLICT(key) DO UPDATE SET value = 'dnb_official_v5'"
    );
  }

  // Seed editable Add-ons table if empty, and ensure Sugar & Jaggery exist
  const addonCount = Number((await db.get('SELECT COUNT(*) AS cnt FROM addons')).cnt);
  if (addonCount === 0) {
    const defaultAddons = [
      ['Sugar', 5, 'Sugar & Honey', 10],
      ['Jaggery', 10, 'Sugar & Honey', 10],
      ['Espresso', 45, 'Coffee Beans (Espresso)', 9],
      ['Doppio', 65, 'Coffee Beans (Espresso)', 18],
      ['Almond Milk', 75, 'Oat / Almond Milk', 150],
      ['Oats Milk', 75, 'Oat / Almond Milk', 150],
      ['Hazelnut Syrup', 45, 'Flavoured Syrups', 15],
      ['Vanilla Syrup', 45, 'Flavoured Syrups', 15],
      ['Chocolate Sauce', 45, 'Chocolate / Hazelnut Sauce', 20],
      ['Caramel Syrup', 45, 'Flavoured Syrups', 15],
      ['Cups', 8, 'Takeaway Cups & Lids', 1],
      ['Cup with Lid', 12, 'Takeaway Cups & Lids', 1],
      ['Extra Infusion Powder', 20, 'Herbal Infusion Blend', 5],
      ['Honey', 15, 'Sugar & Honey', 15],
      ['Cinnamon', 20, 'Spices (Cardamom/Ginger/Cinnamon)', 2],
      ['Irish Syrup', 45, 'Flavoured Syrups', 15],
      ['Apple Syrup', 45, 'Flavoured Syrups', 15],
      ['Takeaway Pack', 5, 'Takeaway Cups & Lids', 1],
      ['Cookie Takeaway', 2, 'Tissues', 1],
    ];
    for (const [name, price, ingName, deductQty] of defaultAddons) {
      await db.run(
        'INSERT INTO addons (name, price, ingredient_name, deduct_qty) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO NOTHING',
        [name, price, ingName, deductQty]
      );
    }
  } else {
    for (const [name, price, ingName, deductQty] of [
      ['Sugar', 5, 'Sugar & Honey', 10],
      ['Jaggery', 10, 'Sugar & Honey', 10],
    ]) {
      await db.run(
        'INSERT INTO addons (name, price, ingredient_name, deduct_qty) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO NOTHING',
        [name, price, ingName, deductQty]
      );
    }
  }

  const settingsDefaults = [
    ['merchant_upi_id', 'designandbrew@okaxis'],
    ['merchant_name', 'design and brew (d&b) | Specialty Coffee'],
    ['merchant_address', '332, near Bank Of Baroda, 1st Stage, Binnamangala, Indiranagar, Bengaluru 560038'],
    ['merchant_phone', '090710 50500'],
    ['merchant_tagline', "It's never just about the coffee"],
    ['google_review_url', 'https://www.google.com/maps/place/design+and+brew+(d%26b)+l+Specialty+Coffee/'],
    ['manager_pin', '1234'],
    ['opening_float', '2000'],
    ['loyalty_target_visits', '6'],
    ['loyalty_reward_amount', '100'],
    [
      'loyalty_message_template',
      '*Coffee Rewards (Visit {visit}/{target}):* Yay! Only *{left} more visit(s)* to unlock *₹{reward} OFF* your favorite coffee!',
    ],
    [
      'loyalty_unlocked_template',
      '*CONGRATS! Coffee Reward Unlocked (Visit #{visit}):* You earned *₹{reward} OFF* on your coffee today!',
    ],
  ];
  for (const [k, v] of settingsDefaults) {
    await db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', [k, v]);
  }

  const staffCount = Number((await db.get('SELECT COUNT(*) AS cnt FROM staff_users')).cnt);
  if (staffCount === 0) {
    await db.run('INSERT INTO staff_users (name, role, pin_hash) VALUES (?, ?, ?)', ['Owner', 'ADMIN', hashPin('1234')]);
    await db.run('INSERT INTO staff_users (name, role, pin_hash) VALUES (?, ?, ?)', ['Cashier', 'CASHIER', hashPin('1111')]);
  }

  const countRow = await db.get('SELECT COUNT(*) AS cnt FROM menu_items');
  if (Number(countRow.cnt) === 0) {
    const seedItems = [
      // d & b Classics
      ['Espresso', 'd & b Classics', 75, 5, 1, 'BEVERAGE', '[]', '[{"name":"Extra Shot","price":45}]'],
      ['Doppio', 'd & b Classics', 89, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Americano Hot/Iced', 'd & b Classics', 99, 5, 1, 'BEVERAGE', '[{"name":"Hot","price":99},{"name":"Iced","price":109}]', '[{"name":"Extra Shot","price":45}]'],
      ['Cortado', 'd & b Classics', 139, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Cappuccino', 'd & b Classics', 129, 5, 1, 'BEVERAGE', '[]', '[{"name":"Extra Shot","price":45},{"name":"Cinnamon Dust","price":10}]'],
      ['Flat White', 'd & b Classics', 119, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Filter Coffee', 'd & b Classics', 99, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Classic Cold Coffee', 'd & b Classics', 149, 5, 1, 'BEVERAGE', '[]', '[{"name":"Extra Shot","price":45}]'],

      // d & b Signature
      ['Espresso Tonic', 'd & b Signature', 209, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Hazelnut Frappe', 'd & b Signature', 209, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Irish Mocha Frappe', 'd & b Signature', 209, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Coconut Cloud', 'd & b Signature', 209, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Crème Brulee', 'd & b Signature', 209, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Hot Chocolate', 'd & b Signature', 209, 5, 1, 'BEVERAGE', '[]', '[]'],

      // d & b Specials
      ['Honey Cinnamon Cappuccino', 'd & b Specials', 199, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Cafe Mocha', 'd & b Specials', 199, 5, 1, 'BEVERAGE', '[]', '[{"name":"Extra Shot","price":45}]'],
      ['Choco Latte Hot / Iced', 'd & b Specials', 199, 5, 1, 'BEVERAGE', '[{"name":"Hot","price":199},{"name":"Iced","price":210}]', '[]'],
      ['Caramel Latte Hot / Iced', 'd & b Specials', 199, 5, 1, 'BEVERAGE', '[{"name":"Hot","price":199},{"name":"Iced","price":199}]', '[]'],
      ['Vietnamese Iced', 'd & b Specials', 199, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Citrus Espresso Cooler', 'd & b Specials', 199, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Greek Frappe', 'd & b Specials', 199, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Special Latte', 'd & b Specials', 199, 5, 1, 'BEVERAGE', '[]', '[]'],

      // Matcha
      ['Matcha Latte Hot / Iced', 'Matcha', 299, 5, 1, 'BEVERAGE', '[{"name":"Hot","price":299},{"name":"Iced","price":309}]', '[]'],
      ['Matcha Cream', 'Matcha', 299, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Matcha Cloud', 'Matcha', 349, 5, 1, 'BEVERAGE', '[]', '[]'],

      // Infusions
      ['Immunity Booster', 'Infusions', 89, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Sweet Spice', 'Infusions', 89, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Rooibos Sunrise', 'Infusions', 109, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Feel Good', 'Infusions', 89, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Blood Orange', 'Infusions', 99, 5, 1, 'BEVERAGE', '[]', '[]'],

      // Teas (with milk)
      ['Flavoured Tea', 'Teas (with milk)', 69, 5, 1, 'BEVERAGE', '[{"name":"Cinnamon","price":69},{"name":"Ginger","price":69},{"name":"Turmeric","price":69},{"name":"Clove","price":69},{"name":"Elaichi","price":69}]', '[]'],
      ['Masala Tea', 'Teas (with milk)', 79, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Kadak Tea', 'Teas (with milk)', 75, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Sheer Tea - Pink Delight', 'Teas (with milk)', 95, 5, 1, 'BEVERAGE', '[]', '[]'],

      // Clear Blend (w/o milk)
      ['Black Tea', 'Clear Blend (w/o milk)', 49, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Green Tea', 'Clear Blend (w/o milk)', 49, 5, 1, 'BEVERAGE', '[{"name":"Regular","price":49},{"name":"Exclusive","price":59}]', '[]'],
      ['Kashmiri Kahwah', 'Clear Blend (w/o milk)', 99, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Lemon Grass', 'Clear Blend (w/o milk)', 75, 5, 1, 'BEVERAGE', '[]', '[]'],

      // Iced Teas
      ['Peach Iced Teas', 'Iced Teas', 149, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Mojito Mint Iced Teas', 'Iced Teas', 149, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Apple Cinnamon Iced Tea', 'Iced Teas', 149, 5, 1, 'BEVERAGE', '[]', '[]'],
      ['Lemon Iced Tea', 'Iced Teas', 149, 5, 1, 'BEVERAGE', '[]', '[]'],

      // Cookies, Water & Indulgence
      ['Chocochip Cookie', 'Indulgence', 25, 5, 1, 'BAKERY', '[]', '[]'],
      ['Choconut Cookie', 'Indulgence', 25, 5, 1, 'BAKERY', '[]', '[]'],
      ['Oats & Raisins Cookie', 'Indulgence', 25, 5, 1, 'BAKERY', '[]', '[]'],
      ['Water Bottle', 'd & b Classics', 10, 18, 1, 'BEVERAGE', '[]', '[]'],
      ['Choco Walnut Brownie', 'Indulgence', 135, 5, 1, 'BAKERY', '[]', '[]'],
      ['Choco Lava Cake', 'Indulgence', 110, 5, 1, 'BAKERY', '[]', '[]'],
      ['Choco Fudge Brownie', 'Indulgence', 110, 5, 1, 'BAKERY', '[]', '[]'],
      ['Double Chocolate Muffin', 'Indulgence', 145, 5, 1, 'BAKERY', '[]', '[]'],
      ['Blueberry Muffin', 'Indulgence', 135, 5, 1, 'BAKERY', '[]', '[]'],
      ['Blue-Pea', 'Infusions', 109, 5, 1, 'BEVERAGE', '[]', '[]'],
    ];

    for (const item of seedItems) {
      await db.run(
        'INSERT INTO menu_items (name, category, price, tax_rate, is_veg, is_available, station, variants_json, addons_json) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)',
        item
      );
    }
  }

  const tableCount = await db.get('SELECT COUNT(*) AS cnt FROM dining_tables');
  if (Number(tableCount.cnt) === 0) {
    for (let i = 1; i <= 4; i++) {
      await db.run('INSERT INTO dining_tables (name, capacity) VALUES (?, ?)', [`T${i}`, i <= 2 ? 2 : 4]);
    }
  }

  const ingCount = Number((await db.get('SELECT COUNT(*) AS cnt FROM ingredients')).cnt);
  if (ingCount === 0) {
    const ingData = [
      ['Espresso Coffee Powder', 'g', 3000, 500, 1.2],
      ['Filter Coffee Powder', 'g', 1500, 300, 0.7],
      ['Full Cream Milk', 'ml', 15000, 3000, 0.07],
      ['Tender Coconut Water', 'ml', 4000, 1000, 0.12],
      ['Condensed Milk', 'ml', 2000, 400, 0.35],
      ['Ceremonial Matcha Powder', 'g', 400, 80, 8.5],
      ['Cocoa Powder', 'g', 1500, 300, 0.9],
      ['Hazelnut Syrup', 'ml', 1500, 300, 0.65],
      ['Caramel Syrup', 'ml', 1500, 300, 0.6],
      ['Irish Cream Syrup', 'ml', 1000, 250, 0.7],
      ['Tonic Water', 'ml', 4000, 1000, 0.18],
      ['Herbal Infusion Blend', 'g', 600, 120, 1.5],
      ['Tea Leaves Blend', 'g', 1200, 250, 0.8],
      ['Iced Tea & Citrus Mix', 'ml', 3000, 600, 0.25],
      ['Sugar & Honey', 'g', 3000, 500, 0.08],
      ['Takeaway Cups & Lids', 'pcs', 250, 50, 6],
      ['Tissues', 'pcs', 200, 40, 1],
    ];
    for (const row of ingData) {
      await db.run(
        'INSERT INTO ingredients (name, unit, current_stock, min_stock, cost_per_unit) VALUES (?, ?, ?, ?, ?)',
        row
      );
    }

    const links = [
      ['Espresso', 'Espresso Coffee Powder', 9],
      ['Espresso', 'Takeaway Cups & Lids', 1],
      ['Doppio', 'Espresso Coffee Powder', 18],
      ['Doppio', 'Takeaway Cups & Lids', 1],
      ['Americano Hot/Iced', 'Espresso Coffee Powder', 18],
      ['Americano Hot/Iced', 'Takeaway Cups & Lids', 1],
      ['Flat White', 'Espresso Coffee Powder', 18],
      ['Flat White', 'Full Cream Milk', 140],
      ['Flat White', 'Takeaway Cups & Lids', 1],
      ['Cappuccino', 'Espresso Coffee Powder', 18],
      ['Cappuccino', 'Full Cream Milk', 150],
      ['Cappuccino', 'Takeaway Cups & Lids', 1],
      ['Cortado', 'Espresso Coffee Powder', 18],
      ['Cortado', 'Full Cream Milk', 60],
      ['Cortado', 'Takeaway Cups & Lids', 1],
      ['Filter Coffee', 'Filter Coffee Powder', 15],
      ['Filter Coffee', 'Full Cream Milk', 140],
      ['Filter Coffee', 'Sugar & Honey', 10],
      ['Filter Coffee', 'Takeaway Cups & Lids', 1],
      ['Classic Cold Coffee', 'Espresso Coffee Powder', 18],
      ['Classic Cold Coffee', 'Full Cream Milk', 200],
      ['Classic Cold Coffee', 'Sugar & Honey', 15],
      ['Classic Cold Coffee', 'Takeaway Cups & Lids', 1],

      ['Espresso Tonic', 'Espresso Coffee Powder', 18],
      ['Espresso Tonic', 'Tonic Water', 180],
      ['Espresso Tonic', 'Takeaway Cups & Lids', 1],
      ['Hazelnut Frappe', 'Espresso Coffee Powder', 18],
      ['Hazelnut Frappe', 'Full Cream Milk', 180],
      ['Hazelnut Frappe', 'Hazelnut Syrup', 25],
      ['Hazelnut Frappe', 'Takeaway Cups & Lids', 1],
      ['Irish Mocha Frappe', 'Espresso Coffee Powder', 18],
      ['Irish Mocha Frappe', 'Full Cream Milk', 180],
      ['Irish Mocha Frappe', 'Irish Cream Syrup', 20],
      ['Irish Mocha Frappe', 'Cocoa Powder', 15],
      ['Irish Mocha Frappe', 'Takeaway Cups & Lids', 1],
      ['Coconut Cloud', 'Espresso Coffee Powder', 18],
      ['Coconut Cloud', 'Tender Coconut Water', 180],
      ['Coconut Cloud', 'Full Cream Milk', 40],
      ['Coconut Cloud', 'Takeaway Cups & Lids', 1],
      ['Crème Brulee', 'Espresso Coffee Powder', 18],
      ['Crème Brulee', 'Full Cream Milk', 150],
      ['Crème Brulee', 'Caramel Syrup', 20],
      ['Crème Brulee', 'Sugar & Honey', 10],
      ['Crème Brulee', 'Takeaway Cups & Lids', 1],
      ['Hot Chocolate', 'Cocoa Powder', 25],
      ['Hot Chocolate', 'Full Cream Milk', 200],
      ['Hot Chocolate', 'Sugar & Honey', 10],
      ['Hot Chocolate', 'Takeaway Cups & Lids', 1],

      ['Honey Cinnamon Cappuccino', 'Espresso Coffee Powder', 18],
      ['Honey Cinnamon Cappuccino', 'Full Cream Milk', 150],
      ['Honey Cinnamon Cappuccino', 'Sugar & Honey', 15],
      ['Honey Cinnamon Cappuccino', 'Takeaway Cups & Lids', 1],
      ['Cafe Mocha', 'Espresso Coffee Powder', 18],
      ['Cafe Mocha', 'Full Cream Milk', 150],
      ['Cafe Mocha', 'Cocoa Powder', 20],
      ['Cafe Mocha', 'Takeaway Cups & Lids', 1],
      ['Choco Latte Hot / Iced', 'Espresso Coffee Powder', 18],
      ['Choco Latte Hot / Iced', 'Full Cream Milk', 160],
      ['Choco Latte Hot / Iced', 'Cocoa Powder', 20],
      ['Choco Latte Hot / Iced', 'Takeaway Cups & Lids', 1],
      ['Caramel Latte Hot / Iced', 'Espresso Coffee Powder', 18],
      ['Caramel Latte Hot / Iced', 'Full Cream Milk', 160],
      ['Caramel Latte Hot / Iced', 'Caramel Syrup', 20],
      ['Caramel Latte Hot / Iced', 'Takeaway Cups & Lids', 1],
      ['Vietnamese Iced', 'Espresso Coffee Powder', 18],
      ['Vietnamese Iced', 'Condensed Milk', 40],
      ['Vietnamese Iced', 'Takeaway Cups & Lids', 1],
      ['Citrus Espresso Cooler', 'Espresso Coffee Powder', 18],
      ['Citrus Espresso Cooler', 'Iced Tea & Citrus Mix', 120],
      ['Citrus Espresso Cooler', 'Takeaway Cups & Lids', 1],
      ['Greek Frappe', 'Espresso Coffee Powder', 18],
      ['Greek Frappe', 'Full Cream Milk', 100],
      ['Greek Frappe', 'Sugar & Honey', 15],
      ['Greek Frappe', 'Takeaway Cups & Lids', 1],
      ['Special Latte', 'Espresso Coffee Powder', 18],
      ['Special Latte', 'Full Cream Milk', 140],
      ['Special Latte', 'Condensed Milk', 30],
      ['Special Latte', 'Takeaway Cups & Lids', 1],

      ['Matcha Latte Hot / Iced', 'Ceremonial Matcha Powder', 3],
      ['Matcha Latte Hot / Iced', 'Full Cream Milk', 180],
      ['Matcha Latte Hot / Iced', 'Takeaway Cups & Lids', 1],
      ['Matcha Cream', 'Ceremonial Matcha Powder', 3],
      ['Matcha Cream', 'Full Cream Milk', 200],
      ['Matcha Cream', 'Sugar & Honey', 10],
      ['Matcha Cream', 'Takeaway Cups & Lids', 1],
      ['Matcha Cloud', 'Ceremonial Matcha Powder', 4],
      ['Matcha Cloud', 'Tender Coconut Water', 180],
      ['Matcha Cloud', 'Full Cream Milk', 50],
      ['Matcha Cloud', 'Takeaway Cups & Lids', 1],

      ['Immunity Booster', 'Herbal Infusion Blend', 5],
      ['Immunity Booster', 'Takeaway Cups & Lids', 1],
      ['Sweet Spice', 'Herbal Infusion Blend', 5],
      ['Sweet Spice', 'Takeaway Cups & Lids', 1],
      ['Rooibos Sunrise', 'Herbal Infusion Blend', 5],
      ['Rooibos Sunrise', 'Takeaway Cups & Lids', 1],
      ['Feel Good', 'Herbal Infusion Blend', 5],
      ['Feel Good', 'Takeaway Cups & Lids', 1],
      ['Blood Orange', 'Herbal Infusion Blend', 5],
      ['Blood Orange', 'Takeaway Cups & Lids', 1],
      ['Blue-Pea', 'Herbal Infusion Blend', 5],
      ['Blue-Pea', 'Takeaway Cups & Lids', 1],

      ['Flavoured Tea', 'Tea Leaves Blend', 6],
      ['Flavoured Tea', 'Full Cream Milk', 120],
      ['Flavoured Tea', 'Sugar & Honey', 8],
      ['Flavoured Tea', 'Takeaway Cups & Lids', 1],
      ['Masala Tea', 'Tea Leaves Blend', 6],
      ['Masala Tea', 'Full Cream Milk', 120],
      ['Masala Tea', 'Sugar & Honey', 8],
      ['Masala Tea', 'Takeaway Cups & Lids', 1],
      ['Kadak Tea', 'Tea Leaves Blend', 6],
      ['Kadak Tea', 'Full Cream Milk', 120],
      ['Kadak Tea', 'Sugar & Honey', 8],
      ['Kadak Tea', 'Takeaway Cups & Lids', 1],
      ['Sheer Tea - Pink Delight', 'Tea Leaves Blend', 6],
      ['Sheer Tea - Pink Delight', 'Full Cream Milk', 140],
      ['Sheer Tea - Pink Delight', 'Sugar & Honey', 10],
      ['Sheer Tea - Pink Delight', 'Takeaway Cups & Lids', 1],

      ['Black Tea', 'Tea Leaves Blend', 5],
      ['Black Tea', 'Takeaway Cups & Lids', 1],
      ['Green Tea', 'Tea Leaves Blend', 5],
      ['Green Tea', 'Takeaway Cups & Lids', 1],
      ['Kashmiri Kahwah', 'Tea Leaves Blend', 5],
      ['Kashmiri Kahwah', 'Sugar & Honey', 5],
      ['Kashmiri Kahwah', 'Takeaway Cups & Lids', 1],
      ['Lemon Grass', 'Tea Leaves Blend', 5],
      ['Lemon Grass', 'Takeaway Cups & Lids', 1],

      ['Peach Iced Teas', 'Tea Leaves Blend', 4],
      ['Peach Iced Teas', 'Iced Tea & Citrus Mix', 120],
      ['Peach Iced Teas', 'Takeaway Cups & Lids', 1],
      ['Mojito Mint Iced Teas', 'Tea Leaves Blend', 4],
      ['Mojito Mint Iced Teas', 'Iced Tea & Citrus Mix', 120],
      ['Mojito Mint Iced Teas', 'Takeaway Cups & Lids', 1],
      ['Apple Cinnamon Iced Tea', 'Tea Leaves Blend', 4],
      ['Apple Cinnamon Iced Tea', 'Iced Tea & Citrus Mix', 120],
      ['Apple Cinnamon Iced Tea', 'Takeaway Cups & Lids', 1],
      ['Lemon Iced Tea', 'Tea Leaves Blend', 4],
      ['Lemon Iced Tea', 'Iced Tea & Citrus Mix', 120],
      ['Lemon Iced Tea', 'Takeaway Cups & Lids', 1],
    ];
    for (const [mName, iName, qty] of links) {
      const m = await db.get('SELECT id FROM menu_items WHERE name = ?', [mName]);
      const ing = await db.get('SELECT id FROM ingredients WHERE name = ?', [iName]);
      if (m && ing) {
        await db.run('INSERT INTO recipes (menu_item_id, ingredient_id, qty_used) VALUES (?, ?, ?)', [m.id, ing.id, qty]);
      }
    }
  }
}

export async function enqueueOutbox(db, entityType, entityId, action, payload) {
  await db.run(
    'INSERT INTO sync_outbox (entity_type, entity_id, action, payload_json, synced) VALUES (?, ?, ?, ?, 0)',
    [entityType, entityId, action, JSON.stringify(payload)]
  );
}
