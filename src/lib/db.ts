import Dexie, { type Table } from 'dexie';

export interface OutboxItem {
  id: string;
  table: string;
  op: 'upsert' | 'delete';
  payload: any;
  created_at: string;
}

class AppDB extends Dexie {
  products!: Table<any, string>;
  sales!: Table<any, string>;
  saleItems!: Table<any, string>;
  expenses!: Table<any, string>;
  customers!: Table<any, string>;
  suppliers!: Table<any, string>;
  purchases!: Table<any, string>;
  purchaseItems!: Table<any, string>;
  staff!: Table<any, string>;
  payroll!: Table<any, string>;
  dailyCloses!: Table<any, string>;
  settingsCache!: Table<{ key: string; value: any }, string>;
  outbox!: Table<OutboxItem, string>;

  constructor() {
    super('MunukiLinkBarPOS');
    this.version(1).stores({
      products: 'id, branch, category, name',
      sales: 'id, branch, created_at, status, table_name',
      saleItems: 'id, sale_id, product_id',
      expenses: 'id, branch, date',
      customers: 'id, branch',
      suppliers: 'id, branch',
      purchases: 'id, branch, created_at',
      purchaseItems: 'id, purchase_id',
      staff: 'id, branch',
      payroll: 'id, staff_id',
      dailyCloses: 'id, branch, business_date',
      settingsCache: 'key',
      outbox: 'id, table, created_at',
    });
  }
}

export const db = new AppDB();
