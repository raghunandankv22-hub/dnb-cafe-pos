import { useCallback, useEffect, useState } from 'react';
import { BarChart3, CheckCircle2, Download, Wallet, Users, Plus, Receipt, Calendar } from 'lucide-react';
import type { Order, PosSettings } from '../types';
import { authFetch, getToken } from '../utils/api';

function getTodayIst(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function orderToIstDate(rawDate: string): string {
  if (!rawDate) return '';
  const str = String(rawDate);
  const iso = str.includes('T') ? str : str.replace(' ', 'T') + (str.endsWith('Z') ? '' : 'Z');
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return str.slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

interface SummaryData {
  totals: {
    total_orders: number;
    gross_revenue: number;
    total_cgst: number;
    total_sgst: number;
    total_discount: number;
  };
  topItems: { name: string; qty_sold: number; revenue: number }[];
}

interface ZReportData {
  paid_count: number;
  gross_sales: number;
  net_sales: number;
  total_cgst: number;
  total_sgst: number;
  total_discount: number;
  void_count: number;
  void_amount: number;
  opening_float: number;
  expected_cash_in_drawer: number;
  payments: { CASH: number; UPI: number; CARD: number };
}

interface StaffRow {
  id: number;
  name: string;
  role: string;
  is_active: number;
}

interface Props {
  orders: Order[];
  settings: PosSettings;
  onSettingsSaved: () => void;
}

export function ReportsReconcile({ orders, settings, onSettingsSaved }: Props) {
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayIst());
  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [zReport, setZReport] = useState<ZReportData | null>(null);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffRole, setNewStaffRole] = useState('CASHIER');
  const [newStaffPin, setNewStaffPin] = useState('');
  const [staffMsg, setStaffMsg] = useState<string | null>(null);

  const [upiId, setUpiId] = useState(settings.merchant_upi_id || '');
  const [merchantName, setMerchantName] = useState(settings.merchant_name || '');
  const [merchantAddress, setMerchantAddress] = useState(settings.merchant_address || '');
  const [merchantPhone, setMerchantPhone] = useState(settings.merchant_phone || '');
  const [reviewUrl, setReviewUrl] = useState(settings.google_review_url || '');
  const [openingFloat, setOpeningFloat] = useState(settings.opening_float || '2000');
  const [loyaltyTarget, setLoyaltyTarget] = useState(settings.loyalty_target_visits || '6');
  const [loyaltyReward, setLoyaltyReward] = useState(settings.loyalty_reward_amount || '100');
  const [loyaltyMsgTemplate, setLoyaltyMsgTemplate] = useState(
    settings.loyalty_message_template ||
      '*Coffee Rewards (Visit {visit}/{target}):* Yay! Only *{left} more visit(s)* to unlock *₹{reward} OFF* your favorite coffee!'
  );
  const [loyaltyUnlockedTemplate, setLoyaltyUnlockedTemplate] = useState(
    settings.loyalty_unlocked_template ||
      '*CONGRATS! Coffee Reward Unlocked (Visit #{visit}):* You earned *₹{reward} OFF* on your coffee today!'
  );
  const [savedMsg, setSavedMsg] = useState(false);

  useEffect(() => {
    setUpiId(settings.merchant_upi_id || '');
    setMerchantName(settings.merchant_name || '');
    setMerchantAddress(settings.merchant_address || '');
    setMerchantPhone(settings.merchant_phone || '');
    setReviewUrl(settings.google_review_url || '');
    setOpeningFloat(settings.opening_float || '2000');
    setLoyaltyTarget(settings.loyalty_target_visits || '6');
    setLoyaltyReward(settings.loyalty_reward_amount || '100');
    setLoyaltyMsgTemplate(
      settings.loyalty_message_template ||
        '*Coffee Rewards (Visit {visit}/{target}):* Yay! Only *{left} more visit(s)* to unlock *₹{reward} OFF* your favorite coffee!'
    );
    setLoyaltyUnlockedTemplate(
      settings.loyalty_unlocked_template ||
        '*CONGRATS! Coffee Reward Unlocked (Visit #{visit}):* You earned *₹{reward} OFF* on your coffee today!'
    );
  }, [settings]);

  const loadReports = useCallback(async () => {
    const q = selectedDate ? `?date=${encodeURIComponent(selectedDate)}` : '';
    const [sRes, zRes, stRes] = await Promise.all([
      authFetch(`/api/reports/summary${q}`),
      authFetch(`/api/reports/z-report${q}`),
      authFetch('/api/staff'),
    ]);
    if (sRes.ok) setSummary(await sRes.json());
    if (zRes.ok) setZReport(await zRes.json());
    if (stRes.ok) setStaff(await stRes.json());
  }, [selectedDate]);

  useEffect(() => {
    loadReports();
  }, [orders, selectedDate, loadReports]);

  async function saveSettings() {
    await authFetch('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchant_upi_id: upiId,
        merchant_name: merchantName,
        merchant_address: merchantAddress,
        merchant_phone: merchantPhone,
        google_review_url: reviewUrl,
        opening_float: openingFloat,
        loyalty_target_visits: loyaltyTarget,
        loyalty_reward_amount: loyaltyReward,
        loyalty_message_template: loyaltyMsgTemplate,
        loyalty_unlocked_template: loyaltyUnlockedTemplate,
      }),
    });
    onSettingsSaved();
    setSavedMsg(true);
    setTimeout(() => setSavedMsg(false), 2500);
  }

  async function addStaff() {
    const res = await authFetch('/api/staff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newStaffName, role: newStaffRole, pin: newStaffPin }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStaffMsg(data.error || 'Could not add staff');
      return;
    }
    setNewStaffName('');
    setNewStaffPin('');
    setStaffMsg(`Added ${data.name}`);
    loadReports();
    setTimeout(() => setStaffMsg(null), 3000);
  }

  async function toggleStaff(id: number) {
    await authFetch(`/api/staff/${id}/toggle`, { method: 'PATCH' });
    loadReports();
  }

  async function downloadGstr1() {
    const q = selectedDate ? `?date=${encodeURIComponent(selectedDate)}` : '';
    const res = await fetch(`/api/reports/gstr1.csv${q}`, {
      headers: { Authorization: `Bearer ${getToken()}` },
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `design-and-brew-sales-${selectedDate || 'all'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const validOrders = orders.filter(
    (o) => o.status !== 'VOID' && (!selectedDate || selectedDate === 'ALL' || orderToIstDate(o.created_at) === selectedDate)
  );

  return (
    <div className="space-y-4">
      {/* Date Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="flex items-center justify-center sm:justify-start gap-2 text-xs font-bold text-slate-900">
          <Calendar className="w-4 h-4 text-emerald-600" />
          <span>Report Date:</span>
          <span className="text-emerald-700">{selectedDate === 'ALL' ? 'All Dates' : selectedDate}</span>
        </div>
        <div className="w-full sm:w-auto grid grid-cols-[1fr_auto_auto] sm:flex items-center gap-1.5">
          <input
            type="date"
            value={selectedDate === 'ALL' ? '' : selectedDate}
            onChange={(e) => setSelectedDate(e.target.value || getTodayIst())}
            className="w-full sm:w-auto bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-center sm:text-left"
          />
          <button
            onClick={() => setSelectedDate(getTodayIst())}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition text-center ${
              selectedDate === getTodayIst()
                ? 'bg-emerald-600 border-emerald-600 text-white'
                : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            Today
          </button>
          <button
            onClick={() => setSelectedDate('ALL')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition text-center ${
              selectedDate === 'ALL'
                ? 'bg-emerald-600 border-emerald-600 text-white'
                : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            All Time
          </button>
        </div>
      </div>
      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-3 sm:p-4 shadow-xs text-center flex flex-col items-center justify-center">
          <div className="text-[10px] sm:text-[11px] font-semibold text-slate-500 uppercase">Total Bills</div>
          <div className="text-xl sm:text-2xl font-black text-slate-900 mt-1">{summary?.totals.total_orders ?? 0}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3 sm:p-4 shadow-xs text-center flex flex-col items-center justify-center">
          <div className="text-[10px] sm:text-[11px] font-semibold text-slate-500 uppercase">Gross Sales</div>
          <div className="text-xl sm:text-2xl font-black text-emerald-700 mt-1">
            ₹{(summary?.totals.gross_revenue ?? 0).toFixed(0)}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3 sm:p-4 shadow-xs text-center flex flex-col items-center justify-center">
          <div className="text-[10px] sm:text-[11px] font-semibold text-slate-500 uppercase">GST Collected</div>
          <div className="text-xl sm:text-2xl font-black text-sky-700 mt-1">
            ₹{((summary?.totals.total_cgst ?? 0) + (summary?.totals.total_sgst ?? 0)).toFixed(0)}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3 sm:p-4 shadow-xs text-center flex flex-col items-center justify-center">
          <div className="text-[10px] sm:text-[11px] font-semibold text-slate-500 uppercase">Discounts</div>
          <div className="text-xl sm:text-2xl font-black text-slate-800 mt-1">
            ₹{(summary?.totals.total_discount ?? 0).toFixed(0)}
          </div>
        </div>
      </div>

      {/* Item-Wise Sales + Order History with Items */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-xs">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-emerald-600" />
            Item-Wise Sales
          </h2>
          {!summary?.topItems || summary.topItems.length === 0 ? (
            <div className="text-xs text-slate-400 py-6 text-center">No items sold yet.</div>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-slate-500 border-b border-slate-200 sticky top-0 bg-white">
                  <tr>
                    <th className="py-2">Item</th>
                    <th className="py-2 text-right">Qty</th>
                    <th className="py-2 text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {summary.topItems.map((it) => (
                    <tr key={it.name}>
                      <td className="py-2 font-semibold text-slate-900">{it.name}</td>
                      <td className="py-2 text-right font-bold text-slate-700">{it.qty_sold}</td>
                      <td className="py-2 text-right font-bold text-slate-900">₹{it.revenue.toFixed(0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-3 sm:p-4 space-y-3 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Receipt className="w-4 h-4 text-emerald-600" />
              Order Register &amp; Items
            </h2>
            <button
              onClick={downloadGstr1}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
          </div>
          {validOrders.length === 0 ? (
            <div className="text-xs text-slate-400 py-6 text-center">No bills recorded yet.</div>
          ) : (
            <>
              {/* Mobile Order Cards (< md) */}
              <div className="md:hidden space-y-2 max-h-80 overflow-y-auto">
                {validOrders.map((o) => (
                  <div key={o.id} className="border border-slate-200 rounded-xl p-3 bg-slate-50/70 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <span className="text-xs font-bold text-slate-900">{o.order_number}</span>
                        {o.customer_name && <span className="text-[11px] font-medium text-emerald-700 ml-1.5">({o.customer_name})</span>}
                        <span className="text-[10px] text-slate-400 ml-1.5">
                          {new Date(o.created_at).toLocaleTimeString('en-IN', { timeStyle: 'short' })}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600">
                          {o.payment_mode || 'PAID'}
                        </span>
                        <span className="text-xs font-black text-slate-900">₹{o.total.toFixed(0)}</span>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-700 leading-snug">
                      {o.items && o.items.length > 0
                        ? o.items.map((i) => `${i.qty}× ${i.name}`).join(', ')
                        : '—'}
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table (>= md) */}
              <div className="hidden md:block overflow-x-auto max-h-72 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-slate-500 border-b border-slate-200 sticky top-0 bg-white">
                    <tr>
                      <th className="py-2">Bill #</th>
                      <th className="py-2">Items Ordered</th>
                      <th className="py-2">Mode</th>
                      <th className="py-2 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {validOrders.map((o) => (
                      <tr key={o.id}>
                        <td className="py-2.5 font-bold text-slate-900 whitespace-nowrap align-top">
                          {o.order_number}
                          {o.customer_name && <div className="text-[10px] font-medium text-emerald-700">{o.customer_name}</div>}
                          <div className="text-[10px] font-normal text-slate-400">
                            {new Date(o.created_at).toLocaleTimeString('en-IN', { timeStyle: 'short' })}
                          </div>
                        </td>
                        <td className="py-2.5 text-slate-700 align-top">
                          {o.items && o.items.length > 0
                            ? o.items.map((i) => `${i.qty}× ${i.name}`).join(', ')
                            : '—'}
                        </td>
                        <td className="py-2.5 text-slate-500 whitespace-nowrap align-top">{o.payment_mode || 'PAID'}</td>
                        <td className="py-2.5 text-right font-bold text-slate-900 whitespace-nowrap align-top">
                          ₹{o.total.toFixed(0)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Cash Drawer + Cafe Settings */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-xs">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Wallet className="w-4 h-4 text-emerald-600" />
            Day Closing & Payment Split
          </h2>

          {zReport && (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-2">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-2 sm:p-2.5">
                  <div className="text-[10px] text-slate-500 font-semibold">UPI</div>
                  <div className="text-sm sm:text-base font-black text-slate-900">₹{zReport.payments.UPI.toFixed(0)}</div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-2 sm:p-2.5">
                  <div className="text-[10px] text-slate-500 font-semibold">CASH</div>
                  <div className="text-sm sm:text-base font-black text-slate-900">₹{zReport.payments.CASH.toFixed(0)}</div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-2 sm:p-2.5">
                  <div className="text-[10px] text-slate-500 font-semibold">CARD</div>
                  <div className="text-sm sm:text-base font-black text-slate-900">₹{zReport.payments.CARD.toFixed(0)}</div>
                </div>
              </div>

              <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                <div>
                  <div className="text-xs text-emerald-900 font-bold">Expected Cash in Drawer</div>
                  <div className="text-[11px] text-emerald-700">
                    Opening Float ₹{zReport.opening_float} + Cash Sales ₹{zReport.payments.CASH.toFixed(0)}
                  </div>
                </div>
                <div className="text-lg font-black text-emerald-900">
                  ₹{zReport.expected_cash_in_drawer.toFixed(0)}
                </div>
              </div>

              <div className="flex flex-wrap justify-between gap-2 text-slate-500 pt-1">
                <span>Net Sales (excl. GST): ₹{zReport.net_sales.toFixed(2)}</span>
                <span>Voided Bills: {zReport.void_count}</span>
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">Cafe & WhatsApp Bill Settings</h2>
            {savedMsg && (
              <span className="text-xs text-emerald-700 font-semibold flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> Saved
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <div>
              <label className="text-[10px] font-semibold text-slate-500 uppercase">Cafe Name</label>
              <input
                value={merchantName}
                onChange={(e) => setMerchantName(e.target.value)}
                className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="text-[10px] font-semibold text-slate-500 uppercase">UPI ID (for QR)</label>
              <input
                value={upiId}
                onChange={(e) => setUpiId(e.target.value)}
                className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="text-[10px] font-semibold text-slate-500 uppercase">Cafe Address (shown on WhatsApp bill)</label>
              <input
                value={merchantAddress}
                onChange={(e) => setMerchantAddress(e.target.value)}
                className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="text-[10px] font-semibold text-slate-500 uppercase">Cafe Phone</label>
              <input
                value={merchantPhone}
                onChange={(e) => setMerchantPhone(e.target.value)}
                className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="text-[10px] font-semibold text-slate-500 uppercase">Opening Cash Float (₹)</label>
              <input
                type="number"
                value={openingFloat}
                onChange={(e) => setOpeningFloat(e.target.value)}
                className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="text-[10px] font-semibold text-slate-500 uppercase">Loyalty Reward Every (Visits)</label>
              <input
                type="number"
                min={0}
                value={loyaltyTarget}
                onChange={(e) => setLoyaltyTarget(e.target.value)}
                className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="text-[10px] font-semibold text-slate-500 uppercase">Loyalty Reward Off (₹)</label>
              <input
                type="number"
                min={0}
                value={loyaltyReward}
                onChange={(e) => setLoyaltyReward(e.target.value)}
                className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="text-[10px] font-semibold text-slate-500 uppercase">Google Review Link</label>
              <input
                value={reviewUrl}
                onChange={(e) => setReviewUrl(e.target.value)}
                className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="text-[10px] font-semibold text-slate-500 uppercase">
                WhatsApp Loyalty Message (uses {'{visit}'}, {'{target}'}, {'{left}'}, {'{reward}'})
              </label>
              <textarea
                rows={2}
                value={loyaltyMsgTemplate}
                onChange={(e) => setLoyaltyMsgTemplate(e.target.value)}
                className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="text-[10px] font-semibold text-slate-500 uppercase">
                WhatsApp Reward Unlocked Message (uses {'{visit}'}, {'{reward}'})
              </label>
              <textarea
                rows={2}
                value={loyaltyUnlockedTemplate}
                onChange={(e) => setLoyaltyUnlockedTemplate(e.target.value)}
                className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
              />
            </div>
          </div>

          <button
            onClick={saveSettings}
            className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition"
          >
            Save Cafe Settings
          </button>
        </div>
      </div>

      {/* Staff PINs */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-600" /> Staff PIN Access
          </h2>
          {staffMsg && <span className="text-xs text-emerald-700 font-semibold">{staffMsg}</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          {staff.map((s) => (
            <button
              key={s.id}
              onClick={() => toggleStaff(s.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                s.is_active
                  ? 'bg-slate-50 border-slate-200 text-slate-900'
                  : 'bg-rose-50 border-rose-200 text-rose-600 line-through'
              }`}
            >
              {s.name} ({s.role})
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 sm:flex sm:flex-wrap gap-2 pt-1">
          <input
            value={newStaffName}
            onChange={(e) => setNewStaffName(e.target.value)}
            placeholder="Staff Name"
            className="w-full sm:w-auto bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 sm:py-1.5 text-xs"
          />
          <select
            value={newStaffRole}
            onChange={(e) => setNewStaffRole(e.target.value)}
            className="w-full sm:w-auto bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 sm:py-1.5 text-xs"
          >
            <option value="CASHIER">Cashier</option>
            <option value="ADMIN">Owner</option>
          </select>
          <input
            value={newStaffPin}
            onChange={(e) => setNewStaffPin(e.target.value)}
            placeholder="4-digit PIN"
            className="w-full sm:w-28 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 sm:py-1.5 text-xs"
          />
          <button
            onClick={addStaff}
            className="w-full sm:w-auto px-3 py-2 sm:py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> Add Staff
          </button>
        </div>
      </div>
    </div>
  );
}
