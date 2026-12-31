import type { Column } from 'exceljs';

/**
 * Excel files that can be read and printed as they are: a title, a shaded
 * header, a border round every cell, columns wide enough for what is in them
 * and page settings that fit the paper.
 */
export interface SheetSpec {
  name: string;
  title: string;
  /** Short facts under the title, e.g. the invoice number and date. */
  facts?: [string, string][];
  rows: Record<string, string | number | null | undefined>[];
  /** Shown when there are no rows, which also fixes the column order. */
  columns?: string[];
  /** Bold lines under the table: a label and a value for the last column. */
  totals?: [string, number][];
  /** Columns to add up under the table. */
  sum?: string[];
  landscape?: boolean;
}

const thin = { style: 'thin' as const, color: { argb: 'FF000000' } };
const box = { top: thin, left: thin, bottom: thin, right: thin };
const shade = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFDCE6F8' } };

export async function buildWorkbook(sheets: SheetSpec[]) {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Cyberville Bar POS';
  for (const spec of sheets) {
    const cols = spec.columns ?? Object.keys(spec.rows[0] ?? { 'No records': '' });
    const ws = wb.addWorksheet(spec.name.slice(0, 31), {
      pageSetup: {
        paperSize: 9, orientation: spec.landscape ?? cols.length > 6 ? 'landscape' : 'portrait',
        fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
        margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
      },
    });
    const last = Math.max(cols.length, 2);
    const title = ws.addRow([spec.title]);
    ws.mergeCells(title.number, 1, title.number, last);
    title.font = { bold: true, size: 16 };
    title.height = 24;
    for (const [k, v] of spec.facts ?? []) {
      const r = ws.addRow([k, v]);
      r.getCell(1).font = { bold: true };
      if (last > 2) ws.mergeCells(r.number, 2, r.number, last);
      r.getCell(2).alignment = { horizontal: 'left' };
    }
    ws.addRow([]);

    const head = ws.addRow(cols);
    head.height = 20;
    head.eachCell((cell) => {
      cell.font = { bold: true };
      cell.fill = shade;
      cell.border = box;
      cell.alignment = { vertical: 'middle', wrapText: true };
    });
    ws.views = [{ state: 'frozen', ySplit: head.number }];
    ws.pageSetup.printTitlesRow = `${head.number}:${head.number}`;

    const numeric = new Set(cols.filter((c) => spec.rows.some((r) => typeof r[c] === 'number')));
    const paint = (r: ReturnType<typeof ws.addRow>, bold = false) => {
      for (let i = 1; i <= cols.length; i++) {
        const cell = r.getCell(i);
        cell.border = box;
        if (bold) { cell.font = { bold: true }; cell.fill = shade; }
        if (typeof cell.value === 'number') {
          cell.numFmt = Number.isInteger(cell.value) ? '#,##0' : '#,##0.00';
          cell.alignment = { horizontal: 'right' };
        }
      }
    };
    cols.forEach((c, i) => { if (numeric.has(c)) head.getCell(i + 1).alignment = { horizontal: 'right', vertical: 'middle', wrapText: true }; });
    for (const row of spec.rows) paint(ws.addRow(cols.map((c) => row[c] ?? '')));
    if (!spec.rows.length) {
      const r = ws.addRow(['No records']);
      paint(r);
      if (cols.length > 1) ws.mergeCells(r.number, 1, r.number, cols.length);
    }

    if (spec.sum?.length && spec.rows.length) {
      paint(ws.addRow(cols.map((c, i) => spec.sum!.includes(c)
        ? spec.rows.reduce((t, r) => t + (Number(r[c]) || 0), 0) : i === 0 ? 'TOTAL' : '')), true);
    }
    for (const [label, value] of spec.totals ?? []) {
      const r = ws.addRow([label, ...Array(Math.max(cols.length - 2, 0)).fill(''), value]);
      paint(r, true);
      if (cols.length > 2) ws.mergeCells(r.number, 1, r.number, cols.length - 1);
    }

    cols.forEach((c, i) => {
      const longest = Math.max(c.length, ...spec.rows.map((r) => {
        const v = r[c];
        return typeof v === 'number' ? v.toLocaleString('en-US').length : String(v ?? '').length;
      }), ...(i === cols.length - 1 ? (spec.totals ?? []).map(([, v]) => v.toLocaleString('en-US').length + 2) : [0]));
      (ws.getColumn(i + 1) as Column).width = Math.min(48, Math.max(10, longest + 3));
    });
  }
  return wb;
}

export async function downloadExcel(filename: string, sheets: SheetSpec[]): Promise<void> {
  const wb = await buildWorkbook(sheets);
  const url = URL.createObjectURL(new Blob([await wb.xlsx.writeBuffer() as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
