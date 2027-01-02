import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Plus,
  Minus,
  Trash2,
  QrCode,
  MessageCircle,
  CheckCircle2,
  Ban,
  Split,
  Copy,
  Check,
  Coffee,
  AlertTriangle,
  X,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import type { AddonOption, CartItem, CatalogAddon, Ingredient, MenuItem, Order, PosSettings, VariantOption } from '../types';
import { authFetch } from '../utils/api';

const CAFE_UPI_ID = 'ombk.aahk586891b89j5d1e6w@mbk';
const CAFE_MERCHANT_ID = 'MBKM349702';
const CAFE_UPI_PARAMS = 'mbkmc=AAHK58689&mc=5812&pn=CAFE+DESIGN+AND+BREW+';

interface Props {
  menu: MenuItem[];
  orders: Order[];
  settings: PosSettings;
  lowStock: Ingredient[];
  addons: CatalogAddon[];
  waConnected: boolean;
  onOpenWaLink: () => void;
  onOrderCreated: () => void;
}

function formatWhatsAppPhone(raw?: string | null): string {
  const digits = (raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

function buildWhatsAppReceiptText(order: Order, settings: PosSettings, loyaltyLine?: string): string {
  const cafeName = settings.merchant_name || 'design and brew (d&b) | Specialty Coffee';
  const tagline = settings.merchant_tagline || "It's never just about the coffee";
  const dateStr = new Date(order.created_at).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const itemLines = (order.items || [])
    .map((i) => `- ${i.qty} x ${i.name} — ₹${(i.unit_price * i.qty).toFixed(2)}`)
    .join('\n');

  const roundOff =
    Math.round((order.total - (order.subtotal - order.discount + order.cgst + order.sgst)) * 100) / 100;

  const lines = [
    `*${cafeName}*`,
    `--------------------`,
    `*Bill No:* ${order.order_number}`,
    ...(order.customer_name ? [`*Customer:* ${order.customer_name}`] : []),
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
    ...(loyaltyLine ? [`--------------------`, loyaltyLine] : []),
    `--------------------`,
    `Thank you for visiting!`,
    `_${tagline}_`,
  ];

  if (settings.google_review_url) {
    lines.push(`Love our coffee? Leave us a review: ${settings.google_review_url}`);
  }

  return lines.join('\n');
}

export function PosBilling({ menu, orders, settings, lowStock, addons, waConnected, onOrderCreated }: Props) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [discount, setDiscount] = useState(0);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [loyalty, setLoyalty] = useState<{
    total_visits: number;
    next_visit_number: number;
    target_visits: number;
    reward_amount: number;
    is_reward_visit: boolean;
    visits_until_reward: number;
    last_name: string;
  } | null>(null);
  const [paymentMode, setPaymentMode] = useState<'UPI' | 'CASH' | 'CARD' | 'SPLIT'>('UPI');
  const [splitAmounts, setSplitAmounts] = useState({ UPI: 0, CASH: 0, CARD: 0 });
  const [lastReceipt, setLastReceipt] = useState<Order | null>(null);
  const [receiptPhone, setReceiptPhone] = useState('');
  const [sendingWa, setSendingWa] = useState(false);
  const [copiedBill, setCopiedBill] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [customizingItem, setCustomizingItem] = useState<MenuItem | null>(null);
  const [selectedVariant, setSelectedVariant] = useState<VariantOption | null>(null);
  const [selectedAddons, setSelectedAddons] = useState<AddonOption[]>([]);
  const [itemNote, setItemNote] = useState('');
  const [voidTarget, setVoidTarget] = useState<Order | null>(null);
  const [voidPin, setVoidPin] = useState('');
  const [voidReason, setVoidReason] = useState('Customer changed mind');
  const [submitting, setSubmitting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [dismissedLowStockSig, setDismissedLowStockSig] = useState('');
  const lowStockSig = lowStock.map((i) => `${i.id}:${i.current_stock}`).join(',');

  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const digits = customerPhone.replace(/\D/g, '');
    if (digits.length < 10) {
      setLoyalty(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await authFetch(`/api/customers/loyalty?phone=${encodeURIComponent(digits)}`);
        if (!res.ok) return;
        const data = await res.json();
        setLoyalty(data);
        if (data.last_name) {
          setCustomerName((prev) => (prev.trim() ? prev : data.last_name));
        }
      } catch {
        // ignore transient lookup errors
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [customerPhone]);

  const categories = useMemo(() => ['All', ...Array.from(new Set(menu.map((m) => m.category)))], [menu]);

  const filteredMenu = useMemo(() => {
    return menu.filter((item) => {
      const matchCat = category === 'All' || item.category === category;
      const matchSearch = item.name.toLowerCase().includes(search.toLowerCase());
      return matchCat && matchSearch;
    });
  }, [menu, category, search]);

  const totals = useMemo(() => {
    const subtotal = cart.reduce((s, i) => s + i.unit_price * i.qty, 0);
    const safeDisc = Math.max(0, Math.min(discount, subtotal));
    const ratio = subtotal > 0 ? (subtotal - safeDisc) / subtotal : 1;
    let tax = 0;
    for (const item of cart) {
      tax += ((item.unit_price * item.qty * ratio) * item.tax_rate) / 100;
    }
    const cgst = Math.round((tax / 2) * 100) / 100;
    const sgst = Math.round((tax / 2) * 100) / 100;
    const rawTotal = Math.round((subtotal - safeDisc + cgst + sgst) * 100) / 100;
    const total = Math.round(rawTotal + Number.EPSILON);
    const roundOff = Math.round((total - rawTotal) * 100) / 100;
    return { subtotal, discount: safeDisc, cgst, sgst, roundOff, total };
  }, [cart, discount]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'F1') {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === 'F2' && cart.length > 0) {
        e.preventDefault();
        if (paymentMode === 'UPI') setShowQrModal(true);
        else submitOrder();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  function showNotice(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(null), 3200);
  }

  function handleMenuClick(item: MenuItem) {
    if (!item.is_available) return;
    const variants: VariantOption[] = JSON.parse(item.variants_json || '[]');
    const addons: AddonOption[] = JSON.parse(item.addons_json || '[]');
    if (variants.length > 0 || addons.length > 0) {
      setCustomizingItem(item);
      setSelectedVariant(variants[0] || null);
      setSelectedAddons([]);
      setItemNote('');
    } else {
      pushCartItem(item, item.name, item.price, '');
    }
  }

  function pushCartItem(item: MenuItem, displayName: string, unitPrice: number, notes: string, qtyToAdd = 1) {
    const cleanNotes = (notes || '').trim();
    const cartKey = `${item.id}|${displayName}|${cleanNotes}`;
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.cart_key === cartKey);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: next[idx].qty + qtyToAdd };
        return next;
      }
      return [
        ...prev,
        {
          cart_key: cartKey,
          menu_item_id: item.id,
          name: displayName,
          qty: qtyToAdd,
          unit_price: unitPrice,
          tax_rate: item.tax_rate,
          station: item.station,
          notes: cleanNotes,
        },
      ];
    });
  }

  function confirmCustomization() {
    if (!customizingItem) return;
    const basePrice = selectedVariant ? selectedVariant.price : customizingItem.price;
    const addonTotal = selectedAddons.reduce((s, a) => s + a.price, 0);
    const labelParts = [customizingItem.name];
    if (selectedVariant) labelParts.push(`(${selectedVariant.name})`);
    if (selectedAddons.length > 0) labelParts.push(`+ ${selectedAddons.map((a) => a.name).join(', ')}`);
    pushCartItem(customizingItem, labelParts.join(' '), basePrice + addonTotal, itemNote.trim());
    setCustomizingItem(null);
  }

  function addPaidAddon(addon: { name: string; price: number }) {
    const cartKey = `addon|${addon.name}`;
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.cart_key === cartKey);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: next[idx].qty + 1 };
        return next;
      }
      return [
        ...prev,
        {
          cart_key: cartKey,
          menu_item_id: 0,
          name: `Add-on: ${addon.name}`,
          qty: 1,
          unit_price: addon.price,
          tax_rate: 5,
          station: 'BEVERAGE',
          notes: '',
        },
      ];
    });
  }

  function updateQty(cartKey: string, delta: number) {
    setCart((prev) =>
      prev.map((c) => (c.cart_key === cartKey ? { ...c, qty: c.qty + delta } : c)).filter((c) => c.qty > 0)
    );
  }

  async function submitOrder() {
    if (cart.length === 0) return;

    if (paymentMode === 'SPLIT') {
      const splitSum = Number(splitAmounts.UPI) + Number(splitAmounts.CASH) + Number(splitAmounts.CARD);
      if (Math.abs(splitSum - totals.total) > 1) {
        showNotice(`Split total (₹${splitSum}) must equal bill total (₹${totals.total})`);
        return;
      }
    }

    setSubmitting(true);
    try {
      const res = await authFetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'TAKEAWAY',
          table_id: null,
          items: cart.map((c) => ({ ...c, menu_item_id: c.menu_item_id || null })),
          discount: totals.discount,
          customer_name: customerName.trim() || null,
          customer_phone: customerPhone.trim() || null,
          payment_mode: paymentMode,
          payment_split: paymentMode === 'SPLIT' ? splitAmounts : null,
          mark_paid: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Order failed');

      const orderObj: Order = { ...data.order, items: data.items };
      setLastReceipt(orderObj);
      setReceiptPhone(customerPhone || '');
      if (data.whatsappSent) {
        showNotice(`Bill ${data.order.order_number} settled & sent directly on WhatsApp!`);
      } else if (data.whatsappError) {
        showNotice(`Bill ${data.order.order_number} settled (WhatsApp: ${data.whatsappError})`);
      } else {
        showNotice(`Bill ${data.order.order_number} settled`);
      }

      setCart([]);
      setDiscount(0);
      setCustomerName('');
      setCustomerPhone('');
      setShowQrModal(false);
      onOrderCreated();
    } catch (e) {
      showNotice(e instanceof Error ? e.message : 'Failed to create bill');
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmVoid() {
    if (!voidTarget) return;
    const res = await authFetch(`/api/orders/${voidTarget.id}/void`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: voidPin, reason: voidReason }),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Void failed');
      return;
    }
    showNotice(`Bill ${voidTarget.order_number} voided`);
    setVoidTarget(null);
    setVoidPin('');
    onOrderCreated();
  }

  function getLoyaltyLineForOrder(order: Order): string {
    const targetVisits = Math.max(0, Number(settings.loyalty_target_visits ?? 6));
    const rewardAmount = Math.max(0, Number(settings.loyalty_reward_amount ?? 100));
    if (targetVisits <= 0) return '';
    const digits = (receiptPhone || order.customer_phone || '').replace(/\D/g, '');
    const last10 = digits.length >= 10 ? digits.slice(-10) : '';
    if (!last10) return '';

    const matchingCount = orders.filter((o) => {
      if (o.status === 'VOID') return false;
      const d = (o.customer_phone || '').replace(/\D/g, '');
      return (d.length >= 10 ? d.slice(-10) : '') === last10;
    }).length;

    // Ensure the current settled order is counted at least once
    const hasCurrent = orders.some((o) => o.id === order.id);
    const visitCount = hasCurrent ? Math.max(1, matchingCount) : matchingCount + 1;
    const rem = visitCount % targetVisits;
    const visitsLeft = targetVisits - rem;

    if (rem === 0) {
      const tpl =
        settings.loyalty_unlocked_template?.trim() ||
        '*CONGRATS! Coffee Reward Unlocked (Visit #{visit}):* You earned *₹{reward} OFF* on your coffee today!';
      return tpl
        .replace(/\{visit\}/g, String(visitCount))
        .replace(/\{target\}/g, String(targetVisits))
        .replace(/\{left\}/g, '0')
        .replace(/\{reward\}/g, String(rewardAmount));
    }

    const defaultProgress =
      visitsLeft === 1
        ? '*Coffee Rewards (Visit {visit}/{target}):* Almost there! Just *1 more visit* to unlock *₹{reward} OFF* your next coffee!'
        : '*Coffee Rewards (Visit {visit}/{target}):* Yay! Only *{left} more visits* to unlock *₹{reward} OFF* your favorite coffee!';
    const tpl = settings.loyalty_message_template?.trim() || defaultProgress;
    return tpl
      .replace(/\{visit\}/g, String(rem))
      .replace(/\{target\}/g, String(targetVisits))
      .replace(/\{left\}/g, String(visitsLeft))
      .replace(/\{reward\}/g, String(rewardAmount));
  }

  function getWhatsAppUrl(order: Order) {
    const text = encodeURIComponent(buildWhatsAppReceiptText(order, settings, getLoyaltyLineForOrder(order)));
    const phone = formatWhatsAppPhone(receiptPhone || order.customer_phone);
    return phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`;
  }

  async function copyBillText(order: Order) {
    await navigator.clipboard.writeText(buildWhatsAppReceiptText(order, settings, getLoyaltyLineForOrder(order)));
    setCopiedBill(true);
    setTimeout(() => setCopiedBill(false), 2000);
  }

  async function sendDirectWa(order: Order) {
    const targetPhone = (receiptPhone || order.customer_phone || '').trim();
    if (!targetPhone) {
      showNotice('Enter customer 10-digit WhatsApp number');
      return;
    }
    setSendingWa(true);
    try {
      const res = await authFetch('/api/whatsapp/send-bill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: order.id, phone: targetPhone }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to send');
      showNotice(`Bill ${order.order_number} sent directly to +${data.to}`);
    } catch (e) {
      showNotice(e instanceof Error ? e.message : 'WhatsApp send failed');
    } finally {
      setSendingWa(false);
    }
  }

  const activeUpiId = (settings.merchant_upi_id || CAFE_UPI_ID).trim();
  const isCafeMbkUpi = activeUpiId === CAFE_UPI_ID;
  const upiUri = isCafeMbkUpi
    ? `upi://pay?pa=${activeUpiId}&${CAFE_UPI_PARAMS}&am=${totals.total.toFixed(2)}&cu=INR&tn=${encodeURIComponent('Counter Order')}`
    : `upi://pay?pa=${encodeURIComponent(activeUpiId)}&pn=${encodeURIComponent(
        settings.merchant_name || 'design and brew'
      )}&am=${totals.total.toFixed(2)}&cu=INR&tn=${encodeURIComponent('Counter Order')}`;

  const recentBills = orders.filter((o) => o.status !== 'VOID').slice(0, 6);

  return (
    <div className={`grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 items-start ${cart.length > 0 ? 'pb-20 lg:pb-0' : ''}`}>
      {toast && (
        <div className="fixed bottom-16 lg:bottom-4 left-3 right-3 sm:left-auto sm:right-4 z-50 bg-slate-900 text-white border border-slate-700 px-4 py-2.5 rounded-xl text-xs font-semibold shadow-xl flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* LEFT: Cafe Menu & Categories */}
      <div className="lg:col-span-8 space-y-2.5 sm:space-y-3 min-w-0">
        {lowStock.length > 0 && dismissedLowStockSig !== lowStockSig && (
          <div className="bg-rose-50 border border-rose-200 text-rose-800 rounded-xl px-3 py-2 text-xs flex items-start justify-between gap-2 shadow-xs">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold">Low Stock Alert:</span>{' '}
                {lowStock.map((i) => `${i.name} (${i.current_stock} ${i.unit})`).join(' · ')}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setDismissedLowStockSig(lowStockSig)}
              className="p-0.5 rounded-md text-rose-500 hover:text-rose-800 hover:bg-rose-100 shrink-0"
              aria-label="Dismiss low stock alert"
              title="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
        <div className="bg-white border border-slate-200 shadow-xs rounded-xl p-2.5 sm:p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                ref={searchRef}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search Cappuccino, Matcha, Tea..."
                className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-9 pr-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-emerald-600"
              />
            </div>
            <div className="text-[11px] text-slate-500 font-medium hidden md:block">
              <kbd className="px-1.5 py-0.5 bg-slate-100 border border-slate-200 rounded">F1</kbd> Search ·{' '}
              <kbd className="px-1.5 py-0.5 bg-slate-100 border border-slate-200 rounded">F2</kbd> Settle
            </div>
          </div>

          <div className="flex overflow-x-auto no-scrollbar sm:flex-wrap gap-1.5 pb-0.5 sm:pb-0">
            {categories.map((cat) => (
              <button
                key={cat}
                onClick={() => setCategory(cat)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap shrink-0 transition ${
                  category === cat
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {/* Menu Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2 sm:gap-2.5">
          {filteredMenu.map((item) => {
            const hasVariants = JSON.parse(item.variants_json || '[]').length > 0;
            const hasAddons = JSON.parse(item.addons_json || '[]').length > 0;
            return (
              <button
                key={item.id}
                disabled={!item.is_available}
                onClick={() => handleMenuClick(item)}
                className={`text-left p-2.5 sm:p-3 rounded-xl border transition flex flex-col justify-between min-h-[96px] sm:min-h-[104px] group ${
                  item.is_available
                    ? 'bg-white border-slate-200 hover:border-emerald-500 hover:shadow-sm active:scale-[0.98]'
                    : 'bg-slate-100 border-slate-200 opacity-50 cursor-not-allowed'
                }`}
              >
                <div className="space-y-1 min-w-0 w-full">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[9px] sm:text-[10px] uppercase tracking-wide font-semibold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded truncate">
                      {item.category}
                    </span>
                    {(hasVariants || hasAddons) && (
                      <span className="text-[9px] sm:text-[10px] text-slate-400 font-medium shrink-0">+Opts</span>
                    )}
                  </div>
                  <div className="font-bold text-xs text-slate-900 line-clamp-2 leading-snug">{item.name}</div>
                </div>
                <div className="flex items-center justify-between mt-2.5 pt-2 border-t border-slate-100 w-full">
                  <span className="text-xs sm:text-sm font-black text-slate-900">₹{item.price}</span>
                  {item.is_available ? (
                    <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 group-hover:bg-emerald-600 group-hover:text-white px-2 py-0.5 rounded-md transition">
                      + Add
                    </span>
                  ) : (
                    <span className="text-[10px] font-semibold text-rose-600">Sold Out</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* RIGHT: Cart, Checkout & WhatsApp Receipt */}
      <div id="counter-bill" className="lg:col-span-4 space-y-3 lg:sticky lg:top-16 scroll-mt-28 min-w-0">
        <div className="bg-white border border-slate-200 shadow-xs rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <Coffee className="w-4 h-4 text-emerald-600" />
              Counter Bill ({cart.reduce((s, i) => s + i.qty, 0)} items)
            </h2>
            {cart.length > 0 && (
              <button
                onClick={() => setCart([])}
                className="text-[11px] text-rose-600 hover:underline font-medium"
              >
                Clear
              </button>
            )}
          </div>

          {cart.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">
              Tap any coffee, matcha, tea, or infusion from the menu to start billing.
            </div>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {cart.map((c) => (
                <div key={c.cart_key} className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-100 rounded-lg p-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-slate-900 truncate">{c.name}</div>
                    {c.notes && <div className="text-[10px] text-emerald-700">{c.notes}</div>}
                    <div className="text-[11px] text-slate-500">₹{c.unit_price} each</div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => updateQty(c.cart_key, -1)}
                      className="w-6 h-6 rounded-md bg-white border border-slate-200 flex items-center justify-center hover:bg-slate-100"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="text-xs font-bold w-5 text-center">{c.qty}</span>
                    <button
                      onClick={() => updateQty(c.cart_key, 1)}
                      className="w-6 h-6 rounded-md bg-white border border-slate-200 flex items-center justify-center hover:bg-slate-100"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                    <button
                      onClick={() => updateQty(c.cart_key, -c.qty)}
                      className="w-6 h-6 rounded-md text-rose-500 hover:bg-rose-50 flex items-center justify-center ml-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Quick Add-ons */}
          {addons.filter((a) => a.is_active !== 0).length > 0 && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-2">
              <div className="text-[10px] font-bold text-slate-500 uppercase">Quick Add-ons</div>
              <div className="grid grid-cols-2 gap-1.5">
                {addons
                  .filter((a) => a.is_active !== 0)
                  .map((ad) => (
                    <button
                      key={ad.id}
                      type="button"
                      onClick={() => addPaidAddon(ad)}
                      className="flex items-center justify-between gap-1 px-2 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-[11px] font-semibold text-emerald-800 text-left"
                    >
                      <span className="truncate">+ {ad.name}</span>
                      <span className="shrink-0 font-bold text-emerald-700">₹{ad.price}</span>
                    </button>
                  ))}
              </div>
            </div>
          )}

          {/* Customer Name, WhatsApp & Discount */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
            <div>
              <label className="text-[10px] font-semibold text-slate-500 uppercase">Customer Name</label>
              <input
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Name (optional)"
                className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:border-emerald-600"
              />
            </div>
            <div>
              <label className="text-[10px] font-semibold text-slate-500 uppercase">WhatsApp No.</label>
              <input
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="10-digit mobile"
                className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:border-emerald-600"
              />
            </div>
            <div>
              <label className="text-[10px] font-semibold text-slate-500 uppercase">Discount (₹)</label>
              <input
                type="number"
                min={0}
                value={discount || ''}
                onChange={(e) => setDiscount(Number(e.target.value) || 0)}
                placeholder="0"
                className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:border-emerald-600"
              />
            </div>
          </div>

          {loyalty && loyalty.target_visits > 0 && (
            <div
              className={`rounded-xl px-3 py-2 border text-xs flex flex-wrap items-center justify-between gap-2 ${
                loyalty.is_reward_visit
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : 'bg-amber-50/70 border-amber-200 text-amber-900'
              }`}
            >
              <div className="space-y-1">
                <div className="font-bold flex items-center gap-1.5">
                  <span>
                    {loyalty.is_reward_visit
                      ? `Visit #${loyalty.next_visit_number} · Reward Unlocked!`
                      : `Loyalty Visit #${loyalty.next_visit_number}`}
                  </span>
                  <span className="text-[11px] font-medium opacity-80">
                    ({loyalty.is_reward_visit
                      ? `₹${loyalty.reward_amount} off eligible`
                      : `${loyalty.visits_until_reward} more for ₹${loyalty.reward_amount} off`})
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  {Array.from({ length: Math.min(loyalty.target_visits, 12) }).map((_, idx) => {
                    const cyclePos =
                      loyalty.next_visit_number % loyalty.target_visits === 0
                        ? loyalty.target_visits
                        : loyalty.next_visit_number % loyalty.target_visits;
                    const filled = idx < cyclePos;
                    return (
                      <span
                        key={idx}
                        className={`w-2.5 h-2.5 rounded-full border ${
                          filled
                            ? 'bg-emerald-600 border-emerald-600'
                            : 'bg-white border-slate-300'
                        }`}
                      />
                    );
                  })}
                </div>
              </div>
              {loyalty.is_reward_visit && loyalty.reward_amount > 0 && (
                <button
                  type="button"
                  onClick={() => setDiscount(loyalty.reward_amount)}
                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold shrink-0"
                >
                  Apply ₹{loyalty.reward_amount} Off
                </button>
              )}
            </div>
          )}

          {/* Totals */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1 text-xs">
            <div className="flex justify-between text-slate-600">
              <span>Subtotal</span>
              <span>₹{totals.subtotal.toFixed(2)}</span>
            </div>
            {totals.discount > 0 && (
              <div className="flex justify-between text-emerald-700 font-medium">
                <span>Discount</span>
                <span>-₹{totals.discount.toFixed(2)}</span>
              </div>
            )}
            <div className="flex justify-between text-slate-500 text-[11px]">
              <span>CGST (2.5%) + SGST (2.5%)</span>
              <span>₹{(totals.cgst + totals.sgst).toFixed(2)}</span>
            </div>
            {totals.roundOff !== 0 && (
              <div className="flex justify-between text-slate-500 text-[11px]">
                <span>Round off</span>
                <span>
                  {totals.roundOff > 0 ? '+' : '-'}₹{Math.abs(totals.roundOff).toFixed(2)}
                </span>
              </div>
            )}
            <div className="flex justify-between text-base font-black text-slate-900 border-t border-slate-200 pt-1.5 mt-1">
              <span>Grand Total</span>
              <span>₹{totals.total.toFixed(2)}</span>
            </div>
          </div>

          {/* Payment Mode */}
          <div className="grid grid-cols-4 gap-1.5">
            {(['UPI', 'CASH', 'CARD', 'SPLIT'] as const).map((mode) => (
              <button
                key={mode}
                onClick={() => setPaymentMode(mode)}
                className={`py-2 rounded-lg text-xs font-bold border transition flex items-center justify-center gap-1 ${
                  paymentMode === mode
                    ? 'bg-emerald-600 border-emerald-600 text-white'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                {mode === 'SPLIT' && <Split className="w-3 h-3" />}
                {mode}
              </button>
            ))}
          </div>

          {paymentMode === 'SPLIT' && (
            <div className="grid grid-cols-3 gap-2 bg-slate-50 border border-slate-200 rounded-lg p-2">
              {(['UPI', 'CASH', 'CARD'] as const).map((k) => (
                <div key={k}>
                  <label className="text-[10px] font-bold text-slate-600">{k} (₹)</label>
                  <input
                    type="number"
                    value={splitAmounts[k] || ''}
                    onChange={(e) => setSplitAmounts((p) => ({ ...p, [k]: Number(e.target.value) || 0 }))}
                    className="w-full bg-white border border-slate-200 rounded px-2 py-1 text-xs mt-0.5"
                  />
                </div>
              ))}
            </div>
          )}

          <button
            disabled={cart.length === 0 || submitting}
            onClick={() => {
              if (paymentMode === 'UPI') {
                setShowQrModal(true);
              } else {
                submitOrder();
              }
            }}
            className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold shadow-xs transition flex items-center justify-center gap-1.5"
          >
            {paymentMode === 'UPI' ? <QrCode className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
            {paymentMode === 'UPI' ? `Show UPI QR & Settle (₹${totals.total.toFixed(0)})` : `Settle Bill (₹${totals.total.toFixed(0)})`}
          </button>
        </div>

        {/* WhatsApp Digital Bill Card */}
        {lastReceipt && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 space-y-3 shadow-xs">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs font-bold text-emerald-900 flex items-center gap-1.5">
                  <MessageCircle className="w-4 h-4 text-emerald-600" />
                  WhatsApp Bill Ready — {lastReceipt.order_number}
                </div>
                <div className="text-[11px] text-emerald-700">
                  Total ₹{lastReceipt.total.toFixed(2)} · Paid via {lastReceipt.payment_mode}
                </div>
              </div>
              <button
                onClick={() => setLastReceipt(null)}
                className="text-[11px] text-slate-500 hover:text-slate-800"
              >
                Dismiss
              </button>
            </div>

            <input
              value={receiptPhone}
              onChange={(e) => setReceiptPhone(e.target.value)}
              placeholder="Customer WhatsApp number (optional)"
              className="w-full bg-white border border-emerald-200 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:border-emerald-600"
            />

            <div className="grid grid-cols-2 gap-2">
              {waConnected ? (
                <button
                  disabled={sendingWa}
                  onClick={() => sendDirectWa(lastReceipt)}
                  className="py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-xs transition"
                >
                  <MessageCircle className="w-4 h-4" />
                  {sendingWa ? 'Sending...' : 'Send Directly'}
                </button>
              ) : (
                <a
                  href={getWhatsAppUrl(lastReceipt)}
                  target="_blank"
                  rel="noreferrer"
                  className="py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-xs transition"
                >
                  <MessageCircle className="w-4 h-4" /> Send on WhatsApp
                </a>
              )}
              <button
                onClick={() => copyBillText(lastReceipt)}
                className="py-2.5 px-3 rounded-xl bg-white hover:bg-slate-50 border border-emerald-300 text-emerald-900 text-xs font-bold flex items-center justify-center gap-1.5 transition"
              >
                {copiedBill ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                {copiedBill ? 'Copied!' : 'Copy Bill Text'}
              </button>
            </div>
          </div>
        )}

        {/* Recent Bills */}
        {recentBills.length > 0 && (
          <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2 shadow-xs">
            <div className="text-xs font-bold text-slate-800">Recent Bills</div>
            <div className="space-y-1.5">
              {recentBills.map((o) => (
                <div key={o.id} className="flex items-center justify-between text-xs py-1.5 border-b border-slate-100 last:border-0">
                  <div>
                    <span className="font-bold text-slate-900">{o.order_number}</span>{' '}
                    <span className="text-slate-600">· ₹{o.total.toFixed(0)}</span>{' '}
                    <span className="text-[10px] text-slate-400">({o.payment_mode || 'PAID'})</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => {
                        setLastReceipt(o);
                        setReceiptPhone(o.customer_phone || '');
                      }}
                      className="px-2 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-semibold flex items-center gap-1"
                    >
                      <MessageCircle className="w-3 h-3" /> WhatsApp
                    </button>
                    <button
                      onClick={() => setVoidTarget(o)}
                      className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                      title="Void Bill"
                    >
                      <Ban className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Variant / Add-on Modal */}
      {customizingItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-sm w-full space-y-4 shadow-2xl">
            <div>
              <h3 className="text-sm font-bold text-slate-900">{customizingItem.name}</h3>
              <p className="text-xs text-slate-500">Choose style & add-ons</p>
            </div>

            {JSON.parse(customizingItem.variants_json || '[]').length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-600 uppercase">Variant</div>
                <div className="flex flex-wrap gap-2">
                  {(JSON.parse(customizingItem.variants_json || '[]') as VariantOption[]).map((v) => (
                    <button
                      key={v.name}
                      onClick={() => setSelectedVariant(v)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                        selectedVariant?.name === v.name
                          ? 'bg-emerald-600 border-emerald-600 text-white'
                          : 'bg-slate-50 border-slate-200 text-slate-700'
                      }`}
                    >
                      {v.name} · ₹{v.price}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {JSON.parse(customizingItem.addons_json || '[]').length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-600 uppercase">Add-ons</div>
                <div className="flex flex-wrap gap-2">
                  {(JSON.parse(customizingItem.addons_json || '[]') as AddonOption[]).map((a) => {
                    const active = selectedAddons.some((x) => x.name === a.name);
                    return (
                      <button
                        key={a.name}
                        onClick={() =>
                          setSelectedAddons((prev) =>
                            active ? prev.filter((x) => x.name !== a.name) : [...prev, a]
                          )
                        }
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                          active
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'bg-slate-50 border-slate-200 text-slate-700'
                        }`}
                      >
                        {a.name} +₹{a.price}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <input
              value={itemNote}
              onChange={(e) => setItemNote(e.target.value)}
              placeholder="Barista note (e.g. Less sugar, extra hot)..."
              className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs"
            />

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setCustomizingItem(null)}
                className="py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={confirmCustomization}
                className="py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold"
              >
                Add to Bill
              </button>
            </div>
          </div>
        </div>
      )}

      {/* UPI QR Modal */}
      {showQrModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-6 max-w-sm w-full text-center space-y-4 shadow-2xl">
            <h3 className="text-base font-bold text-slate-900">Scan & Pay via UPI</h3>
            <div className="text-2xl font-black text-slate-900">₹{totals.total.toFixed(2)}</div>
            <div className="bg-slate-50 border border-slate-200 p-4 rounded-xl inline-block mx-auto">
              <QRCodeSVG value={upiUri} size={200} />
            </div>
            <div className="space-y-0.5">
              <div className="text-xs text-slate-600 font-mono break-all">
                {activeUpiId}
              </div>
              {isCafeMbkUpi && (
                <div className="text-[11px] text-slate-400 font-medium">
                  Merchant ID: {CAFE_MERCHANT_ID} · CAFE DESIGN AND BREW
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setShowQrModal(false)}
                className="py-2.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={submitOrder}
                className="py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                Payment Received
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Sticky Cart Summary Bar */}
      {cart.length > 0 && (
        <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 px-3 py-2.5 shadow-lg flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-bold text-slate-900">
              {cart.reduce((s, i) => s + i.qty, 0)} items · ₹{totals.total.toFixed(0)}
            </div>
            <div className="text-[10px] text-slate-500">Tap to review &amp; settle bill</div>
          </div>
          <button
            onClick={() => document.getElementById('counter-bill')?.scrollIntoView({ behavior: 'smooth' })}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs"
          >
            View Bill ↓
          </button>
        </div>
      )}

      {/* Void Bill Modal */}
      {voidTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-sm w-full space-y-3 shadow-2xl">
            <h3 className="text-sm font-bold text-rose-700">Void Bill {voidTarget.order_number}</h3>
            <input
              type="password"
              value={voidPin}
              onChange={(e) => setVoidPin(e.target.value)}
              placeholder="Manager PIN (default: 1234)"
              className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs"
            />
            <input
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="Reason"
              className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setVoidTarget(null)}
                className="py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={confirmVoid}
                className="py-2 rounded-xl bg-rose-600 text-white text-xs font-bold"
              >
                Confirm Void
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
