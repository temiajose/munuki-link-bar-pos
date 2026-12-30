/**
 * Auto paper cut for ESC/POS thermal receipt printers.
 *
 * The browser print dialog has no way to talk to a cutter, so once the print
 * job has been handed to the driver we open the printer's serial port and send
 * a GS V cut command. The printer runs commands in order, so the cut lands
 * after the receipt even if it is written a moment later.
 *
 * This module only ever writes the cut. The receipt text itself is printed by
 * the browser, so the call sites must not also print a trailing spacer when
 * auto-cut is on - that would feed the paper twice.
 *
 * Web Serial is Chromium-only and needs a one-time user gesture to pick the
 * port, so `preparePaperCut()` must be called from the click that prints, and
 * `sendPaperCut()` afterwards.
 */

type EscPosWriter = {
  write(data: Uint8Array): Promise<void>;
  releaseLock(): void;
};

type EscPosPort = {
  writable: { getWriter(): EscPosWriter };
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
};

type SerialNavigator = { requestPort(): Promise<EscPosPort> };

const ESC = 0x1b;
const GS = 0x1d;

/** ESC d n - feed n lines so the last text clears the cutter. */
const CMD_FEED = [ESC, 0x64, 0x04];
/** GS V m - full cut. */
const CMD_CUT_FULL = [GS, 0x56, 0x00];
/** GS V m - partial cut, for cutters that reject a full cut. */
const CMD_CUT_PARTIAL = [GS, 0x56, 0x01];

const AUTO_CUT_KEY = 'munuki-link-bar-receipt-autocut';

let port: EscPosPort | null = null;

export function escPosSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

export function escPosConnected(): boolean {
  return port !== null;
}

/** Cashier preference, remembered so the toggle is set once per till. */
export function readAutoCutPreference(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(AUTO_CUT_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeAutoCutPreference(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AUTO_CUT_KEY, enabled ? '1' : '0');
  } catch {
    // Storage unavailable: the choice just won't persist.
  }
}

/**
 * Must run inside the click that triggers printing: the browser only shows the
 * port picker during a user gesture. Returns false when unsupported or when the
 * user declines - printing carries on regardless.
 */
export async function preparePaperCut(): Promise<boolean> {
  if (!escPosSupported()) return false;
  if (port) return true;
  const serial = (navigator as unknown as { serial: SerialNavigator }).serial;
  try {
    const chosen = await serial.requestPort();
    await chosen.open({ baudRate: 9600 });
    port = chosen;
    return true;
  } catch {
    port = null;
    return false;
  }
}

/**
 * Feed the paper clear of the cutter, then cut.
 *
 * No reset (`ESC @`) is sent: the receipt is often still in the printer's
 * buffer at this point, and a reset arriving mid-job disturbs it. The cut
 * command does not need one.
 */
export async function sendPaperCut(): Promise<boolean> {
  if (!port) return false;
  let writer: EscPosWriter | null = null;
  try {
    writer = port.writable.getWriter();
    await writer.write(new Uint8Array([...CMD_FEED, ...CMD_CUT_FULL]));
    return true;
  } catch {
    try {
      await writer?.write(new Uint8Array([...CMD_FEED, ...CMD_CUT_PARTIAL]));
      return true;
    } catch {
      // Printer unplugged or port busy: drop it so the next print re-prompts.
      port = null;
      return false;
    }
  } finally {
    try {
      writer?.releaseLock();
    } catch {
      // Already released.
    }
  }
}

/**
 * Feed blank paper without printing, before the browser hands the receipt to
 * the driver.
 *
 * This is a top-up, not the main mechanism. The guaranteed space above the
 * header is the `top-lead` spacer in the receipt CSS, which runs on every print
 * path; this only applies when the printer is driven directly over WebUSB or
 * serial, because `preparePaperCut` has to succeed first. Keep it small so the
 * two do not stack into a large blank block on that path — its remaining job
 * is to leave a gap after the previous receipt's cut so two receipts never run
 * together.
 */
export async function sendTopFeed(lines = 3): Promise<boolean> {
  if (!port || lines <= 0) return false;
  let writer: EscPosWriter | null = null;
  try {
    writer = port.writable.getWriter();
    await writer.write(new Uint8Array([ESC, 0x64, lines]));
    return true;
  } catch {
    // Not fatal: the receipt still prints, the CSS lead is the fallback.
    return false;
  } finally {
    try {
      writer?.releaseLock();
    } catch {
      // Already released.
    }
  }
}

/**
 * The port picker can still be open when the print job finishes, so a cut that
 * misses the port is retried briefly before giving up.
 *
 * `settleMs` is not optional politeness. The browser's `afterprint` fires when
 * the job is handed to the print queue, which is not the same as the printer
 * having finished with it, and this cutter is reached over a separate serial
 * channel. Cutting the moment `afterprint` arrives can therefore execute
 * *before* the receipt prints: the cut lands at the end of the previous
 * receipt, and this one then runs straight on from that tail with its header
 * inside the non-printable top edge. That is the "top cut off" and "joined to
 * the previous receipt" report, so the job is given time to flush first.
 */
export async function sendPaperCutWithRetry(
  attempts = 3,
  delayMs = 1500,
  settleMs = 1200,
): Promise<boolean> {
  if (settleMs > 0) await new Promise(resolve => setTimeout(resolve, settleMs));
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await sendPaperCut()) return true;
    if (attempt < attempts - 1) await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  return false;
}
