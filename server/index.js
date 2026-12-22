import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import { createDatabase } from './db.js';
import { createOrderWithKot, settleOrderPayment, voidOrder } from './services/billing.js';
import { adjustStock, generateGstr1Csv, getZReport, listIngredients, toIstDateStr } from './services/inventory.js';
import { authenticateStaff, hashPin, requireAuth } from './services/auth.js';
import {
  disconnectWhatsApp,
  getWhatsAppStatus,
  hasSavedWhatsAppSession,
  initWhatsApp,
  sendDirectWhatsAppBill,
} from './services/whatsapp.js';

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function normalizeOptionListJson(input) {
  let list = [];
  if (Array.isArray(input)) {
    list = input;
  } else if (typeof input === 'string' && input.trim()) {
    try {
      const parsed = JSON.parse(input);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      return null;
    }
  } else {
    return '[]';
  }
  const clean = list
    .map((entry) => ({
      name: String(entry?.name ?? '').trim(),
      price: Number(entry?.price),
    }))
    .filter((entry) => entry.name && Number.isFinite(entry.price) && entry.price >= 0);
  return JSON.stringify(clean);
}

export async function createApp(dbPath, { enableWs = true } = {}) {
  const db = await createDatabase(dbPath);
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  const server = http.createServer(app);
  const wss = enableWs ? new WebSocketServer({ server, path: '/ws' }) : null;

  function broadcast(type, data) {
    if (!wss) return;
    const msg = JSON.stringify({ type, data, ts: Date.now() });
    for (const client of wss.clients) {
      if (client.readyState === 1) {
        client.send(msg);
      }
    }
  }

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, engine: db.isPostgres ? 'postgres' : 'node:sqlite', mode: db.isPostgres ? 'cloud' : 'offline-first' });
  });

  // --- AUTH & STAFF ---
  app.post(
    '/api/auth/login',
    asyncRoute(async (req, res) => {
      try {
        const result = await authenticateStaff(db, req.body?.pin);
        res.json(result);
      } catch (err) {
        res.status(401).json({ error: err.message });
      }
    })
  );

  app.get('/api/auth/me', requireAuth(), (req, res) => {
    res.json({ user: req.user });
  });

  app.get(
    '/api/staff',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (_req, res) => {
      const rows = await db.all('SELECT id, name, role, is_active, created_at FROM staff_users ORDER BY id');
      res.json(rows);
    })
  );

  app.post(
    '/api/staff',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const { name, role = 'CASHIER', pin } = req.body || {};
      if (!name || !pin || String(pin).length < 4) {
        return res.status(400).json({ error: 'Name and 4+ digit PIN required' });
      }
      const allowedRoles = ['ADMIN', 'MANAGER', 'CASHIER', 'CAPTAIN', 'KITCHEN'];
      if (!allowedRoles.includes(role)) return res.status(400).json({ error: 'Invalid role' });
      try {
        const info = await db.run('INSERT INTO staff_users (name, role, pin_hash) VALUES (?, ?, ?)', [
          String(name).trim(),
          role,
          hashPin(pin),
        ]);
        const created = await db.get('SELECT id, name, role, is_active, created_at FROM staff_users WHERE id = ?', [
          Number(info.lastInsertRowid),
        ]);
        res.status(201).json(created);
      } catch {
        res.status(409).json({ error: 'PIN already assigned to another staff member' });
      }
    })
  );

  app.patch(
    '/api/staff/:id/toggle',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const id = Number(req.params.id);
      const existing = await db.get('SELECT * FROM staff_users WHERE id = ?', [id]);
      if (!existing) return res.status(404).json({ error: 'Staff not found' });
      await db.run('UPDATE staff_users SET is_active = ? WHERE id = ?', [existing.is_active ? 0 : 1, id]);
      res.json(await db.get('SELECT id, name, role, is_active, created_at FROM staff_users WHERE id = ?', [id]));
    })
  );

  // --- SETTINGS ---
  app.get(
    '/api/settings',
    requireAuth(),
    asyncRoute(async (_req, res) => {
      const rows = await db.all('SELECT key, value FROM settings');
      const map = {};
      for (const r of rows) {
        if (r.key !== 'manager_pin') map[r.key] = r.value;
      }
      res.json(map);
    })
  );

  app.patch(
    '/api/settings',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const allowed = [
        'merchant_upi_id',
        'merchant_name',
        'merchant_address',
        'merchant_phone',
        'merchant_tagline',
        'google_review_url',
        'opening_float',
        'manager_pin',
        'loyalty_target_visits',
        'loyalty_reward_amount',
        'loyalty_message_template',
        'loyalty_unlocked_template',
        'printer_bill_ip',
        'printer_kitchen_ip',
      ];
      for (const key of allowed) {
        if (req.body[key] !== undefined) {
          await db.run(
            'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
            [key, String(req.body[key])]
          );
        }
      }
      res.json({ ok: true });
    })
  );

  // --- CUSTOMER LOYALTY ---
  app.get(
    '/api/customers/loyalty',
    requireAuth(),
    asyncRoute(async (req, res) => {
      const rawPhone = String(req.query.phone || '').replace(/\D/g, '');
      const last10 = rawPhone.length >= 10 ? rawPhone.slice(-10) : rawPhone;
      if (last10.length < 10) {
        return res.json({
          total_visits: 0,
          next_visit_number: 1,
          target_visits: 6,
          reward_amount: 100,
          is_reward_visit: false,
          visits_until_reward: 5,
          last_name: '',
        });
      }

      const [targetRow, rewardRow, matchingOrders] = await Promise.all([
        db.get("SELECT value FROM settings WHERE key = 'loyalty_target_visits'"),
        db.get("SELECT value FROM settings WHERE key = 'loyalty_reward_amount'"),
        db.all(
          "SELECT id, customer_name, customer_phone FROM orders WHERE status != 'VOID' AND customer_phone LIKE ? ORDER BY id DESC",
          [`%${last10}`]
        ),
      ]);

      const exactMatches = matchingOrders.filter((o) => {
        const d = String(o.customer_phone || '').replace(/\D/g, '');
        return (d.length >= 10 ? d.slice(-10) : d) === last10;
      });

      const targetVisits = Math.max(0, Number(targetRow?.value ?? 6));
      const rewardAmount = Math.max(0, Number(rewardRow?.value ?? 100));
      const totalVisits = exactMatches.length;
      const nextVisitNumber = totalVisits + 1;
      const isRewardVisit = targetVisits > 0 && nextVisitNumber % targetVisits === 0;
      const visitsUntilReward =
        targetVisits > 0 ? (targetVisits - (nextVisitNumber % targetVisits)) % targetVisits : 0;
      const lastNamed = exactMatches.find((o) => o.customer_name && String(o.customer_name).trim());

      res.json({
        total_visits: totalVisits,
        next_visit_number: nextVisitNumber,
        target_visits: targetVisits,
        reward_amount: rewardAmount,
        is_reward_visit: isRewardVisit,
        visits_until_reward: visitsUntilReward,
        last_name: lastNamed ? String(lastNamed.customer_name).trim() : '',
      });
    })
  );

  // --- MENU ---
  app.get(
    '/api/menu',
    asyncRoute(async (_req, res) => {
      const items = await db.all('SELECT * FROM menu_items ORDER BY category, name');
      res.json(items);
    })
  );

  app.post(
    '/api/menu',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const {
        name,
        category = 'General',
        price,
        tax_rate = 5,
        is_veg = 1,
        station = 'KITCHEN',
        variants_json = '[]',
        addons_json = '[]',
      } = req.body;
      if (!name || !price) return res.status(400).json({ error: 'name and price required' });
      const cleanName = String(name).trim();
      const existing = await db.get('SELECT * FROM menu_items WHERE LOWER(TRIM(name)) = LOWER(?)', [cleanName]);
      if (existing) {
        return res.status(409).json({ error: `"${cleanName}" already exists in the menu`, existing });
      }
      const info = await db.run(
        'INSERT INTO menu_items (name, category, price, tax_rate, is_veg, is_available, station, variants_json, addons_json) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)',
        [
          cleanName,
          category,
          Number(price),
          Number(tax_rate),
          is_veg ? 1 : 0,
          station,
          normalizeOptionListJson(variants_json) ?? '[]',
          normalizeOptionListJson(addons_json) ?? '[]',
        ]
      );
      const created = await db.get('SELECT * FROM menu_items WHERE id = ?', [Number(info.lastInsertRowid)]);
      broadcast('MENU_UPDATED', created);
      res.status(201).json(created);
    })
  );

  app.patch(
    '/api/menu/:id/toggle',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const id = Number(req.params.id);
      const existing = await db.get('SELECT * FROM menu_items WHERE id = ?', [id]);
      if (!existing) return res.status(404).json({ error: 'Item not found' });
      const nextVal = existing.is_available ? 0 : 1;
      await db.run('UPDATE menu_items SET is_available = ? WHERE id = ?', [nextVal, id]);
      const updated = await db.get('SELECT * FROM menu_items WHERE id = ?', [id]);
      broadcast('MENU_UPDATED', updated);
      res.json(updated);
    })
  );

  app.patch(
    '/api/menu/:id/price',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const id = Number(req.params.id);
      const { price } = req.body;
      if (!price || Number(price) <= 0) return res.status(400).json({ error: 'Valid price required' });
      await db.run('UPDATE menu_items SET price = ? WHERE id = ?', [Number(price), id]);
      const updated = await db.get('SELECT * FROM menu_items WHERE id = ?', [id]);
      if (!updated) return res.status(404).json({ error: 'Item not found' });
      broadcast('MENU_UPDATED', updated);
      res.json(updated);
    })
  );

  app.patch(
    '/api/menu/:id',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const id = Number(req.params.id);
      const existing = await db.get('SELECT * FROM menu_items WHERE id = ?', [id]);
      if (!existing) return res.status(404).json({ error: 'Item not found' });
      const { name, category, price, tax_rate, variants_json, addons_json } = req.body;
      const cleanName = name !== undefined ? String(name).trim() : existing.name;
      if (!cleanName) return res.status(400).json({ error: 'name is required' });
      const nextPrice = price !== undefined ? Number(price) : existing.price;
      if (!nextPrice || nextPrice <= 0) return res.status(400).json({ error: 'Valid price required' });
      const nextCat = category !== undefined ? String(category).trim() : existing.category;
      const nextTax = tax_rate !== undefined ? Number(tax_rate) : existing.tax_rate;
      const nextVariants =
        variants_json !== undefined ? normalizeOptionListJson(variants_json) : existing.variants_json || '[]';
      if (nextVariants === null) return res.status(400).json({ error: 'Invalid variants format' });
      const nextAddons =
        addons_json !== undefined ? normalizeOptionListJson(addons_json) : existing.addons_json || '[]';
      if (nextAddons === null) return res.status(400).json({ error: 'Invalid add-ons format' });
      await db.run(
        'UPDATE menu_items SET name = ?, category = ?, price = ?, tax_rate = ?, variants_json = ?, addons_json = ? WHERE id = ?',
        [cleanName, nextCat || existing.category, nextPrice, nextTax, nextVariants, nextAddons, id]
      );
      const updated = await db.get('SELECT * FROM menu_items WHERE id = ?', [id]);
      broadcast('MENU_UPDATED', updated);
      res.json(updated);
    })
  );

  app.delete(
    '/api/menu/:id',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const id = Number(req.params.id);
      const existing = await db.get('SELECT * FROM menu_items WHERE id = ?', [id]);
      if (!existing) return res.status(404).json({ error: 'Item not found' });
      await db.run('DELETE FROM menu_items WHERE id = ?', [id]);
      broadcast('MENU_UPDATED', { deletedId: id });
      res.json({ ok: true });
    })
  );

  // --- ADD-ONS ---
  app.get(
    '/api/addons',
    requireAuth(),
    asyncRoute(async (_req, res) => {
      const rows = await db.all('SELECT * FROM addons ORDER BY id');
      res.json(rows);
    })
  );

  app.post(
    '/api/addons',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const { name, price, ingredient_name = '', deduct_qty = 0 } = req.body;
      const cleanName = String(name || '').trim();
      const numPrice = Number(price);
      if (!cleanName || Number.isNaN(numPrice) || numPrice < 0) {
        return res.status(400).json({ error: 'Valid name and price required' });
      }
      const existing = await db.get('SELECT id FROM addons WHERE LOWER(TRIM(name)) = LOWER(?)', [cleanName]);
      if (existing) {
        return res.status(409).json({ error: `"${cleanName}" already exists in add-ons` });
      }
      const info = await db.run(
        'INSERT INTO addons (name, price, ingredient_name, deduct_qty, is_active) VALUES (?, ?, ?, ?, 1)',
        [cleanName, numPrice, String(ingredient_name || '').trim(), Number(deduct_qty) || 0]
      );
      const created = await db.get('SELECT * FROM addons WHERE id = ?', [Number(info.lastInsertRowid)]);
      res.status(201).json(created);
    })
  );

  app.patch(
    '/api/addons/:id',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const id = Number(req.params.id);
      const existing = await db.get('SELECT * FROM addons WHERE id = ?', [id]);
      if (!existing) return res.status(404).json({ error: 'Add-on not found' });
      const { name, price, ingredient_name, deduct_qty, is_active } = req.body;
      const cleanName = name !== undefined ? String(name).trim() : existing.name;
      const numPrice = price !== undefined ? Number(price) : existing.price;
      if (!cleanName || Number.isNaN(numPrice) || numPrice < 0) {
        return res.status(400).json({ error: 'Valid name and price required' });
      }
      await db.run(
        'UPDATE addons SET name = ?, price = ?, ingredient_name = ?, deduct_qty = ?, is_active = ? WHERE id = ?',
        [
          cleanName,
          numPrice,
          ingredient_name !== undefined ? String(ingredient_name).trim() : existing.ingredient_name,
          deduct_qty !== undefined ? Number(deduct_qty) || 0 : existing.deduct_qty,
          is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active,
          id,
        ]
      );
      const updated = await db.get('SELECT * FROM addons WHERE id = ?', [id]);
      res.json(updated);
    })
  );

  app.delete(
    '/api/addons/:id',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const id = Number(req.params.id);
      const existing = await db.get('SELECT * FROM addons WHERE id = ?', [id]);
      if (!existing) return res.status(404).json({ error: 'Add-on not found' });
      await db.run('DELETE FROM addons WHERE id = ?', [id]);
      res.json({ ok: true });
    })
  );

  // --- ORDERS & BILLING ---
  app.get(
    '/api/orders',
    requireAuth(['ADMIN', 'MANAGER', 'CASHIER', 'CAPTAIN']),
    asyncRoute(async (_req, res) => {
      const orders = await db.all('SELECT * FROM orders ORDER BY id DESC LIMIT 100');
      if (orders.length === 0) return res.json([]);
      const minId = orders[orders.length - 1].id;
      const allItems = await db.all('SELECT * FROM order_items WHERE order_id >= ? ORDER BY id ASC', [minId]);
      const byOrder = new Map();
      for (const it of allItems) {
        const list = byOrder.get(it.order_id) || [];
        list.push(it);
        byOrder.set(it.order_id, list);
      }
      res.json(orders.map((o) => ({ ...o, items: byOrder.get(o.id) || [] })));
    })
  );

  app.post(
    '/api/orders',
    (req, res, next) => {
      if (req.body?.channel === 'QR_ORDER') return next();
      return requireAuth(['ADMIN', 'MANAGER', 'CASHIER', 'CAPTAIN'])(req, res, next);
    },
    asyncRoute(async (req, res) => {
      try {
        const result = await createOrderWithKot(db, req.body);
        broadcast('KOT_CREATED', result);

        let whatsappSent = false;
        let whatsappError = null;
        if (req.body?.mark_paid && req.body?.customer_phone && getWhatsAppStatus().status === 'CONNECTED') {
          try {
            await sendDirectWhatsAppBill(db, {
              orderId: result.order.id,
              phone: req.body.customer_phone,
            });
            whatsappSent = true;
          } catch (waErr) {
            whatsappError = waErr instanceof Error ? waErr.message : 'WhatsApp send failed';
          }
        }

        res.status(201).json({ ...result, whatsappSent, whatsappError });
      } catch (err) {
        res.status(400).json({ error: err.message });
      }
    })
  );

  app.post(
    '/api/orders/:id/settle',
    requireAuth(['ADMIN', 'MANAGER', 'CASHIER']),
    asyncRoute(async (req, res) => {
      try {
        const updated = await settleOrderPayment(db, Number(req.params.id), req.body || {});
        broadcast('ORDER_SETTLED', updated);
        res.json(updated);
      } catch (err) {
        res.status(400).json({ error: err.message });
      }
    })
  );

  app.post(
    '/api/orders/:id/void',
    requireAuth(['ADMIN', 'MANAGER', 'CASHIER']),
    asyncRoute(async (req, res) => {
      try {
        const updated = await voidOrder(db, Number(req.params.id), req.body || {});
        broadcast('ORDER_VOIDED', updated);
        res.json(updated);
      } catch (err) {
        res.status(400).json({ error: err.message });
      }
    })
  );

  // --- INVENTORY & RECIPES (BOM) ---
  app.get(
    '/api/inventory/low-stock',
    requireAuth(),
    asyncRoute(async (_req, res) => {
      const all = await listIngredients(db);
      res.json(all.filter((i) => i.is_low));
    })
  );

  app.get(
    '/api/inventory',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (_req, res) => {
      res.json(await listIngredients(db));
    })
  );

  app.post(
    '/api/inventory',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const { name, unit = 'g', current_stock = 0, min_stock = 0, cost_per_unit = 0 } = req.body || {};
      if (!name) return res.status(400).json({ error: 'Ingredient name is required' });
      try {
        const info = await db.run(
          'INSERT INTO ingredients (name, unit, current_stock, min_stock, cost_per_unit) VALUES (?, ?, ?, ?, ?)',
          [String(name).trim(), String(unit).trim(), Number(current_stock) || 0, Number(min_stock) || 0, Number(cost_per_unit) || 0]
        );
        const created = await db.get('SELECT * FROM ingredients WHERE id = ?', [Number(info.lastInsertRowid)]);
        broadcast('INVENTORY_UPDATED', created);
        res.status(201).json({ ...created, is_low: created.current_stock <= created.min_stock });
      } catch {
        res.status(409).json({ error: 'Ingredient already exists' });
      }
    })
  );

  app.patch(
    '/api/inventory/:id',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const id = Number(req.params.id);
      const existing = await db.get('SELECT * FROM ingredients WHERE id = ?', [id]);
      if (!existing) return res.status(404).json({ error: 'Ingredient not found' });

      const { name, unit, current_stock, min_stock, cost_per_unit } = req.body || {};
      const nextName = name !== undefined ? String(name).trim() : existing.name;
      const nextUnit = unit !== undefined ? String(unit).trim() : existing.unit;
      const nextStock = current_stock !== undefined ? Math.max(0, Number(current_stock) || 0) : existing.current_stock;
      const nextMin = min_stock !== undefined ? Math.max(0, Number(min_stock) || 0) : existing.min_stock;
      const nextCost = cost_per_unit !== undefined ? Math.max(0, Number(cost_per_unit) || 0) : existing.cost_per_unit;

      if (!nextName) return res.status(400).json({ error: 'Ingredient name is required' });

      try {
        await db.run(
          'UPDATE ingredients SET name = ?, unit = ?, current_stock = ?, min_stock = ?, cost_per_unit = ? WHERE id = ?',
          [nextName, nextUnit, nextStock, nextMin, nextCost, id]
        );
        const updated = await db.get('SELECT * FROM ingredients WHERE id = ?', [id]);
        const payload = { ...updated, is_low: updated.current_stock <= updated.min_stock };
        broadcast('INVENTORY_UPDATED', payload);
        res.json(payload);
      } catch {
        res.status(409).json({ error: 'Another ingredient with that name already exists' });
      }
    })
  );

  app.delete(
    '/api/inventory/:id',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const id = Number(req.params.id);
      const existing = await db.get('SELECT * FROM ingredients WHERE id = ?', [id]);
      if (!existing) return res.status(404).json({ error: 'Ingredient not found' });
      await db.run('DELETE FROM ingredients WHERE id = ?', [id]);
      broadcast('INVENTORY_UPDATED', { deletedId: id });
      res.json({ ok: true });
    })
  );

  app.get(
    '/api/recipes',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (_req, res) => {
      const rows = await db.all(`
        SELECT r.id, r.menu_item_id, r.ingredient_id, r.qty_used,
               m.name AS menu_item_name, m.category AS menu_category, m.price AS menu_price,
               i.name AS ingredient_name, i.unit AS ingredient_unit, i.cost_per_unit
        FROM recipes r
        JOIN menu_items m ON m.id = r.menu_item_id
        JOIN ingredients i ON i.id = r.ingredient_id
        ORDER BY m.category, m.name, i.name
      `);
      res.json(rows);
    })
  );

  app.put(
    '/api/recipes/:menuItemId',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const menuItemId = Number(req.params.menuItemId);
      const { items = [] } = req.body || {};
      const menuItem = await db.get('SELECT id FROM menu_items WHERE id = ?', [menuItemId]);
      if (!menuItem) return res.status(404).json({ error: 'Menu item not found' });

      await db.transaction(async (tx) => {
        await tx.run('DELETE FROM recipes WHERE menu_item_id = ?', [menuItemId]);
        for (const row of items) {
          const qty = Number(row.qty_used);
          if (row.ingredient_id && qty > 0) {
            await tx.run('INSERT INTO recipes (menu_item_id, ingredient_id, qty_used) VALUES (?, ?, ?)', [
              menuItemId,
              Number(row.ingredient_id),
              qty,
            ]);
          }
        }
      });

      const updated = await db.all(
        `
        SELECT r.id, r.menu_item_id, r.ingredient_id, r.qty_used,
               i.name AS ingredient_name, i.unit AS ingredient_unit, i.cost_per_unit
        FROM recipes r
        JOIN ingredients i ON i.id = r.ingredient_id
        WHERE r.menu_item_id = ?
        ORDER BY i.name
      `,
        [menuItemId]
      );
      res.json(updated);
    })
  );

  app.get(
    '/api/inventory/movements',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (_req, res) => {
      const rows = await db.all(`
        SELECT sm.*, i.name AS ingredient_name, i.unit
        FROM stock_movements sm
        JOIN ingredients i ON i.id = sm.ingredient_id
        ORDER BY sm.id DESC LIMIT 50
      `);
      res.json(rows);
    })
  );

  app.post(
    '/api/inventory/adjust',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      try {
        const updated = await adjustStock(db, req.body);
        broadcast('INVENTORY_UPDATED', updated);
        res.json(updated);
      } catch (err) {
        res.status(400).json({ error: err.message });
      }
    })
  );

  // --- REPORTS & Z-REPORT ---
  app.get(
    '/api/reports/summary',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const dateFilter = typeof req.query.date === 'string' && req.query.date ? req.query.date : null;
      const allOrders = await db.all("SELECT * FROM orders WHERE status != 'VOID' ORDER BY id DESC");
      const filteredOrders =
        dateFilter && dateFilter !== 'ALL'
          ? allOrders.filter((o) => toIstDateStr(o.created_at) === dateFilter)
          : allOrders;

      const orderIds = new Set(filteredOrders.map((o) => o.id));
      const allItems = orderIds.size > 0 ? await db.all('SELECT order_id, name, qty, unit_price FROM order_items') : [];

      const itemMap = new Map();
      for (const it of allItems) {
        if (!orderIds.has(it.order_id)) continue;
        const cur = itemMap.get(it.name) || { name: it.name, qty_sold: 0, revenue: 0 };
        cur.qty_sold += Number(it.qty);
        cur.revenue += Number(it.qty) * Number(it.unit_price);
        itemMap.set(it.name, cur);
      }

      const topItems = Array.from(itemMap.values()).sort((a, b) => b.qty_sold - a.qty_sold || b.revenue - a.revenue);

      const totals = {
        total_orders: filteredOrders.length,
        gross_revenue: filteredOrders.reduce((s, o) => s + Number(o.total), 0),
        total_cgst: filteredOrders.reduce((s, o) => s + Number(o.cgst), 0),
        total_sgst: filteredOrders.reduce((s, o) => s + Number(o.sgst), 0),
        total_discount: filteredOrders.reduce((s, o) => s + Number(o.discount), 0),
      };

      res.json({ totals, topItems });
    })
  );

  app.get(
    '/api/reports/z-report',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const dateFilter = typeof req.query.date === 'string' && req.query.date ? req.query.date : null;
      res.json(await getZReport(db, dateFilter));
    })
  );

  app.get(
    '/api/reports/gstr1.csv',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (req, res) => {
      const dateFilter = typeof req.query.date === 'string' && req.query.date ? req.query.date : null;
      const csv = await generateGstr1Csv(db, dateFilter);
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="gstr1-sales-register.csv"');
      res.send(csv);
    })
  );

  // --- DIRECT WHATSAPP (BAILEYS QR LINK) ---
  app.get('/api/whatsapp/status', requireAuth(), (_req, res) => {
    res.json(getWhatsAppStatus());
  });

  app.post(
    '/api/whatsapp/connect',
    requireAuth(['ADMIN', 'MANAGER', 'CASHIER']),
    asyncRoute(async (_req, res) => {
      const st = await initWhatsApp(broadcast);
      res.json(st);
    })
  );

  app.post(
    '/api/whatsapp/disconnect',
    requireAuth(['ADMIN', 'MANAGER']),
    asyncRoute(async (_req, res) => {
      const st = await disconnectWhatsApp(broadcast);
      res.json(st);
    })
  );

  app.post(
    '/api/whatsapp/send-bill',
    requireAuth(['ADMIN', 'MANAGER', 'CASHIER']),
    asyncRoute(async (req, res) => {
      try {
        const { orderId, phone } = req.body || {};
        const out = await sendDirectWhatsAppBill(db, { orderId: Number(orderId), phone });
        if (phone) {
          await db.run('UPDATE orders SET customer_phone = ? WHERE id = ?', [String(phone).trim(), Number(orderId)]);
        }
        res.json(out);
      } catch (err) {
        res.status(400).json({ error: err.message });
      }
    })
  );

  // Serve built React frontend if present (local/VPS mode)
  const distDir = path.join(process.cwd(), 'client', 'dist');
  if (enableWs && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.use((err, _req, res, _next) => {
    res.status(500).json({ error: err?.message || 'Internal server error' });
  });

  return { app, server, db };
}

const currentFile = typeof __filename !== 'undefined' ? __filename : fileURLToPath(import.meta.url);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(currentFile);
if (isMain) {
  const PORT = process.env.PORT || 4000;
  createApp().then(({ server }) => {
    server.listen(PORT, () => {
      console.log(`design and brew (d&b) POS server running on http://localhost:${PORT}`);
      if (hasSavedWhatsAppSession()) {
        initWhatsApp();
      }
    });
  });
}
