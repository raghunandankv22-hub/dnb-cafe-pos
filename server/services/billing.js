import { enqueueOutbox } from '../db.js';

/**
 * Compute subtotal, CGST, SGST, and grand total for a list of line items.
 * Supports mixed GST slabs (e.g., 5% restaurant food + 18% packaged retail).
 */
export function calculateTotals(items, discount = 0) {
  const rawSubtotal = items.reduce((sum, item) => sum + item.unit_price * item.qty, 0);
  const safeDiscount = Math.max(0, Math.min(Number(discount) || 0, rawSubtotal));
  const discountRatio = rawSubtotal > 0 ? (rawSubtotal - safeDiscount) / rawSubtotal : 1;

  let totalTax = 0;
  for (const item of items) {
    const lineAmount = item.unit_price * item.qty * discountRatio;
    const rate = Number(item.tax_rate ?? 5);
    totalTax += (lineAmount * rate) / 100;
  }

  const subtotal = round2(rawSubtotal);
  const cgst = round2(totalTax / 2);
  const sgst = round2(totalTax / 2);
  const rawTotal = round2(rawSubtotal - safeDiscount + cgst + sgst);
  const total = Math.round(rawTotal + Number.EPSILON);
  const round_off = round2(total - rawTotal);

  return { subtotal, discount: round2(safeDiscount), cgst, sgst, round_off, total };
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export async function generateOrderNumber(db) {
  const row = await db.get('SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM orders');
  return `BP-${String(row.next_id).padStart(4, '0')}`;
}

export async function generateKotNumber(db) {
  const row = await db.get('SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM kot_tickets');
  return `KOT-${String(row.next_id).padStart(3, '0')}`;
}

const ADDON_INGREDIENT_MAP = {
  'sugar': [['Sugar & Honey', 10]],
  'jaggery': [['Sugar & Honey', 10]],
  'honey': [['Sugar & Honey', 15]],
  'oat milk': [['Oat / Almond Milk', 150]],
  'oats milk': [['Oat / Almond Milk', 150]],
  'almond milk': [['Oat / Almond Milk', 150]],
  'espresso': [['Coffee Beans (Espresso)', 9]],
  'espresso shot': [['Coffee Beans (Espresso)', 9]],
  'doppio': [['Coffee Beans (Espresso)', 18]],
  'doppio shot': [['Coffee Beans (Espresso)', 18]],
  'hazelnut syrup': [['Flavoured Syrups', 15]],
  'vanilla syrup': [['Flavoured Syrups', 15]],
  'caramel syrup': [['Flavoured Syrups', 15]],
  'irish syrup': [['Flavoured Syrups', 15]],
  'apple syrup': [['Flavoured Syrups', 15]],
  'choco sauce': [['Chocolate / Hazelnut Sauce', 20]],
  'chocolate sauce': [['Chocolate / Hazelnut Sauce', 20]],
  'infusion powder': [['Herbal Infusion Blend', 5]],
  'extra infusion powder': [['Herbal Infusion Blend', 5]],
  'cinnamon': [['Spices (Cardamom/Ginger/Cinnamon)', 2]],
  'cups': [['Takeaway Cups & Lids', 1]],
  'cup with lid': [['Takeaway Cups & Lids', 1]],
  'takeaway pack': [['Takeaway Cups & Lids', 1]],
  'extra cup': [['Takeaway Cups & Lids', 1]],
  'cookie takeaway': [['Tissues', 1]],
};

async function deductIngredient(tx, ingredientId, used, orderNumber, itemName, qty) {
  await tx.run(
    'UPDATE ingredients SET current_stock = CASE WHEN current_stock - ? < 0 THEN 0 ELSE current_stock - ? END WHERE id = ?',
    [used, used, ingredientId]
  );
  await tx.run("INSERT INTO stock_movements (ingredient_id, change_qty, type, note) VALUES (?, ?, 'SALE_DEDUCT', ?)", [
    ingredientId,
    -used,
    `Order ${orderNumber} (${itemName} x${qty})`,
  ]);
}

async function deductInventoryForItems(tx, items, orderNumber) {
  for (const item of items) {
    if (item.menu_item_id) {
      const recs = await tx.all('SELECT ingredient_id, qty_used FROM recipes WHERE menu_item_id = ?', [item.menu_item_id]);
      for (const r of recs) {
        const used = round2(r.qty_used * item.qty);
        await deductIngredient(tx, r.ingredient_id, used, orderNumber, item.name, item.qty);
      }
      continue;
    }

    const cleanName = String(item.name || '').replace(/^\+\s*/, '').trim().toLowerCase();
    const dbAddon = await tx.get('SELECT ingredient_name, deduct_qty FROM addons WHERE LOWER(TRIM(name)) = ?', [cleanName]);
    const mapped =
      dbAddon && dbAddon.ingredient_name && Number(dbAddon.deduct_qty) > 0
        ? [[dbAddon.ingredient_name, Number(dbAddon.deduct_qty)]]
        : ADDON_INGREDIENT_MAP[cleanName];
    if (mapped) {
      for (const [ingName, baseQty] of mapped) {
        const ing = await tx.get('SELECT id FROM ingredients WHERE name = ?', [ingName]);
        if (ing) {
          const used = round2(baseQty * item.qty);
          await deductIngredient(tx, ing.id, used, orderNumber, item.name, item.qty);
        }
      }
    }
  }
}

/**
 * Create a new order + KOT, or append items + fire a new KOT if the table already has an active order.
 */
export async function createOrderWithKot(db, payload) {
  const {
    channel = 'DINE_IN',
    table_id = null,
    items = [],
    discount = 0,
    customer_name = null,
    customer_phone = null,
    aggregator_order_id = null,
    payment_mode = null,
    payment_split = null,
    mark_paid = false,
  } = payload;

  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Order must include at least one item');
  }

  let tableRow = null;
  if (table_id) {
    tableRow = await db.get('SELECT * FROM dining_tables WHERE id = ?', [table_id]);
    if (!tableRow) throw new Error('Invalid table_id');
  }

  const shouldAppend = Boolean(tableRow && tableRow.status === 'OCCUPIED' && tableRow.active_order_id && !mark_paid);

  const result = await db.transaction(async (tx) => {
    let orderId;
    let orderNumber;
    let appended = false;

    if (shouldAppend) {
      appended = true;
      orderId = tableRow.active_order_id;
      const existingOrder = await tx.get('SELECT * FROM orders WHERE id = ?', [orderId]);
      orderNumber = existingOrder.order_number;

      for (const item of items) {
        await tx.run(
          'INSERT INTO order_items (order_id, menu_item_id, name, qty, unit_price, tax_rate, notes, station) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [
            orderId,
            item.menu_item_id ?? null,
            item.name,
            item.qty,
            item.unit_price,
            item.tax_rate ?? 5,
            item.notes ?? '',
            item.station ?? 'KITCHEN',
          ]
        );
      }

      const allItems = await tx.all('SELECT * FROM order_items WHERE order_id = ?', [orderId]);
      const totals = calculateTotals(allItems, Number(existingOrder.discount) + (Number(discount) || 0));

      await tx.run(
        `UPDATE orders
         SET subtotal = ?, cgst = ?, sgst = ?, discount = ?, total = ?,
             customer_phone = COALESCE(?, customer_phone)
         WHERE id = ?`,
        [totals.subtotal, totals.cgst, totals.sgst, totals.discount, totals.total, customer_phone, orderId]
      );
    } else {
      const totals = calculateTotals(items, discount);
      orderNumber = await generateOrderNumber(tx);
      const status = mark_paid ? 'BILLED' : 'KOT_SENT';
      const paymentStatus = mark_paid ? 'PAID' : 'UNPAID';
      const billedAt = mark_paid ? new Date().toISOString() : null;
      const effectiveMode = payment_split ? 'SPLIT' : payment_mode;
      const splitJson = payment_split ? JSON.stringify(payment_split) : null;

      const orderRes = await tx.run(
        `INSERT INTO orders (
          order_number, channel, table_id, table_name, status,
          subtotal, cgst, sgst, discount, total,
          payment_mode, payment_split_json, payment_status, customer_name, customer_phone, aggregator_order_id, billed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          orderNumber,
          channel,
          table_id,
          tableRow ? tableRow.name : null,
          status,
          totals.subtotal,
          totals.cgst,
          totals.sgst,
          totals.discount,
          totals.total,
          effectiveMode,
          splitJson,
          paymentStatus,
          customer_name,
          customer_phone,
          aggregator_order_id,
          billedAt,
        ]
      );

      orderId = Number(orderRes.lastInsertRowid);

      for (const item of items) {
        await tx.run(
          'INSERT INTO order_items (order_id, menu_item_id, name, qty, unit_price, tax_rate, notes, station) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [
            orderId,
            item.menu_item_id ?? null,
            item.name,
            item.qty,
            item.unit_price,
            item.tax_rate ?? 5,
            item.notes ?? '',
            item.station ?? 'KITCHEN',
          ]
        );
      }

      if (table_id && !mark_paid) {
        await tx.run("UPDATE dining_tables SET status = 'OCCUPIED', active_order_id = ? WHERE id = ?", [orderId, table_id]);
      }
    }

    const kotNumber = await generateKotNumber(tx);
    const primaryStation = items[0]?.station || 'KITCHEN';
    const kotRes = await tx.run(
      "INSERT INTO kot_tickets (kot_number, order_id, order_number, channel, table_name, station, items_json, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING')",
      [
        kotNumber,
        orderId,
        orderNumber,
        channel,
        tableRow ? tableRow.name : null,
        primaryStation,
        JSON.stringify(items.map((i) => ({ name: i.name, qty: i.qty, notes: i.notes || '', station: i.station || 'KITCHEN' }))),
      ]
    );

    await deductInventoryForItems(tx, items, orderNumber);
    await enqueueOutbox(tx, 'ORDER', orderId, appended ? 'APPEND_KOT' : 'CREATE', { orderNumber, channel, kotNumber });

    return {
      appended,
      order: await tx.get('SELECT * FROM orders WHERE id = ?', [orderId]),
      items: await tx.all('SELECT * FROM order_items WHERE order_id = ?', [orderId]),
      kot: await tx.get('SELECT * FROM kot_tickets WHERE id = ?', [Number(kotRes.lastInsertRowid)]),
    };
  });

  return result;
}

export async function settleOrderPayment(db, orderId, { payment_mode = 'UPI', payment_split = null, discount = null, customer_phone = null }) {
  const order = await db.get('SELECT * FROM orders WHERE id = ?', [orderId]);
  if (!order) throw new Error('Order not found');
  if (order.status === 'VOID') throw new Error('Cannot settle a voided order');

  const items = await db.all('SELECT * FROM order_items WHERE order_id = ?', [orderId]);
  const effectiveDiscount = discount !== null ? discount : order.discount;
  const totals = calculateTotals(items, effectiveDiscount);

  const effectiveMode = payment_split ? 'SPLIT' : payment_mode;
  const splitJson = payment_split ? JSON.stringify(payment_split) : null;
  const billedAt = new Date().toISOString();

  await db.transaction(async (tx) => {
    await tx.run(
      `UPDATE orders
       SET status = 'BILLED',
           payment_mode = ?,
           payment_split_json = ?,
           payment_status = 'PAID',
           subtotal = ?,
           cgst = ?,
           sgst = ?,
           discount = ?,
           total = ?,
           customer_phone = COALESCE(?, customer_phone),
           billed_at = ?
       WHERE id = ?`,
      [effectiveMode, splitJson, totals.subtotal, totals.cgst, totals.sgst, totals.discount, totals.total, customer_phone, billedAt, orderId]
    );

    if (order.table_id) {
      await tx.run("UPDATE dining_tables SET status = 'AVAILABLE', active_order_id = NULL WHERE id = ?", [order.table_id]);
    }

    await enqueueOutbox(tx, 'ORDER', orderId, 'SETTLE', { payment_mode: effectiveMode, total: totals.total });
  });

  return db.get('SELECT * FROM orders WHERE id = ?', [orderId]);
}

export async function voidOrder(db, orderId, { pin, reason = 'Cancelled by manager' }) {
  const pinRow = await db.get("SELECT value FROM settings WHERE key = 'manager_pin'");
  const expectedPin = pinRow?.value || '1234';
  if (String(pin || '') !== expectedPin) {
    throw new Error('Invalid Manager PIN');
  }

  const order = await db.get('SELECT * FROM orders WHERE id = ?', [orderId]);
  if (!order) throw new Error('Order not found');

  await db.transaction(async (tx) => {
    await tx.run("UPDATE orders SET status = 'VOID', void_reason = ? WHERE id = ?", [reason, orderId]);
    await tx.run("UPDATE kot_tickets SET status = 'COMPLETED' WHERE order_id = ?", [orderId]);
    if (order.table_id) {
      await tx.run("UPDATE dining_tables SET status = 'AVAILABLE', active_order_id = NULL WHERE id = ?", [order.table_id]);
    }
    await enqueueOutbox(tx, 'ORDER', orderId, 'VOID', { reason });
  });

  return db.get('SELECT * FROM orders WHERE id = ?', [orderId]);
}
