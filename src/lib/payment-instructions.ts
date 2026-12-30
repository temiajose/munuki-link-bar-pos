/**
 * How a customer pays for an order placed online or over the phone.
 *
 * Munuki link Bar has no online checkout: the shop takes the order in person, quotes a
 * total, and the customer transfers the money to the shop's Eco Bank account
 * and sends the transfer receipt back on WhatsApp to confirm. These helpers
 * build that instruction block so the wording is identical everywhere it
 * appears — the printed payment slip, the POS screen, and the exported sheet.
 */

export interface BankDetails {
  bankName: string;
  accountName: string;
  accountNumber: string;
  whatsappNumber: string;
}

export interface PaymentInstructionsInput {
  bankName: string;
  bankAccountName: string;
  bankAccountNumber: string;
  whatsappNumber: string;
  /** Store name, so the slip is branded even when printed on its own. */
  storeName?: string;
  /** Amount the customer must transfer, if the total is already known. */
  amount?: number | null;
  currency?: string;
  /** Invoice or order reference the customer should quote. */
  reference?: string;
}

/** WhatsApp only accepts digits (and an optional leading `+`) in `wa.me` links. */
export function whatsappDigits(number: string): string {
  const cleaned = (number || '').replace(/[^\d]/g, '');
  return cleaned.replace(/^0+/, '');
}

/** A `wa.me` link with a prefilled message, or '' when no number is set. */
export function whatsappLink(number: string, message?: string): string {
  const digits = whatsappDigits(number);
  if (!digits) return '';
  const text = message ? `?text=${encodeURIComponent(message)}` : '';
  return `https://wa.me/${digits}${text}`;
}

/** The amount as a customer would type it into their banking app. */
export function formatTransferAmount(amount: number, currency: string): string {
  const value = Number(amount);
  if (!Number.isFinite(value)) return '';
  const formatted = value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency === 'USD' ? `US$${formatted}` : `SSP${formatted}`;
}

/**
 * True when there is enough detail for a customer to actually pay. A slip with
 * a blank account number is worse than no slip, so callers use this to decide
 * whether to show the block at all.
 */
export function hasBankDetails(input: PaymentInstructionsInput): boolean {
  return Boolean(input.bankAccountNumber?.trim());
}

export interface InstructionLine {
  step: number;
  text: string;
}

/**
 * The numbered steps, in the order the customer performs them. Phrased as plain
 * imperatives so it reads correctly on a printed slip handed over a counter.
 */
export function instructionSteps(input: PaymentInstructionsInput): InstructionLine[] {
  const steps: InstructionLine[] = [];
  const amount = input.amount != null && Number.isFinite(Number(input.amount))
    ? formatTransferAmount(Number(input.amount), input.currency || 'SSP')
    : '';
  const ref = input.reference?.trim();

  steps.push({
    step: steps.length + 1,
    text: amount
      ? `Transfer ${amount} to the bank account below.`
      : 'Transfer the amount you were quoted to the bank account below.',
  });
  if (input.bankName) {
    steps.push({
      step: steps.length + 1,
      text: `Bank: ${input.bankName}`,
    });
  }
  if (input.bankAccountName) {
    steps.push({ step: steps.length + 1, text: `Account name: ${input.bankAccountName}` });
  }
  if (input.bankAccountNumber) {
    steps.push({ step: steps.length + 1, text: `Account number: ${input.bankAccountNumber}` });
  }
  steps.push({
    step: steps.length + 1,
    text: 'After transferring, take a photo or screenshot of the payment receipt.',
  });
  steps.push({
    step: steps.length + 1,
    text: input.whatsappNumber
      ? `Send that receipt to us on WhatsApp (${input.whatsappNumber}) to confirm your order.`
      : 'Send that receipt to us on WhatsApp to confirm your order.',
  });
  if (ref) {
    steps.push({ step: steps.length + 1, text: `Quote reference ${ref} when you send it.` });
  }
  steps.push({
    step: steps.length + 1,
    text: 'Your order is confirmed once we receive and verify the receipt.',
  });
  return steps;
}

/** The pre-filled WhatsApp message a customer can send with their receipt. */
export function whatsappConfirmationMessage(input: PaymentInstructionsInput): string {
  const parts = ['Hello, I have made a bank transfer for my order.'];
  if (input.reference?.trim()) parts.push(`Reference: ${input.reference.trim()}`);
  if (input.amount != null && Number.isFinite(Number(input.amount))) {
    parts.push(`Amount: ${formatTransferAmount(Number(input.amount), input.currency || 'SSP')}`);
  }
  parts.push('I am sending the payment receipt now.');
  return parts.join('\n');
}

/**
 * Renders the block as fixed-width plain text for a 48-column thermal receipt.
 * The same wording as the screen version, so a printed slip never contradicts
 * what the customer was told at the counter.
 */
export function paymentInstructionsText(input: PaymentInstructionsInput, width = 48): string {
  if (!hasBankDetails(input)) return '';

  const center = (s: string) => {
    const space = width - s.length;
    if (space <= 0) return s.slice(0, width);
    const left = Math.floor(space / 2);
    return ' '.repeat(left) + s + ' '.repeat(space - left);
  };
  const wrap = (s: string, w: number) => {
    const lines: string[] = [];
    for (const word of s.split(/\s+/).filter(Boolean)) {
      const last = lines[lines.length - 1];
      if (last === undefined) lines.push(word);
      else if (last.length + 1 + word.length <= w) lines[lines.length - 1] = `${last} ${word}`;
      else lines.push(word);
    }
    return lines;
  };
  const rule = '─'.repeat(width);
  // Numbered steps print as "N. text" with continuations indented to match, so
  // the text itself only gets `width - indent` columns or the receipt wraps.
  const indent = ' '.repeat(3);

  let out = '';
  out += center('HOW TO PAY') + '\n';
  out += rule + '\n';
  for (const { step, text } of instructionSteps(input)) {
    const wrapped = wrap(text, width - indent.length);
    out += `${step}. ${wrapped[0]}\n`;
    for (const cont of wrapped.slice(1)) out += `${indent}${cont}\n`;
  }
  if (input.whatsappNumber) {
    out += rule + '\n';
    out += center(`WhatsApp: ${input.whatsappNumber}`) + '\n';
  }
  return out;
}
