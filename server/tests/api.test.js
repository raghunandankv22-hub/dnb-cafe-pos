import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../index.js';

async function startTestServer() {
  const { server, db } = await createApp(':memory:');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return { server, db, baseUrl };
}

test('Full end-to-end API flow: Auth, Menu, Recipes, Billing, Inventory Deduction, Reports, CSV & RBAC', async (t) => {
  const { server, db, baseUrl } = await startTestServer();
  t.after(() => {
    server.close();
    db.close();
  });

  // 1. Health check
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);

  // 2. Staff login: Owner (1234) & Cashier (1111) & invalid (9999)
  const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: '9999' }),
  });
  assert.equal(badLogin.status, 401);

  const ownerLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: '1234' }),
  });
  assert.equal(ownerLogin.status, 200);
  const { token: ownerToken, user: ownerUser } = await ownerLogin.json();
  assert.equal(ownerUser.role, 'ADMIN');

  const cashierLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: '1111' }),
  });
  assert.equal(cashierLogin.status, 200);
  const { token: cashierToken, user: cashierUser } = await cashierLogin.json();
  assert.equal(cashierUser.role, 'CASHIER');

  // 3. RBAC: Cashier cannot access Owner-only Inventory/Reports
  const cashierInv = await fetch(`${baseUrl}/api/inventory`, {
    headers: { Authorization: `Bearer ${cashierToken}` },
  });
  assert.equal(cashierInv.status, 403);

  const cashierReports = await fetch(`${baseUrl}/api/reports/summary`, {
    headers: { Authorization: `Bearer ${cashierToken}` },
  });
  assert.equal(cashierReports.status, 403);

  // 4. Verify exact 42-item menu & no removed items
  const menuRes = await fetch(`${baseUrl}/api/menu`);
  assert.equal(menuRes.status, 200);
  const menu = await menuRes.json();
  assert.equal(menu.length, 42);
  const removedNames = ['Dirty Matcha', 'Matcha Tonic', 'Freddo Espresso', 'Cold Chocolate', 'Chocolate Brownie', 'Artisan Cookie'];
  for (const bad of removedNames) {
    assert.equal(menu.some((m) => m.name === bad), false, `Removed item "${bad}" should not exist`);
  }

  const cappuccino = menu.find((m) => m.name === 'Cappuccino');
  assert.ok(cappuccino);
  assert.equal(cappuccino.price, 129);

  // 5. Verify 16 raw materials & recipes
  const invRes = await fetch(`${baseUrl}/api/inventory`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(invRes.status, 200);
  const ingredients = await invRes.json();
  assert.equal(ingredients.length, 16);
  assert.equal(ingredients.some((i) => i.name === 'Brownies & Cookies'), false);

  const milkBefore = ingredients.find((i) => i.name === 'Full Cream Milk').current_stock;
  const coffeeBefore = ingredients.find((i) => i.name === 'Espresso Coffee Powder').current_stock;
  const cupsBefore = ingredients.find((i) => i.name === 'Takeaway Cups & Lids').current_stock;

  // 6. Add new raw material & update recipe
  const addIngRes = await fetch(`${baseUrl}/api/inventory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ name: 'Oat Milk', unit: 'ml', current_stock: 2000, min_stock: 500, cost_per_unit: 0.25 }),
  });
  assert.equal(addIngRes.status, 201);

  const recRes = await fetch(`${baseUrl}/api/recipes`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(recRes.status, 200);
  const recipes = await recRes.json();
  assert.ok(recipes.length >= 130);

  // 7. Create Counter Order as Cashier with customer phone
  const orderRes = await fetch(`${baseUrl}/api/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cashierToken}` },
    body: JSON.stringify({
      channel: 'TAKEAWAY',
      table_id: null,
      items: [
        {
          menu_item_id: cappuccino.id,
          name: cappuccino.name,
          qty: 2,
          unit_price: cappuccino.price,
          tax_rate: cappuccino.tax_rate,
          station: cappuccino.station,
        },
      ],
      discount: 10,
      customer_phone: '9876543210',
      payment_mode: 'UPI',
      mark_paid: true,
    }),
  });
  assert.equal(orderRes.status, 201);
  const createdOrder = await orderRes.json();
  assert.equal(createdOrder.order.payment_status, 'PAID');
  assert.equal(createdOrder.order.customer_phone, '9876543210');

  // Verify raw material auto-deduction: 2 Cappuccinos = 300ml Milk, 36g Coffee, 2 Cups
  const invAfterRes = await fetch(`${baseUrl}/api/inventory`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  const invAfter = await invAfterRes.json();
  assert.equal(invAfter.find((i) => i.name === 'Full Cream Milk').current_stock, milkBefore - 300);
  assert.equal(invAfter.find((i) => i.name === 'Espresso Coffee Powder').current_stock, coffeeBefore - 36);
  assert.equal(invAfter.find((i) => i.name === 'Takeaway Cups & Lids').current_stock, cupsBefore - 2);

  // 8. Verify Reports: Summary (with topItems), Z-Report, and CSV (with CustomerPhone & Items)
  const sumRes = await fetch(`${baseUrl}/api/reports/summary`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(sumRes.status, 200);
  const summary = await sumRes.json();
  assert.equal(summary.totals.total_orders, 1);
  assert.equal(summary.topItems[0].name, 'Cappuccino');
  assert.equal(summary.topItems[0].qty_sold, 2);

  const zRes = await fetch(`${baseUrl}/api/reports/z-report`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(zRes.status, 200);
  const zReport = await zRes.json();
  assert.equal(zReport.paid_count, 1);
  assert.ok(zReport.payments.UPI > 0);

  const csvRes = await fetch(`${baseUrl}/api/reports/gstr1.csv`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(csvRes.status, 200);
  const csvText = await csvRes.text();
  assert.match(csvText, /OrderNumber,Date,Channel,CustomerPhone,Items/);
  assert.match(csvText, /9876543210/);
  assert.match(csvText, /2x Cappuccino/);

  // 9. Staff list has only Owner & Cashier initially
  const staffRes = await fetch(`${baseUrl}/api/staff`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  assert.equal(staffRes.status, 200);
  const staff = await staffRes.json();
  assert.equal(staff.length, 2);
  assert.deepEqual(
    staff.map((s) => s.role),
    ['ADMIN', 'CASHIER']
  );

  // 10. WhatsApp status & unlinked send-bill error handling
  const waStatusRes = await fetch(`${baseUrl}/api/whatsapp/status`, {
    headers: { Authorization: `Bearer ${cashierToken}` },
  });
  assert.equal(waStatusRes.status, 200);
  const waStatus = await waStatusRes.json();
  assert.equal(waStatus.status, 'DISCONNECTED');

  const waSendRes = await fetch(`${baseUrl}/api/whatsapp/send-bill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cashierToken}` },
    body: JSON.stringify({ orderId: createdOrder.order.id, phone: '9876543210' }),
  });
  assert.equal(waSendRes.status, 400);
  const waErr = await waSendRes.json();
  assert.match(waErr.error, /WhatsApp is not linked/);
});
