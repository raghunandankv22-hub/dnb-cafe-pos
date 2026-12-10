export function toIstDateStr(rawDate) {
  if (!rawDate) return '';
  const str = String(rawDate);
  // SQLite datetime('now') is 'YYYY-MM-DD HH:MM:SS' in UTC without Z
  const iso = str.includes('T') ? str : str.replace(' ', 'T') + (str.endsWith('Z') ? '' : 'Z');
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return str.slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

export async function listIngredients(db) {
  const rows = await db.all('SELECT * FROM ingredients ORDER BY name');
  return rows.map((r) => ({
    ...r,
    is_low: r.current_stock <= r.min_stock,
  }));
}

export async function adjustStock(db, { ingredient_id, change_qty, type = 'PURCHASE', note = '' }) {
  const ing = await db.get('SELECT * FROM ingredients WHERE id = ?', [ingredient_id]);
  if (!ing) throw new Error('Ingredient not found');

  const delta = type === 'WASTAGE' ? -Math.abs(Number(change_qty)) : Math.abs(Number(change_qty));
  if (!delta) throw new Error('Quantity must be non-zero');

  await db.transaction(async (tx) => {
    await tx.run(
      'UPDATE ingredients SET current_stock = CASE WHEN current_stock + ? < 0 THEN 0 ELSE current_stock + ? END WHERE id = ?',
      [delta, delta, ingredient_id]
    );
    await tx.run('INSERT INTO stock_movements (ingredient_id, change_qty, type, note) VALUES (?, ?, ?, ?)', [
      ingredient_id,
      delta,
      type,
      note,
    ]);
  });

  const updated = await db.get('SELECT * FROM ingredients WHERE id = ?', [ingredient_id]);
  return { ...updated, is_low: updated.current_stock <= updated.min_stock };
}

export async function getZReport(db, date = null) {
  const allPaid = await db.all("SELECT * FROM orders WHERE payment_status = 'PAID' AND status != 'VOID'");
  const paidOrders = date && date !== 'ALL' ? allPaid.filter((o) => toIstDateStr(o.created_at) === date) : allPaid;

  const allVoided = await db.all("SELECT total, created_at FROM orders WHERE status = 'VOID'");
  const voidedList = date && date !== 'ALL' ? allVoided.filter((o) => toIstDateStr(o.created_at) === date) : allVoided;
  const voidCnt = voidedList.length;
  const voidTotal = voidedList.reduce((s, o) => s + Number(o.total), 0);

  const floatRow = await db.get("SELECT value FROM settings WHERE key = 'opening_float'");
  const openingFloat = Number(floatRow?.value || 2000);

  let cash = 0;
  let upi = 0;
  let card = 0;
  let aggregator = 0;
  let grossSales = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalDiscount = 0;

  for (const o of paidOrders) {
    grossSales += Number(o.total);
    totalCgst += Number(o.cgst);
    totalSgst += Number(o.sgst);
    totalDiscount += Number(o.discount);

    if (o.payment_mode === 'SPLIT' && o.payment_split_json) {
      const sp = JSON.parse(o.payment_split_json);
      cash += Number(sp.CASH || 0);
      upi += Number(sp.UPI || 0);
      card += Number(sp.CARD || 0);
    } else if (o.payment_mode === 'CASH') {
      cash += Number(o.total);
    } else if (o.payment_mode === 'UPI') {
      upi += Number(o.total);
    } else if (o.payment_mode === 'CARD') {
      card += Number(o.total);
    } else {
      aggregator += Number(o.total);
    }
  }

  return {
    paid_count: paidOrders.length,
    gross_sales: round2(grossSales),
    net_sales: round2(grossSales - totalCgst - totalSgst),
    total_cgst: round2(totalCgst),
    total_sgst: round2(totalSgst),
    total_discount: round2(totalDiscount),
    void_count: voidCnt,
    void_amount: round2(voidTotal),
    opening_float: openingFloat,
    expected_cash_in_drawer: round2(openingFloat + cash),
    payments: {
      CASH: round2(cash),
      UPI: round2(upi),
      CARD: round2(card),
      AGGREGATOR: round2(aggregator),
    },
  };
}

export async function generateGstr1Csv(db, date = null) {
  const allRows = await db.all("SELECT * FROM orders WHERE status != 'VOID' ORDER BY id ASC");
  const rows = date && date !== 'ALL' ? allRows.filter((r) => toIstDateStr(r.created_at) === date) : allRows;

  const allItems = await db.all('SELECT order_id, name, qty FROM order_items ORDER BY id ASC');
  const itemsByOrder = new Map();
  for (const it of allItems) {
    const list = itemsByOrder.get(it.order_id) || [];
    list.push(it);
    itemsByOrder.set(it.order_id, list);
  }

  const header = 'OrderNumber,Date,Channel,CustomerName,CustomerPhone,Items,Subtotal,Discount,CGST,SGST,Total,PaymentMode,PaymentStatus';
  const lines = [];
  for (const r of rows) {
    const items = itemsByOrder.get(r.id) || [];
    const itemsText = items
      .map((i) => `${i.qty}x ${i.name}`)
      .join('; ')
      .replace(/"/g, '""');
    const cname = (r.customer_name || '').replace(/"/g, '""');
    const phone = (r.customer_phone || '').replace(/"/g, '""');
    lines.push(
      [
        r.order_number,
        r.created_at,
        r.channel,
        `"${cname}"`,
        `"${phone}"`,
        `"${itemsText}"`,
        r.subtotal,
        r.discount,
        r.cgst,
        r.sgst,
        r.total,
        r.payment_mode || 'UNPAID',
        r.payment_status,
      ].join(',')
    );
  }

  return [header, ...lines].join('\n');
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
