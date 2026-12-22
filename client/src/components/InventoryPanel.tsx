import { useEffect, useMemo, useState } from 'react';
import {
  Package,
  AlertTriangle,
  Plus,
  Trash,
  CheckCircle2,
  Coffee,
  Edit3,
  Save,
  X,
  Tag,
} from 'lucide-react';
import type { AddonOption, CatalogAddon, Ingredient, MenuItem, RecipeRow, StockMovement, VariantOption } from '../types';
import { authFetch } from '../utils/api';

function parseOptionList(raw?: string): { name: string; price: string }[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((entry) => ({
      name: String(entry?.name ?? ''),
      price: entry?.price !== undefined && entry?.price !== null ? String(entry.price) : '',
    }));
  } catch {
    return [];
  }
}

function serializeOptionList(list: { name: string; price: string }[]): (VariantOption | AddonOption)[] {
  return list
    .map((entry) => ({
      name: entry.name.trim(),
      price: Number(entry.price),
    }))
    .filter((entry) => entry.name && Number.isFinite(entry.price) && entry.price >= 0);
}

interface Props {
  menu: MenuItem[];
  addons: CatalogAddon[];
  refreshTick?: number;
  onMenuUpdated: () => void;
}

type SubTab = 'STOCK' | 'ADDONS' | 'RECIPES' | 'MENU';

export function InventoryPanel({ menu, addons, refreshTick, onMenuUpdated }: Props) {
  const [subTab, setSubTab] = useState<SubTab>('STOCK');
  const [ingredients, setIngredients] = useState<Ingredient[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [recipes, setRecipes] = useState<RecipeRow[]>([]);
  const [adjustQty, setAdjustQty] = useState<Record<number, number>>({});
  const [notice, setNotice] = useState<string | null>(null);

  const [newIngName, setNewIngName] = useState('');
  const [newIngUnit, setNewIngUnit] = useState('g');
  const [newIngStock, setNewIngStock] = useState('');
  const [newIngMin, setNewIngMin] = useState('');
  const [newIngCost, setNewIngCost] = useState('');

  const [editingIng, setEditingIng] = useState<Ingredient | null>(null);
  const [editIngForm, setEditIngForm] = useState({
    name: '',
    unit: 'g',
    current_stock: '',
    min_stock: '',
    cost_per_unit: '',
  });

  const [editingMenu, setEditingMenu] = useState<MenuItem | null>(null);
  const [draftRecipe, setDraftRecipe] = useState<{ ingredient_id: number; qty_used: number }[]>([]);

  const [recipeSearch, setRecipeSearch] = useState('');
  const [newItemName, setNewItemName] = useState('');
  const [newItemCategory, setNewItemCategory] = useState('d & b Specials');
  const [newItemPrice, setNewItemPrice] = useState('');
  const [newItemVariants, setNewItemVariants] = useState<{ name: string; price: string }[]>([]);
  const [newItemAddons, setNewItemAddons] = useState<{ name: string; price: string }[]>([]);
  const [editingPriceId, setEditingPriceId] = useState<number | null>(null);
  const [editingPriceVal, setEditingPriceVal] = useState('');

  const [editingMenuItem, setEditingMenuItem] = useState<MenuItem | null>(null);
  const [editMenuForm, setEditMenuForm] = useState({ name: '', category: 'Indulgence', price: '' });
  const [editMenuVariants, setEditMenuVariants] = useState<{ name: string; price: string }[]>([]);
  const [editMenuAddons, setEditMenuAddons] = useState<{ name: string; price: string }[]>([]);

  const [newAddonName, setNewAddonName] = useState('');
  const [newAddonPrice, setNewAddonPrice] = useState('');
  const [editingAddon, setEditingAddon] = useState<CatalogAddon | null>(null);
  const [editAddonForm, setEditAddonForm] = useState({ name: '', price: '' });

  async function loadInventory() {
    const [iRes, mRes, rRes] = await Promise.all([
      authFetch('/api/inventory'),
      authFetch('/api/inventory/movements'),
      authFetch('/api/recipes'),
    ]);
    if (iRes.ok) setIngredients(await iRes.json());
    if (mRes.ok) setMovements(await mRes.json());
    if (rRes.ok) setRecipes(await rRes.json());
  }

  useEffect(() => {
    loadInventory();
  }, [refreshTick]);

  function flash(msg: string) {
    setNotice(msg);
    setTimeout(() => setNotice(null), 3500);
  }

  async function adjust(ingredientId: number) {
    const qty = adjustQty[ingredientId] || 100;
    await authFetch('/api/inventory/adjust', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ingredient_id: ingredientId,
        change_qty: qty,
        type: 'PURCHASE',
        note: 'Stock restocked',
      }),
    });
    setAdjustQty((prev) => ({ ...prev, [ingredientId]: 100 }));
    loadInventory();
    onMenuUpdated();
    flash('Stock added!');
  }

  async function addIngredient() {
    if (!newIngName.trim()) return;
    const res = await authFetch('/api/inventory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newIngName.trim(),
        unit: newIngUnit,
        current_stock: Number(newIngStock) || 0,
        min_stock: Number(newIngMin) || 0,
        cost_per_unit: Number(newIngCost) || 0,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      flash(data.error || 'Could not add raw material');
      return;
    }
    setNewIngName('');
    setNewIngStock('');
    setNewIngMin('');
    setNewIngCost('');
    loadInventory();
    onMenuUpdated();
    flash(`Added ${data.name}`);
  }

  function openIngEditor(ing: Ingredient) {
    setEditingIng(ing);
    setEditIngForm({
      name: ing.name,
      unit: ing.unit,
      current_stock: String(ing.current_stock),
      min_stock: String(ing.min_stock),
      cost_per_unit: String(ing.cost_per_unit),
    });
  }

  async function saveIngEdit() {
    if (!editingIng || !editIngForm.name.trim()) return;
    const res = await authFetch(`/api/inventory/${editingIng.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: editIngForm.name.trim(),
        unit: editIngForm.unit,
        current_stock: Number(editIngForm.current_stock) || 0,
        min_stock: Number(editIngForm.min_stock) || 0,
        cost_per_unit: Number(editIngForm.cost_per_unit) || 0,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      flash(data.error || 'Could not update raw material');
      return;
    }
    setEditingIng(null);
    loadInventory();
    onMenuUpdated();
    flash(`Updated ${data.name}`);
  }

  async function deleteIngredient(ing: Ingredient) {
    if (!window.confirm(`Delete raw material "${ing.name}"?`)) return;
    const res = await authFetch(`/api/inventory/${ing.id}`, { method: 'DELETE' });
    if (res.ok) {
      setEditingIng(null);
      loadInventory();
      onMenuUpdated();
      flash(`Deleted ${ing.name}`);
    }
  }

  async function deleteMenuItem(item: MenuItem) {
    if (!window.confirm(`Delete menu item "${item.name}"?`)) return;
    const res = await authFetch(`/api/menu/${item.id}`, { method: 'DELETE' });
    if (res.ok) {
      onMenuUpdated();
      flash(`Deleted "${item.name}" from menu`);
    }
  }

  function openMenuEditor(item: MenuItem) {
    setEditingMenuItem(item);
    setEditMenuForm({ name: item.name, category: item.category, price: String(item.price) });
    setEditMenuVariants(parseOptionList(item.variants_json));
    setEditMenuAddons(parseOptionList(item.addons_json));
  }

  async function saveMenuEdit() {
    if (!editingMenuItem || !editMenuForm.name.trim()) return;
    const res = await authFetch(`/api/menu/${editingMenuItem.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: editMenuForm.name.trim(),
        category: editMenuForm.category,
        price: Number(editMenuForm.price) || editingMenuItem.price,
        variants_json: JSON.stringify(serializeOptionList(editMenuVariants)),
        addons_json: JSON.stringify(serializeOptionList(editMenuAddons)),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      flash(data.error || 'Could not update menu item');
      return;
    }
    setEditingMenuItem(null);
    onMenuUpdated();
    flash(`Updated "${data.name}"`);
  }

  async function addAddon() {
    if (!newAddonName.trim() || newAddonPrice === '') return;
    const res = await authFetch('/api/addons', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newAddonName.trim(),
        price: Number(newAddonPrice) || 0,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      flash(data.error || 'Could not add add-on');
      return;
    }
    setNewAddonName('');
    setNewAddonPrice('');
    onMenuUpdated();
    flash(`Added add-on "${data.name}"`);
  }

  function openAddonEditor(ad: CatalogAddon) {
    setEditingAddon(ad);
    setEditAddonForm({
      name: ad.name,
      price: String(ad.price),
    });
  }

  async function saveAddonEdit() {
    if (!editingAddon || !editAddonForm.name.trim()) return;
    const res = await authFetch(`/api/addons/${editingAddon.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: editAddonForm.name.trim(),
        price: Number(editAddonForm.price) || 0,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      flash(data.error || 'Could not update add-on');
      return;
    }
    setEditingAddon(null);
    onMenuUpdated();
    flash(`Updated add-on "${data.name}"`);
  }

  async function deleteAddon(ad: CatalogAddon) {
    if (!window.confirm(`Delete add-on "${ad.name}"?`)) return;
    const res = await authFetch(`/api/addons/${ad.id}`, { method: 'DELETE' });
    if (res.ok) {
      setEditingAddon(null);
      onMenuUpdated();
      flash(`Deleted add-on "${ad.name}"`);
    }
  }

  function openRecipeEditor(item: MenuItem) {
    const existing = recipes
      .filter((r) => r.menu_item_id === item.id)
      .map((r) => ({ ingredient_id: r.ingredient_id, qty_used: r.qty_used }));
    setDraftRecipe(existing);
    setEditingMenu(item);
  }

  async function saveRecipe() {
    if (!editingMenu) return;
    const res = await authFetch(`/api/recipes/${editingMenu.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: draftRecipe }),
    });
    if (res.ok) {
      setEditingMenu(null);
      loadInventory();
      onMenuUpdated();
      flash(`Recipe updated for ${editingMenu.name}`);
    }
  }

  async function toggleAvailability(item: MenuItem) {
    await authFetch(`/api/menu/${item.id}/toggle`, { method: 'PATCH' });
    onMenuUpdated();
  }

  async function savePrice(item: MenuItem) {
    const p = Number(editingPriceVal);
    if (!p || p <= 0) return;
    await authFetch(`/api/menu/${item.id}/price`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ price: p }),
    });
    setEditingPriceId(null);
    onMenuUpdated();
    flash(`Updated price for ${item.name}`);
  }

  async function addMenuItem() {
    if (!newItemName.trim() || !newItemPrice) return;
    const res = await authFetch('/api/menu', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newItemName.trim(),
        category: newItemCategory,
        price: Number(newItemPrice),
        tax_rate: 5,
        is_veg: 1,
        station: 'BEVERAGE',
        variants_json: JSON.stringify(serializeOptionList(newItemVariants)),
        addons_json: JSON.stringify(serializeOptionList(newItemAddons)),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      flash(data.error || 'Could not add menu item');
      return;
    }
    setNewItemName('');
    setNewItemPrice('');
    setNewItemVariants([]);
    setNewItemAddons([]);
    onMenuUpdated();
    flash(`Added "${data.name}" to menu`);
  }

  const lowCount = ingredients.filter((i) => i.is_low).length;

  const recipesByMenu = useMemo(() => {
    const map = new Map<number, RecipeRow[]>();
    for (const r of recipes) {
      const list = map.get(r.menu_item_id) || [];
      list.push(r);
      map.set(r.menu_item_id, list);
    }
    return map;
  }, [recipes]);

  const ingMap = useMemo(() => new Map(ingredients.map((i) => [i.id, i])), [ingredients]);

  const filteredMenu = useMemo(
    () =>
      menu.filter(
        (m) =>
          m.name.toLowerCase().includes(recipeSearch.toLowerCase()) ||
          m.category.toLowerCase().includes(recipeSearch.toLowerCase())
      ),
    [menu, recipeSearch]
  );

  return (
    <div className="space-y-4">
      {notice && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          {notice}
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 bg-white border border-slate-200 rounded-xl p-2 shadow-xs">
        <div className="grid grid-cols-4 sm:flex gap-1 bg-slate-100/80 p-1 rounded-xl w-full sm:w-auto">
          <button
            onClick={() => setSubTab('STOCK')}
            className={`px-1.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-semibold flex items-center justify-center gap-1 transition ${
              subTab === 'STOCK' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:bg-white/70'
            }`}
          >
            <Package className="w-3.5 h-3.5 shrink-0 hidden sm:block" />
            <span className="truncate">Stock</span>
            {lowCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-rose-500 text-white text-[10px] font-bold">
                {lowCount}
              </span>
            )}
          </button>
          <button
            onClick={() => setSubTab('ADDONS')}
            className={`px-1.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-semibold flex items-center justify-center gap-1 transition ${
              subTab === 'ADDONS' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:bg-white/70'
            }`}
          >
            <Plus className="w-3.5 h-3.5 shrink-0 hidden sm:block" />
            <span className="truncate">Add-ons</span>
          </button>
          <button
            onClick={() => setSubTab('RECIPES')}
            className={`px-1.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-semibold flex items-center justify-center gap-1 transition ${
              subTab === 'RECIPES' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:bg-white/70'
            }`}
          >
            <Coffee className="w-3.5 h-3.5 shrink-0 hidden sm:block" />
            <span className="truncate">Recipes</span>
          </button>
          <button
            onClick={() => setSubTab('MENU')}
            className={`px-1.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-semibold flex items-center justify-center gap-1 transition ${
              subTab === 'MENU' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:bg-white/70'
            }`}
          >
            <Tag className="w-3.5 h-3.5 shrink-0 hidden sm:block" />
            <span className="truncate">Menu</span>
          </button>
        </div>
        <div className="text-[11px] text-slate-500 text-center sm:text-right px-1 sm:px-2">
          {ingredients.length} raw materials · {addons.length} add-ons · {menu.length} menu items
        </div>
      </div>

      {/* TAB 1: RAW MATERIAL STOCK */}
      {subTab === 'STOCK' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-8 bg-white border border-slate-200 shadow-xs rounded-xl p-3 sm:p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  <Package className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Cafe Raw Material Stock</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Milk, coffee powder, matcha, syrups &amp; cups auto-deduct on every bill.
                </p>
              </div>
              {lowCount > 0 && (
                <span className="shrink-0 whitespace-nowrap text-[11px] px-2.5 py-1 rounded-full bg-rose-50 border border-rose-200 text-rose-700 font-semibold flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3" /> {lowCount} Low
                </span>
              )}
            </div>

            {/* Mobile Cards (< md) */}
            <div className="md:hidden space-y-2.5">
              {ingredients.map((ing) => (
                <div key={ing.id} className="border border-slate-200 rounded-xl p-3 bg-slate-50/70 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <div className="text-xs font-bold text-slate-900">{ing.name}</div>
                        <button
                          onClick={() => openIngEditor(ing)}
                          className="text-slate-400 hover:text-emerald-700 p-0.5"
                          title="Edit raw material"
                        >
                          <Edit3 className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => deleteIngredient(ing)}
                          className="text-slate-400 hover:text-rose-600 p-0.5"
                          title="Delete raw material"
                        >
                          <Trash className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        ₹{ing.cost_per_unit}/{ing.unit} · Min {ing.min_stock} {ing.unit}
                      </div>
                    </div>
                    <span
                      className={`text-xs font-bold px-2.5 py-1 rounded-lg shrink-0 ${
                        ing.is_low ? 'bg-rose-50 text-rose-700 border border-rose-200' : 'text-emerald-700 bg-emerald-50 border border-emerald-200'
                      }`}
                    >
                      {ing.current_stock} {ing.unit}
                    </span>
                  </div>

                  <div className="pt-1 border-t border-slate-200/70">
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        value={adjustQty[ing.id] ?? 100}
                        onChange={(e) => setAdjustQty((p) => ({ ...p, [ing.id]: Number(e.target.value) }))}
                        className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs"
                      />
                      <button
                        onClick={() => adjust(ing.id)}
                        className="w-full py-1.5 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center justify-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" /> Add Stock
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-2">Raw Material</th>
                    <th className="py-2">In Stock</th>
                    <th className="py-2">Min Alert</th>
                    <th className="py-2 text-right">Add Stock</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ingredients.map((ing) => (
                    <tr key={ing.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 font-semibold text-slate-900">
                        <div className="flex items-center gap-1.5">
                          <span>{ing.name}</span>
                          <button
                            onClick={() => openIngEditor(ing)}
                            className="text-slate-400 hover:text-emerald-700 p-0.5"
                            title="Edit raw material"
                          >
                            <Edit3 className="w-3 h-3" />
                          </button>
                          <button
                            onClick={() => deleteIngredient(ing)}
                            className="text-slate-400 hover:text-rose-600 p-0.5"
                            title="Delete raw material"
                          >
                            <Trash className="w-3 h-3" />
                          </button>
                        </div>
                        <div className="text-[10px] font-normal text-slate-400">
                          ₹{ing.cost_per_unit}/{ing.unit}
                        </div>
                      </td>
                      <td className="py-2.5">
                        <span
                          className={`font-bold px-2 py-0.5 rounded-md ${
                            ing.is_low ? 'bg-rose-50 text-rose-700 border border-rose-200' : 'text-emerald-700 bg-emerald-50'
                          }`}
                        >
                          {ing.current_stock} {ing.unit}
                        </span>
                      </td>
                      <td className="py-2.5 text-slate-500">
                        {ing.min_stock} {ing.unit}
                      </td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <input
                            type="number"
                            value={adjustQty[ing.id] ?? 100}
                            onChange={(e) => setAdjustQty((p) => ({ ...p, [ing.id]: Number(e.target.value) }))}
                            className="w-20 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-xs"
                          />
                          <button
                            onClick={() => adjust(ing.id)}
                            className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold inline-flex items-center gap-1"
                          >
                            <Plus className="w-3 h-3" /> Add
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="lg:col-span-4 space-y-4">
            <div className="bg-white border border-slate-200 shadow-xs rounded-xl p-4 space-y-2.5">
              <h3 className="text-xs font-bold text-slate-900">Add Raw Material</h3>
              <input
                value={newIngName}
                onChange={(e) => setNewIngName(e.target.value)}
                placeholder="e.g. Oat Milk"
                className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs"
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={newIngUnit}
                  onChange={(e) => setNewIngUnit(e.target.value)}
                  className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-xs"
                >
                  <option value="ml">ml (millilitres)</option>
                  <option value="g">g (grams)</option>
                  <option value="pcs">pcs (pieces)</option>
                </select>
                <input
                  type="number"
                  value={newIngStock}
                  onChange={(e) => setNewIngStock(e.target.value)}
                  placeholder="Opening Stock"
                  className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  value={newIngMin}
                  onChange={(e) => setNewIngMin(e.target.value)}
                  placeholder="Min Alert Level"
                  className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs"
                />
                <input
                  type="number"
                  value={newIngCost}
                  onChange={(e) => setNewIngCost(e.target.value)}
                  placeholder="Cost / unit (₹)"
                  className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs"
                />
              </div>
              <button
                onClick={addIngredient}
                className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition"
              >
                + Add Raw Material
              </button>
            </div>

            <div className="bg-white border border-slate-200 shadow-xs rounded-xl p-4 space-y-2">
              <h3 className="text-xs font-bold text-slate-900">Recent Stock Movements</h3>
              <div className="space-y-1.5 max-h-64 overflow-y-auto">
                {movements.slice(0, 15).map((m) => (
                  <div key={m.id} className="flex items-center justify-between text-[11px] py-1 border-b border-slate-100 last:border-0">
                    <div>
                      <div className="font-semibold text-slate-800">{m.ingredient_name}</div>
                      <div className="text-[10px] text-slate-400">{m.note}</div>
                    </div>
                    <span className={`font-bold ${m.change_qty >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                      {m.change_qty >= 0 ? '+' : ''}
                      {m.change_qty} {m.unit}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: DRINK RECIPES (PER CUP BOM) */}
      {subTab === 'RECIPES' && (
        <div className="bg-white border border-slate-200 shadow-xs rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Per-Cup Raw Material Recipes</h2>
              <p className="text-xs text-slate-500">
                Exact milk, coffee powder, matcha, syrup & cup usage per drink — auto-deducted on sale.
              </p>
            </div>
            <input
              value={recipeSearch}
              onChange={(e) => setRecipeSearch(e.target.value)}
              placeholder="Filter drinks..."
              className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs w-full sm:w-56"
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {filteredMenu.map((item) => {
              const recs = recipesByMenu.get(item.id) || [];
              const makingCost = recs.reduce((s, r) => s + r.qty_used * r.cost_per_unit, 0);
              const maxCups =
                recs.length > 0
                  ? Math.min(
                      ...recs.map((r) => {
                        const ing = ingMap.get(r.ingredient_id);
                        return ing && r.qty_used > 0 ? Math.floor(ing.current_stock / r.qty_used) : 0;
                      })
                    )
                  : null;

              return (
                <div key={item.id} className="border border-slate-200 rounded-xl p-3 space-y-2 bg-slate-50/70 flex flex-col justify-between">
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-[10px] font-semibold text-emerald-700 uppercase">{item.category}</div>
                        <div className="text-xs font-bold text-slate-900">{item.name}</div>
                      </div>
                      <button
                        onClick={() => openRecipeEditor(item)}
                        className="px-2 py-1 rounded-lg bg-white border border-slate-200 hover:border-emerald-500 text-[11px] font-semibold flex items-center gap-1"
                      >
                        <Edit3 className="w-3 h-3" /> Edit
                      </button>
                    </div>

                    {recs.length === 0 ? (
                      <div className="text-[11px] text-slate-400 italic">No raw materials linked yet</div>
                    ) : (
                      <div className="space-y-1">
                        {recs.map((r) => (
                          <div key={r.id} className="flex justify-between text-[11px] text-slate-700">
                            <span>{r.ingredient_name}</span>
                            <span className="font-mono font-semibold">
                              {r.qty_used} {r.ingredient_unit}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="border-t border-slate-200 pt-1.5 flex items-center justify-between text-[11px]">
                    <span className="text-slate-500">
                      Cost: <strong className="text-slate-900">₹{makingCost.toFixed(1)}</strong> · Sell: ₹{item.price}
                    </span>
                    {maxCups !== null && (
                      <span className={`font-bold ${maxCups <= 10 ? 'text-rose-600' : 'text-emerald-700'}`}>
                        ~{maxCups} cups left
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 3: MENU & PRICES */}
      {subTab === 'MENU' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-4 space-y-3 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900">Menu Availability &amp; Prices</h2>
              <input
                value={recipeSearch}
                onChange={(e) => setRecipeSearch(e.target.value)}
                placeholder="Search menu..."
                className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs w-full sm:w-48"
              />
            </div>
            {/* Mobile Cards (< md) */}
            <div className="md:hidden space-y-2 max-h-[500px] overflow-y-auto">
              {filteredMenu.map((m) => {
                const variantCount = parseOptionList(m.variants_json).length;
                const addonCount = parseOptionList(m.addons_json).length;
                return (
                <div key={m.id} className="border border-slate-200 rounded-xl px-3 py-2.5 bg-slate-50/70 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[10px] font-semibold text-emerald-700 uppercase truncate">
                        {m.category}
                      </span>
                      {(variantCount > 0 || addonCount > 0) && (
                        <span className="shrink-0 px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-600 text-[9px] font-semibold">
                          {[variantCount > 0 ? `${variantCount} var` : '', addonCount > 0 ? `${addonCount} add` : '']
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </div>
                    <button
                      onClick={() => toggleAvailability(m)}
                      className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                        m.is_available
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-rose-50 text-rose-700 border border-rose-200'
                      }`}
                    >
                      {m.is_available ? 'Available' : 'Sold Out'}
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-900 truncate">{m.name}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      <span className="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-xs font-bold text-slate-900">
                        ₹{m.price}
                      </span>
                      <button
                        onClick={() => openMenuEditor(m)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50"
                        title="Edit menu item, variants & add-ons"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => deleteMenuItem(m)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                        title="Delete menu item"
                      >
                        <Trash className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
                );
              })}
            </div>

            {/* Desktop Table (>= md) */}
            <div className="hidden md:block overflow-x-auto max-h-[540px] overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-slate-500 border-b border-slate-200 sticky top-0 bg-white">
                  <tr>
                    <th className="py-2">Item</th>
                    <th className="py-2">Category</th>
                    <th className="py-2">Price</th>
                    <th className="py-2 text-right">Status / Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredMenu.map((m) => {
                    const variantCount = parseOptionList(m.variants_json).length;
                    const addonCount = parseOptionList(m.addons_json).length;
                    return (
                    <tr key={m.id}>
                      <td className="py-2 font-semibold text-slate-900">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span>{m.name}</span>
                          {variantCount > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-semibold">
                              {variantCount} {variantCount === 1 ? 'variant' : 'variants'}
                            </span>
                          )}
                          {addonCount > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-600 text-[10px] font-semibold">
                              {addonCount} {addonCount === 1 ? 'add-on' : 'add-ons'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2 text-slate-500">{m.category}</td>
                      <td className="py-2">
                        {editingPriceId === m.id ? (
                          <div className="inline-flex items-center gap-1">
                            <input
                              type="number"
                              value={editingPriceVal}
                              onChange={(e) => setEditingPriceVal(e.target.value)}
                              className="w-16 bg-slate-50 border border-slate-300 rounded px-1.5 py-0.5 text-xs"
                            />
                            <button onClick={() => savePrice(m)} className="text-emerald-700 font-bold">
                              Save
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => {
                              setEditingPriceId(m.id);
                              setEditingPriceVal(String(m.price));
                            }}
                            className="font-bold text-slate-900 hover:text-emerald-700"
                          >
                            ₹{m.price} ✎
                          </button>
                        )}
                      </td>
                      <td className="py-2 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => toggleAvailability(m)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                              m.is_available
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-rose-50 text-rose-700 border border-rose-200'
                            }`}
                          >
                            {m.is_available ? 'Available' : 'Sold Out'}
                          </button>
                          <button
                            onClick={() => openMenuEditor(m)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-emerald-700 hover:bg-emerald-50"
                            title="Edit menu item, variants & add-ons"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => deleteMenuItem(m)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                            title="Delete menu item"
                          >
                            <Trash className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-4 space-y-2.5 shadow-xs">
            <h3 className="text-xs font-bold text-slate-900">Add New Menu Item</h3>
            <input
              value={newItemName}
              onChange={(e) => setNewItemName(e.target.value)}
              placeholder="Item Name"
              className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs"
            />
            <select
              value={newItemCategory}
              onChange={(e) => setNewItemCategory(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs"
            >
              <option>d &amp; b Classics</option>
              <option>d &amp; b Signature</option>
              <option>d &amp; b Specials</option>
              <option>Matcha</option>
              <option>Infusions</option>
              <option>Teas (with milk)</option>
              <option>Clear Blend (w/o milk)</option>
              <option>Iced Teas</option>
              <option>Indulgence</option>
            </select>
            <input
              type="number"
              value={newItemPrice}
              onChange={(e) => setNewItemPrice(e.target.value)}
              placeholder="Price (₹)"
              className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs"
            />
            <div className="space-y-1.5 pt-1 border-t border-slate-100">
              <div className="flex items-center justify-between">
                <label className="text-[10px] font-semibold text-slate-500 uppercase">Variants (optional)</label>
                <button
                  type="button"
                  onClick={() => setNewItemVariants((prev) => [...prev, { name: '', price: '' }])}
                  className="text-[10px] font-semibold text-emerald-700 hover:underline flex items-center gap-0.5"
                >
                  <Plus className="w-3 h-3" /> Add Variant
                </button>
              </div>
              {newItemVariants.map((v, idx) => (
                <div key={idx} className="flex items-center gap-1.5">
                  <input
                    value={v.name}
                    onChange={(e) =>
                      setNewItemVariants((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row))
                      )
                    }
                    placeholder="e.g. Regular"
                    className="flex-1 min-w-0 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-xs"
                  />
                  <input
                    type="number"
                    min="0"
                    value={v.price}
                    onChange={(e) =>
                      setNewItemVariants((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, price: e.target.value } : row))
                      )
                    }
                    placeholder="₹"
                    className="w-16 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setNewItemVariants((prev) => prev.filter((_, i) => i !== idx))}
                    className="p-1 text-slate-400 hover:text-rose-600"
                    title="Remove variant"
                  >
                    <Trash className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <div className="space-y-1.5 pt-1 border-t border-slate-100">
              <div className="flex items-center justify-between">
                <label className="text-[10px] font-semibold text-slate-500 uppercase">Item Add-ons (optional)</label>
                <button
                  type="button"
                  onClick={() => setNewItemAddons((prev) => [...prev, { name: '', price: '' }])}
                  className="text-[10px] font-semibold text-emerald-700 hover:underline flex items-center gap-0.5"
                >
                  <Plus className="w-3 h-3" /> Add Add-on
                </button>
              </div>
              {newItemAddons.map((a, idx) => (
                <div key={idx} className="flex items-center gap-1.5">
                  <input
                    value={a.name}
                    onChange={(e) =>
                      setNewItemAddons((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row))
                      )
                    }
                    placeholder="e.g. Extra Shot"
                    className="flex-1 min-w-0 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-xs"
                  />
                  <input
                    type="number"
                    min="0"
                    value={a.price}
                    onChange={(e) =>
                      setNewItemAddons((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, price: e.target.value } : row))
                      )
                    }
                    placeholder="₹"
                    className="w-16 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setNewItemAddons((prev) => prev.filter((_, i) => i !== idx))}
                    className="p-1 text-slate-400 hover:text-rose-600"
                    title="Remove add-on"
                  >
                    <Trash className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <button
              onClick={addMenuItem}
              className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
            >
              + Add to Menu
            </button>
          </div>
        </div>
      )}

      {/* TAB 4: ADD-ONS MANAGEMENT */}
      {subTab === 'ADDONS' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-3 sm:p-4 space-y-3 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900">Quick Add-ons &amp; Takeaway Charges</h2>
                <p className="text-xs text-slate-500">
                  Add, edit prices, or delete add-ons shown on the Billing screen.
                </p>
              </div>
              <span className="shrink-0 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-slate-100 text-slate-600">
                {addons.length} items
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {addons.map((ad) => (
                <div
                  key={ad.id}
                  className="border border-slate-200 rounded-xl px-3 py-2.5 bg-slate-50/70 hover:bg-slate-50 flex items-center justify-between gap-2"
                >
                  <span className="text-xs font-bold text-slate-900 truncate">{ad.name}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-700">
                      ₹{ad.price}
                    </span>
                    <button
                      onClick={() => openAddonEditor(ad)}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50"
                      title="Edit add-on"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => deleteAddon(ad)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                      title="Delete add-on"
                    >
                      <Trash className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-4 space-y-2.5 shadow-xs">
            <h3 className="text-xs font-bold text-slate-900">Add New Add-on</h3>
            <div className="grid grid-cols-3 gap-2">
              <input
                value={newAddonName}
                onChange={(e) => setNewAddonName(e.target.value)}
                placeholder="Name (e.g. Soy Milk)"
                className="col-span-2 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 text-xs"
              />
              <input
                type="number"
                value={newAddonPrice}
                onChange={(e) => setNewAddonPrice(e.target.value)}
                placeholder="₹ Price"
                className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 text-xs"
              />
            </div>
            <button
              onClick={addAddon}
              className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
            >
              + Add Add-on
            </button>
          </div>
        </div>
      )}

      {/* Edit Raw Material Modal */}
      {editingIng && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-sm w-full space-y-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Edit Raw Material</h3>
              <button onClick={() => setEditingIng(null)} className="text-slate-400 hover:text-slate-800">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2.5 text-xs">
              <div>
                <label className="text-[10px] font-semibold text-slate-500 uppercase">Name</label>
                <input
                  value={editIngForm.name}
                  onChange={(e) => setEditIngForm((p) => ({ ...p, name: e.target.value }))}
                  className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] font-semibold text-slate-500 uppercase">Unit</label>
                  <select
                    value={editIngForm.unit}
                    onChange={(e) => setEditIngForm((p) => ({ ...p, unit: e.target.value }))}
                    className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5"
                  >
                    <option value="ml">ml</option>
                    <option value="g">g</option>
                    <option value="pcs">pcs</option>
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-semibold text-slate-500 uppercase">Current Stock</label>
                  <input
                    type="number"
                    value={editIngForm.current_stock}
                    onChange={(e) => setEditIngForm((p) => ({ ...p, current_stock: e.target.value }))}
                    className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] font-semibold text-slate-500 uppercase">Min Alert</label>
                  <input
                    type="number"
                    value={editIngForm.min_stock}
                    onChange={(e) => setEditIngForm((p) => ({ ...p, min_stock: e.target.value }))}
                    className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-semibold text-slate-500 uppercase">Cost / Unit (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={editIngForm.cost_per_unit}
                    onChange={(e) => setEditIngForm((p) => ({ ...p, cost_per_unit: e.target.value }))}
                    className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
                  />
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                onClick={() => setEditingIng(null)}
                className="py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={saveIngEdit}
                className="py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1"
              >
                <Save className="w-3.5 h-3.5" /> Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Recipe Editor Modal */}
      {editingMenu && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-md w-full space-y-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Recipe: {editingMenu.name}</h3>
                <p className="text-[11px] text-slate-500">Raw materials used per 1 cup / serving</p>
              </div>
              <button onClick={() => setEditingMenu(null)} className="text-slate-400 hover:text-slate-800">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 max-h-64 overflow-y-auto">
              {draftRecipe.map((row, idx) => {
                const ing = ingMap.get(row.ingredient_id);
                return (
                  <div key={idx} className="flex items-center gap-2">
                    <select
                      value={row.ingredient_id}
                      onChange={(e) =>
                        setDraftRecipe((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, ingredient_id: Number(e.target.value) } : r))
                        )
                      }
                      className="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-xs"
                    >
                      {ingredients.map((ingOpt) => (
                        <option key={ingOpt.id} value={ingOpt.id}>
                          {ingOpt.name} ({ingOpt.unit})
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="0.5"
                      value={row.qty_used}
                      onChange={(e) =>
                        setDraftRecipe((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, qty_used: Number(e.target.value) } : r))
                        )
                      }
                      className="w-20 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-xs"
                    />
                    <span className="text-[11px] text-slate-500 w-7">{ing?.unit || ''}</span>
                    <button
                      onClick={() => setDraftRecipe((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-rose-500 hover:text-rose-700"
                    >
                      <Trash className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>

            <button
              onClick={() =>
                ingredients[0] &&
                setDraftRecipe((prev) => [...prev, { ingredient_id: ingredients[0].id, qty_used: 10 }])
              }
              className="text-xs font-semibold text-emerald-700 hover:underline flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Add Ingredient
            </button>

            <div className="grid grid-cols-2 gap-2 pt-2">
              <button
                onClick={() => setEditingMenu(null)}
                className="py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={saveRecipe}
                className="py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold flex items-center justify-center gap-1"
              >
                <Save className="w-3.5 h-3.5" /> Save Recipe
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Menu Item Modal */}
      {editingMenuItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-md w-full max-h-[90vh] overflow-y-auto space-y-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Edit Menu Item</h3>
              <button onClick={() => setEditingMenuItem(null)} className="text-slate-400 hover:text-slate-800">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2.5 text-xs">
              <div>
                <label className="text-[10px] font-semibold text-slate-500 uppercase">Item Name</label>
                <input
                  value={editMenuForm.name}
                  onChange={(e) => setEditMenuForm((p) => ({ ...p, name: e.target.value }))}
                  className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="text-[10px] font-semibold text-slate-500 uppercase">Category</label>
                <select
                  value={editMenuForm.category}
                  onChange={(e) => setEditMenuForm((p) => ({ ...p, category: e.target.value }))}
                  className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
                >
                  <option>d &amp; b Classics</option>
                  <option>d &amp; b Signature</option>
                  <option>d &amp; b Specials</option>
                  <option>Matcha</option>
                  <option>Infusions</option>
                  <option>Teas (with milk)</option>
                  <option>Clear Blend (w/o milk)</option>
                  <option>Iced Teas</option>
                  <option>Indulgence</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] font-semibold text-slate-500 uppercase">Base Price (₹)</label>
                <input
                  type="number"
                  value={editMenuForm.price}
                  onChange={(e) => setEditMenuForm((p) => ({ ...p, price: e.target.value }))}
                  className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
                />
              </div>

              {/* Variants Editor */}
              <div className="pt-2 border-t border-slate-100 space-y-2">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-[10px] font-semibold text-slate-600 uppercase">Variants (Optional)</div>
                    <div className="text-[10px] text-slate-400">e.g. Regular · ₹49, Exclusive · ₹59</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditMenuVariants((prev) => [...prev, { name: '', price: '' }])}
                    className="px-2 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-semibold hover:bg-emerald-100 flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" /> Add Variant
                  </button>
                </div>
                {editMenuVariants.length === 0 ? (
                  <div className="text-[11px] text-slate-400 italic">No variants configured</div>
                ) : (
                  <div className="space-y-1.5">
                    {editMenuVariants.map((v, idx) => (
                      <div key={idx} className="flex items-center gap-1.5">
                        <input
                          value={v.name}
                          onChange={(e) =>
                            setEditMenuVariants((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row))
                            )
                          }
                          placeholder="Variant name (e.g. Regular)"
                          className="flex-1 min-w-0 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="number"
                          min="0"
                          value={v.price}
                          onChange={(e) =>
                            setEditMenuVariants((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, price: e.target.value } : row))
                            )
                          }
                          placeholder="₹ Price"
                          className="w-20 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => setEditMenuVariants((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                          title="Remove variant"
                        >
                          <Trash className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Per-item Add-ons Editor */}
              <div className="pt-2 border-t border-slate-100 space-y-2">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-[10px] font-semibold text-slate-600 uppercase">Item Add-ons (Optional)</div>
                    <div className="text-[10px] text-slate-400">Shown in the style &amp; add-ons popup</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditMenuAddons((prev) => [...prev, { name: '', price: '' }])}
                    className="px-2 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-semibold hover:bg-emerald-100 flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" /> Add Add-on
                  </button>
                </div>
                {editMenuAddons.length === 0 ? (
                  <div className="text-[11px] text-slate-400 italic">No add-ons configured for this item</div>
                ) : (
                  <div className="space-y-1.5">
                    {editMenuAddons.map((a, idx) => (
                      <div key={idx} className="flex items-center gap-1.5">
                        <input
                          value={a.name}
                          onChange={(e) =>
                            setEditMenuAddons((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row))
                            )
                          }
                          placeholder="Add-on name (e.g. Honey)"
                          className="flex-1 min-w-0 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="number"
                          min="0"
                          value={a.price}
                          onChange={(e) =>
                            setEditMenuAddons((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, price: e.target.value } : row))
                            )
                          }
                          placeholder="₹ Price"
                          className="w-20 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1.5 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => setEditMenuAddons((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                          title="Remove add-on"
                        >
                          <Trash className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                onClick={() => setEditingMenuItem(null)}
                className="py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={saveMenuEdit}
                className="py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1"
              >
                <Save className="w-3.5 h-3.5" /> Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Add-on Modal */}
      {editingAddon && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-sm w-full space-y-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Edit Add-on</h3>
              <button onClick={() => setEditingAddon(null)} className="text-slate-400 hover:text-slate-800">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2.5 text-xs">
              <div>
                <label className="text-[10px] font-semibold text-slate-500 uppercase">Add-on Name</label>
                <input
                  value={editAddonForm.name}
                  onChange={(e) => setEditAddonForm((p) => ({ ...p, name: e.target.value }))}
                  className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="text-[10px] font-semibold text-slate-500 uppercase">Price (₹)</label>
                <input
                  type="number"
                  value={editAddonForm.price}
                  onChange={(e) => setEditAddonForm((p) => ({ ...p, price: e.target.value }))}
                  className="w-full mt-0.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                onClick={() => setEditingAddon(null)}
                className="py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={saveAddonEdit}
                className="py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1"
              >
                <Save className="w-3.5 h-3.5" /> Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
