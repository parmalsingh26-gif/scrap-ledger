/**
 * Shared Executive Export Design System (ExcelJS + jsPDF)
 * Unified Indian Railways / BVP Workshop premium visual language for all exports.
 */
import ExcelJS from 'exceljs';
import jsPDF from 'jspdf';

export const THEME = {
  // ExcelJS ARGB colors
  xl: {
    navy: 'FF0F1F3D',
    navyLight: 'FF1E3A5F',
    blue: 'FF2563EB',
    indigo: 'FF4338CA',
    gold: 'FFD97706',
    goldSoft: 'FFFEF3C7',
    emerald: 'FF059669',
    emeraldSoft: 'FFECFDF5',
    amber: 'FFB45309',
    amberSoft: 'FFFFFBEB',
    rose: 'FFDC2626',
    roseSoft: 'FFFEF2F2',
    slate900: 'FF0F172A',
    slate700: 'FF334155',
    slate500: 'FF64748B',
    slate200: 'FFE2E8F0',
    slate100: 'FFF1F5F9',
    zebra: 'FFF8FAFC',
    totalBg: 'FFEEF2FF',
    white: 'FFFFFFFF',
  },
  // jsPDF RGB tuples
  pdf: {
    navy: [15, 31, 61] as [number, number, number],
    navyLight: [30, 58, 95] as [number, number, number],
    blue: [37, 99, 235] as [number, number, number],
    indigo: [67, 56, 202] as [number, number, number],
    gold: [217, 119, 6] as [number, number, number],
    emerald: [5, 150, 105] as [number, number, number],
    emeraldBg: [236, 253, 245] as [number, number, number],
    amber: [180, 83, 9] as [number, number, number],
    amberBg: [255, 251, 235] as [number, number, number],
    rose: [220, 38, 38] as [number, number, number],
    roseBg: [254, 242, 242] as [number, number, number],
    slate900: [15, 23, 42] as [number, number, number],
    slate600: [71, 85, 105] as [number, number, number],
    slate400: [148, 163, 184] as [number, number, number],
    slate200: [226, 232, 240] as [number, number, number],
    zebra: [248, 250, 252] as [number, number, number],
    totalBg: [238, 242, 255] as [number, number, number],
    white: [255, 255, 255] as [number, number, number],
  }
};

export function nowFormatted(): string {
  return new Date().toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true
  });
}

export function todaySlug(): string {
  return new Date().toISOString().slice(0, 10);
}

// ═════════════════════════════════════════════════════════════════════════════
// EXCELJS EXECUTIVE HELPERS
// ═════════════════════════════════════════════════════════════════════════════

export const xlFill = (argb: string): ExcelJS.Fill => ({
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb },
});

export const xlThinBorder = (color = THEME.xl.slate200): Partial<ExcelJS.Borders> => ({
  top: { style: 'thin', color: { argb: color } },
  bottom: { style: 'thin', color: { argb: color } },
  left: { style: 'thin', color: { argb: color } },
  right: { style: 'thin', color: { argb: color } },
});

export const xlTotalBorder = (accent = THEME.xl.navy): Partial<ExcelJS.Borders> => ({
  top: { style: 'medium', color: { argb: accent } },
  bottom: { style: 'double', color: { argb: accent } },
  left: { style: 'thin', color: { argb: THEME.xl.slate200 } },
  right: { style: 'thin', color: { argb: THEME.xl.slate200 } },
});

/**
 * Adds a 2-row executive title banner (Deep Navy + Gold accent bar + metadata subtitle)
 * Returns next available row number (typically 4, leaving row 3 as spacer or KPI start).
 */
export function addExcelBanner(
  sheet: ExcelJS.Worksheet,
  title: string,
  subtitle: string,
  colCount: number,
  accentArgb = THEME.xl.navy
): number {
  const safeCols = Math.max(2, colCount);

  // Row 1 — Main Executive Banner
  sheet.mergeCells(1, 1, 1, safeCols);
  const c1 = sheet.getCell(1, 1);
  c1.value = title.toUpperCase();
  c1.font = { name: 'Calibri', size: 15, bold: true, color: { argb: THEME.xl.white } };
  c1.fill = xlFill(accentArgb);
  c1.alignment = { vertical: 'middle', horizontal: 'center' };
  c1.border = { bottom: { style: 'medium', color: { argb: THEME.xl.gold } } };
  sheet.getRow(1).height = 34;

  // Row 2 — Metadata Subtitle Strip
  sheet.mergeCells(2, 1, 2, safeCols);
  const c2 = sheet.getCell(2, 1);
  c2.value = `${subtitle}   •   Generated: ${nowFormatted()}   •   BVP Workshop (Scrap Ledger)`;
  c2.font = { name: 'Calibri', size: 9.5, italic: true, color: { argb: THEME.xl.slate700 } };
  c2.fill = xlFill(THEME.xl.slate100);
  c2.alignment = { vertical: 'middle', horizontal: 'center' };
  c2.border = { bottom: { style: 'thin', color: { argb: THEME.xl.slate200 } } };
  sheet.getRow(2).height = 20;

  return 3;
}

/**
 * Adds a styled horizontal KPI strip (2 rows: uppercase label + large colored value).
 * Returns next row number.
 */
export function addExcelKpiStrip(
  sheet: ExcelJS.Worksheet,
  startRow: number,
  kpis: { label: string; value: string | number; colorArgb?: string; bgArgb?: string }[]
): number {
  const lblRow = sheet.getRow(startRow);
  const valRow = sheet.getRow(startRow + 1);
  lblRow.height = 17;
  valRow.height = 25;

  kpis.forEach((k, i) => {
    const col = i + 1;
    const lc = lblRow.getCell(col);
    const vc = valRow.getCell(col);
    const bg = k.bgArgb || THEME.xl.zebra;
    const accent = k.colorArgb || THEME.xl.navy;

    lc.value = k.label.toUpperCase();
    lc.font = { name: 'Calibri', size: 8.5, bold: true, color: { argb: THEME.xl.slate500 } };
    lc.fill = xlFill(bg);
    lc.alignment = { vertical: 'middle', horizontal: 'center' };
    lc.border = {
      top: { style: 'medium', color: { argb: accent } },
      left: { style: 'thin', color: { argb: THEME.xl.slate200 } },
      right: { style: 'thin', color: { argb: THEME.xl.slate200 } },
    };

    vc.value = k.value;
    vc.font = { name: 'Calibri', size: 12.5, bold: true, color: { argb: accent } };
    vc.fill = xlFill(bg);
    vc.alignment = { vertical: 'middle', horizontal: 'center' };
    vc.border = {
      bottom: { style: 'thin', color: { argb: THEME.xl.slate200 } },
      left: { style: 'thin', color: { argb: THEME.xl.slate200 } },
      right: { style: 'thin', color: { argb: THEME.xl.slate200 } },
    };
  });

  return startRow + 3; // includes 1 spacer row
}

/** Styles a table header row cleanly */
export function styleExcelHeaderRow(row: ExcelJS.Row, bgArgb = THEME.xl.navy, colCount?: number) {
  row.height = 24;
  const maxC = colCount || row.cellCount;
  for (let c = 1; c <= maxC; c++) {
    const cell = row.getCell(c);
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: THEME.xl.white } };
    cell.fill = xlFill(bgArgb);
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: bgArgb } },
      bottom: { style: 'medium', color: { argb: THEME.xl.gold } },
      left: { style: 'thin', color: { argb: '33FFFFFF' } },
      right: { style: 'thin', color: { argb: '33FFFFFF' } },
    };
  }
}

/** Styles a data row with crisp borders and alternating zebra shading */
export function styleExcelDataRow(
  row: ExcelJS.Row,
  rowIndex: number,
  colCount: number,
  opts?: { centerCols?: number[]; rightCols?: number[]; boldCols?: number[] }
) {
  row.height = 21;
  const fill = rowIndex % 2 === 1 ? xlFill(THEME.xl.zebra) : xlFill(THEME.xl.white);
  for (let c = 1; c <= colCount; c++) {
    const cell = row.getCell(c);
    const isCenter = opts?.centerCols?.includes(c);
    const isRight = opts?.rightCols?.includes(c);
    const isBold = opts?.boldCols?.includes(c);
    cell.font = { name: 'Calibri', size: 10, bold: !!isBold, color: { argb: THEME.xl.slate900 } };
    cell.fill = fill;
    cell.alignment = {
      vertical: 'middle',
      horizontal: isRight ? 'right' : isCenter ? 'center' : 'left',
      wrapText: true,
    };
    cell.border = xlThinBorder();
  }
}

/** Styles a Grand Total row */
export function styleExcelTotalRow(row: ExcelJS.Row, colCount: number, rightCols: number[] = []) {
  row.height = 24;
  for (let c = 1; c <= colCount; c++) {
    const cell = row.getCell(c);
    cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: THEME.xl.navy } };
    cell.fill = xlFill(THEME.xl.totalBg);
    cell.alignment = {
      vertical: 'middle',
      horizontal: rightCols.includes(c) ? 'right' : 'center',
    };
    cell.border = xlTotalBorder();
  }
}

/** Configures clean print layout on any worksheet */
export function configureExcelPrint(
  sheet: ExcelJS.Worksheet,
  orientation: 'landscape' | 'portrait' = 'landscape',
  headerRow?: number
) {
  sheet.pageSetup = {
    paperSize: 9, // A4
    orientation,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.35, right: 0.35, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 },
    ...(headerRow ? { printTitlesRow: `1:${headerRow}` } : {}),
  };
}

export async function downloadWorkbook(wb: ExcelJS.Workbook, filename: string) {
  wb.creator = 'Scrap Ledger — BVP Workshop';
  wb.created = new Date();
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ═════════════════════════════════════════════════════════════════════════════
// JSPDF EXECUTIVE HELPERS
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Draws an executive full-width Navy header banner with Gold accent line.
 * Returns Y coordinate (mm) where body content should begin.
 */
export function drawPdfHeader(
  doc: jsPDF,
  title: string,
  subtitle: string,
  badgeText?: string
): number {
  const pw = doc.internal.pageSize.getWidth();
  const bannerH = 22;

  // Navy header block
  doc.setFillColor(...THEME.pdf.navy);
  doc.rect(0, 0, pw, bannerH, 'F');

  // Gold bottom accent strip
  doc.setFillColor(...THEME.pdf.gold);
  doc.rect(0, bannerH, pw, 1.3, 'F');

  // Left: Org & Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(253, 230, 138); // warm gold tint
  doc.text('WESTERN RAILWAY  •  BHAVNAGAR WORKSHOP (BVP)  •  SCRAP LEDGER', 12, 7.5);

  doc.setFontSize(14);
  doc.setTextColor(...THEME.pdf.white);
  doc.text(title, 12, 15);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(203, 213, 225);
  doc.text(subtitle, 12, 19.8);

  // Right: Generated timestamp & badge
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(...THEME.pdf.white);
  doc.text(badgeText || 'OFFICIAL REPORT', pw - 12, 10, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(203, 213, 225);
  doc.text(`Generated: ${nowFormatted()}`, pw - 12, 16, { align: 'right' });

  return bannerH + 6;
}

/**
 * Draws a row of executive KPI summary cards in jsPDF.
 * Returns next Y coordinate (mm).
 */
export function drawPdfKpiCards(
  doc: jsPDF,
  startY: number,
  cards: { label: string; value: string; sub?: string; accent?: [number, number, number] }[]
): number {
  const pw = doc.internal.pageSize.getWidth();
  const margin = 12;
  const gap = 4;
  const cardW = (pw - margin * 2 - gap * (cards.length - 1)) / cards.length;
  const cardH = 16;

  cards.forEach((c, idx) => {
    const x = margin + idx * (cardW + gap);
    const accent = c.accent || THEME.pdf.blue;

    // Card background + subtle border
    doc.setFillColor(...THEME.pdf.zebra);
    doc.setDrawColor(...THEME.pdf.slate200);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, startY, cardW, cardH, 2, 2, 'FD');

    // Left colored accent bar
    doc.setFillColor(...accent);
    doc.roundedRect(x, startY, 1.8, cardH, 0.8, 0.8, 'F');

    // Label
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(...THEME.pdf.slate600);
    doc.text(c.label.toUpperCase(), x + 4.5, startY + 5);

    // Value
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...accent);
    doc.text(String(c.value), x + 4.5, startY + 11.2);

    // Optional subtext
    if (c.sub) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.2);
      doc.setTextColor(...THEME.pdf.slate400);
      doc.text(c.sub, x + 4.5, startY + 14.5);
    }
  });

  return startY + cardH + 6;
}

/**
 * Stamps consistent executive footer ("Page X of Y") on ALL pages of a jsPDF doc.
 */
export function stampPdfFooters(doc: jsPDF, leftText = 'Scrap Ledger • Bhavnagar Workshop (Indian Railways)') {
  const totalPages = doc.getNumberOfPages();
  const pw = doc.internal.pageSize.getWidth();
  const ph = doc.internal.pageSize.getHeight();

  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(...THEME.pdf.slate200);
    doc.setLineWidth(0.3);
    doc.line(12, ph - 10, pw - 12, ph - 10);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...THEME.pdf.slate400);
    doc.text(leftText, 12, ph - 6);
    doc.text(`Printed: ${nowFormatted()}`, pw / 2, ph - 6, { align: 'center' });
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...THEME.pdf.slate600);
    doc.text(`Page ${p} of ${totalPages}`, pw - 12, ph - 6, { align: 'right' });
  }
}

export function fmtINR(val: unknown): string {
  const n = Number(val);
  if (!val || Number.isNaN(n)) return '—';
  return `Rs. ${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}
