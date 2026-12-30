'use client';

import { useState, useRef, useEffect } from 'react';
import { AuthGuard } from '@/components/auth-guard';
import { AppShell } from '@/components/layout/app-shell';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useSettingsStore } from '@/lib/settings-store';
import { SyncNowButton } from '@/components/sync-now-button';
import { useAuthStore } from '@/lib/auth';
import { Settings, Store, Bell, Shield, Upload, X, Image, User, Save, DollarSign, Tag, Plus, Download, Info, Landmark } from 'lucide-react';
import { getAllProducts, getAllSales, getAllExpenses, getAllPurchases, getAllStaff } from '@/lib/offline-db';
import { getAdminCredentials, setAdminCredentials } from '@/lib/auth-db';

const categoryLabels: Record<string, string> = {
  hand_bags: 'Hand Bags', jewellery: 'Jewelry', clothes: 'Clothes', shoes: 'Shoes',
};

export default function SettingsPage() {
  const { user } = useAuthStore();
  const isAdmin = user?.role === 'owner';
  const settings = useSettingsStore();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [storeName, setStoreName] = useState(settings.storeName);
  const [legalName, setLegalName] = useState(settings.legalName);
  const [address, setAddress] = useState(settings.address);
  const [phone, setPhone] = useState(settings.phone);
  const [secondaryPhone, setSecondaryPhone] = useState(settings.secondaryPhone);
  const [email, setEmail] = useState(settings.email);
  const [bankName, setBankName] = useState(settings.bankName);
  const [bankAccountName, setBankAccountName] = useState(settings.bankAccountName);
  const [bankAccountNumber, setBankAccountNumber] = useState(settings.bankAccountNumber);
  const [whatsappNumber, setWhatsappNumber] = useState(settings.whatsappNumber);
  const [newCategory, setNewCategory] = useState('');
  const [licenseNumber, setLicenseNumber] = useState(settings.licenseNumber);
  const [tagline, setTagline] = useState(settings.tagline);
  const [exchangeRate, setExchangeRate] = useState(settings.exchangeRate);
  const [saved, setSaved] = useState(false);
  const [adminUsername, setAdminUsername] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminSaved, setAdminSaved] = useState(false);

  useEffect(() => {
    getAdminCredentials().then((creds) => {
      setAdminUsername(creds?.username || '');
    });
  }, []);

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      alert('Please upload an image file');
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      alert('Image must be under 5MB');
      return;
    }

    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new window.Image();
      img.onload = () => {
        const max = 512;
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const isPng = file.type === 'image/png';
        const base64 = isPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.85);
        settings.setLogo(base64);
      };
      img.onerror = () => alert('Could not read the image file.');
      img.src = ev.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  const handleSave = () => {
    settings.updateSettings({
      storeName, legalName, address, phone, secondaryPhone, email, licenseNumber, tagline,
      bankName, bankAccountName, bankAccountNumber, whatsappNumber,
      exchangeRate,
    });
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  const handleSaveBank = () => {
    settings.updateSettings({ bankName, bankAccountName, bankAccountNumber, whatsappNumber });
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  const exportFileRef = useRef<HTMLInputElement>(null);

  const handleSaveAdminCredentials = async () => {
    const ok = await setAdminCredentials(adminUsername, adminPassword);
    if (ok) {
      setAdminPassword('');
      setAdminSaved(true);
      setTimeout(() => setAdminSaved(false), 2000);
    } else {
      alert('Could not save credentials. Make sure the username is not empty.');
    }
  };

  const handleExportAll = async () => {
    const XLSX = await import('xlsx');
    const [products, sales, expenses, purchases, staff] = await Promise.all([
      getAllProducts('all'), getAllSales('all'), getAllExpenses('all'), getAllPurchases('all'), getAllStaff('all'),
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(products.map(p => ({
      Name: p.name, 'SKU': p.sku, 'Product Code': p.product_code, Category: p.category, Stock: p.quantity_in_stock,
      'Unit Price': p.unit_price, 'Cost Price': p.cost_price, Currency: p.currency,
      Manufacturer: p.manufacturer,
    }))), 'Inventory');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sales.map(s => ({
      Invoice: s.invoice_number, Date: s.created_at.slice(0,10), Total: s.total,
      Currency: s.currency, Payment: s.payment_method, Status: s.status,
    }))), 'Sales');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(expenses.map(e => ({
      Date: e.date, Category: e.category, Description: e.description,
      Amount: e.amount, Currency: e.currency,
    }))), 'Expenses');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(purchases.map(p => ({
      Invoice: p.invoice_number, Date: p.created_at.slice(0,10), Total: p.total,
      Currency: p.currency, Status: p.status,
    }))), 'Purchases');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(staff.map(s => ({
      Name: `${s.first_name} ${s.last_name}`, Role: s.role, Phone: s.phone,
      Email: s.email, Salary: s.salary, Status: s.is_active ? 'Active' : 'Inactive',
    }))), 'Staff');
    const settingsData = { storeName: settings.storeName, address: settings.address, phone: settings.phone, email: settings.email, licenseNumber: settings.licenseNumber, exchangeRate: settings.exchangeRate, categories: settings.categories };
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([settingsData]), 'Settings');
    XLSX.writeFile(wb, `munuki-link-bar-pos-backup-${new Date().toISOString().slice(0,10)}.xlsx`);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const data = await file.arrayBuffer();
      const XLSX = await import('xlsx');
      const workbook = XLSX.read(data);
      alert(`Imported workbook with sheets: ${workbook.SheetNames.join(', ')}\n\nFull import support coming soon. For now, use Inventory Import on the Inventory page.`);
    } catch {
      alert('Failed to read file');
    }
    if (exportFileRef.current) exportFileRef.current.value = '';
  };

  return (
    <AuthGuard allowedRoles={['owner']}>
      <AppShell>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Settings className="w-6 h-6" />
              Admin Panel
            </h1>
            <p className="text-sm text-muted-foreground">
              {isAdmin ? `Logged in as ${user?.first_name} ${user?.last_name} (Owner)` : 'System settings'}
            </p>
          </div>
          {saved && (
            <div className="flex items-center gap-2 text-success text-sm font-medium">
              <Save className="w-4 h-4" /> Saved!
            </div>
          )}
          <div className="flex items-center gap-2">
            <SyncNowButton label="Push to All Systems" />
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Logo Upload */}
          <Card className="lg:col-span-1">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Image className="w-5 h-5 text-primary" />
                Store Logo
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex flex-col items-center gap-4">
                <div
                  className="w-40 h-40 rounded-2xl border-2 border-dashed border-border flex items-center justify-center overflow-hidden bg-muted/30 cursor-pointer hover:border-primary transition-colors"
                  onClick={() => fileInputRef.current?.click()}
                >
                  {settings.logoBase64 ? (
                    <img src={settings.logoBase64} alt="Store Logo" className="w-full h-full object-contain p-2" />
                  ) : (
                    <div className="text-center">
                      <Upload className="w-8 h-8 mx-auto text-muted-foreground" />
                      <p className="text-xs text-muted-foreground mt-2">Click to upload</p>
                      <p className="text-[10px] text-muted-foreground">PNG, JPG up to 5MB</p>
                    </div>
                  )}
                </div>

                <input ref={fileInputRef} type="file" accept="image/*" onChange={handleLogoUpload} className="hidden" />

                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
                    <Upload className="w-4 h-4 mr-2" /> Upload
                  </Button>
                  {settings.logoBase64 && (
                    <Button variant="ghost" size="sm" onClick={() => settings.clearLogo()}>
                      <X className="w-4 h-4 mr-2" /> Remove
                    </Button>
                  )}
                </div>

                <p className="text-[10px] text-muted-foreground text-center">
                  This logo appears on the login screen and sidebar
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Store Info */}
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Store className="w-5 h-5 text-primary" />
                Store Information
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Input label="Store Name" id="store_name" value={storeName} onChange={e => setStoreName(e.target.value)} />
                  <Input
                    label="Legal / Trading Name"
                    id="legal_name"
                    value={legalName}
                    onChange={e => setLegalName(e.target.value)}
                    hint="Printed on receipts and payment instructions"
                  />
                  <Input label="Tagline" id="tagline" value={tagline} onChange={e => setTagline(e.target.value)} />
                  <Input label="Address" id="address" value={address} onChange={e => setAddress(e.target.value)} />
                  <Input label="Phone" id="phone" value={phone} onChange={e => setPhone(e.target.value)} />
                  <Input label="Secondary Phone" id="secondary_phone" value={secondaryPhone} onChange={e => setSecondaryPhone(e.target.value)} />
                  <Input label="Email" id="email" type="email" value={email} onChange={e => setEmail(e.target.value)} />
                  <Input label="License Number" id="license" value={licenseNumber} onChange={e => setLicenseNumber(e.target.value)} />
                </div>
                <Button onClick={handleSave}>Save Changes</Button>
              </div>
            </CardContent>
          </Card>

          {/* Bank & Payments */}
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Landmark className="w-5 h-5 text-primary" />
                Bank &amp; Payments
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  Customers who order online transfer the money to this account, then send the payment receipt to the
                  WhatsApp number below to confirm. These details appear on transfer receipts and on the printed
                  &ldquo;How to pay&rdquo; slip, and are shared with every device.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Input label="Bank Name" id="bank_name" value={bankName} onChange={e => setBankName(e.target.value)} />
                  <Input
                    label="Account Name"
                    id="bank_account_name"
                    value={bankAccountName}
                    onChange={e => setBankAccountName(e.target.value)}
                  />
                  <Input
                    label="Account Number"
                    id="bank_account_number"
                    value={bankAccountNumber}
                    onChange={e => setBankAccountNumber(e.target.value)}
                  />
                  <Input
                    label="WhatsApp Number"
                    id="whatsapp_number"
                    value={whatsappNumber}
                    onChange={e => setWhatsappNumber(e.target.value)}
                    hint="Customers send their payment receipt here"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Button onClick={handleSaveBank}>Save Bank Details</Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Exchange Rate */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <DollarSign className="w-5 h-5 text-primary" />
              Exchange Rate — USD / SSP
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground mb-4">
              Set the current exchange rate. All prices display in both currencies using this rate.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 items-end">
              <div className="space-y-2">
                <label className="block text-sm font-medium text-foreground">1 USD = ? SSP</label>
                <input type="number" min={1} step={10} value={exchangeRate} onChange={e => setExchangeRate(Number(e.target.value))} className="flex h-12 w-full rounded-lg border border-border bg-white px-4 text-lg font-bold focus:outline-none focus:ring-2 focus:ring-primary" />
              </div>
              <div className="p-4 rounded-lg bg-muted/50 border border-border">
                <p className="text-xs text-muted-foreground mb-1">Preview</p>
                <p className="text-lg font-bold text-primary">$1.00 = SSP {exchangeRate.toLocaleString()}</p>
                <p className="text-sm text-muted-foreground mt-1">$100.00 = SSP {(100 * exchangeRate).toLocaleString()}</p>
                <p className="text-sm text-muted-foreground">SSP {exchangeRate.toLocaleString()} = $1.00</p>
              </div>
              <div className="space-y-2">
                <Button onClick={handleSave}>Save Rate</Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Admin Profile */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <User className="w-5 h-5 text-primary" />
              Admin Profile
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-4">
              <div className="w-16 h-16 rounded-full bg-primary flex items-center justify-center text-white text-xl font-bold">
                {user?.first_name?.[0]}{user?.last_name?.[0]}
              </div>
              <div>
                <p className="font-semibold text-lg">{user?.first_name} {user?.last_name}</p>
                <p className="text-sm text-muted-foreground capitalize">{user?.role?.replace('_', ' ')}</p>
              </div>
            </div>
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Notifications */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Bell className="w-5 h-5 text-primary" />
                Notifications
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-3">
                {[
                  { label: 'Low stock alerts', desc: 'Notify when products fall below reorder level', on: true },
                  { label: 'Daily sales summary', desc: 'End-of-day sales recap', on: false },
                  { label: 'Purchase order updates', desc: 'Status changes on POs', on: true },
                ].map((item) => (
                  <div key={item.label} className="flex items-center justify-between p-3 rounded-lg border border-border">
                    <div>
                      <p className="text-sm font-medium">{item.label}</p>
                      <p className="text-xs text-muted-foreground">{item.desc}</p>
                    </div>
                    <div className={`w-10 h-6 rounded-full relative cursor-pointer ${item.on ? 'bg-primary' : 'bg-gray-300'}`}>
                      <div className={`w-5 h-5 bg-white rounded-full absolute top-0.5 shadow ${item.on ? 'right-0.5' : 'left-0.5'}`} />
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* Product Categories */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Tag className="w-5 h-5 text-primary" />
                Product Categories
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-xs text-muted-foreground">Manage the categories available when adding or filtering products in inventory.</p>
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="New category name..."
                  value={newCategory}
                  onChange={e => setNewCategory(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && newCategory.trim()) {
                      settings.addCategory(newCategory.trim());
                      setNewCategory('');
                    }
                  }}
                  className="flex-1 h-10 rounded-lg border border-border bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                />
                <Button
                  onClick={() => {
                    if (newCategory.trim()) {
                      settings.addCategory(newCategory.trim());
                      setNewCategory('');
                    }
                  }}
                  disabled={!newCategory.trim()}
                >
                  <Plus className="w-4 h-4 mr-1" /> Add
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                {settings.categories.map(cat => (
                  <span key={cat} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-primary/10 text-primary text-sm font-medium">
                    {(categoryLabels as Record<string, string>)[cat] || cat.charAt(0).toUpperCase() + cat.slice(1)}
                    <button
                      onClick={() => settings.removeCategory(cat)}
                      className="p-0.5 rounded-full hover:bg-primary/20 transition-colors"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
              {settings.categories.length === 0 && (
                <p className="text-xs text-muted-foreground italic">No categories. Add one above.</p>
              )}
            </CardContent>
          </Card>

          {/* Data & Security */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Shield className="w-5 h-5 text-primary" />
                Data & Security
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                <div className="p-4 rounded-lg bg-primary/5 border border-primary/20">
                  <p className="text-sm font-medium text-primary">Data Storage</p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Your data is saved to the server and synced to this device for fast access.
                  </p>
                  <div className="mt-3 flex gap-2">
                    <Button variant="outline" size="sm" onClick={handleExportAll}><Download className="w-4 h-4 mr-1" /> Export Data</Button>
                    <Button variant="outline" size="sm" onClick={() => exportFileRef.current?.click()}><Upload className="w-4 h-4 mr-1" /> Import Data</Button>
                    <input ref={exportFileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={handleImportFile} />
                  </div>
                </div>
                <div className="flex items-center justify-between p-3 rounded-lg border border-border">
                  <div>
                    <p className="text-sm font-medium">Auto-sync</p>
                    <p className="text-xs text-muted-foreground">Sync data when online</p>
                  </div>
                  <div className="w-10 h-6 bg-primary rounded-full relative cursor-pointer">
                    <div className="w-5 h-5 bg-white rounded-full absolute right-0.5 top-0.5 shadow" />
                  </div>
                </div>
                <div className="flex items-center justify-between p-3 rounded-lg border border-border">
                  <div>
                    <p className="text-sm font-medium">Backup reminders</p>
                    <p className="text-xs text-muted-foreground">Remind to backup data weekly</p>
                  </div>
                  <div className="w-10 h-6 bg-primary rounded-full relative cursor-pointer">
                    <div className="w-5 h-5 bg-white rounded-full absolute right-0.5 top-0.5 shadow" />
                  </div>
                </div>

                {isAdmin && (
                  <div className="p-4 rounded-lg border border-border space-y-3">
                    <p className="text-sm font-medium">Admin login credentials</p>
                    <p className="text-xs text-muted-foreground">
                      Used to sign in with &quot;Username &amp; Password&quot; on the login screen. Stored only on this device.
                    </p>
                    <div>
                      <label className="block text-xs mb-1">Username</label>
                      <Input
                        value={adminUsername}
                        onChange={(e) => setAdminUsername(e.target.value)}
                        placeholder="munuki-link-bar"
                      />
                    </div>
                    <div>
                      <label className="block text-xs mb-1">Password</label>
                      <Input
                        type="password"
                        value={adminPassword}
                        onChange={(e) => setAdminPassword(e.target.value)}
                        placeholder="Leave blank to keep current password"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <Button size="sm" onClick={handleSaveAdminCredentials}>
                        <Save className="w-4 h-4 mr-1" /> Save
                      </Button>
                      {adminSaved && <span className="text-xs text-success">Saved</span>}
                    </div>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* About */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Info className="w-5 h-5 text-primary" />
              About
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-col sm:flex-row items-center gap-6">
              <div className="w-24 h-24 rounded-2xl bg-accent flex items-center justify-center overflow-hidden shrink-0">
                {settings.logoBase64 ? (
                  <img src={settings.logoBase64} alt="Logo" className="w-full h-full object-contain p-2" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center bg-[#2f6fd6] text-white text-2xl font-bold">ML</div>
                )}
              </div>
              <div className="flex-1 text-center sm:text-left">
                <p className="text-lg font-bold">{settings.storeName || 'Munuki link Bar'} — Management System</p>
                <p className="text-sm text-muted-foreground mt-1">
                  Online wholesale management system for inventory, sales, purchases, expenses and HR.
                </p>
              </div>
              <div className="px-6 py-4 rounded-xl bg-muted/50 border border-border text-center">
                <p className="text-[10px] text-muted-foreground mt-1.5">Munuki link Bar POS</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </AppShell>
    </AuthGuard>
  );
}
