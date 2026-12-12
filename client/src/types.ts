export type Channel = 'TAKEAWAY' | 'DINE_IN';

export interface VariantOption {
  name: string;
  price: number;
}

export interface AddonOption {
  name: string;
  price: number;
}

export interface CatalogAddon {
  id: number;
  name: string;
  price: number;
  ingredient_name: string;
  deduct_qty: number;
  is_active: number;
}

export interface MenuItem {
  id: number;
  name: string;
  category: string;
  price: number;
  tax_rate: number;
  is_veg: number;
  is_available: number;
  station: string;
  variants_json?: string;
  addons_json?: string;
}

export interface DiningTable {
  id: number;
  name: string;
  capacity: number;
  status: 'AVAILABLE' | 'OCCUPIED' | 'BILLED';
  active_order_id: number | null;
}

export interface CartItem {
  cart_key: string;
  menu_item_id: number;
  name: string;
  qty: number;
  unit_price: number;
  tax_rate: number;
  station: string;
  notes?: string;
}

export interface Order {
  id: number;
  order_number: string;
  channel: Channel;
  table_id: number | null;
  table_name: string | null;
  status: string;
  subtotal: number;
  cgst: number;
  sgst: number;
  discount: number;
  total: number;
  payment_mode: string | null;
  payment_split_json?: string | null;
  payment_status: string;
  customer_name?: string | null;
  customer_phone: string | null;
  aggregator_order_id: string | null;
  void_reason?: string | null;
  created_at: string;
  items?: CartItem[];
}

export interface KotTicket {
  id: number;
  kot_number: string;
  order_id: number;
  order_number: string;
  channel: Channel;
  table_name: string | null;
  station: string;
  items: { name: string; qty: number; notes?: string; station?: string }[];
  status: 'PENDING' | 'PREPARING' | 'READY' | 'COMPLETED';
  created_at: string;
}

export interface Ingredient {
  id: number;
  name: string;
  unit: string;
  current_stock: number;
  min_stock: number;
  cost_per_unit: number;
  is_low: boolean;
}

export interface StockMovement {
  id: number;
  ingredient_id: number;
  ingredient_name: string;
  unit: string;
  change_qty: number;
  type: 'SALE_DEDUCT' | 'PURCHASE' | 'WASTAGE';
  note: string;
  created_at: string;
}

export interface RecipeRow {
  id: number;
  menu_item_id: number;
  ingredient_id: number;
  qty_used: number;
  menu_item_name: string;
  menu_category: string;
  menu_price: number;
  ingredient_name: string;
  ingredient_unit: string;
  cost_per_unit: number;
}

export interface PosSettings {
  merchant_upi_id?: string;
  merchant_name?: string;
  merchant_address?: string;
  merchant_phone?: string;
  merchant_tagline?: string;
  google_review_url?: string;
  opening_float?: string;
  loyalty_target_visits?: string;
  loyalty_reward_amount?: string;
  loyalty_message_template?: string;
  loyalty_unlocked_template?: string;
}

export interface ReconcileRow {
  aggregator_order_id: string;
  pos_order_number: string | null;
  pos_total: number | null;
  gross_amount: number;
  commission_charged: number;
  actual_commission_pct: number;
  net_payout: number;
  overcharge: number;
  status: 'MATCHED' | 'DISCREPANCY' | 'MISSING_PAYOUT';
  issues: string[];
}
