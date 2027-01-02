import fs from 'node:fs';
import path from 'node:path';

const AUTH_DIR = process.env.WHATSAPP_AUTH_DIR || path.join(process.cwd(), 'data', 'whatsapp-auth');
const IS_SERVERLESS = Boolean(process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);

let sock = null;
let status = 'DISCONNECTED'; // DISCONNECTED | CONNECTING | QR_READY | CONNECTED
let currentQr = null;
let connectedPhone = null;
let lastError = null;
let broadcastRef = null;

function notify() {
  if (broadcastRef) {
    broadcastRef('WHATSAPP_STATUS', getWhatsAppStatus());
  }
}

export function getWhatsAppStatus() {
  return {
    status: IS_SERVERLESS ? 'SERVERLESS_UNSUPPORTED' : status,
    qr: currentQr,
    phone: connectedPhone,
    lastError,
  };
}

export function hasSavedWhatsAppSession() {
  return fs.existsSync(path.join(AUTH_DIR, 'creds.json'));
}

export async function initWhatsApp(broadcast) {
  if (broadcast) broadcastRef = broadcast;
  if (status === 'CONNECTING' || status === 'CONNECTED') {
    return getWhatsAppStatus();
  }

  fs.mkdirSync(AUTH_DIR, { recursive: true });
  status = 'CONNECTING';
  currentQr = null;
  lastError = null;
  notify();

  try {
    const {
      default: makeWASocket,
      DisconnectReason,
      fetchLatestBaileysVersion,
      useMultiFileAuthState,
    } = await import('@whiskeysockets/baileys');
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion();

    const silentLogger = {
      level: 'silent',
      trace: () => {},
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      fatal: () => {},
      child: () => silentLogger,
    };

    sock = makeWASocket({
      version,
      auth: state,
      logger: silentLogger,
      printQRInTerminal: false,
      browser: ['design and brew POS', 'Chrome', '1.0.0'],
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        currentQr = qr;
        status = 'QR_READY';
        notify();
      }

      if (connection === 'open') {
        status = 'CONNECTED';
        currentQr = null;
        lastError = null;
        connectedPhone = sock?.user?.id ? sock.user.id.split(':')[0].split('@')[0] : 'Linked';
        notify();
      }

      if (connection === 'close') {
        const code = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = code !== DisconnectReason.loggedOut;
        sock = null;
        currentQr = null;

        if (!shouldReconnect) {
          fs.rmSync(AUTH_DIR, { recursive: true, force: true });
          status = 'DISCONNECTED';
          connectedPhone = null;
          lastError = 'WhatsApp logged out. Scan QR again to link.';
          notify();
        } else {
          status = 'DISCONNECTED';
          lastError = 'Connection closed, reconnecting...';
          notify();
          setTimeout(() => initWhatsApp(broadcastRef), 2500);
        }
      }
    });
  } catch (err) {
    status = 'DISCONNECTED';
    lastError = err instanceof Error ? err.message : 'Failed to initialize WhatsApp';
    notify();
  }

  return getWhatsAppStatus();
}

export async function disconnectWhatsApp(broadcast) {
  if (broadcast) broadcastRef = broadcast;
  try {
    if (sock) await sock.logout();
  } catch {
    // ignore logout errors if socket already closed
  }
  sock = null;
  status = 'DISCONNECTED';
  currentQr = null;
  connectedPhone = null;
  lastError = null;
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  notify();
  return getWhatsAppStatus();
}

export function formatWhatsAppJid(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits || digits.length < 10) {
    throw new Error('Valid 10-digit customer phone number is required');
  }
  const normalized = digits.length === 10 ? `91${digits}` : digits;
  return `${normalized}@s.whatsapp.net`;
}

export async function buildReceiptTextFromDb(db, orderId) {
  const order = await db.get('SELECT * FROM orders WHERE id = ?', [orderId]);
  if (!order) throw new Error('Order not found');
  const items = await db.all('SELECT * FROM order_items WHERE order_id = ?', [orderId]);
  const rows = await db.all('SELECT key, value FROM settings');
  const settings = Object.fromEntries(rows.map((r) => [r.key, r.value]));

  const cafeName = settings.merchant_name || 'design and brew (d&b) | Specialty Coffee';
  const tagline = settings.merchant_tagline || "It's never just about the coffee";
  const dateStr = new Date(order.created_at).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const itemLines = items
    .map((i) => `- ${i.qty} x ${i.name} — ₹${(i.unit_price * i.qty).toFixed(2)}`)
    .join('\n');

  const roundOff =
    Math.round((Number(order.total) - (Number(order.subtotal) - Number(order.discount) + Number(order.cgst) + Number(order.sgst))) * 100) /
    100;

  const lines = [
    `*${cafeName}*`,
    `--------------------`,
    `*Bill No:* ${order.order_number}`,
    `*Date:* ${dateStr}`,
    `--------------------`,
    itemLines || 'Items settled at counter',
    `--------------------`,
    `Subtotal: ₹${order.subtotal.toFixed(2)}`,
    ...(order.discount > 0 ? [`Discount: -₹${order.discount.toFixed(2)}`] : []),
    `CGST (2.5%): ₹${order.cgst.toFixed(2)}`,
    `SGST (2.5%): ₹${order.sgst.toFixed(2)}`,
    ...(roundOff !== 0 ? [`Round off: ${roundOff > 0 ? '+' : '-'}₹${Math.abs(roundOff).toFixed(2)}`] : []),
    `*Grand Total: ₹${order.total.toFixed(2)}*`,
    `Paid via: ${order.payment_mode || 'UPI'} (${order.payment_status})`,
    `--------------------`,
    `Thank you for visiting!`,
    `_${tagline}_`,
  ];

  if (settings.google_review_url) {
    lines.push(`Love our coffee? Leave us a review: ${settings.google_review_url}`);
  }

  return lines.join('\n');
}

export async function sendDirectWhatsAppBill(db, { orderId, phone }) {
  if (status !== 'CONNECTED' || !sock) {
    throw new Error('WhatsApp is not linked. Click "Link WhatsApp" in the top bar and scan the QR once.');
  }
  const jid = formatWhatsAppJid(phone);
  const text = await buildReceiptTextFromDb(db, orderId);
  await sock.sendMessage(jid, { text });
  return { ok: true, to: jid.split('@')[0] };
}
