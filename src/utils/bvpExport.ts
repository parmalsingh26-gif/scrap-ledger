/**
 * BVP Scrap Position — Executive Export Utilities
 * Handles: High-DPI PDF (single-page & cleanly sliced multi-page),
 * Print, Styled ExcelJS workbooks with live formulas, and Corporate Word (.doc).
 */

import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import ExcelJS from 'exceljs';
import { escapeHtml } from '../lib/apiClient';
import {
  THEME,
  nowFormatted,
  todaySlug,
  xlFill,
  addExcelBanner,
  addExcelKpiStrip,
  styleExcelHeaderRow,
  styleExcelDataRow,
  styleExcelTotalRow,
  configureExcelPrint,
  downloadWorkbook,
  drawPdfHeader,
  stampPdfFooters,
} from './exportTheme';

/* ─────────────────────────────────────────
   TYPES
───────────────────────────────────────── */
export interface ExportSummaryRow {
  mo: string;
  ferrous: number; wta: number; nf: number; misc: number; mp_mt: number;
  rs_f: number; rs_w: number; rs_nf: number; rs_m: number; mp_rs: number;
}
export interface ExportSummaryData {
  session: string;
  kpi: { ferrous: number; wta: number; nf: number; misc: number; mp_mt: number; totMT: number; rs_f: number; rs_w: number; rs_nf: number; rs_m: number; mp_rs: number; totRS: number };
  monthly: ExportSummaryRow[];
  target?: { fw: number; nf: number; misc: number; total: number; ach_fw: number; ach_nf: number; ach_misc: number; ach_total: number };
  mpEntries: any[];
}
export interface ExportRecordsData {
  scrap: any[];
  coach: any[];
  survey: any[];
  mp: any[];
}
export interface ExportDashboardData {
  session: string;
  kpis: { label: string; value: string | number; trend?: string }[];
  yearData: Record<string, { ferrous: number; wta: number; nf: number; misc: number; rev: number; pcv: number; ocv: number; mp_mt?: number; mp_rs?: number }>;
}

const today = () => new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

const MN: Record<string, string> = {
  '04': 'Apr', '05': 'May', '06': 'Jun', '07': 'Jul', '08': 'Aug', '09': 'Sep',
  '10': 'Oct', '11': 'Nov', '12': 'Dec', '01': 'Jan', '02': 'Feb', '03': 'Mar',
};

function styleStatusCell(cell: ExcelJS.Cell, statusRaw: unknown) {
  const s = String(statusRaw || '').toUpperCase();
  if (s.includes('SOLD') && !s.includes('NOT') && !s.includes('UNSOLD')) {
    cell.fill = xlFill(THEME.xl.emeraldSoft);
    cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: THEME.xl.emerald } };
  } else if (s.includes('NOT') || s.includes('UNSOLD') || s.includes('PENDING')) {
    cell.fill = xlFill(THEME.xl.roseSoft);
    cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: THEME.xl.rose } };
  } else if (s.includes('AUCTION') || s.includes('OFFER')) {
    cell.fill = xlFill(THEME.xl.amberSoft);
    cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: THEME.xl.amber } };
  } else if (s) {
    cell.fill = xlFill(THEME.xl.slate100);
    cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: THEME.xl.slate700 } };
  }
}

/* ─────────────────────────────────────────
   PDF EXPORT — Executive Navy/Gold Header + High-DPI Clean Page Slicing
───────────────────────────────────────── */
export async function exportPDF(elementId: string, filename: string, singlePage = false) {
  const element = document.getElementById(elementId);
  if (!element) { alert('Export element not found'); return; }

  const canvas = await html2canvas(element, {
    scale: 2,
    useCORS: true,
    backgroundColor: '#ffffff',
    logging: false,
    windowWidth: element.scrollWidth,
    windowHeight: element.scrollHeight,
  });

  const cleanTitle = filename
    .replace(/\.pdf$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b20\d{2}\s\d{2}\s\d{2}\b/, '')
    .trim() || 'BVP Scrap Position Report';

  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const marginX = 10;
  const footerReserve = 12;

  const startY = drawPdfHeader(
    pdf,
    cleanTitle.toUpperCase(),
    'Bhavnagar Workshop • Scrap Disposal & Auction Position Summary',
    'BVP POSITION'
  );

  if (singlePage) {
    const availW = pageW - marginX * 2;
    const availH = pageH - startY - footerReserve;
    const imgAspect = canvas.width / canvas.height;
    const boxAspect = availW / availH;

    let drawW: number, drawH: number;
    if (imgAspect > boxAspect) {
      drawW = availW;
      drawH = availW / imgAspect;
    } else {
      drawH = availH;
      drawW = availH * imgAspect;
    }
    const x = marginX + (availW - drawW) / 2;
    const y = startY + (availH - drawH) / 2;
    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', x, y, drawW, drawH);
    stampPdfFooters(pdf, 'BVP Scrap Position • Bhavnagar Workshop (Indian Railways)');
    pdf.save(filename);
    return;
  }

  // Multi-page: cleanly slice canvas per page so content never overlaps header or footer
  const imgW = pageW - marginX * 2;
  const pxPerMm = canvas.width / imgW;
  let renderedPx = 0;
  let pageIdx = 0;

  while (renderedPx < canvas.height) {
    if (pageIdx > 0) {
      pdf.addPage();
    }
    const topY = pageIdx === 0 ? startY : 10;
    const availMm = pageH - topY - footerReserve;
    const slicePx = Math.min(Math.floor(availMm * pxPerMm), canvas.height - renderedPx);
    const sliceMm = slicePx / pxPerMm;

    const sliceCanvas = document.createElement('canvas');
    sliceCanvas.width = canvas.width;
    sliceCanvas.height = slicePx;
    const ctx = sliceCanvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height);
      ctx.drawImage(canvas, 0, renderedPx, canvas.width, slicePx, 0, 0, canvas.width, slicePx);
      pdf.addImage(sliceCanvas.toDataURL('image/png'), 'PNG', marginX, topY, imgW, sliceMm);
    }

    renderedPx += slicePx;
    pageIdx++;
  }

  stampPdfFooters(pdf, 'BVP Scrap Position • Bhavnagar Workshop (Indian Railways)');
  pdf.save(filename);
}

/* ─────────────────────────────────────────
   PRINT — Executive Styled Print Window
───────────────────────────────────────── */
export function printElement(elementId: string, title: string, summaryMode = false) {
  const element = document.getElementById(elementId);
  if (!element) { alert('Print element not found'); return; }

  const printContent = element.innerHTML;
  const win = window.open('', '_blank', 'width=1400,height=900');
  if (!win) { alert('Popup blocked. Please allow popups.'); return; }

  const summaryExtraCSS = summaryMode ? `
    @page { size: A3 landscape; margin: 8mm 10mm; }
    .bvp-info-banner { display: none !important; }
    body { font-size: 9px !important; }
    table { font-size: 8px !important; }
    th, td { padding: 3px 5px !important; }
    thead th { font-size: 7.5px !important; }
    .bvp-entries-wrap { break-inside: avoid; }
    table { page-break-inside: avoid; }
    thead { display: table-header-group; }
    tbody tr { page-break-inside: avoid; }
  ` : `
    @page { size: A4 landscape; margin: 10mm 12mm; }
    @media print {
      body { padding: 0; }
      .no-print { display: none !important; }
      table { page-break-inside: auto; }
      thead { display: table-header-group; }
      tbody tr { page-break-inside: avoid; }
    }
  `;

  const safeTitle = escapeHtml(title);
  win.document.write(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${safeTitle}</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap');
    *, *::before, *::after { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { margin: 0; padding: 16px; font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif; color: #0f172a; background: #fff; }
    h1,h2,h3,h4,p { margin: 0; }

    .exec-banner {
      background: linear-gradient(135deg, #0F1F3D 0%, #1E3A5F 100%);
      color: #ffffff;
      border-radius: 10px;
      padding: 14px 18px;
      margin-bottom: 14px;
      border-bottom: 4px solid #D97706;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .exec-kicker { font-size: 9px; font-weight: 700; letter-spacing: 0.12em; color: #FDE68A; text-transform: uppercase; margin-bottom: 4px; }
    .exec-title { font-size: 18px; font-weight: 800; color: #ffffff; letter-spacing: -0.3px; }
    .exec-sub { font-size: 10.5px; color: #CBD5E1; margin-top: 3px; }
    .exec-meta { text-align: right; }
    .exec-badge { display: inline-block; background: rgba(217,119,6,0.22); border: 1px solid #D97706; color: #FEF3C7; padding: 3px 9px; border-radius: 999px; font-size: 9px; font-weight: 700; letter-spacing: 0.08em; }
    .exec-date { font-size: 10px; color: #E2E8F0; margin-top: 5px; font-weight: 600; }

    .bvp-kpi-grid { display: grid; grid-template-columns: repeat(auto-fit,minmax(130px,1fr)); gap: 8px; margin-bottom: 14px; }
    .bvp-kpi { border: 1px solid #e2e8f0; border-left: 3.5px solid #0F1F3D; border-radius: 8px; padding: 10px 12px; background: #f8fafc; }
    .bvp-kpi-label { font-size: 9px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: .05em; margin-bottom: 3px; }
    .bvp-kpi-val { font-size: 16px; font-weight: 800; color: #0F1F3D; }
    .bvp-kpi-trend { font-size: 9.5px; margin-top: 2px; color: #64748b; }

    .bvp-info-banner { background: #EFF6FF; border: 1px solid #BFDBFE; border-radius: 7px; padding: 7px 11px; font-size: 11px; color: #1E40AF; margin-bottom: 12px; }

    .bvp-entries-wrap { border: 1px solid #cbd5e1; border-radius: 10px; overflow: hidden; margin-bottom: 12px; }
    .bvp-entries-header { padding: 10px 14px; border-bottom: 1px solid #e2e8f0; background: #f1f5f9; }
    .bvp-entries-header h3 { font-size: 12px; font-weight: 700; color: #0F1F3D; }
    .bvp-entries-header p { font-size: 10px; color: #64748b; margin-top: 2px; }

    table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
    thead th { padding: 7px 9px; background: #0F1F3D; color: #fff; font-weight: 700; font-size: 9px; text-transform: uppercase; letter-spacing: .04em; text-align: center; border: 0.5px solid rgba(255,255,255,0.18); border-bottom: 2px solid #D97706; white-space: nowrap; }
    tbody td { padding: 6px 9px; border-bottom: 0.5px solid #e2e8f0; color: #0f172a; text-align: right; white-space: nowrap; }
    tbody tr:nth-child(even) { background: #f8fafc; }

    .bvp-badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 9px; font-weight: 700; }
    .bvp-badge-sold { background: #ECFDF5; color: #059669; border: 1px solid #A7F3D0; }
    .bvp-badge-auction { background: #FFFBEB; color: #B45309; border: 1px solid #FDE68A; }
    .bvp-badge-ns { background: #FEF2F2; color: #DC2626; border: 1px solid #FECACA; }
    .bvp-badge-oa { background: #EFF6FF; color: #2563EB; border: 1px solid #BFDBFE; }

    .bvp-section-title { font-size: 9.5px; font-weight: 800; color: #0F1F3D; text-transform: uppercase; letter-spacing: .08em; margin: 14px 0 6px; padding-left: 8px; border-left: 3px solid #D97706; }

    .tgt-good { color: #059669; font-weight: 700; }
    .tgt-ok   { color: #B45309; font-weight: 700; }
    .tgt-bad  { color: #DC2626; font-weight: 700; }

    .bvp-prog-item { margin-bottom: 8px; }
    .bvp-prog-hd { display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 4px; }
    .bvp-prog-track { background: #e2e8f0; border-radius: 4px; height: 6px; }
    .bvp-prog-fill { height: 6px; border-radius: 4px; }

    .print-footer { margin-top: 14px; padding-top: 8px; border-top: 1px solid #cbd5e1; display: flex; justify-content: space-between; font-size: 8.5px; color: #64748b; }

    ${summaryExtraCSS}
  </style>
</head>
<body>
  <div class="exec-banner">
    <div>
      <div class="exec-kicker">Western Railway • Bhavnagar Workshop (BVP) • Scrap Ledger</div>
      <div class="exec-title">${safeTitle}</div>
      <div class="exec-sub">Official Scrap Disposal, Condemnation &amp; Auction Statement</div>
    </div>
    <div class="exec-meta">
      <div class="exec-badge">OFFICIAL REPORT</div>
      <div class="exec-date">Generated: ${nowFormatted()}</div>
    </div>
  </div>
  ${printContent}
  <div class="print-footer">
    <span>Scrap Ledger • Bhavnagar Workshop (Indian Railways)</span>
    <span>All weights in MT &amp; monetary values in INR (₹)</span>
  </div>
</body>
</html>`);
  win.document.close();
  setTimeout(() => { win.print(); }, 800);
}

/* ─────────────────────────────────────────
   EXCEL EXPORT — SUMMARY TABLE (Executive ExcelJS + Live Formulas)
───────────────────────────────────────── */
export async function exportSummaryExcel(data: ExportSummaryData) {
  const wb = new ExcelJS.Workbook();
  const { session, kpi, monthly, target, mpEntries } = data;

  const ws = wb.addWorksheet(`Summary-${session}`.slice(0, 31), {
    views: [{ state: 'frozen', ySplit: 9 }],
  });

  const colCount = 13;
  const rAfterBanner = addExcelBanner(
    ws,
    `BVP WORKSHOP — MONTHLY SCRAP DISPOSAL SUMMARY (${session})`,
    `Session: ${session} • Monthly Weight (MT) & Revenue (₹) Breakdown`,
    colCount
  );

  // Executive KPI Strip (6 KPI blocks spanning paired columns nicely via direct strip)
  const kpiRow = addExcelKpiStrip(ws, rAfterBanner + 1, [
    { label: 'MS Ferrous (MT)', value: Number(kpi.ferrous.toFixed(3)), colorArgb: THEME.xl.navy, bgArgb: THEME.xl.zebra },
    { label: 'WTA (MT)', value: Number(kpi.wta.toFixed(3)), colorArgb: THEME.xl.indigo, bgArgb: THEME.xl.totalBg },
    { label: 'Non-Ferrous (MT)', value: Number(kpi.nf.toFixed(3)), colorArgb: THEME.xl.amber, bgArgb: THEME.xl.amberSoft },
    { label: 'Misc (MT)', value: Number(kpi.misc.toFixed(3)), colorArgb: THEME.xl.blue, bgArgb: THEME.xl.zebra },
    { label: 'Grand Total (MT)', value: Number(kpi.totMT.toFixed(3)), colorArgb: THEME.xl.emerald, bgArgb: THEME.xl.emeraldSoft },
    { label: 'Grand Total (₹)', value: `₹${Math.round(kpi.totRS).toLocaleString('en-IN')}`, colorArgb: THEME.xl.navy, bgArgb: THEME.xl.goldSoft },
  ]);

  // Group Header Row (Row 8)
  const grpRowIdx = kpiRow;
  const grpRow = ws.getRow(grpRowIdx);
  grpRow.height = 22;
  ws.mergeCells(grpRowIdx, 1, grpRowIdx, 1);
  ws.mergeCells(grpRowIdx, 2, grpRowIdx, 7);
  ws.mergeCells(grpRowIdx, 8, grpRowIdx, 13);

  const g1 = grpRow.getCell(1);
  g1.value = 'PERIOD';
  g1.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: THEME.xl.white } };
  g1.fill = xlFill(THEME.xl.navy);
  g1.alignment = { vertical: 'middle', horizontal: 'center' };

  const g2 = grpRow.getCell(2);
  g2.value = 'WEIGHT DISPOSED (METRIC TONNES — MT)';
  g2.font = { name: 'Calibri', size: 10, bold: true, color: { argb: THEME.xl.white } };
  g2.fill = xlFill(THEME.xl.indigo);
  g2.alignment = { vertical: 'middle', horizontal: 'center' };

  const g3 = grpRow.getCell(8);
  g3.value = 'REVENUE REALIZED (INDIAN RUPEES — ₹)';
  g3.font = { name: 'Calibri', size: 10, bold: true, color: { argb: THEME.xl.white } };
  g3.fill = xlFill(THEME.xl.emerald);
  g3.alignment = { vertical: 'middle', horizontal: 'center' };

  // Column Header Row (Row 9)
  const hdrRowIdx = grpRowIdx + 1;
  const hdrRow = ws.getRow(hdrRowIdx);
  hdrRow.values = [
    'Month',
    'MS Ferrous (MT)', 'WTA (MT)', 'Non-Ferrous (MT)', 'Misc (MT)', 'Total (MT)', 'M&P (MT)',
    'MS Ferrous (₹)', 'WTA (₹)', 'Non-Ferrous (₹)', 'Misc (₹)', 'Total (₹)', 'M&P (₹)',
  ];
  styleExcelHeaderRow(hdrRow, THEME.xl.navy, colCount);

  // Data Rows with live horizontal SUM formulas
  const firstDataRow = hdrRowIdx + 1;
  monthly.forEach((m, idx) => {
    const rIdx = firstDataRow + idx;
    const row = ws.getRow(rIdx);
    row.values = [
      m.mo,
      m.ferrous || 0,
      m.wta || 0,
      m.nf || 0,
      m.misc || 0,
      { formula: `SUM(B${rIdx}:E${rIdx})` },
      m.mp_mt > 0 ? m.mp_mt : 0,
      m.rs_f || 0,
      m.rs_w || 0,
      m.rs_nf || 0,
      m.rs_m || 0,
      { formula: `SUM(H${rIdx}:K${rIdx})` },
      m.mp_rs > 0 ? m.mp_rs : 0,
    ];
    styleExcelDataRow(row, idx, colCount, {
      centerCols: [1],
      rightCols: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
      boldCols: [1, 6, 12],
    });
    for (let c = 2; c <= 7; c++) row.getCell(c).numFmt = '#,##0.000;(#,##0.000);"-"';
    for (let c = 8; c <= 13; c++) row.getCell(c).numFmt = '₹#,##0;(₹#,##0);"-"';
    row.getCell(6).fill = xlFill(THEME.xl.totalBg);
    row.getCell(12).fill = xlFill(THEME.xl.emeraldSoft);
  });

  const lastDataRow = firstDataRow + monthly.length - 1;
  const totRowIdx = lastDataRow + 1;
  const totRow = ws.getRow(totRowIdx);
  const cols = ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M'];
  totRow.values = [
    'GRAND TOTAL',
    ...cols.map(col => ({ formula: `SUM(${col}${firstDataRow}:${col}${lastDataRow})` })),
  ];
  styleExcelTotalRow(totRow, colCount, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  for (let c = 2; c <= 7; c++) totRow.getCell(c).numFmt = '#,##0.000';
  for (let c = 8; c <= 13; c++) totRow.getCell(c).numFmt = '₹#,##0';

  // Target vs Achievement Section (color-coded)
  if (target) {
    const tTitleRow = totRowIdx + 2;
    ws.mergeCells(tTitleRow, 1, tTitleRow, 6);
    const tc = ws.getCell(tTitleRow, 1);
    tc.value = `TARGET VS ACHIEVEMENT — ${session}`;
    tc.font = { name: 'Calibri', size: 11, bold: true, color: { argb: THEME.xl.white } };
    tc.fill = xlFill(THEME.xl.navyLight);
    tc.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    ws.getRow(tTitleRow).height = 24;

    const tHdr = ws.getRow(tTitleRow + 1);
    tHdr.values = ['Category', 'Target (MT)', 'Achieved (MT)', 'Balance (MT)', 'Achievement %', 'Status'];
    styleExcelHeaderRow(tHdr, THEME.xl.navy, 6);

    const tItems = [
      { label: 'MS Ferrous + WTA + T.B', tgt: target.fw, ach: target.ach_fw },
      { label: 'Non-Ferrous', tgt: target.nf, ach: target.ach_nf },
      { label: 'Misc Scrap', tgt: target.misc, ach: target.ach_misc },
      { label: 'OVERALL TOTAL', tgt: target.total, ach: target.ach_total, isTotal: true },
    ];

    tItems.forEach((item, idx) => {
      const rIdx = tTitleRow + 2 + idx;
      const pct = item.tgt > 0 ? item.ach / item.tgt : 0;
      const status = pct >= 1 ? 'ACHIEVED' : pct >= 0.75 ? 'ON TRACK' : 'BEHIND TARGET';
      const row = ws.getRow(rIdx);
      row.values = [
        item.label,
        item.tgt,
        item.ach,
        { formula: `B${rIdx}-C${rIdx}` },
        { formula: `IF(B${rIdx}>0, C${rIdx}/B${rIdx}, 0)` },
        status,
      ];
      if (item.isTotal) {
        styleExcelTotalRow(row, 6, [2, 3, 4, 5]);
      } else {
        styleExcelDataRow(row, idx, 6, { centerCols: [6], rightCols: [2, 3, 4, 5], boldCols: [1, 5] });
      }
      row.getCell(2).numFmt = '#,##0.000';
      row.getCell(3).numFmt = '#,##0.000';
      row.getCell(4).numFmt = '#,##0.000';
      row.getCell(5).numFmt = '0.0%';
      const sc = row.getCell(6);
      if (pct >= 1) {
        sc.fill = xlFill(THEME.xl.emeraldSoft);
        sc.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: THEME.xl.emerald } };
      } else if (pct >= 0.75) {
        sc.fill = xlFill(THEME.xl.amberSoft);
        sc.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: THEME.xl.amber } };
      } else {
        sc.fill = xlFill(THEME.xl.roseSoft);
        sc.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: THEME.xl.rose } };
      }
    });
  }

  ws.columns = [
    { width: 15 }, { width: 15 }, { width: 13 }, { width: 15 }, { width: 13 }, { width: 15 }, { width: 13 },
    { width: 16 }, { width: 14 }, { width: 16 }, { width: 14 }, { width: 17 }, { width: 15 },
  ];
  configureExcelPrint(ws, 'landscape', hdrRowIdx);

  // Sheet 2: M&P Items
  if (mpEntries.length > 0) {
    buildMpSheet(wb, `M&P Items (${session})`, mpEntries);
  }

  await downloadWorkbook(wb, `BVP_Summary_${session}_${todaySlug()}.xlsx`);
}

function buildMpSheet(wb: ExcelJS.Workbook, title: string, mpEntries: any[]) {
  const ws = wb.addWorksheet('M&P Items', { views: [{ state: 'frozen', ySplit: 4 }] });
  const cols = 12;
  addExcelBanner(ws, `BVP WORKSHOP — ${title.toUpperCase()}`, `${mpEntries.length} M&P Disposal Records`, cols, THEME.xl.indigo);

  const hdr = ws.getRow(4);
  hdr.values = ['Session', 'Date', 'Month', 'Item Description', 'Qty', 'Wt (MT)', 'Lot No.', 'Party / Purchaser', 'Rate (₹)', 'Amount (₹)', 'Status', 'Remarks'];
  styleExcelHeaderRow(hdr, THEME.xl.indigo, cols);

  const firstR = 5;
  mpEntries.forEach((r, idx) => {
    const row = ws.getRow(firstR + idx);
    row.values = [
      r.session || '', r.date || '', MN[r.month] || r.month || '', r.item || '',
      Number(r.qty) || 0, Number(r.wt) || 0, r.lot || '', r.party || '',
      Number(r.rate) || 0, Number(r.amount) || 0, r.status || '', r.remarks || '',
    ];
    styleExcelDataRow(row, idx, cols, { centerCols: [1, 2, 3, 7, 11], rightCols: [5, 6, 9, 10], boldCols: [4, 10] });
    row.getCell(6).numFmt = '#,##0.000;(#,##0.000);"-"';
    row.getCell(9).numFmt = '₹#,##0;(₹#,##0);"-"';
    row.getCell(10).numFmt = '₹#,##0;(₹#,##0);"-"';
    styleStatusCell(row.getCell(11), r.status);
  });

  if (mpEntries.length > 0) {
    const lastR = firstR + mpEntries.length - 1;
    const tot = ws.getRow(lastR + 1);
    tot.values = [
      'TOTAL', `${mpEntries.length} items`, '', '',
      { formula: `SUM(E${firstR}:E${lastR})` },
      { formula: `SUM(F${firstR}:F${lastR})` },
      '', '', '',
      { formula: `SUM(J${firstR}:J${lastR})` },
      '', '',
    ];
    styleExcelTotalRow(tot, cols, [5, 6, 10]);
    tot.getCell(6).numFmt = '#,##0.000';
    tot.getCell(10).numFmt = '₹#,##0';
  }

  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + mpEntries.length, column: cols } };
  ws.columns = [
    { width: 10 }, { width: 13 }, { width: 9 }, { width: 32 }, { width: 8 }, { width: 11 },
    { width: 18 }, { width: 22 }, { width: 13 }, { width: 15 }, { width: 14 }, { width: 24 },
  ];
  configureExcelPrint(ws, 'landscape', 4);
}

/* ─────────────────────────────────────────
   EXCEL EXPORT — ALL RECORDS (Executive 4-Sheet Workbook)
───────────────────────────────────────── */
export async function exportAllRecordsExcel(data: ExportRecordsData) {
  const wb = new ExcelJS.Workbook();

  // 1. Scrap Records
  {
    const ws = wb.addWorksheet('Scrap Records', { views: [{ state: 'frozen', ySplit: 4 }] });
    const cols = 11;
    addExcelBanner(ws, 'BVP WORKSHOP — SCRAP DISPOSAL RECORDS', `${data.scrap.length} Total Scrap Entries`, cols, THEME.xl.navy);
    const hdr = ws.getRow(4);
    hdr.values = ['Session', 'Date From', 'Date To', 'Type', 'Description', 'Qty (Nos)', 'Total Wt (MT)', 'Party / Purchaser', 'Amount (₹)', 'Lot No', 'Remarks'];
    styleExcelHeaderRow(hdr, THEME.xl.navy, cols);

    const firstR = 5;
    data.scrap.forEach((r, idx) => {
      const row = ws.getRow(firstR + idx);
      row.values = [
        r.session || '', r.date_from || '', r.date_to || '', r.type || '', r.desc || '',
        Number(r.qty_nos) || 0, Number(r.wt_total) || 0, r.party || '', Number(r.amount) || 0, r.lot || '', r.remarks || '',
      ];
      styleExcelDataRow(row, idx, cols, { centerCols: [1, 2, 3, 4, 10], rightCols: [6, 7, 9], boldCols: [5, 9] });
      row.getCell(7).numFmt = '#,##0.000;(#,##0.000);"-"';
      row.getCell(9).numFmt = '₹#,##0;(₹#,##0);"-"';
    });
    if (data.scrap.length > 0) {
      const lastR = firstR + data.scrap.length - 1;
      const tot = ws.getRow(lastR + 1);
      tot.values = ['TOTAL', `${data.scrap.length} rows`, '', '', '', { formula: `SUM(F${firstR}:F${lastR})` }, { formula: `SUM(G${firstR}:G${lastR})` }, '', { formula: `SUM(I${firstR}:I${lastR})` }, '', ''];
      styleExcelTotalRow(tot, cols, [6, 7, 9]);
      tot.getCell(7).numFmt = '#,##0.000';
      tot.getCell(9).numFmt = '₹#,##0';
    }
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + data.scrap.length, column: cols } };
    ws.columns = [{ width: 10 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 34 }, { width: 11 }, { width: 14 }, { width: 22 }, { width: 16 }, { width: 17 }, { width: 24 }];
    configureExcelPrint(ws, 'landscape', 4);
  }

  // 2. Coach Records
  {
    const coaches = data.coach.filter((r: any) => r.sr !== 'AGG');
    const ws = wb.addWorksheet('Coach Records', { views: [{ state: 'frozen', ySplit: 4 }] });
    const cols = 14;
    addExcelBanner(ws, 'BVP WORKSHOP — COACH CONDEMNATION RECORDS', `${coaches.length} Condemned Coach Entries`, cols, THEME.xl.blue);
    const hdr = ws.getRow(4);
    hdr.values = ['Session', 'Sr', 'Coach No', 'Code', 'Category', 'Age', 'Cond By', 'RSO No', 'RSO Date', 'Offer Date', 'Purchaser', 'Sale Amt (₹)', 'Status', 'Remarks'];
    styleExcelHeaderRow(hdr, THEME.xl.blue, cols);

    const firstR = 5;
    coaches.forEach((r, idx) => {
      const row = ws.getRow(firstR + idx);
      row.values = [
        r.session || '', r.sr || idx + 1, r.coach_no || '', r.code || '', r.cat || '', r.age || '',
        r.cond_by || '', r.rso || '', r.rso_date || '', r.offer_date || '', r.purchaser || '',
        Number(r.sale_amt) || 0, r.status || '', r.remarks || '',
      ];
      styleExcelDataRow(row, idx, cols, { centerCols: [1, 2, 3, 4, 5, 6, 9, 10, 13], rightCols: [12], boldCols: [3, 12] });
      row.getCell(12).numFmt = '₹#,##0;(₹#,##0);"-"';
      styleStatusCell(row.getCell(13), r.status);
    });
    if (coaches.length > 0) {
      const lastR = firstR + coaches.length - 1;
      const tot = ws.getRow(lastR + 1);
      tot.values = ['TOTAL', `${coaches.length}`, '', '', '', '', '', '', '', '', '', { formula: `SUM(L${firstR}:L${lastR})` }, '', ''];
      styleExcelTotalRow(tot, cols, [12]);
      tot.getCell(12).numFmt = '₹#,##0';
    }
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + coaches.length, column: cols } };
    ws.columns = [{ width: 10 }, { width: 6 }, { width: 13 }, { width: 10 }, { width: 10 }, { width: 10 }, { width: 12 }, { width: 22 }, { width: 12 }, { width: 12 }, { width: 22 }, { width: 15 }, { width: 14 }, { width: 24 }];
    configureExcelPrint(ws, 'landscape', 4);
  }

  // 3. Survey Records
  {
    const ws = wb.addWorksheet('Survey Records', { views: [{ state: 'frozen', ySplit: 4 }] });
    const cols = 13;
    addExcelBanner(ws, 'BVP WORKSHOP — SURVEY & AUCTION RECORDS', `${data.survey.length} Survey Lots`, cols, THEME.xl.emerald);
    const hdr = ws.getRow(4);
    hdr.values = ['Session', 'Lot No', 'Category', 'Location', 'Description', 'Qty', 'Unit', 'Wt (MT)', 'Offer Date', 'Bid (₹)', 'Purchaser', 'Status', 'Remarks'];
    styleExcelHeaderRow(hdr, THEME.xl.emerald, cols);

    const firstR = 5;
    data.survey.forEach((r, idx) => {
      const row = ws.getRow(firstR + idx);
      row.values = [
        r.session || '', r.lot || '', r.category || '', r.location || '', r.desc || '',
        Number(r.qty) || 0, r.unit || '', Number(r.wt) || 0, r.offer_date || '',
        Number(r.bid) || 0, r.purchaser || '', r.status || '', r.remarks || '',
      ];
      styleExcelDataRow(row, idx, cols, { centerCols: [1, 2, 3, 7, 9, 12], rightCols: [6, 8, 10], boldCols: [2, 10] });
      row.getCell(8).numFmt = '#,##0.000;(#,##0.000);"-"';
      row.getCell(10).numFmt = '₹#,##0;(₹#,##0);"-"';
      styleStatusCell(row.getCell(12), r.status);
    });
    if (data.survey.length > 0) {
      const lastR = firstR + data.survey.length - 1;
      const tot = ws.getRow(lastR + 1);
      tot.values = ['TOTAL', `${data.survey.length} lots`, '', '', '', { formula: `SUM(F${firstR}:F${lastR})` }, '', { formula: `SUM(H${firstR}:H${lastR})` }, '', { formula: `SUM(J${firstR}:J${lastR})` }, '', '', ''];
      styleExcelTotalRow(tot, cols, [6, 8, 10]);
      tot.getCell(8).numFmt = '#,##0.000';
      tot.getCell(10).numFmt = '₹#,##0';
    }
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + data.survey.length, column: cols } };
    ws.columns = [{ width: 10 }, { width: 18 }, { width: 13 }, { width: 24 }, { width: 38 }, { width: 9 }, { width: 8 }, { width: 11 }, { width: 13 }, { width: 15 }, { width: 22 }, { width: 15 }, { width: 24 }];
    configureExcelPrint(ws, 'landscape', 4);
  }

  // 4. M&P Items
  if (data.mp.length > 0) {
    buildMpSheet(wb, 'M&P Items Records', data.mp);
  }

  await downloadWorkbook(wb, `BVP_AllRecords_${todaySlug()}.xlsx`);
}

/* ─────────────────────────────────────────
   EXCEL EXPORT — DASHBOARD (Executive ExcelJS)
───────────────────────────────────────── */
export async function exportDashboardExcel(data: ExportDashboardData) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(`Dashboard-${data.session}`.slice(0, 31), {
    views: [{ state: 'frozen', ySplit: 4 }],
  });

  const cols = 11;
  let r = addExcelBanner(
    ws,
    `BVP WORKSHOP — EXECUTIVE DASHBOARD SUMMARY (${data.session})`,
    `Multi-Year Comparative Scrap Performance & KPI Snapshot`,
    cols
  );
  r++;

  // KPI Table
  ws.mergeCells(r, 1, r, 5);
  const kTitle = ws.getCell(r, 1);
  kTitle.value = 'KEY PERFORMANCE INDICATORS';
  kTitle.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: THEME.xl.white } };
  kTitle.fill = xlFill(THEME.xl.navyLight);
  kTitle.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(r).height = 22;
  r++;

  const kHdr = ws.getRow(r);
  kHdr.values = ['Metric', 'Current Value', 'Trend / Note', '', ''];
  ws.mergeCells(r, 3, r, 5);
  styleExcelHeaderRow(kHdr, THEME.xl.navy, 5);
  r++;

  data.kpis.forEach((k, idx) => {
    const row = ws.getRow(r);
    row.values = [k.label, k.value, k.trend || '—', '', ''];
    ws.mergeCells(r, 3, r, 5);
    styleExcelDataRow(row, idx, 5, { centerCols: [2], boldCols: [1, 2] });
    row.getCell(2).font = { name: 'Calibri', size: 11, bold: true, color: { argb: THEME.xl.blue } };
    r++;
  });

  r++; // Spacer

  // Year-Wise Comparative Table
  ws.mergeCells(r, 1, r, cols);
  const yTitle = ws.getCell(r, 1);
  yTitle.value = 'YEAR-WISE COMPARATIVE SCRAP DISPOSAL SUMMARY';
  yTitle.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: THEME.xl.white } };
  yTitle.fill = xlFill(THEME.xl.indigo);
  yTitle.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(r).height = 24;
  r++;

  const yHdrIdx = r;
  const yHdr = ws.getRow(r);
  yHdr.values = ['Session', 'MS Ferrous (MT)', 'WTA (MT)', 'Non-Ferrous (MT)', 'Misc (MT)', 'Total (MT)', 'Revenue (₹ Lakh)', 'PCV', 'OCV', 'M&P (MT)', 'M&P (₹)'];
  styleExcelHeaderRow(yHdr, THEME.xl.navy, cols);
  r++;

  const firstYRow = r;
  const sortedYears = Object.entries(data.yearData).sort(([a], [b]) => a.localeCompare(b));
  sortedYears.forEach(([yr, d], idx) => {
    const row = ws.getRow(r);
    row.values = [
      yr, d.ferrous, d.wta, d.nf, d.misc,
      { formula: `SUM(B${r}:E${r})` },
      d.rev, d.pcv, d.ocv, d.mp_mt || 0, d.mp_rs || 0,
    ];
    styleExcelDataRow(row, idx, cols, { centerCols: [1, 8, 9], rightCols: [2, 3, 4, 5, 6, 7, 10, 11], boldCols: [1, 6, 7] });
    for (let c = 2; c <= 6; c++) row.getCell(c).numFmt = '#,##0.00';
    row.getCell(7).numFmt = '₹#,##0.00';
    row.getCell(10).numFmt = '#,##0.000;(#,##0.000);"-"';
    row.getCell(11).numFmt = '₹#,##0;(₹#,##0);"-"';
    row.getCell(6).fill = xlFill(THEME.xl.totalBg);
    r++;
  });

  if (sortedYears.length > 0) {
    const lastYRow = r - 1;
    const tot = ws.getRow(r);
    tot.values = [
      'CUMULATIVE TOTAL',
      ...['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'].map(col => ({ formula: `SUM(${col}${firstYRow}:${col}${lastYRow})` })),
    ];
    styleExcelTotalRow(tot, cols, [2, 3, 4, 5, 6, 7, 10, 11]);
    for (let c = 2; c <= 6; c++) tot.getCell(c).numFmt = '#,##0.00';
    tot.getCell(7).numFmt = '₹#,##0.00';
    tot.getCell(10).numFmt = '#,##0.000';
    tot.getCell(11).numFmt = '₹#,##0';
  }

  ws.columns = [
    { width: 22 }, { width: 16 }, { width: 14 }, { width: 16 }, { width: 13 }, { width: 15 },
    { width: 17 }, { width: 8 }, { width: 8 }, { width: 12 }, { width: 15 },
  ];
  configureExcelPrint(ws, 'landscape', yHdrIdx);

  await downloadWorkbook(wb, `BVP_Dashboard_${data.session}_${todaySlug()}.xlsx`);
}

/* ─────────────────────────────────────────
   WORD EXPORT — Executive Styled HTML → .doc
───────────────────────────────────────── */
export function exportWord(htmlContent: string, filename: string, title: string) {
  const safeTitle = escapeHtml(title);
  const wordHTML = `<!DOCTYPE html>
<html xmlns:o='urn:schemas-microsoft-com:office:office'
      xmlns:w='urn:schemas-microsoft-com:office:word'
      xmlns='http://www.w3.org/TR/REC-html40'>
<head>
  <meta charset='UTF-8' />
  <title>${safeTitle}</title>
  <style>
    @page { size: A4 landscape; margin: 1.2cm 1.4cm; }
    body { font-family: Calibri, Arial, sans-serif; font-size: 10pt; color: #0f172a; margin: 0; }
    .banner-table { width: 100%; border-collapse: collapse; margin-bottom: 14pt; border-bottom: 3pt solid #D97706; }
    .banner-cell { background-color: #0F1F3D; color: #ffffff; padding: 12pt 14pt; border: none; }
    .banner-kicker { font-size: 8pt; font-weight: bold; color: #FDE68A; letter-spacing: 1pt; text-transform: uppercase; }
    .banner-title { font-size: 16pt; font-weight: bold; color: #ffffff; margin: 3pt 0 2pt 0; }
    .banner-sub { font-size: 9pt; color: #CBD5E1; }
    h2 { font-size: 12pt; color: #0F1F3D; border-left: 3pt solid #D97706; padding-left: 6pt; margin-top: 14pt; }
    h3 { font-size: 10.5pt; color: #1E3A5F; margin-top: 10pt; }
    table { border-collapse: collapse; width: 100%; font-size: 9pt; margin-bottom: 12pt; }
    th { background-color: #0F1F3D; color: #ffffff; padding: 5pt 6pt; font-weight: bold; text-align: center; border: 0.5pt solid #334155; }
    td { padding: 4.5pt 6pt; border: 0.5pt solid #CBD5E1; color: #0f172a; }
    tr:nth-child(even) td { background-color: #F8FAFC; }
    .footer { font-size: 8pt; color: #64748B; margin-top: 16pt; border-top: 1pt solid #CBD5E1; padding-top: 5pt; text-align: center; }
  </style>
</head>
<body>
  <table class="banner-table">
    <tr>
      <td class="banner-cell">
        <div class="banner-kicker">WESTERN RAILWAY &bull; BHAVNAGAR WORKSHOP (BVP) &bull; SCRAP LEDGER</div>
        <div class="banner-title">${safeTitle}</div>
        <div class="banner-sub">Generated: ${nowFormatted()} (${today()}) &bull; Official Scrap Position Statement</div>
      </td>
    </tr>
  </table>
  ${htmlContent}
  <p class="footer">Scrap Ledger &bull; Bhavnagar Workshop (Indian Railways) &bull; All weights in MT &amp; monetary values in INR (Rs.)</p>
</body>
</html>`;

  const blob = new Blob(['\ufeff', wordHTML], { type: 'application/msword' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
