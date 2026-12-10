import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../db.js';
import { calculateTotals, createOrderWithKot, settleOrderPayment, voidOrder } from '../services/billing.js';
import { adjustStock, generateGstr1Csv, getZReport } from '../services/inventory.js';
import { authenticateStaff, verifyToken } from '../services/auth.js';

test('calculateTotals handles mixed GST slabs (5% food + 18% packaged) and discount', () => {
  const items = [
    { name: 'Cappuccino', qty: 2, unit_price: 100, tax_rate: 5 },
    { name: 'Packaged Water', qty: 1, unit_price: 100, tax_rate: 18 },
  ];
  const res = calculateTotals(items, 0);
  assert.equal(res.subtotal, 300);
  assert.equal(res.cgst, 14);
  assert.equal(res.sgst, 14);
  assert.equal(res.total, 328);
});

test('createOrderWithKot deducts inventory and settles with split payment', async () => {
  const db = await createDatabase(':memory:');
  const cappuccino = await db.get("SELECT * FROM menu_items WHERE name = 'Cappuccino'");
  const milkBefore = (await db.get("SELECT current_stock FROM ingredients WHERE name = 'Full Cream Milk'")).current_stock;
  const coffeeBefore = (await db.get("SELECT current_stock FROM ingredients WHERE name = 'Espresso Coffee Powder'")).current_stock;

  const first = await createOrderWithKot(db, {
    channel: 'TAKEAWAY',
    table_id: null,
    items: [{ menu_item_id: cappuccino.id, name: cappuccino.name, qty: 3, unit_price: 129, tax_rate: 5 }],
  });

  const milkAfter = (await db.get("SELECT current_stock FROM ingredients WHERE name = 'Full Cream Milk'")).current_stock;
  const coffeeAfter = (await db.get("SELECT current_stock FROM ingredients WHERE name = 'Espresso Coffee Powder'")).current_stock;
  assert.equal(milkAfter, milkBefore - 450);
  assert.equal(coffeeAfter, coffeeBefore - 54);

  const settled = await settleOrderPayment(db, first.order.id, {
    payment_mode: 'SPLIT',
    payment_split: { CASH: 200, UPI: 206.35, CARD: 0 },
  });
  assert.equal(settled.status, 'BILLED');
  assert.equal(settled.payment_mode, 'SPLIT');

  const z = await getZReport(db);
  assert.equal(z.payments.CASH, 200);
  assert.equal(z.payments.UPI, 206.35);
  assert.equal(z.expected_cash_in_drawer, 2200);

  const csv = await generateGstr1Csv(db);
  assert.match(csv, /OrderNumber,Date,Channel,CustomerPhone,Items/);
  assert.match(csv, /BP-0001/);
});

test('voidOrder requires valid Manager PIN', async () => {
  const db = await createDatabase(':memory:');
  const created = await createOrderWithKot(db, {
    channel: 'TAKEAWAY',
    table_id: null,
    items: [{ menu_item_id: 1, name: 'Espresso', qty: 1, unit_price: 75, tax_rate: 5 }],
  });

  await assert.rejects(() => voidOrder(db, created.order.id, { pin: '0000', reason: 'Test' }), /Invalid Manager PIN/);
  const voided = await voidOrder(db, created.order.id, { pin: '1234', reason: 'Customer left' });
  assert.equal(voided.status, 'VOID');
});

test('adjustStock handles PURCHASE and WASTAGE', async () => {
  const db = await createDatabase(':memory:');
  const milk = await db.get("SELECT * FROM ingredients WHERE name = 'Full Cream Milk'");
  const added = await adjustStock(db, { ingredient_id: milk.id, change_qty: 500, type: 'PURCHASE', note: 'Morning delivery' });
  assert.equal(added.current_stock, milk.current_stock + 500);

  const wasted = await adjustStock(db, { ingredient_id: milk.id, change_qty: 200, type: 'WASTAGE', note: 'Spilled' });
  assert.equal(wasted.current_stock, milk.current_stock + 300);
});

test('menu_items enforces case-insensitive uniqueness to prevent duplicates', async () => {
  const db = await createDatabase(':memory:');
  await assert.rejects(
    () =>
      db.run("INSERT INTO menu_items (name, category, price) VALUES ('cappuccino ', 'd & b Classics', 129)"),
    /UNIQUE constraint failed/
  );
});

test('authenticateStaff verifies PINs, issues signed tokens, and rejects invalid PINs', async () => {
  const db = await createDatabase(':memory:');
  const admin = await authenticateStaff(db, '1234');
  assert.equal(admin.user.role, 'ADMIN');
  const verified = verifyToken(admin.token);
  assert.equal(verified.role, 'ADMIN');

  const cashier = await authenticateStaff(db, '1111');
  assert.equal(cashier.user.role, 'CASHIER');

  await assert.rejects(() => authenticateStaff(db, '9999'), /Invalid or inactive Staff PIN/);
});
