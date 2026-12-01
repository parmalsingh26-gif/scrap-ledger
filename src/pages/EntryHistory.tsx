import { useState, useMemo, useRef, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { db, useLiveQuery, type InwardEntry, type OutwardEntry } from '../db/db';
import { EditInwardModal } from '../components/EditInwardModal';
import { EditOutwardModal } from '../components/EditOutwardModal';
import { LotQRModal, type LotQRData } from '../components/LotQRModal';
import { useAuth } from '../components/AuthProvider';
import { format, startOfDay, endOfDay, startOfMonth, endOfMonth, startOfYear, endOfYear, isWithinInterval, parseISO } from 'date-fns';
import ExcelJS from 'exceljs';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  THEME,
  todaySlug,
  fmtINR,
  xlFill,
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
} from '../utils/exportTheme';

type TabType = 'all' | 'inward' | 'outward';
type FilterType = 'daily' | 'monthly' | 'yearly' | 'all';

interface CombinedEntry {
  _type: 'INWARD' | 'OUTWARD';
  id?: number;
  date: string;
  raw: InwardEntry | OutwardEntry;
}

// ── Export Helpers ────────────────────────────────────────────────────────────

function formatDateSafe(dateStr: string | undefined): string {
  if (!dateStr) return '—';
  try { return format(parseISO(dateStr), 'dd MMM yyyy'); } catch { return dateStr; }
}

function exportToCSV(
  entries: CombinedEntry[],
  itemMap: Map<number | undefined, any>,
  unitMap: Map<number | undefined, string>,
  filterLabel: string
) {
  const rows: string[][] = [];

  // Header
  rows.push([
    'Type', 'Material', 'Lot Number', 'Date', 'Quantity', 'Unit',
    'Rate (₹/unit)', 'Total Value (₹)',
    'Firm Name', 'HSN Code', 'Date Sold', 'Date Lot Applied',
    'Delivery Schedule', 'Final Delivery Date',
    'Machine Type', 'Cover Type', 'RC Count', 'FC Count'
  ]);

  entries.forEach(entry => {
    const raw = entry.raw as any;
    const item = itemMap.get(raw.itemId);
    const unitName = unitMap.get(raw.unitId) || '';

    if (entry._type === 'OUTWARD') {
      const out = raw as OutwardEntry;
      let deliverySchedule = '';
      let finalDeliveryDate = formatDateSafe(out.dateDelivered);

      if (out.deliveries && out.deliveries.length > 0) {
        deliverySchedule = out.deliveries
          .map(d => `${formatDateSafe(d.date)}: ${d.quantity} ${unitName}${d.isFinal ? ' [FINAL]' : ''}`)
          .join(' | ');
        const final = out.deliveries.find(d => d.isFinal);
        if (final) finalDeliveryDate = formatDateSafe(final.date);
      } else {
        deliverySchedule = `${formatDateSafe(out.dateDelivered)}: ${out.quantity} ${unitName} [FINAL]`;
      }

      // ✅ FIX: rate and totalValue added for outward
      const outRate = (raw as any).rate ? String((raw as any).rate) : '';
      const outTotal = outRate && out.quantity
        ? String((Number(outRate) * out.quantity).toFixed(2))
        : '';

      rows.push([
        'OUTWARD',
        item?.name || 'Unknown',
        out.lotNumber || '',
        formatDateSafe(entry.date),
        String(out.quantity),
        unitName,
        outRate,
        outTotal,
        out.firmName || '',
        out.hsnCode || '',
        formatDateSafe(out.dateSold),
        out.dateLotApplied ? formatDateSafe(out.dateLotApplied) : 'Pending',
        deliverySchedule,
        finalDeliveryDate,
        '', '', '', ''
      ]);
    } else {
      const inw = raw as InwardEntry;
      // ✅ FIX: rate and totalValue added for inward
      const inwRate  = inw.rate       ? String(inw.rate)       : '';
      const inwTotal = inw.totalValue ? String(inw.totalValue) : '';
      rows.push([
        'INWARD',
        item?.name || 'Unknown',
        inw.lotNumber || '',
        formatDateSafe(entry.date),
        String(inw.quantity),
        unitName,
        inwRate,
        inwTotal,
        '', '', '', '', '', '',
        inw.machineType || '',
        inw.coverType || '',
        inw.rcCount ? String(inw.rcCount) : '',
        inw.fcCount ? String(inw.fcCount) : '',
      ]);
    }
  });

  const csv = rows.map(row =>
    row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')
  ).join('\n');

  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `entry-history-${filterLabel}-${format(new Date(), 'yyyy-MM-dd')}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

async function exportToExcel(
  entries: CombinedEntry[],
  itemMap: Map<number | undefined, any>,
  unitMap: Map<number | undefined, string>,
  filterLabel: string
) {
  const wb = new ExcelJS.Workbook();
  const outward = entries.filter(e => e._type === 'OUTWARD');
  const inward = entries.filter(e => e._type === 'INWARD');

  const calcOutValue = (out: OutwardEntry): { rate: number; tax: number; total: number } => {
    const rate = Number(out.rate) || 0;
    const base = rate * (Number(out.quantity) || 0);
    const gst = base * ((Number(out.gstRate) || 0) / 100);
    const tcs = out.tcsApplied ? (base + gst) * 0.01 : 0;
    const tax = +(gst + tcs).toFixed(2);
    const total = Number(out.totalAmount) || +(base + tax).toFixed(2);
    return { rate, tax, total };
  };

  const totalOutValue = outward.reduce((sum, e) => sum + calcOutValue(e.raw as OutwardEntry).total, 0);
  const totalInValue = inward.reduce((sum, e) => sum + (Number((e.raw as InwardEntry).totalValue) || 0), 0);
  const pendingCount = outward.filter(e => !(e.raw as OutwardEntry).dateLotApplied).length;

  // ── Sheet 1: Executive Summary ─────────────────────────────────────────────
  const sumWs = wb.addWorksheet('Executive Summary', { views: [{ state: 'frozen', ySplit: 8 }] });
  let r = addExcelBanner(
    sumWs,
    `ENTRY HISTORY REPORT — ${filterLabel.toUpperCase()}`,
    `Period: ${filterLabel} • ${entries.length} Total Entries (${inward.length} Inward, ${outward.length} Outward)`,
    6
  );

  r = addExcelKpiStrip(sumWs, r + 1, [
    { label: 'Total Entries', value: entries.length, colorArgb: THEME.xl.navy, bgArgb: THEME.xl.zebra },
    { label: 'Inward Receipts', value: inward.length, colorArgb: THEME.xl.emerald, bgArgb: THEME.xl.emeraldSoft },
    { label: 'Outward Dispatches', value: outward.length, colorArgb: THEME.xl.indigo, bgArgb: THEME.xl.totalBg },
    { label: 'Outward Value (₹)', value: `₹${Math.round(totalOutValue).toLocaleString('en-IN')}`, colorArgb: THEME.xl.navy, bgArgb: THEME.xl.goldSoft },
    { label: 'Inward Value (₹)', value: `₹${Math.round(totalInValue).toLocaleString('en-IN')}`, colorArgb: THEME.xl.blue, bgArgb: THEME.xl.zebra },
    { label: 'Pending Lot Applied', value: pendingCount, colorArgb: pendingCount > 0 ? THEME.xl.rose : THEME.xl.emerald, bgArgb: pendingCount > 0 ? THEME.xl.roseSoft : THEME.xl.emeraldSoft },
  ]);

  // Unit-wise totals table
  const unitStats = new Map<string, { inQty: number; outQty: number; inCnt: number; outCnt: number }>();
  entries.forEach(e => {
    const raw = e.raw as any;
    const u = unitMap.get(raw.unitId) || 'Unit';
    const cur = unitStats.get(u) || { inQty: 0, outQty: 0, inCnt: 0, outCnt: 0 };
    if (e._type === 'INWARD') {
      cur.inQty += Number(raw.quantity) || 0;
      cur.inCnt += 1;
    } else {
      cur.outQty += Number(raw.quantity) || 0;
      cur.outCnt += 1;
    }
    unitStats.set(u, cur);
  });

  sumWs.mergeCells(r, 1, r, 6);
  const sec = sumWs.getCell(r, 1);
  sec.value = 'UNIT-WISE MOVEMENT SUMMARY';
  sec.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: THEME.xl.white } };
  sec.fill = xlFill(THEME.xl.navyLight);
  sec.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  sumWs.getRow(r).height = 23;
  r++;

  const sHdr = sumWs.getRow(r);
  sHdr.values = ['Unit', 'Inward Entries', 'Inward Qty', 'Outward Entries', 'Outward Qty', 'Net Movement'];
  styleExcelHeaderRow(sHdr, THEME.xl.navy, 6);
  r++;

  Array.from(unitStats.entries()).forEach(([unitName, st], idx) => {
    const row = sumWs.getRow(r);
    row.values = [unitName, st.inCnt, st.inQty, st.outCnt, st.outQty, { formula: `C${r}-E${r}` }];
    styleExcelDataRow(row, idx, 6, { centerCols: [1, 2, 4], rightCols: [3, 5, 6], boldCols: [1, 6] });
    row.getCell(3).numFmt = '#,##0.000';
    row.getCell(5).numFmt = '#,##0.000';
    row.getCell(6).numFmt = '+#,##0.000;-#,##0.000;0.000';
    r++;
  });

  sumWs.columns = [{ width: 20 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 20 }];
  configureExcelPrint(sumWs, 'landscape', 8);

  // ── Sheet 2: Outward Register ──────────────────────────────────────────────
  if (outward.length > 0) {
    const ws = wb.addWorksheet('Outward Register', { views: [{ state: 'frozen', ySplit: 4 }] });
    const cols = 15;
    addExcelBanner(
      ws,
      `OUTWARD DISPATCH REGISTER — ${filterLabel.toUpperCase()}`,
      `${outward.length} Dispatches • Total Value: ₹${Math.round(totalOutValue).toLocaleString('en-IN')}`,
      cols,
      THEME.xl.indigo
    );

    const hdr = ws.getRow(4);
    hdr.values = [
      'Sr', 'Date', 'Material', 'Lot No.', 'Firm Name', 'HSN', 'Qty', 'Unit',
      'Rate (₹)', 'Tax GST+TCS (₹)', 'Total Value (₹)', 'Date Sold',
      'Delivery Schedule', 'Final Delivery', 'Lot Applied',
    ];
    styleExcelHeaderRow(hdr, THEME.xl.indigo, cols);

    const firstR = 5;
    outward.forEach((entry, idx) => {
      const out = entry.raw as OutwardEntry;
      const item = itemMap.get(out.itemId);
      const unitName = unitMap.get(out.unitId) || '';
      const { rate, tax, total } = calcOutValue(out);

      let deliverySchedule = '';
      let finalDeliveryDate = formatDateSafe(out.dateDelivered);
      if (out.deliveries && out.deliveries.length > 0) {
        deliverySchedule = out.deliveries
          .map(d => `${formatDateSafe(d.date)}: ${d.quantity} ${unitName}${d.isFinal ? ' [FINAL]' : ''}`)
          .join(' | ');
        const final = out.deliveries.find(d => d.isFinal);
        if (final) finalDeliveryDate = formatDateSafe(final.date);
      } else {
        deliverySchedule = `${formatDateSafe(out.dateDelivered)}: ${out.quantity} ${unitName} [FINAL]`;
      }

      const row = ws.getRow(firstR + idx);
      row.values = [
        idx + 1,
        formatDateSafe(entry.date),
        item?.name || 'Unknown',
        out.lotNumber || '—',
        out.firmName || '—',
        out.hsnCode || '—',
        Number(out.quantity) || 0,
        unitName,
        rate,
        tax,
        total,
        formatDateSafe(out.dateSold),
        deliverySchedule,
        finalDeliveryDate,
        out.dateLotApplied ? formatDateSafe(out.dateLotApplied) : 'PENDING',
      ];
      styleExcelDataRow(row, idx, cols, {
        centerCols: [1, 2, 4, 6, 8, 12, 14, 15],
        rightCols: [7, 9, 10, 11],
        boldCols: [3, 4, 11],
      });
      row.getCell(7).numFmt = '#,##0.000';
      row.getCell(9).numFmt = '₹#,##0.00;(₹#,##0.00);"-"';
      row.getCell(10).numFmt = '₹#,##0.00;(₹#,##0.00);"-"';
      row.getCell(11).numFmt = '₹#,##0.00;(₹#,##0.00);"-"';

      const statusCell = row.getCell(15);
      if (out.dateLotApplied) {
        statusCell.fill = xlFill(THEME.xl.emeraldSoft);
        statusCell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: THEME.xl.emerald } };
      } else {
        statusCell.fill = xlFill(THEME.xl.amberSoft);
        statusCell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: THEME.xl.amber } };
      }
    });

    const lastR = firstR + outward.length - 1;
    const tot = ws.getRow(lastR + 1);
    tot.values = [
      'TOTAL', `${outward.length} entries`, '', '', '', '',
      { formula: `SUM(G${firstR}:G${lastR})` }, '', '',
      { formula: `SUM(J${firstR}:J${lastR})` },
      { formula: `SUM(K${firstR}:K${lastR})` },
      '', '', '', '',
    ];
    styleExcelTotalRow(tot, cols, [7, 10, 11]);
    tot.getCell(7).numFmt = '#,##0.000';
    tot.getCell(10).numFmt = '₹#,##0.00';
    tot.getCell(11).numFmt = '₹#,##0.00';

    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: lastR, column: cols } };
    ws.columns = [
      { width: 6 }, { width: 13 }, { width: 26 }, { width: 16 }, { width: 22 }, { width: 11 },
      { width: 12 }, { width: 9 }, { width: 13 }, { width: 14 }, { width: 16 },
      { width: 13 }, { width: 32 }, { width: 14 }, { width: 14 },
    ];
    configureExcelPrint(ws, 'landscape', 4);
  }

  // ── Sheet 3: Inward Register ───────────────────────────────────────────────
  if (inward.length > 0) {
    const ws = wb.addWorksheet('Inward Register', { views: [{ state: 'frozen', ySplit: 4 }] });
    const cols = 12;
    addExcelBanner(
      ws,
      `INWARD RECEIPT REGISTER — ${filterLabel.toUpperCase()}`,
      `${inward.length} Receipts • Total Value: ₹${Math.round(totalInValue).toLocaleString('en-IN')}`,
      cols,
      THEME.xl.emerald
    );

    const hdr = ws.getRow(4);
    hdr.values = ['Sr', 'Date', 'Material', 'Lot No.', 'Qty', 'Unit', 'Rate (₹)', 'Total Value (₹)', 'Machine Type', 'Cover Type', 'RC Count', 'FC Count'];
    styleExcelHeaderRow(hdr, THEME.xl.emerald, cols);

    const firstR = 5;
    inward.forEach((entry, idx) => {
      const inw = entry.raw as InwardEntry;
      const item = itemMap.get(inw.itemId);
      const unitName = unitMap.get(inw.unitId) || '';
      const row = ws.getRow(firstR + idx);
      row.values = [
        idx + 1,
        formatDateSafe(inw.date),
        item?.name || 'Unknown',
        inw.lotNumber || '—',
        Number(inw.quantity) || 0,
        unitName,
        Number(inw.rate) || 0,
        Number(inw.totalValue) || 0,
        inw.machineType || '—',
        inw.coverType || '—',
        Number(inw.rcCount) || 0,
        Number(inw.fcCount) || 0,
      ];
      styleExcelDataRow(row, idx, cols, {
        centerCols: [1, 2, 4, 6, 9, 10],
        rightCols: [5, 7, 8, 11, 12],
        boldCols: [3, 8],
      });
      row.getCell(5).numFmt = '#,##0.000';
      row.getCell(7).numFmt = '₹#,##0.00;(₹#,##0.00);"-"';
      row.getCell(8).numFmt = '₹#,##0.00;(₹#,##0.00);"-"';
      row.getCell(11).numFmt = '#,##0;(#,##0);"-"';
      row.getCell(12).numFmt = '#,##0;(#,##0);"-"';
    });

    const lastR = firstR + inward.length - 1;
    const tot = ws.getRow(lastR + 1);
    tot.values = [
      'TOTAL', `${inward.length} entries`, '', '',
      { formula: `SUM(E${firstR}:E${lastR})` }, '', '',
      { formula: `SUM(H${firstR}:H${lastR})` }, '', '',
      { formula: `SUM(K${firstR}:K${lastR})` },
      { formula: `SUM(L${firstR}:L${lastR})` },
    ];
    styleExcelTotalRow(tot, cols, [5, 8, 11, 12]);
    tot.getCell(5).numFmt = '#,##0.000';
    tot.getCell(8).numFmt = '₹#,##0.00';

    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: lastR, column: cols } };
    ws.columns = [
      { width: 6 }, { width: 13 }, { width: 28 }, { width: 16 }, { width: 12 }, { width: 9 },
      { width: 13 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 11 }, { width: 11 },
    ];
    configureExcelPrint(ws, 'landscape', 4);
  }

  await downloadWorkbook(wb, `Entry_History_${filterLabel}_${todaySlug()}.xlsx`);
}

function exportToPDF(
  entries: CombinedEntry[],
  itemMap: Map<number | undefined, any>,
  unitMap: Map<number | undefined, string>,
  filterLabel: string
) {
  const outward = entries.filter(e => e._type === 'OUTWARD');
  const inward = entries.filter(e => e._type === 'INWARD');

  const calcOutAmt = (out: OutwardEntry) => {
    const base = (Number(out.rate) || 0) * (Number(out.quantity) || 0);
    const gst = base * ((Number(out.gstRate) || 0) / 100);
    const tcs = out.tcsApplied ? (base + gst) * 0.01 : 0;
    return Number(out.totalAmount) || +(base + gst + tcs).toFixed(2);
  };

  const totalOutValue = outward.reduce((sum, e) => sum + calcOutAmt(e.raw as OutwardEntry), 0);
  const pendingCount = outward.filter(e => !(e.raw as OutwardEntry).dateLotApplied).length;

  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const pw = doc.internal.pageSize.getWidth();

  let y = drawPdfHeader(
    doc,
    `ENTRY HISTORY REGISTER — ${filterLabel.toUpperCase()}`,
    `Inward & Outward Ledger Statement • ${entries.length} Total Entries (${outward.length} Outward, ${inward.length} Inward)`,
    'LEDGER REPORT'
  );

  y = drawPdfKpiCards(doc, y, [
    { label: 'Total Entries', value: String(entries.length), sub: `Period: ${filterLabel}`, accent: THEME.pdf.navy },
    { label: 'Outward Dispatches', value: String(outward.length), sub: `${pendingCount} Pending Lot Applied`, accent: THEME.pdf.indigo },
    { label: 'Inward Receipts', value: String(inward.length), sub: 'Material Added to Stock', accent: THEME.pdf.emerald },
    { label: 'Outward Value', value: fmtINR(totalOutValue), sub: 'Inclusive of GST/TCS where set', accent: THEME.pdf.amber },
  ]);

  // ── Outward Table ──────────────────────────────────────────────────────────
  if (outward.length > 0) {
    doc.setFillColor(...THEME.pdf.indigo);
    doc.roundedRect(12, y, pw - 24, 7.5, 1.5, 1.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...THEME.pdf.white);
    doc.text(`OUTWARD DISPATCHES (${outward.length})`, 16, y + 5.1);
    y += 10;

    const outBody = outward.map((entry, idx) => {
      const out = entry.raw as OutwardEntry;
      const item = itemMap.get(out.itemId);
      const unitName = unitMap.get(out.unitId) || '';
      const rate = Number(out.rate) || 0;
      const val = calcOutAmt(out);

      let schedule = '';
      let finalDate = formatDateSafe(out.dateDelivered);
      if (out.deliveries && out.deliveries.length > 0) {
        schedule = out.deliveries
          .map(d => `${formatDateSafe(d.date)}: ${d.quantity} ${unitName}${d.isFinal ? ' [F]' : ''}`)
          .join('\n');
        const fin = out.deliveries.find(d => d.isFinal);
        if (fin) finalDate = formatDateSafe(fin.date);
      } else {
        schedule = `${formatDateSafe(out.dateDelivered)}: ${out.quantity} ${unitName}`;
      }

      return [
        String(idx + 1),
        item?.name || '—',
        out.lotNumber || '—',
        out.firmName || '—',
        `${out.quantity} ${unitName}`,
        rate > 0 ? fmtINR(rate) : '—',
        val > 0 ? fmtINR(val) : '—',
        formatDateSafe(out.dateSold),
        schedule,
        finalDate,
        out.dateLotApplied ? formatDateSafe(out.dateLotApplied) : 'PENDING',
      ];
    });

    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, bottom: 14 },
      head: [['#', 'Material', 'Lot No.', 'Firm Name', 'Qty', 'Rate', 'Total Value', 'Date Sold', 'Delivery Schedule', 'Final Del.', 'Lot Applied']],
      body: outBody,
      styles: { fontSize: 7.2, cellPadding: 2, lineColor: THEME.pdf.slate200, lineWidth: 0.15, valign: 'middle' },
      headStyles: { fillColor: THEME.pdf.navy, textColor: THEME.pdf.white, fontStyle: 'bold', halign: 'center' },
      alternateRowStyles: { fillColor: THEME.pdf.zebra },
      columnStyles: {
        0: { halign: 'center', cellWidth: 8 },
        1: { fontStyle: 'bold', cellWidth: 34 },
        2: { halign: 'center', fontStyle: 'bold', cellWidth: 22 },
        3: { cellWidth: 32 },
        4: { halign: 'right', cellWidth: 20 },
        5: { halign: 'right', cellWidth: 20 },
        6: { halign: 'right', fontStyle: 'bold', cellWidth: 24 },
        7: { halign: 'center', cellWidth: 20 },
        8: { cellWidth: 48 },
        9: { halign: 'center', cellWidth: 20 },
        10: { halign: 'center', fontStyle: 'bold', cellWidth: 22 },
      },
      didParseCell: (hookData) => {
        if (hookData.section === 'body' && hookData.column.index === 10) {
          const text = String(hookData.cell.raw || '');
          if (text === 'PENDING') {
            hookData.cell.styles.fillColor = THEME.pdf.amberBg;
            hookData.cell.styles.textColor = THEME.pdf.amber;
          } else {
            hookData.cell.styles.fillColor = THEME.pdf.emeraldBg;
            hookData.cell.styles.textColor = THEME.pdf.emerald;
          }
        }
      },
    });
    y = ((doc as any).lastAutoTable?.finalY || y) + 7;
  }

  // ── Inward Table ───────────────────────────────────────────────────────────
  if (inward.length > 0) {
    if (y > doc.internal.pageSize.getHeight() - 42) {
      doc.addPage();
      y = 14;
    }
    doc.setFillColor(...THEME.pdf.emerald);
    doc.roundedRect(12, y, pw - 24, 7.5, 1.5, 1.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...THEME.pdf.white);
    doc.text(`INWARD RECEIPTS (${inward.length})`, 16, y + 5.1);
    y += 10;

    const inBody = inward.map((entry, idx) => {
      const inw = entry.raw as InwardEntry;
      const item = itemMap.get(inw.itemId);
      const unitName = unitMap.get(inw.unitId) || '';
      return [
        String(idx + 1),
        item?.name || '—',
        inw.lotNumber || '—',
        `${inw.quantity} ${unitName}`,
        inw.rate ? fmtINR(inw.rate) : '—',
        inw.totalValue ? fmtINR(inw.totalValue) : '—',
        formatDateSafe(inw.date),
        inw.machineType || '—',
        inw.coverType || '—',
        inw.rcCount ? `${inw.rcCount} Nos` : '—',
        inw.fcCount ? `${inw.fcCount} Nos` : '—',
      ];
    });

    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, bottom: 14 },
      head: [['#', 'Material', 'Lot No.', 'Quantity', 'Rate', 'Total Value', 'Date', 'Machine', 'Cover', 'RC Count', 'FC Count']],
      body: inBody,
      styles: { fontSize: 7.4, cellPadding: 2, lineColor: THEME.pdf.slate200, lineWidth: 0.15, valign: 'middle' },
      headStyles: { fillColor: THEME.pdf.navy, textColor: THEME.pdf.white, fontStyle: 'bold', halign: 'center' },
      alternateRowStyles: { fillColor: THEME.pdf.zebra },
      columnStyles: {
        0: { halign: 'center', cellWidth: 10 },
        1: { fontStyle: 'bold', cellWidth: 46 },
        2: { halign: 'center', cellWidth: 26 },
        3: { halign: 'right', fontStyle: 'bold', cellWidth: 26 },
        4: { halign: 'right', cellWidth: 24 },
        5: { halign: 'right', fontStyle: 'bold', cellWidth: 28 },
        6: { halign: 'center', cellWidth: 24 },
        7: { halign: 'center', cellWidth: 24 },
        8: { halign: 'center', cellWidth: 24 },
        9: { halign: 'center', cellWidth: 20 },
        10: { halign: 'center', cellWidth: 20 },
      },
    });
  }

  stampPdfFooters(doc, `Entry History (${filterLabel}) • Bhavnagar Workshop (Indian Railways)`);
  doc.save(`Entry_History_${filterLabel}_${todaySlug()}.pdf`);
}

// ─────────────────────────────────────────────────────────────────────────────

export function EntryHistory() {
  const items = useLiveQuery(() => db.items.toArray());
  const units = useLiveQuery(() => db.units.toArray());
  const inwardEntries = useLiveQuery(() => db.inwardEntries.toArray());
  const outwardEntries = useLiveQuery(() => db.outwardEntries.toArray());

  const { isAdmin } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const pendingOnly = searchParams.get('filter') === 'pending';

  const [activeTab, setActiveTab] = useState<TabType>(() => pendingOnly ? 'outward' : 'all');
  const [filterType, setFilterType] = useState<FilterType>(() => pendingOnly ? 'all' : 'daily');
  const [searchTerm, setSearchTerm] = useState(() => searchParams.get('q') || '');
  const [visibleLimit, setVisibleLimit] = useState(100);

  useEffect(() => {
    if (pendingOnly) {
      setActiveTab('outward');
    }
    const qParam = searchParams.get('q');
    if (qParam) setSearchTerm(qParam);
  }, [pendingOnly, searchParams]);

  const today = new Date();
  const [selectedDate, setSelectedDate] = useState<string>(format(today, 'yyyy-MM-dd'));
  const [selectedMonth, setSelectedMonth] = useState<string>(format(today, 'yyyy-MM'));
  const [selectedYear, setSelectedYear] = useState<string>(format(today, 'yyyy'));

  useEffect(() => {
    setVisibleLimit(100);
  }, [activeTab, filterType, selectedDate, selectedMonth, selectedYear, searchTerm, pendingOnly]);

  const [editingEntry, setEditingEntry] = useState<InwardEntry | null>(null);
  const [editingOutwardEntry, setEditingOutwardEntry] = useState<OutwardEntry | null>(null);
  const [editingItem, setEditingItem] = useState<any>(null);
  const [qrModalData, setQrModalData] = useState<LotQRData | null>(null);

  const [showExportMenu, setShowExportMenu] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);

  const unitMap = useMemo(() => new Map((units || []).map(u => [u.id, u.name])), [units]);
  const itemMap = useMemo(() => new Map((items || []).map(i => [i.id, i])), [items]);

  // Build combined + filtered entries
  const combinedEntries = useMemo((): CombinedEntry[] => {
    if (!inwardEntries || !outwardEntries) return [];

    const inward: CombinedEntry[] = inwardEntries.map(e => ({
      _type: 'INWARD' as const,
      id: e.id,
      date: e.date,
      raw: e,
    }));

    const outward: CombinedEntry[] = outwardEntries.map(e => ({
      _type: 'OUTWARD' as const,
      id: e.id,
      date: e.dateDelivered || e.dateSold,
      raw: e,
    }));

    let merged = [...inward, ...outward];

    if (activeTab === 'inward') merged = merged.filter(e => e._type === 'INWARD');
    if (activeTab === 'outward') merged = merged.filter(e => e._type === 'OUTWARD');

    if (pendingOnly) {
      merged = merged.filter(e => e._type === 'OUTWARD' && !(e.raw as OutwardEntry).dateLotApplied);
    } else {
      merged = merged.filter(entry => {
        if (!entry.date) return false;
        const entryDate = parseISO(entry.date);
        if (Number.isNaN(entryDate.getTime())) return false;
        if (filterType === 'daily') {
          const d = parseISO(selectedDate);
          return isWithinInterval(entryDate, { start: startOfDay(d), end: endOfDay(d) });
        }
        if (filterType === 'monthly') {
          const d = parseISO(selectedMonth + '-01');
          return isWithinInterval(entryDate, { start: startOfMonth(d), end: endOfMonth(d) });
        }
        if (filterType === 'yearly') {
          const d = parseISO(selectedYear + '-01-01');
          return isWithinInterval(entryDate, { start: startOfYear(d), end: endOfYear(d) });
        }
        return true; // 'all' (All Time)
      });
    }

    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      merged = merged.filter(entry => {
        const item = itemMap.get((entry.raw as any).itemId);
        const itemName = item?.name?.toLowerCase() || '';
        const lot = ((entry.raw as any).lotNumber || '').toLowerCase();
        const firm = ((entry.raw as any).firmName || '').toLowerCase();
        return itemName.includes(q) || lot.includes(q) || firm.includes(q);
      });
    }

    return merged.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [inwardEntries, outwardEntries, activeTab, filterType, selectedDate, selectedMonth, selectedYear, searchTerm, itemMap, pendingOnly]);

  // Summary stats
  const stats = useMemo(() => {
    if (!inwardEntries || !outwardEntries) return { todayIn: 0, todayOut: 0, monthIn: 0, monthOut: 0, totalIn: 0, totalOut: 0 };
    const todayStr = format(today, 'yyyy-MM-dd');
    const monthStr = format(today, 'yyyy-MM');
    return {
      todayIn: inwardEntries.filter(e => e.date === todayStr).length,
      todayOut: outwardEntries.filter(e => (e.dateDelivered || e.dateSold) === todayStr).length,
      monthIn: inwardEntries.filter(e => e.date.startsWith(monthStr)).length,
      monthOut: outwardEntries.filter(e => (e.dateDelivered || e.dateSold || '').startsWith(monthStr)).length,
      totalIn: inwardEntries.length,
      totalOut: outwardEntries.length,
    };
  }, [inwardEntries, outwardEntries]);

  // Filter label for export filename
  const filterLabel = useMemo(() => {
    if (filterType === 'daily') return format(parseISO(selectedDate), 'dd-MMM-yyyy');
    if (filterType === 'monthly') return format(parseISO(selectedMonth + '-01'), 'MMM-yyyy');
    if (filterType === 'yearly') return selectedYear;
    return 'All-Time';
  }, [filterType, selectedDate, selectedMonth, selectedYear]);

  const handleDeleteInward = async (id: number) => {
    if (confirm('Kya aap is inward entry ko delete karna chahte hain?')) {
      await db.inwardEntries.delete(id);
    }
  };

  const handleDeleteOutward = async (id: number) => {
    if (confirm('Kya aap is outward entry ko delete karna chahte hain?')) {
      await db.outwardEntries.delete(id);
    }
  };

  const handleExportExcel = async () => {
    setShowExportMenu(false);
    await exportToExcel(combinedEntries, itemMap, unitMap, filterLabel);
  };

  const handleExportCSV = () => {
    exportToCSV(combinedEntries, itemMap, unitMap, filterLabel);
    setShowExportMenu(false);
  };

  const handleExportPDF = () => {
    exportToPDF(combinedEntries, itemMap, unitMap, filterLabel);
    setShowExportMenu(false);
  };

  if (!items || !units || !inwardEntries || !outwardEntries) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 rounded-full border-4 border-primary/30 border-t-primary animate-spin" />
          <p className="text-outline font-body-sm text-body-sm">Loading history...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="animate-fade-in space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h2 className="font-headline-lg-mobile md:font-headline-lg text-headline-lg-mobile md:text-headline-lg text-on-surface flex items-center gap-2">
            <span className="material-symbols-outlined text-primary" style={{ fontVariationSettings: "'FILL' 1", fontSize: '32px' }}>history</span>
            Entry History
          </h2>
          <p className="font-body-md text-body-md text-on-surface-variant mt-1">Inward aur Outward ki poori history — ek jagah.</p>
        </div>

        {/* ── Export Button ──────────────────────────────────────────────────── */}
        <div className="relative" ref={exportRef}>
          <button
            onClick={() => setShowExportMenu(v => !v)}
            disabled={combinedEntries.length === 0}
            className="flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-semibold text-sm rounded-xl shadow-md hover:shadow-lg hover:-translate-y-0.5 transition-all disabled:opacity-40 disabled:cursor-not-allowed disabled:transform-none"
          >
            <span className="material-symbols-outlined text-[18px]" style={{ fontVariationSettings: "'FILL' 1" }}>download</span>
            Export
            <span className="material-symbols-outlined text-[16px]">{showExportMenu ? 'expand_less' : 'expand_more'}</span>
          </button>

          {showExportMenu && (
            <div className="absolute right-0 top-full mt-2 w-52 bg-white rounded-xl shadow-2xl border border-outline-variant/20 z-50 overflow-hidden animate-fade-in">
              <div className="px-3 py-2 bg-gray-50 border-b border-outline-variant/20">
                <p className="text-[10px] font-bold text-outline uppercase tracking-wider">Export Current View</p>
                <p className="text-[10px] text-outline-variant">{combinedEntries.length} entries</p>
              </div>
              <button
                onClick={handleExportExcel}
                className="w-full flex items-center gap-3 px-4 py-3 hover:bg-emerald-50 transition-colors text-left group"
              >
                <div className="w-8 h-8 rounded-lg bg-emerald-100 flex items-center justify-center group-hover:bg-emerald-200 transition-colors">
                  <span className="material-symbols-outlined text-emerald-600 text-[18px]" style={{ fontVariationSettings: "'FILL' 1" }}>table_view</span>
                </div>
                <div>
                  <p className="text-sm font-semibold text-on-surface">Export Excel (.xlsx)</p>
                  <p className="text-[10px] text-outline">Styled multi-sheet workbook</p>
                </div>
              </button>
              <button
                onClick={handleExportPDF}
                className="w-full flex items-center gap-3 px-4 py-3 hover:bg-red-50 transition-colors text-left group border-t border-outline-variant/10"
              >
                <div className="w-8 h-8 rounded-lg bg-red-100 flex items-center justify-center group-hover:bg-red-200 transition-colors">
                  <span className="material-symbols-outlined text-red-600 text-[18px]" style={{ fontVariationSettings: "'FILL' 1" }}>picture_as_pdf</span>
                </div>
                <div>
                  <p className="text-sm font-semibold text-on-surface">Export PDF (.pdf)</p>
                  <p className="text-[10px] text-outline">Executive landscape report</p>
                </div>
              </button>
              <button
                onClick={handleExportCSV}
                className="w-full flex items-center gap-3 px-4 py-3 hover:bg-slate-50 transition-colors text-left group border-t border-outline-variant/10"
              >
                <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center group-hover:bg-slate-200 transition-colors">
                  <span className="material-symbols-outlined text-slate-600 text-[18px]" style={{ fontVariationSettings: "'FILL' 1" }}>description</span>
                </div>
                <div>
                  <p className="text-sm font-semibold text-on-surface">Export Raw CSV</p>
                  <p className="text-[10px] text-outline">Plain comma-separated data</p>
                </div>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Summary Stats Row */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'Aaj Inward', value: stats.todayIn, icon: 'arrow_downward', color: 'text-emerald-600', bg: 'bg-emerald-50', border: 'border-emerald-200' },
          { label: 'Aaj Outward', value: stats.todayOut, icon: 'arrow_upward', color: 'text-violet-600', bg: 'bg-violet-50', border: 'border-violet-200' },
          { label: 'Is Mahine Inward', value: stats.monthIn, icon: 'calendar_month', color: 'text-blue-600', bg: 'bg-blue-50', border: 'border-blue-200' },
          { label: 'Is Mahine Outward', value: stats.monthOut, icon: 'calendar_month', color: 'text-orange-600', bg: 'bg-orange-50', border: 'border-orange-200' },
          { label: 'Total Inward', value: stats.totalIn, icon: 'inventory', color: 'text-teal-600', bg: 'bg-teal-50', border: 'border-teal-200' },
          { label: 'Total Outward', value: stats.totalOut, icon: 'local_shipping', color: 'text-red-600', bg: 'bg-red-50', border: 'border-red-200' },
        ].map((stat, idx) => (
          <div key={idx} className={`glass-card rounded-xl p-3 border ${stat.border} flex flex-col gap-1 hover:shadow-md transition-shadow`}>
            <div className="flex items-center gap-1.5">
              <span className={`material-symbols-outlined text-[14px] ${stat.color}`}>{stat.icon}</span>
              <p className="text-[10px] text-outline-variant font-semibold uppercase tracking-wider leading-tight">{stat.label}</p>
            </div>
            <p className={`font-data-mono font-bold text-2xl ${stat.color}`}>{stat.value}</p>
          </div>
        ))}
      </div>

      {/* Controls Panel */}
      <div className="glass-panel rounded-2xl p-4 md:p-5 shadow-sm space-y-4">

        {/* Row 1: Tabs + Search */}
        <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center justify-between">
          {/* Tab Switcher */}
          <div className="flex gap-1 bg-gray-100/80 rounded-xl p-1">
            {([
              { key: 'all', label: 'Sab', icon: 'list' },
              { key: 'inward', label: 'Inward', icon: 'arrow_downward' },
              { key: 'outward', label: 'Outward', icon: 'arrow_upward' },
            ] as { key: TabType; label: string; icon: string }[]).map(tab => (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold transition-all ${
                  activeTab === tab.key ? 'bg-white shadow text-primary' : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                <span className="material-symbols-outlined text-[14px]">{tab.icon}</span>
                {tab.label}
              </button>
            ))}
          </div>

          {/* Search */}
          <div className="relative flex-1 sm:max-w-xs">
            <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-outline text-[16px]">search</span>
            <input
              type="text"
              placeholder="Material, Lot, Firm name..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="glass-input w-full pl-9 pr-4 py-2.5 rounded-xl font-body-sm text-body-sm text-on-surface focus:outline-none"
            />
            {searchTerm && (
              <button
                onClick={() => setSearchTerm('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-outline hover:text-on-surface"
              >
                <span className="material-symbols-outlined text-[16px]">close</span>
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Date Filter */}
        <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center">
          {/* Filter Type Pills */}
          <div className="flex gap-1 bg-gray-100/80 rounded-xl p-1 flex-shrink-0">
            {([
              { key: 'daily', label: 'Daily' },
              { key: 'monthly', label: 'Monthly' },
              { key: 'yearly', label: 'Yearly' },
              { key: 'all', label: 'All Time' },
            ] as { key: FilterType; label: string }[]).map(f => (
              <button
                key={f.key}
                onClick={() => setFilterType(f.key)}
                className={`px-3 py-2 rounded-lg text-xs font-semibold transition-all ${
                  filterType === f.key ? 'bg-white shadow text-primary' : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {/* Date Input */}
          {filterType === 'daily' && (
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={selectedDate}
                onChange={e => setSelectedDate(e.target.value)}
                className="glass-input px-3 py-2 rounded-xl text-sm text-on-surface focus:outline-none"
              />
              <button
                onClick={() => setSelectedDate(format(today, 'yyyy-MM-dd'))}
                className="text-xs text-primary font-semibold px-3 py-2 rounded-lg bg-primary/10 hover:bg-primary/20 transition-colors"
              >
                Aaj
              </button>
            </div>
          )}
          {filterType === 'monthly' && (
            <div className="flex items-center gap-2">
              <input
                type="month"
                value={selectedMonth}
                onChange={e => setSelectedMonth(e.target.value)}
                className="glass-input px-3 py-2 rounded-xl text-sm text-on-surface focus:outline-none"
              />
              <button
                onClick={() => setSelectedMonth(format(today, 'yyyy-MM'))}
                className="text-xs text-primary font-semibold px-3 py-2 rounded-lg bg-primary/10 hover:bg-primary/20 transition-colors"
              >
                Is Mahine
              </button>
            </div>
          )}
          {filterType === 'yearly' && (
            <div className="flex items-center gap-2">
              <select
                value={selectedYear}
                onChange={e => setSelectedYear(e.target.value)}
                className="glass-input px-3 py-2 rounded-xl text-sm text-on-surface focus:outline-none appearance-none pr-8 bg-white/60"
              >
                {Array.from({ length: 6 }, (_, i) => String(today.getFullYear() - i)).map(yr => (
                  <option key={yr} value={yr}>{yr}</option>
                ))}
              </select>
              <button
                onClick={() => setSelectedYear(String(today.getFullYear()))}
                className="text-xs text-primary font-semibold px-3 py-2 rounded-lg bg-primary/10 hover:bg-primary/20 transition-colors"
              >
                Is Saal
              </button>
            </div>
          )}

          {/* Result count + Pending filter banner */}
          <div className="ml-auto flex items-center gap-2">
            {pendingOnly && (
              <button
                onClick={() => setSearchParams({})}
                className="flex items-center gap-1 text-xs font-bold bg-amber-100 text-amber-800 border border-amber-300 px-3 py-1.5 rounded-full hover:bg-amber-200 transition-colors"
              >
                ⏳ Pending Lot Applied Only
                <span className="material-symbols-outlined text-[14px]">close</span>
              </button>
            )}
            <span className="text-xs text-outline font-medium bg-gray-100 px-3 py-1.5 rounded-full">
              {combinedEntries.length} entries mili
            </span>
          </div>
        </div>
      </div>

      {/* Entries List */}
      {combinedEntries.length === 0 ? (
        <div className="glass-panel rounded-2xl p-12 text-center shadow-sm">
          <div className="w-16 h-16 rounded-full bg-gray-100 flex items-center justify-center mx-auto mb-4">
            <span className="material-symbols-outlined text-outline text-[32px]">search_off</span>
          </div>
          <h3 className="font-headline-md text-on-surface mb-2">Koi entry nahi mili</h3>
          <p className="font-body-sm text-body-sm text-outline">
            {filterType === 'daily' ? `${format(parseISO(selectedDate), 'dd MMM yyyy')} ki` :
              filterType === 'monthly' ? `${format(parseISO(selectedMonth + '-01'), 'MMMM yyyy')} ki` :
              filterType === 'yearly' ? `${selectedYear} ki` :
              'Selected filter me'} koi entry nahi hai.
          </p>
          <p className="text-xs text-outline mt-1 opacity-70">Filter ya search badlo.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {combinedEntries.slice(0, visibleLimit).map((entry, idx) => {
            const isOut = entry._type === 'OUTWARD';
            const raw = entry.raw;
            const item = itemMap.get((raw as any).itemId);
            const unitName = unitMap.get(raw.unitId) || '';
            const inwardRaw = !isOut ? (raw as InwardEntry) : null;
            const outwardRaw = isOut ? (raw as OutwardEntry) : null;

            // Delivery schedule info for outward
            const hasDeliveries = outwardRaw?.deliveries && outwardRaw.deliveries.length > 0;
            const finalSlot = outwardRaw?.deliveries?.find(d => d.isFinal);
            const finalDeliveryDate = finalSlot?.date || outwardRaw?.dateDelivered;

            return (
              <div
                key={`${entry._type}-${entry.id}-${idx}`}
                className={`glass-panel rounded-xl p-4 md:p-5 shadow-sm border-l-4 transition-all hover:shadow-md hover:-translate-y-[1px] group ${
                  isOut ? 'border-l-violet-500' : 'border-l-emerald-500'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-start gap-3 sm:gap-4">

                  {/* Type Badge */}
                  <div className={`flex-shrink-0 w-10 h-10 rounded-xl flex items-center justify-center shadow-sm ${
                    isOut ? 'bg-violet-100' : 'bg-emerald-100'
                  }`}>
                    <span className={`material-symbols-outlined text-[20px] ${isOut ? 'text-violet-600' : 'text-emerald-600'}`}
                      style={{ fontVariationSettings: "'FILL' 1" }}>
                      {isOut ? 'arrow_upward' : 'arrow_downward'}
                    </span>
                  </div>

                  {/* Main Info */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2 mb-1">
                      <div>
                        <span className={`inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full mb-1 ${
                          isOut ? 'bg-violet-100 text-violet-700' : 'bg-emerald-100 text-emerald-700'
                        }`}>
                          {isOut ? '▲ Outward' : '▼ Inward'}
                        </span>
                        <p className="font-headline-md text-on-surface text-[15px] font-semibold leading-tight">{item?.name || 'Unknown Item'}</p>
                      </div>
                      <div className="text-right flex-shrink-0">
                        <p className={`font-data-mono font-bold text-lg ${isOut ? 'text-violet-700' : 'text-emerald-700'}`}>
                          {isOut ? '-' : '+'}{raw.quantity} {unitName}
                        </p>
                        <p className="text-[11px] text-outline">{format(parseISO(entry.date), 'dd MMM yyyy')}</p>
                      </div>
                    </div>

                    {/* Details Row */}
                    <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2">
                      {(raw as any).lotNumber && (
                        <span className="flex items-center gap-1 text-xs text-outline">
                          <span className="material-symbols-outlined text-[12px]">tag</span>
                          Lot: <span className="font-semibold text-on-surface">{(raw as any).lotNumber}</span>
                        </span>
                      )}
                      {isOut && outwardRaw && (
                        <>
                          <span className="flex items-center gap-1 text-xs text-outline">
                            <span className="material-symbols-outlined text-[12px]">business</span>
                            Firm: <span className="font-semibold text-on-surface">{outwardRaw.firmName}</span>
                          </span>
                          {outwardRaw.hsnCode && (
                            <span className="flex items-center gap-1 text-xs text-outline">
                              <span className="material-symbols-outlined text-[12px]">qr_code</span>
                              HSN: <span className="font-mono font-semibold text-on-surface">{outwardRaw.hsnCode}</span>
                            </span>
                          )}
                          {outwardRaw.dateSold && (
                            <span className="flex items-center gap-1 text-xs text-outline">
                              <span className="material-symbols-outlined text-[12px]">gavel</span>
                              Sold: <span className="font-semibold text-on-surface">{format(parseISO(outwardRaw.dateSold), 'dd MMM yyyy')}</span>
                            </span>
                          )}
                          {(outwardRaw.rate || outwardRaw.totalAmount) && (
                            <span className="flex items-center gap-1 text-xs text-emerald-700 font-semibold">
                              <span className="material-symbols-outlined text-[12px]">currency_rupee</span>
                              {outwardRaw.totalAmount
                                ? `₹${Number(outwardRaw.totalAmount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
                                : `₹${Number(outwardRaw.rate).toLocaleString('en-IN')}/${unitName}`}
                            </span>
                          )}
                        </>
                      )}
                      {!isOut && inwardRaw && (
                        <>
                          {inwardRaw.machineType && (
                            <span className="flex items-center gap-1 text-xs text-outline">
                              <span className="material-symbols-outlined text-[12px]">precision_manufacturing</span>
                              <span className="font-semibold text-on-surface">{inwardRaw.machineType}</span>
                            </span>
                          )}
                          {inwardRaw.coverType && (
                            <span className="flex items-center gap-1 text-xs text-outline">
                              <span className="material-symbols-outlined text-[12px]">layers</span>
                              Cover: <span className="font-semibold text-on-surface">{inwardRaw.coverType}</span>
                            </span>
                          )}
                          {(inwardRaw.rcCount || inwardRaw.fcCount) && (
                            <span className="flex items-center gap-1 text-xs text-outline">
                              {inwardRaw.rcCount ? <span className="text-blue-700 font-bold">RC:{inwardRaw.rcCount}</span> : null}
                              {inwardRaw.fcCount ? <span className="text-purple-700 font-bold ml-1">FC:{inwardRaw.fcCount}</span> : null}
                            </span>
                          )}
                          {(inwardRaw.rate || inwardRaw.totalValue) && (
                            <span className="flex items-center gap-1 text-xs text-emerald-700 font-semibold">
                              <span className="material-symbols-outlined text-[12px]">currency_rupee</span>
                              {inwardRaw.totalValue
                                ? `₹${Number(inwardRaw.totalValue).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
                                : `₹${Number(inwardRaw.rate).toLocaleString('en-IN')}/${unitName}`}
                            </span>
                          )}
                        </>
                      )}
                    </div>

                    {/* ── Delivery Schedule (Outward only) ───────────────────── */}
                    {isOut && outwardRaw && (
                      <div className="mt-3 pt-3 border-t border-outline-variant/15">
                        <p className="text-[10px] font-bold text-outline uppercase tracking-wider mb-2 flex items-center gap-1.5">
                          <span className="material-symbols-outlined text-[12px]" style={{ fontVariationSettings: "'FILL' 1" }}>local_shipping</span>
                          Delivery Breakup
                          {hasDeliveries && (
                            <span className="bg-violet-100 text-violet-700 px-1.5 py-0.5 rounded-full text-[9px] font-bold">
                              {outwardRaw.deliveries!.length} date{outwardRaw.deliveries!.length > 1 ? 'en' : ''}
                            </span>
                          )}
                        </p>

                        {hasDeliveries ? (
                          <div className="flex flex-wrap gap-2">
                            {outwardRaw.deliveries!.map((d, di) => (
                              <div
                                key={di}
                                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                                  d.isFinal
                                    ? 'bg-emerald-100 border-emerald-300 text-emerald-800 shadow-sm'
                                    : 'bg-violet-50 border-violet-200 text-violet-700'
                                }`}
                              >
                                {/* Delivery number */}
                                <span className={`text-[9px] w-4 h-4 rounded-full flex items-center justify-center font-bold ${
                                  d.isFinal ? 'bg-emerald-600 text-white' : 'bg-violet-200 text-violet-800'
                                }`}>{di + 1}</span>
                                {d.isFinal && (
                                  <span className="material-symbols-outlined text-emerald-600 text-[12px]" style={{ fontVariationSettings: "'FILL' 1" }}>flag</span>
                                )}
                                <span className="font-data-mono">{formatDateSafe(d.date)}</span>
                                <span className="font-bold text-sm">{d.quantity} {unitName}</span>
                                {d.isFinal && (
                                  <span className="text-[9px] bg-emerald-600 text-white px-1.5 py-0.5 rounded-full font-bold tracking-wide">FINAL</span>
                                )}
                              </div>
                            ))}
                            {/* Total strip if more than 1 */}
                            {outwardRaw.deliveries!.length > 1 && (
                              <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold border bg-gray-100 border-gray-300 text-gray-700">
                                <span className="material-symbols-outlined text-[12px]" style={{ fontVariationSettings: "'FILL' 1" }}>sigma</span>
                                Total: {outwardRaw.quantity} {unitName}
                              </div>
                            )}
                          </div>
                        ) : (
                          // Old format — no deliveries array, just show dateDelivered
                          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border bg-emerald-100 border-emerald-300 text-emerald-800 w-fit">
                            <span className="material-symbols-outlined text-emerald-600 text-[12px]" style={{ fontVariationSettings: "'FILL' 1" }}>flag</span>
                            <span className="font-data-mono">{formatDateSafe(finalDeliveryDate)}</span>
                            <span className="font-bold">{outwardRaw.quantity} {unitName}</span>
                            <span className="text-[9px] bg-emerald-600 text-white px-1.5 py-0.5 rounded-full font-bold tracking-wide">FINAL</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex gap-2 opacity-80 group-hover:opacity-100 transition-opacity flex-shrink-0">
                    <button
                      onClick={() => {
                        setQrModalData({
                          type: entry._type,
                          lotNumber: (raw as any).lotNumber || `${entry._type}-${entry.id}`,
                          itemName: item?.name || 'Unknown Item',
                          quantity: raw.quantity,
                          unit: unitName,
                          date: entry.date,
                          firmName: outwardRaw?.firmName,
                          hsnCode: outwardRaw?.hsnCode,
                          rate: outwardRaw?.rate ?? inwardRaw?.rate,
                          totalAmount: outwardRaw?.totalAmount ?? inwardRaw?.totalValue,
                          deliveries: outwardRaw?.deliveries,
                        });
                      }}
                      className="p-2 text-outline hover:text-indigo-600 bg-white rounded-lg shadow-sm border border-outline-variant/30 transition-colors"
                      title={isOut ? 'Print Gate Pass / QR' : 'Print Lot QR Sticker'}
                    >
                      <span className="material-symbols-outlined text-[16px]">qr_code_2</span>
                    </button>
                    {isAdmin && (
                      <>
                        <button
                          onClick={() => {
                            const itemObj = itemMap.get((raw as any).itemId);
                            setEditingItem(itemObj || null);
                            if (isOut) setEditingOutwardEntry(raw as OutwardEntry);
                            else setEditingEntry(raw as InwardEntry);
                          }}
                          className="p-2 text-outline hover:text-primary bg-white rounded-lg shadow-sm border border-outline-variant/30 transition-colors"
                          title="Edit"
                        >
                          <span className="material-symbols-outlined text-[16px]">edit</span>
                        </button>
                        <button
                          onClick={() => {
                            if (isOut) handleDeleteOutward(entry.id!);
                            else handleDeleteInward(entry.id!);
                          }}
                          className="p-2 text-outline hover:text-error bg-white rounded-lg shadow-sm border border-outline-variant/30 transition-colors"
                          title="Delete"
                        >
                          <span className="material-symbols-outlined text-[16px]">delete</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {combinedEntries.length > visibleLimit && (
            <div className="flex items-center justify-center gap-3 pt-3">
              <button
                onClick={() => setVisibleLimit(l => l + 100)}
                className="px-4 py-2 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-bold hover:bg-indigo-100 transition-colors"
              >
                Load 100 More ({combinedEntries.length - visibleLimit} remaining)
              </button>
              <button
                onClick={() => setVisibleLimit(combinedEntries.length)}
                className="px-4 py-2 rounded-xl bg-white text-slate-600 border border-slate-200 text-xs font-semibold hover:bg-slate-50 transition-colors"
              >
                Show All ({combinedEntries.length})
              </button>
            </div>
          )}
        </div>
      )}

      {/* Edit Modals */}
      {editingEntry && editingItem && createPortal(
        <EditInwardModal
          entry={editingEntry}
          item={editingItem}
          onClose={() => { setEditingEntry(null); setEditingItem(null); }}
        />,
        document.body
      )}
      {editingOutwardEntry && editingItem && createPortal(
        <EditOutwardModal
          entry={editingOutwardEntry}
          item={editingItem}
          onClose={() => { setEditingOutwardEntry(null); setEditingItem(null); }}
        />,
        document.body
      )}
      {qrModalData && (
        <LotQRModal data={qrModalData} onClose={() => setQrModalData(null)} />
      )}

      {/* Close export menu on outside click */}
      {showExportMenu && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 40 }}
          onClick={() => setShowExportMenu(false)}
        />
      )}
    </div>
  );
}
