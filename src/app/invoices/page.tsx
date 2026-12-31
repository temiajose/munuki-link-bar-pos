import { redirect } from 'next/navigation';

/** Sales and Invoices listed the same records with two different receipts. Old links still work. */
export default function InvoicesPage() {
  redirect('/sales');
}
