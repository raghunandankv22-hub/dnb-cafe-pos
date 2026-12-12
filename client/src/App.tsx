import { useCallback, useEffect, useState } from 'react';
import { Receipt, Package, BarChart3, Wifi, WifiOff, LogOut, MessageCircle, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import type { CatalogAddon, Ingredient, MenuItem, Order, PosSettings } from './types';
import { PosBilling } from './components/PosBilling';
import { InventoryPanel } from './components/InventoryPanel';
import { ReportsReconcile } from './components/ReportsReconcile';
import { PinLogin, type StaffUser } from './components/PinLogin';
import { authFetch, clearToken, getToken } from './utils/api';

type Tab = 'POS' | 'INVENTORY' | 'REPORTS';

interface WaStatus {
  status: 'DISCONNECTED' | 'CONNECTING' | 'QR_READY' | 'CONNECTED' | 'SERVERLESS_UNSUPPORTED';
  qr: string | null;
  phone: string | null;
  lastError: string | null;
}

export default function App() {
  const [user, setUser] = useState<StaffUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [tab, setTab] = useState<Tab>('POS');
  const [menu, setMenu] = useState<MenuItem[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('dnb_cached_menu') || '[]');
    } catch {
      return [];
    }
  });
  const [orders, setOrders] = useState<Order[]>([]);
  const [lowStock, setLowStock] = useState<Ingredient[]>([]);
  const [addons, setAddons] = useState<CatalogAddon[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);
  const [settings, setSettings] = useState<PosSettings>(() => {
    try {
      return JSON.parse(localStorage.getItem('dnb_cached_settings') || '{}');
    } catch {
      return {};
    }
  });
  const [wsConnected, setWsConnected] = useState(false);
  const [waStatus, setWaStatus] = useState<WaStatus>({
    status: 'DISCONNECTED',
    qr: null,
    phone: null,
    lastError: null,
  });
  const [showWaModal, setShowWaModal] = useState(false);

  useEffect(() => {
    const onUnauth = () => {
      clearToken();
      setUser(null);
    };
    window.addEventListener('billpulse:unauthorized', onUnauth);
    return () => window.removeEventListener('billpulse:unauthorized', onUnauth);
  }, []);

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setAuthChecked(true);
      return;
    }
    authFetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.user) {
          setUser(data.user);
        } else {
          clearToken();
        }
      })
      .finally(() => setAuthChecked(true));
  }, []);

  const loadAll = useCallback(async () => {
    if (!user) return;
    const isNetlify = window.location.hostname.endsWith('.netlify.app');
    const [mRes, oRes, sRes, lowRes, addRes, waRes] = await Promise.all([
      authFetch('/api/menu'),
      authFetch('/api/orders'),
      authFetch('/api/settings'),
      authFetch('/api/inventory/low-stock'),
      authFetch('/api/addons'),
      isNetlify ? Promise.resolve(null) : authFetch('/api/whatsapp/status'),
    ]);
    if (mRes.ok) {
      const mData = await mRes.json();
      setMenu(mData);
      try {
        localStorage.setItem('dnb_cached_menu', JSON.stringify(mData));
      } catch {
        // ignore storage quota errors
      }
    }
    if (oRes.ok) setOrders(await oRes.json());
    if (lowRes.ok) setLowStock(await lowRes.json());
    if (addRes.ok) setAddons(await addRes.json());
    if (sRes.ok) {
      const sData = await sRes.json();
      setSettings(sData);
      try {
        localStorage.setItem('dnb_cached_settings', JSON.stringify(sData));
      } catch {
        // ignore storage quota errors
      }
    }
    if (isNetlify) {
      setWaStatus({ status: 'SERVERLESS_UNSUPPORTED', qr: null, phone: null, lastError: null });
    } else if (waRes?.ok) {
      setWaStatus(await waRes.json());
    }
    setRefreshTick((t) => t + 1);
  }, [user]);

  useEffect(() => {
    if (user) loadAll();
  }, [user, loadAll]);

  useEffect(() => {
    if (!user) return;
    if (window.location.hostname.endsWith('.netlify.app')) {
      setWsConnected(true);
      return;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => setWsConnected(false);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'WHATSAPP_STATUS' && msg.data) {
          setWaStatus(msg.data);
          return;
        }
      } catch {
        // fallback to full reload
      }
      loadAll();
    };
    return () => ws.close();
  }, [user, loadAll]);

  // Poll WhatsApp status while QR modal is open and not yet connected
  useEffect(() => {
    if (!showWaModal || waStatus.status === 'CONNECTED') return;
    const id = setInterval(async () => {
      const res = await authFetch('/api/whatsapp/status');
      if (res.ok) setWaStatus(await res.json());
    }, 2000);
    return () => clearInterval(id);
  }, [showWaModal, waStatus.status]);

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-500 flex items-center justify-center text-sm">
        Loading...
      </div>
    );
  }

  if (!user) {
    return (
      <PinLogin
        onSuccess={(u) => {
          setUser(u);
          setTab('POS');
        }}
      />
    );
  }

  const isManagerOrAdmin = user.role === 'ADMIN' || user.role === 'MANAGER';

  function logout() {
    clearToken();
    setUser(null);
  }

  async function connectWhatsApp() {
    const res = await authFetch('/api/whatsapp/connect', { method: 'POST' });
    if (res.ok) setWaStatus(await res.json());
  }

  async function disconnectWhatsApp() {
    const res = await authFetch('/api/whatsapp/disconnect', { method: 'POST' });
    if (res.ok) setWaStatus(await res.json());
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="border-b border-slate-200 bg-white/95 backdrop-blur px-3 sm:px-4 py-2.5 sticky top-0 z-30 shadow-xs space-y-2 sm:space-y-0">
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2 sm:gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-600 shadow-xs flex items-center justify-center font-black text-white text-xs shrink-0">
              d&amp;b
            </div>
            <div className="min-w-0">
              <div className="font-bold text-xs sm:text-sm text-slate-900 leading-none truncate">
                design and brew (d&amp;b)
              </div>
              <div className="text-[10px] sm:text-[11px] text-slate-500 mt-0.5 truncate">
                {user.name} • <span className="text-emerald-700 font-semibold">{user.role}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 text-[11px] sm:text-xs sm:order-3">
            {waStatus.status !== 'SERVERLESS_UNSUPPORTED' && (
              <button
                onClick={() => setShowWaModal(true)}
                className={`inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-lg border font-medium transition ${
                  waStatus.status === 'CONNECTED'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                    : 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100'
                }`}
                title="Link Cafe WhatsApp to send bills automatically"
              >
                <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden xs:inline sm:inline">
                  {waStatus.status === 'CONNECTED' ? 'WA Linked' : 'Link WA'}
                </span>
              </button>
            )}

            <span
              className={`inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-lg border font-medium ${
                wsConnected
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
              title={wsConnected ? 'Live' : 'Offline'}
            >
              {wsConnected ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{wsConnected ? 'Live' : 'Offline'}</span>
            </span>

            <button
              onClick={logout}
              className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-medium transition"
              title="Lock / Switch Staff"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Lock</span>
            </button>
          </div>

          <nav className="w-full sm:w-auto sm:order-2 grid grid-cols-3 sm:flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
            <button
              onClick={() => setTab('POS')}
              className={`px-2 sm:px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                tab === 'POS' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
              }`}
            >
              <Receipt className="w-3.5 h-3.5" /> Billing
            </button>

            {isManagerOrAdmin ? (
              <>
                <button
                  onClick={() => setTab('INVENTORY')}
                  className={`px-2 sm:px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                    tab === 'INVENTORY' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
                  }`}
                >
                  <Package className="w-3.5 h-3.5" /> Inventory
                </button>
                <button
                  onClick={() => setTab('REPORTS')}
                  className={`px-2 sm:px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                    tab === 'REPORTS' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5" /> Reports
                </button>
              </>
            ) : (
              <div className="col-span-2" />
            )}
          </nav>
        </div>
      </header>

      <main className="flex-1 p-2.5 sm:p-4 max-w-[1440px] w-full mx-auto">
        <div className={tab === 'POS' ? '' : 'hidden'}>
          <PosBilling
            menu={menu}
            orders={orders}
            settings={settings}
            lowStock={lowStock}
            addons={addons}
            waConnected={waStatus.status === 'CONNECTED'}
            onOpenWaLink={() => setShowWaModal(true)}
            onOrderCreated={loadAll}
          />
        </div>
        {isManagerOrAdmin && (
          <>
            <div className={tab === 'INVENTORY' ? '' : 'hidden'}>
              <InventoryPanel menu={menu} addons={addons} refreshTick={refreshTick} onMenuUpdated={loadAll} />
            </div>
            <div className={tab === 'REPORTS' ? '' : 'hidden'}>
              <ReportsReconcile orders={orders} settings={settings} onSettingsSaved={loadAll} />
            </div>
          </>
        )}
      </main>

      {/* WhatsApp QR Linking Modal */}
      {showWaModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-6 max-w-sm w-full text-center space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <MessageCircle className="w-4 h-4 text-emerald-600" />
                Direct WhatsApp Billing
              </h3>
              <button onClick={() => setShowWaModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>

            {waStatus.status === 'CONNECTED' ? (
              <div className="space-y-3">
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 text-xs text-emerald-900 space-y-1">
                  <div className="font-bold text-sm">Connected!</div>
                  <div>Linked number: +{waStatus.phone}</div>
                  <div className="text-[11px] text-emerald-700">
                    Bills with a customer phone number are now sent automatically from the POS.
                  </div>
                </div>
                {isManagerOrAdmin && (
                  <button
                    onClick={disconnectWhatsApp}
                    className="w-full py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold"
                  >
                    Disconnect WhatsApp
                  </button>
                )}
              </div>
            ) : waStatus.status === 'QR_READY' && waStatus.qr ? (
              <div className="space-y-3">
                <p className="text-xs text-slate-500">
                  On your cafe phone: open <strong>WhatsApp → Linked Devices → Link a Device</strong> and scan:
                </p>
                <div className="bg-white border border-slate-200 p-3 rounded-xl inline-block mx-auto">
                  <QRCodeSVG value={waStatus.qr} size={210} />
                </div>
                <div className="text-[11px] text-slate-400">Waiting for scan...</div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-slate-500">
                  Link your cafe's WhatsApp once so bills are sent directly in the background without opening WhatsApp.
                </p>
                {waStatus.lastError && (
                  <div className="text-[11px] text-rose-600 bg-rose-50 border border-rose-200 rounded-lg p-2">
                    {waStatus.lastError}
                  </div>
                )}
                <button
                  disabled={waStatus.status === 'CONNECTING'}
                  onClick={connectWhatsApp}
                  className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold transition"
                >
                  {waStatus.status === 'CONNECTING' ? 'Generating QR Code...' : 'Generate Link QR Code'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
