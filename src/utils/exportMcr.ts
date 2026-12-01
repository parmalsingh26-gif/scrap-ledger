import ExcelJS from 'exceljs';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { RowStatus } from '../pages/McrView';
import {
  THEME,
  xlFill,
  xlThinBorder,
  addExcelBanner,
  addExcelKpiStrip,
  styleExcelHeaderRow,
  styleExcelDataRow,
  styleExcelTotalRow,
  configureExcelPrint,
  downloadWorkbook,
  drawPdfHeader,
  drawPdfKpiCards,
  stampPdfFooters,
  todaySlug,
  fmtINR,
} from './exportTheme';

interface ExportRow {
  id: string;
  section: string;
  type?: string | null;
  lotNo?: string | null;
  material?: string;
  coachNo?: string | null;
  crReportNo?: string | null;
  qty?: number | string;
  unit?: string;
  purchaser?: string | null;
  transporter?: string | null;
  railway?: string | null;
  poNo?: string | null;
  eAuctionDate?: string | null;
  deliveryDate?: string | null;
  status: RowStatus;
  plNo?: string | null;
  scrNo?: string | null;
  date?: string | null;
  rate?: string | number;
  saleValue?: string | number;
}

const parseNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const cleaned = String(v).replace(/[₹,\s]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
};

const statusStyleXl = (status: RowStatus) => {
  if (status === 'delivered') return { bg: THEME.xl.emeraldSoft, fg: THEME.xl.emerald };
  if (status === 'pending') return { bg: THEME.xl.amberSoft, fg: THEME.xl.amber };
  return { bg: THEME.xl.roseSoft, fg: THEME.xl.rose };
};

export async function exportMcrToExcel(rows: ExportRow[]) {
  const wb = new ExcelJS.Workbook();

  const totalLots = rows.length;
  const delivered = rows.filter(r => r.status === 'delivered').length;
  const pending = rows.filter(r => r.status === 'pending').length;
  const cancelled = rows.filter(r => r.status === 'cancelled').length;
  const deliveryRate = totalLots ? `${Math.round((delivered / totalLots) * 100)}%` : '0%';
  const totalSaleVal = rows.reduce((s, r) => s + (parseNum(r.saleValue) || 0), 0);

  // ═══════════════════════════════════════════════════════════════
  // SHEET 1 — EXECUTIVE SUMMARY + PURCHASER LEADERBOARD
  // ═══════════════════════════════════════════════════════════════
  const summarySheet = wb.addWorksheet('Executive Summary', {
    properties: { tabColor: { argb: THEME.xl.navy } },
    views: [{ showGridLines: true }],
  });

  let curRow = addExcelBanner(
    summarySheet,
    'Material Condemnation Report (MCR) — Executive Summary',
    `Complete Position Across Lot Material, Coach, WTA & M&P   |   Total Records: ${totalLots}`,
    7,
    THEME.xl.navy
  );

  curRow = addExcelKpiStrip(summarySheet, curRow + 1, [
    { label: 'Total Lots', value: totalLots, colorArgb: THEME.xl.navy, bgArgb: THEME.xl.totalBg },
    { label: 'Delivered', value: delivered, colorArgb: THEME.xl.emerald, bgArgb: THEME.xl.emeraldSoft },
    { label: 'Pending', value: pending, colorArgb: THEME.xl.amber, bgArgb: THEME.xl.amberSoft },
    { label: 'Cancelled', value: cancelled, colorArgb: THEME.xl.rose, bgArgb: THEME.xl.roseSoft },
    { label: 'Delivery Rate', value: deliveryRate, colorArgb: THEME.xl.blue, bgArgb: THEME.xl.zebra },
    { label: 'Recorded Sale Value', value: totalSaleVal > 0 ? `₹${totalSaleVal.toLocaleString('en-IN')}` : '—', colorArgb: THEME.xl.indigo, bgArgb: THEME.xl.zebra },
  ]);

  // Section-wise summary table
  const secTitleRow = summarySheet.getRow(curRow);
  summarySheet.mergeCells(curRow, 1, curRow, 7);
  secTitleRow.getCell(1).value = 'SECTION-WISE BREAKDOWN (Click section name to jump to sheet)';
  secTitleRow.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: THEME.xl.navy } };
  secTitleRow.height = 22;
  curRow++;

  const secHdr = summarySheet.getRow(curRow);
  secHdr.values = ['Section', 'Total Lots', 'Delivered', 'Pending', 'Cancelled', 'Delivery %', 'Recorded Sale Value (₹)'];
  styleExcelHeaderRow(secHdr, THEME.xl.navyLight, 7);
  curRow++;

  const sectionConfigs = [
    { id: 'lot', name: 'Lot Material', color: THEME.xl.blue, pdfColor: THEME.pdf.blue },
    { id: 'coach', name: 'Coach', color: THEME.xl.indigo, pdfColor: THEME.pdf.indigo },
    { id: 'wta', name: 'WTA', color: THEME.xl.emerald, pdfColor: THEME.pdf.emerald },
    { id: 'mp', name: 'M&P', color: 'FF7C3AED', pdfColor: [124, 58, 237] as [number, number, number] },
  ];

  const firstSecRow = curRow;
  sectionConfigs.forEach((conf, idx) => {
    const secRows = rows.filter(r => r.section === conf.id);
    const del = secRows.filter(r => r.status === 'delivered').length;
    const pend = secRows.filter(r => r.status === 'pending').length;
    const canc = secRows.filter(r => r.status === 'cancelled').length;
    const val = secRows.reduce((s, r) => s + (parseNum(r.saleValue) || 0), 0);

    const row = summarySheet.getRow(curRow);
    row.values = [
      { text: `${conf.name} ↗`, hyperlink: `#'${conf.name}'!A1`, tooltip: `Open ${conf.name} sheet` },
      secRows.length,
      del,
      pend,
      canc,
      { formula: `IF(B${curRow}>0,C${curRow}/B${curRow},0)` },
      val,
    ];
    styleExcelDataRow(row, idx, 7, { centerCols: [2, 3, 4, 5, 6], rightCols: [7] });
    row.getCell(1).font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: conf.color }, underline: true };
    row.getCell(3).font = { name: 'Calibri', size: 10, bold: true, color: { argb: THEME.xl.emerald } };
    row.getCell(4).font = { name: 'Calibri', size: 10, bold: true, color: { argb: THEME.xl.amber } };
    row.getCell(5).font = { name: 'Calibri', size: 10, bold: true, color: { argb: THEME.xl.rose } };
    row.getCell(6).numFmt = '0.0%';
    row.getCell(7).numFmt = '₹#,##0';
    curRow++;
  });
  const lastSecRow = curRow - 1;

  // Grand Total row with live SUM formulas
  const totRow = summarySheet.getRow(curRow);
  totRow.values = [
    'GRAND TOTAL',
    { formula: `SUM(B${firstSecRow}:B${lastSecRow})` },
    { formula: `SUM(C${firstSecRow}:C${lastSecRow})` },
    { formula: `SUM(D${firstSecRow}:D${lastSecRow})` },
    { formula: `SUM(E${firstSecRow}:E${lastSecRow})` },
    { formula: `IF(B${curRow}>0,C${curRow}/B${curRow},0)` },
    { formula: `SUM(G${firstSecRow}:G${lastSecRow})` },
  ];
  styleExcelTotalRow(totRow, 7, [7]);
  totRow.getCell(6).numFmt = '0.0%';
  totRow.getCell(7).numFmt = '₹#,##0';
  curRow += 2;

  // Top 15 Purchasers Leaderboard
  const purchaserMap: Record<string, { total: number; del: number; pend: number; val: number }> = {};
  rows.forEach(r => {
    const p = (r.purchaser || '').trim().toUpperCase();
    if (!p) return;
    if (!purchaserMap[p]) purchaserMap[p] = { total: 0, del: 0, pend: 0, val: 0 };
    purchaserMap[p].total++;
    if (r.status === 'delivered') purchaserMap[p].del++;
    if (r.status === 'pending') purchaserMap[p].pend++;
    purchaserMap[p].val += parseNum(r.saleValue) || 0;
  });
  const topPurchasers = Object.entries(purchaserMap)
    .map(([name, st]) => ({ name, ...st }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 15);

  if (topPurchasers.length > 0) {
    const pTitle = summarySheet.getRow(curRow);
    summarySheet.mergeCells(curRow, 1, curRow, 7);
    pTitle.getCell(1).value = 'TOP 15 PURCHASERS LEADERBOARD';
    pTitle.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: THEME.xl.navy } };
    pTitle.height = 22;
    curRow++;

    const pHdr = summarySheet.getRow(curRow);
    pHdr.values = ['#', 'Purchaser Firm', 'Total Lots', 'Delivered', 'Pending', 'Completion %', 'Recorded Sale Value (₹)'];
    styleExcelHeaderRow(pHdr, THEME.xl.navy, 7);
    curRow++;

    topPurchasers.forEach((p, idx) => {
      const r = summarySheet.getRow(curRow);
      r.values = [idx + 1, p.name, p.total, p.del, p.pend, p.total ? p.del / p.total : 0, p.val];
      styleExcelDataRow(r, idx, 7, { centerCols: [1, 3, 4, 5, 6], rightCols: [7], boldCols: [2] });
      r.getCell(6).numFmt = '0.0%';
      r.getCell(7).numFmt = '₹#,##0';
      curRow++;
    });
  }

  summarySheet.columns = [
    { width: 22 }, { width: 34 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 15 }, { width: 24 },
  ];
  configureExcelPrint(summarySheet, 'landscape');

  // ═══════════════════════════════════════════════════════════════
  // SHEETS 2–5 — DETAILED SECTION SHEETS (ALL COLUMNS + FORMULAS)
  // ═══════════════════════════════════════════════════════════════
  sectionConfigs.forEach(conf => {
    const sheet = wb.addWorksheet(conf.name, {
      properties: { tabColor: { argb: conf.color } },
      views: [{ state: 'frozen', xSplit: 0, ySplit: 4 }],
    });

    const isCoach = conf.id === 'coach';
    const isWta = conf.id === 'wta';
    const headers = isCoach
      ? ['S.No', 'Type', 'Qty', 'Coach No', 'CR Report No', 'Condn Date', 'Auction Date', 'Lot No', 'Purchaser', 'Rate (₹)', 'Sale Value (₹)', 'Delivery Date', 'Status']
      : isWta
        ? ['S.No', 'Type', 'PL No', 'Material', 'Qty', 'Unit', 'Railway', 'PO No', 'Transporter', 'Rate (₹)', 'Sale Value (₹)', 'Delivery Date', 'Status']
        : ['S.No', 'Type', 'PL No', 'Material', 'Qty', 'Unit', 'SCR No', 'Condn Date', 'Auction Date', 'Lot No', 'Purchaser', 'Rate (₹)', 'Sale Value (₹)', 'Delivery Date', 'Status'];

    const colCount = headers.length;
    const rateColIdx = headers.indexOf('Rate (₹)') + 1;
    const valColIdx = headers.indexOf('Sale Value (₹)') + 1;
    const statusColIdx = colCount;

    // Back link on Row 1 + Banner on Rows 2-3 + Headers on Row 4
    sheet.mergeCells(1, 1, 1, colCount);
    const back = sheet.getCell(1, 1);
    back.value = { text: '⬅ Back to Executive Summary', hyperlink: `#'Executive Summary'!A1` };
    back.font = { name: 'Calibri', size: 10, italic: true, underline: true, color: { argb: THEME.xl.blue } };
    back.fill = xlFill(THEME.xl.slate100);
    back.alignment = { vertical: 'middle', horizontal: 'left' };
    sheet.getRow(1).height = 20;

    sheet.mergeCells(2, 1, 2, colCount);
    const titleCell = sheet.getCell(2, 1);
    titleCell.value = `MATERIAL CONDEMNATION REPORT — ${conf.name.toUpperCase()}`;
    titleCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: THEME.xl.white } };
    titleCell.fill = xlFill(conf.color);
    titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
    titleCell.border = { bottom: { style: 'medium', color: { argb: THEME.xl.gold } } };
    sheet.getRow(2).height = 30;

    const secRows = rows.filter(r => r.section === conf.id);
    const secDel = secRows.filter(r => r.status === 'delivered').length;
    const secPend = secRows.filter(r => r.status === 'pending').length;

    sheet.mergeCells(3, 1, 3, colCount);
    const sub = sheet.getCell(3, 1);
    sub.value = `Total: ${secRows.length}   |   Delivered: ${secDel}   |   Pending: ${secPend}   |   Generated: ${new Date().toLocaleDateString('en-IN')}`;
    sub.font = { name: 'Calibri', size: 9.5, italic: true, color: { argb: THEME.xl.slate700 } };
    sub.fill = xlFill(THEME.xl.zebra);
    sub.alignment = { vertical: 'middle', horizontal: 'center' };
    sheet.getRow(3).height = 19;

    const headerRow = sheet.getRow(4);
    headerRow.values = headers;
    styleExcelHeaderRow(headerRow, THEME.xl.navy, colCount);

    sheet.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: colCount } };

    const dataStartRow = 5;
    secRows.forEach((r, idx) => {
      const rateNum = parseNum(r.rate);
      const valNum = parseNum(r.saleValue);
      const vals = isCoach
        ? [idx + 1, r.type || '—', parseNum(r.qty) ?? r.qty ?? '—', r.coachNo || '—', r.crReportNo || '—', r.date || '—', r.eAuctionDate || '—', r.lotNo || '—', r.purchaser || '—', rateNum ?? (r.rate || '—'), valNum ?? (r.saleValue || '—'), r.deliveryDate || 'Not Delivered', r.status.toUpperCase()]
        : isWta
          ? [idx + 1, r.type || '—', r.plNo || '—', r.material || '—', parseNum(r.qty) ?? r.qty ?? '—', r.unit || '—', r.railway || '—', r.poNo || '—', r.transporter || '—', rateNum ?? (r.rate || '—'), valNum ?? (r.saleValue || '—'), r.deliveryDate || 'Not Delivered', r.status.toUpperCase()]
          : [idx + 1, r.type || '—', r.plNo || '—', r.material || '—', parseNum(r.qty) ?? r.qty ?? '—', r.unit || '—', r.scrNo || '—', r.date || '—', r.eAuctionDate || '—', r.lotNo || '—', r.purchaser || '—', rateNum ?? (r.rate || '—'), valNum ?? (r.saleValue || '—'), r.deliveryDate || 'Not Delivered', r.status.toUpperCase()];

      const row = sheet.addRow(vals);
      styleExcelDataRow(row, idx, colCount, {
        centerCols: [1, 2, 5, 6, 8, 9, statusColIdx],
        rightCols: [rateColIdx, valColIdx],
      });
      if (rateNum !== null) row.getCell(rateColIdx).numFmt = '₹#,##0.00';
      if (valNum !== null) {
        row.getCell(valColIdx).numFmt = '₹#,##0';
        row.getCell(valColIdx).font = { name: 'Calibri', size: 10, bold: true, color: { argb: THEME.xl.emerald } };
      }

      const st = statusStyleXl(r.status);
      const sCell = row.getCell(statusColIdx);
      sCell.fill = xlFill(st.bg);
      sCell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: st.fg } };
      sCell.alignment = { vertical: 'middle', horizontal: 'center' };
      sCell.border = xlThinBorder();
    });

    // Total Row at bottom
    if (secRows.length > 0) {
      const dataEndRow = dataStartRow + secRows.length - 1;
      const valColLetter = sheet.getColumn(valColIdx).letter;
      const totVals = new Array(colCount).fill('');
      totVals[0] = 'TOTAL';
      totVals[1] = `${secRows.length} rows`;
      totVals[valColIdx - 1] = { formula: `SUM(${valColLetter}${dataStartRow}:${valColLetter}${dataEndRow})` };
      const tRow = sheet.addRow(totVals);
      styleExcelTotalRow(tRow, colCount, [valColIdx]);
      tRow.getCell(valColIdx).numFmt = '₹#,##0';
    }

    const widths = isCoach
      ? [7, 11, 9, 16, 16, 13, 14, 20, 28, 13, 16, 15, 13]
      : isWta
        ? [7, 10, 14, 38, 10, 8, 16, 18, 24, 13, 16, 15, 13]
        : [7, 10, 13, 40, 10, 8, 14, 13, 14, 20, 28, 13, 16, 15, 13];
    widths.forEach((w, i) => { sheet.getColumn(i + 1).width = w; });
    configureExcelPrint(sheet, 'landscape', 4);
  });

  await downloadWorkbook(wb, `ScrapLedger_MCR_Executive_${todaySlug()}.xlsx`);
}

export function exportMcrToPdf(rows: ExportRow[]) {
  const doc = new jsPDF('landscape', 'mm', 'a4');
  const pw = doc.internal.pageSize.getWidth();

  const total = rows.length;
  const delivered = rows.filter(r => r.status === 'delivered').length;
  const pending = rows.filter(r => r.status === 'pending').length;
  const cancelled = rows.filter(r => r.status === 'cancelled').length;
  const pct = total ? Math.round((delivered / total) * 100) : 0;
  const totalSaleVal = rows.reduce((s, r) => s + (parseNum(r.saleValue) || 0), 0);

  let y = drawPdfHeader(
    doc,
    'Material Condemnation Report (MCR)',
    'Consolidated Lot Material, Coach, WTA & M&P Disposal Position',
    `${total} TOTAL LOTS`
  );

  y = drawPdfKpiCards(doc, y, [
    { label: 'Total Lots', value: String(total), sub: 'Across 4 MCR sections', accent: THEME.pdf.navy },
    { label: 'Delivered', value: `${delivered} (${pct}%)`, sub: 'Completed disposals', accent: THEME.pdf.emerald },
    { label: 'Pending Delivery', value: String(pending), sub: 'Awaiting clearance', accent: THEME.pdf.amber },
    { label: 'Cancelled / Value', value: totalSaleVal > 0 ? fmtINR(totalSaleVal) : `${cancelled} Cancelled`, sub: `${cancelled} cancelled lots`, accent: THEME.pdf.indigo },
  ]);

  const sections = [
    { id: 'lot', name: 'Lot Material Position', color: THEME.pdf.blue },
    { id: 'coach', name: 'Coach Position', color: THEME.pdf.indigo },
    { id: 'wta', name: 'WTA Position', color: THEME.pdf.emerald },
    { id: 'mp', name: 'M&P Items', color: [124, 58, 237] as [number, number, number] },
  ];

  // Executive Section Overview Mini-Table
  const overviewBody = sections.map(s => {
    const sr = rows.filter(r => r.section === s.id);
    const d = sr.filter(r => r.status === 'delivered').length;
    const p = sr.filter(r => r.status === 'pending').length;
    const c = sr.filter(r => r.status === 'cancelled').length;
    const v = sr.reduce((sum, r) => sum + (parseNum(r.saleValue) || 0), 0);
    return [s.name, sr.length, d, p, c, sr.length ? `${Math.round((d / sr.length) * 100)}%` : '0%', v > 0 ? fmtINR(v) : '—'];
  });

  autoTable(doc, {
    startY: y,
    head: [['MCR Section', 'Total', 'Delivered', 'Pending', 'Cancelled', 'Delivery %', 'Sale Value']],
    body: overviewBody,
    theme: 'grid',
    margin: { left: 12, right: 12 },
    headStyles: { fillColor: THEME.pdf.navy, textColor: THEME.pdf.white, fontStyle: 'bold', fontSize: 8, halign: 'center' },
    styles: { fontSize: 8, cellPadding: 2.2, textColor: THEME.pdf.slate900 },
    alternateRowStyles: { fillColor: THEME.pdf.zebra },
    columnStyles: {
      0: { fontStyle: 'bold', halign: 'left' },
      1: { halign: 'center', fontStyle: 'bold' },
      2: { halign: 'center', textColor: THEME.pdf.emerald, fontStyle: 'bold' },
      3: { halign: 'center', textColor: THEME.pdf.amber, fontStyle: 'bold' },
      4: { halign: 'center', textColor: THEME.pdf.rose },
      5: { halign: 'center', fontStyle: 'bold' },
      6: { halign: 'right', fontStyle: 'bold' },
    },
  });

  y = ((doc as any).lastAutoTable?.finalY || y) + 10;

  sections.forEach(sec => {
    const secRows = rows.filter(r => r.section === sec.id);
    if (secRows.length === 0) return;

    if (y > 165) {
      doc.addPage();
      y = 16;
    }

    // Section accent header pill
    doc.setFillColor(...sec.color);
    doc.roundedRect(12, y - 4, pw - 24, 7.5, 1.5, 1.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(...THEME.pdf.white);
    doc.text(`${sec.name.toUpperCase()}  (${secRows.length} records)`, 15, y + 1);
    y += 5.5;

    const tableData = secRows.map((r, i) => [
      i + 1,
      r.lotNo || r.coachNo || '—',
      (r.material || r.coachNo || '—').slice(0, 48),
      `${r.qty ?? ''} ${r.unit || ''}`.trim() || '—',
      (r.purchaser || r.transporter || '—').slice(0, 24),
      r.eAuctionDate || r.date || '—',
      r.rate ? String(r.rate) : '—',
      r.saleValue ? fmtINR(r.saleValue) : '—',
      r.deliveryDate || 'Pending',
      r.status.toUpperCase(),
    ]);

    autoTable(doc, {
      startY: y,
      head: [['#', 'Lot / Coach', 'Material / Description', 'Qty', 'Purchaser', 'Auction / Date', 'Rate', 'Sale Value', 'Delivery', 'Status']],
      body: tableData,
      theme: 'grid',
      margin: { left: 12, right: 12, bottom: 15 },
      headStyles: { fillColor: THEME.pdf.navyLight, textColor: THEME.pdf.white, fontSize: 7.2, fontStyle: 'bold', halign: 'center' },
      styles: { fontSize: 7, cellPadding: 1.8, overflow: 'linebreak', textColor: THEME.pdf.slate900 },
      alternateRowStyles: { fillColor: THEME.pdf.zebra },
      columnStyles: {
        0: { cellWidth: 9, halign: 'center' },
        1: { cellWidth: 27, fontStyle: 'bold' },
        2: { cellWidth: 64 },
        3: { cellWidth: 18, halign: 'center' },
        4: { cellWidth: 36 },
        5: { cellWidth: 22, halign: 'center' },
        6: { cellWidth: 18, halign: 'right' },
        7: { cellWidth: 24, halign: 'right', fontStyle: 'bold' },
        8: { cellWidth: 22, halign: 'center' },
        9: { cellWidth: 22, halign: 'center', fontStyle: 'bold' },
      },
      didParseCell: (data) => {
        if (data.section === 'body' && data.column.index === 9) {
          const val = String(data.cell.raw);
          if (val === 'DELIVERED') {
            data.cell.styles.textColor = THEME.pdf.emerald;
            data.cell.styles.fillColor = THEME.pdf.emeraldBg;
          } else if (val === 'PENDING') {
            data.cell.styles.textColor = THEME.pdf.amber;
            data.cell.styles.fillColor = THEME.pdf.amberBg;
          } else if (val === 'CANCELLED') {
            data.cell.styles.textColor = THEME.pdf.rose;
            data.cell.styles.fillColor = THEME.pdf.roseBg;
          }
        }
      },
    });

    y = ((doc as any).lastAutoTable?.finalY || y) + 10;
  });

  stampPdfFooters(doc, 'Material Condemnation Report (MCR) • BVP Workshop');
  doc.save(`ScrapLedger_MCR_Executive_${todaySlug()}.pdf`);
}
