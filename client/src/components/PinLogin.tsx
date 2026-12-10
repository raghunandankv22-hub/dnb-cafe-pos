import { useState } from 'react';
import { Lock, Delete, LogIn } from 'lucide-react';
import { setToken } from '../utils/api';

export interface StaffUser {
  id: number;
  name: string;
  role: 'ADMIN' | 'MANAGER' | 'CASHIER' | 'CAPTAIN' | 'KITCHEN';
}

interface Props {
  onSuccess: (user: StaffUser) => void;
}

export function PinLogin({ onSuccess }: Props) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submitPin(targetPin = pin) {
    if (!targetPin) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: targetPin }),
      });
      const raw = await res.text();
      let data: { token?: string; user?: StaffUser; error?: string } = {};
      try {
        data = raw ? JSON.parse(raw) : {};
      } catch {
        throw new Error(
          res.status === 404
            ? 'Server needs restart: press Ctrl+C in your terminal and run "npm start" again.'
            : `Unexpected server response (${res.status}). Please restart the server.`
        );
      }
      if (!res.ok) throw new Error(data.error || 'Invalid PIN');
      if (!data.token || !data.user) throw new Error('Invalid login response');
      setToken(data.token);
      onSuccess(data.user);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Login failed');
      setPin('');
    } finally {
      setLoading(false);
    }
  }

  function pressDigit(d: string) {
    if (pin.length >= 6) return;
    setPin((p) => p + d);
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-emerald-50/70 text-slate-900 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-2xl p-6 w-full max-w-sm space-y-5 shadow-xl shadow-slate-200/70">
        <div className="text-center space-y-1">
          <div className="w-12 h-12 rounded-xl bg-emerald-600 shadow-md shadow-emerald-600/20 flex items-center justify-center font-black text-white text-sm mx-auto">
            d&amp;b
          </div>
          <h1 className="text-lg font-bold text-slate-900 pt-1">design and brew (d&amp;b)</h1>
          <p className="text-xs text-slate-500">Enter your 4-digit Staff PIN to unlock counter</p>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-xl py-3 px-4 text-center">
          <div className="flex items-center justify-center gap-2 text-slate-500 text-xs font-medium mb-1">
            <Lock className="w-3.5 h-3.5 text-emerald-600" /> STAFF PIN
          </div>
          <div className="text-2xl tracking-[0.5em] font-mono text-emerald-600 min-h-[32px]">
            {'•'.repeat(pin.length) || '—'}
          </div>
        </div>

        {error && (
          <div className="text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-lg py-1.5 px-3 text-center font-medium">
            {error}
          </div>
        )}

        <div className="grid grid-cols-3 gap-2">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
            <button
              key={d}
              onClick={() => pressDigit(d)}
              className="py-3 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-900 font-bold text-base active:scale-95 transition"
            >
              {d}
            </button>
          ))}
          <button
            onClick={() => setPin('')}
            className="py-3 rounded-xl bg-white border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50 text-xs font-semibold transition"
          >
            Clear
          </button>
          <button
            onClick={() => pressDigit('0')}
            className="py-3 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-900 font-bold text-base active:scale-95 transition"
          >
            0
          </button>
          <button
            onClick={() => setPin((p) => p.slice(0, -1))}
            className="py-3 rounded-xl bg-white border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50 flex items-center justify-center transition"
          >
            <Delete className="w-4 h-4" />
          </button>
        </div>

        <button
          disabled={pin.length < 4 || loading}
          onClick={() => submitPin()}
          className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-sm transition"
        >
          <LogIn className="w-4 h-4" /> Unlock Counter
        </button>

        <div className="border-t border-slate-200 pt-3">
          <div className="text-[11px] text-slate-500 text-center mb-2">Quick Staff Access:</div>
          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            {[
              { label: 'Owner (1234)', pin: '1234' },
              { label: 'Cashier (1111)', pin: '1111' },
            ].map((q) => (
              <button
                key={q.pin}
                onClick={() => submitPin(q.pin)}
                className="py-1.5 px-2 rounded-lg bg-slate-50 border border-slate-200 hover:border-emerald-500 hover:bg-emerald-50/60 text-slate-700 font-medium transition"
              >
                {q.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
