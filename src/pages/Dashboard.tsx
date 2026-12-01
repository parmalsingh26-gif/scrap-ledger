import { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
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

import { db, useLiveQuery, type Item, type InwardEntry, type OutwardEntry } from '../db/db';
import { cn } from '../lib/utils';
import { format, formatDistanceToNow } from 'date-fns';
import { WhatsAppReportGenerator } from '../components/WhatsAppReportGenerator';
import { useAuth } from '../components/AuthProvider';
import { EditInwardModal } from '../components/EditInwardModal';
import { EditOutwardModal } from '../components/EditOutwardModal';
import { ScrapChart } from '../components/ScrapChart';
import { CategoryBadge } from '../components/CategoryBadge';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts';

export function Dashboard() {
  const items = useLiveQuery(() => db.items.toArray());
  const categories = useLiveQuery(() => db.categories.toArray());
  const units = useLiveQuery(() => db.units.toArray());
  const inwardEntries = useLiveQuery(() => db.inwardEntries.toArray());
  const outwardEntries = useLiveQuery(() => db.outwardEntries.toArray());
  const balances = useLiveQuery(() => db.inventoryBalances.toArray());

  const [historyItem, setHistoryItem] = useState<Item | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  
  const { isAdmin, login } = useAuth();
  const [pinPrompt, setPinPrompt] = useState(false);
  const [pin, setPin] = useState('');
  
  const [editingEntry, setEditingEntry] = useState<InwardEntry | null>(null);
  const [editingOutwardEntry, setEditingOutwardEntry] = useState<OutwardEntry | null>(null);

  // Lock body scroll when history modal is open — keeps modal in viewport center
  useEffect(() => {
    if (historyItem) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => { document.body.style.overflow = ''; };
  }, [historyItem]);

  // ── ALL useMemo hooks MUST be before any early return ────────────────────
  const unitMap = useMemo(() => new Map((units || []).map(u => [u.id, u.name])), [units]);
  const catMap = useMemo(() => new Map((categories || []).map(c => [c.id, c])), [categories]);

  // Top 5 Materials by Inward quantity
  const topMaterials = useMemo(() => {
    if (!inwardEntries || !items) return [];
    const totals: Record<number, number> = {};
    inwardEntries.forEach(e => {
      totals[e.itemId] = (totals[e.itemId] || 0) + e.quantity;
    });
    return Object.entries(totals)
      .map(([id, qty]) => ({
        name: (items.find(i => i.id === Number(id))?.name || 'Unknown').substring(0, 18),
        qty: Math.round(qty * 10) / 10,
      }))
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 5);
  }, [inwardEntries, items]);

  // Negative balance items
  const negativeBalanceItems = useMemo(() => {
    if (!items || !inwardEntries || !outwardEntries) return [];
    const result: { itemName: string; balance: number; unit: string }[] = [];
    items.forEach(item => {
      const inByUnit: Record<number, number> = {};
      inwardEntries.filter(e => e.itemId === item.id).forEach(e => {
        inByUnit[e.unitId] = (inByUnit[e.unitId] || 0) + e.quantity;
      });
      const outByUnit: Record<number, number> = {};
      outwardEntries.filter(e => e.itemId === item.id).forEach(e => {
        outByUnit[e.unitId] = (outByUnit[e.unitId] || 0) + e.quantity;
      });
      Object.keys(outByUnit).forEach(uid => {
        const u = Number(uid);
        if (inByUnit[u] !== undefined) {
          const bal = (inByUnit[u] || 0) - (outByUnit[u] || 0);
          if (bal < 0) result.push({ itemName: item.name, balance: bal, unit: unitMap.get(u) || '' });
        }
      });
    });
    return result;
  }, [items, inwardEntries, outwardEntries, unitMap]);

  // Activity Feed — last 10 actions
  const activityFeed = useMemo(() => {
    if (!inwardEntries || !outwardEntries || !items) return [];
    const inActions = inwardEntries.map(e => ({
      type: 'INWARD' as const,
      id: e.id,
      itemName: items.find(i => i.id === e.itemId)?.name || 'Unknown',
      qty: e.quantity,
      unit: unitMap.get(e.unitId) || '',
      date: new Date(e.date),
      lot: e.lotNumber,
    }));
    const outActions = outwardEntries.map(e => ({
      type: 'OUTWARD' as const,
      id: e.id,
      itemName: items.find(i => i.id === e.itemId)?.name || 'Unknown',
      qty: e.quantity,
      unit: unitMap.get(e.unitId) || '',
      date: new Date(e.dateDelivered || e.dateSold),
      lot: e.lotNumber,
      firm: e.firmName,
    }));
    return [...inActions, ...outActions]
      .sort((a, b) => b.date.getTime() - a.date.getTime())
      .slice(0, 10);
  }, [inwardEntries, outwardEntries, items, unitMap]);
  // ─────────────────────────────────────────────────────────────────────────

  if (!items || !units || !inwardEntries || !outwardEntries || !balances || !categories) return null;

  const handleDeleteEntry = async (id: number) => {
    if (confirm('Are you sure you want to delete this inward entry?')) {
      try {
        await db.inwardEntries.delete(id);
      } catch(err) {
        alert('Failed to delete entry');
      }
    }
  };

  const handleDeleteOutwardEntry = async (id: number) => {
    if (confirm('Are you sure you want to delete this outward entry?')) {
      try {
        await db.outwardEntries.delete(id);
      } catch(err) {
        alert('Failed to delete entry');
      }
    }
  };

  const getHistory = (itemId: number) => {
    const inward = inwardEntries.filter(e => e.itemId === itemId).map(e => ({
      ...e,
      _type: 'INWARD' as const,
      timestamp: new Date(e.date || '1970-01-01').getTime()
    }));
    
    const outward = outwardEntries.filter(e => e.itemId === itemId).map(e => ({
      ...e,
      _type: 'OUTWARD' as const,
      // dateDelivered pe fallback — invalid date se NaN avoid karo
      timestamp: new Date(e.dateDelivered || e.dateSold || '1970-01-01').getTime()
    }));
    
    return [...inward, ...outward].sort((a, b) => b.timestamp - a.timestamp);
  };

  // Calculates automatic balance per unit (inward - outward) where unit exists in both.
  // Returns array like [{ unit: 'Nos', balance: 5 }, ...] or [] if no matching units.
  const calcAutoBalance = (
    itemInwards: typeof inwardEntries,
    itemOutwards: typeof outwardEntries
  ): { unit: string; balance: number }[] => {
    const inTotalsById: Record<number, number> = {};
    itemInwards.forEach(e => {
      inTotalsById[e.unitId] = (inTotalsById[e.unitId] || 0) + e.quantity;
    });
    const outTotalsById: Record<number, number> = {};
    itemOutwards.forEach(e => {
      outTotalsById[e.unitId] = (outTotalsById[e.unitId] || 0) + e.quantity;
    });

    const results: { unit: string; balance: number }[] = [];
    // Only compute for units present in BOTH inward AND outward
    Object.keys(inTotalsById).forEach(uidStr => {
      const uid = Number(uidStr);
      if (outTotalsById[uid] !== undefined) {
        const bal = inTotalsById[uid] - outTotalsById[uid];
        results.push({ unit: unitMap.get(uid) || String(uid), balance: bal });
      }
    });
    return results;
  };

  const exportToExcel = async () => {
    const workbook = new ExcelJS.Workbook();

    const calcOutAmt = (e: OutwardEntry) => {
      const base = (Number(e.rate) || 0) * (Number(e.quantity) || 0);
      const gst = base * ((Number(e.gstRate) || 0) / 100);
      const tcs = e.tcsApplied ? (base + gst) * 0.01 : 0;
      return Number(e.totalAmount) || (base + gst + tcs);
    };

    const sortedItems = [...items].sort((a, b) => a.name.localeCompare(b.name));
    const totalOutVal = outwardEntries.reduce((s, e) => s + calcOutAmt(e), 0);

    // 1. Executive Index Sheet
    const indexSheet = workbook.addWorksheet('Index', {
      views: [{ state: 'frozen', ySplit: 7 }],
    });
    const idxCols = 7;
    let r = addExcelBanner(
      indexSheet,
      'INVENTORY MASTER INDEX — SCRAP LEDGER',
      `${items.length} Materials • ${categories.length} Categories • Click any Material to jump to its detailed ledger`,
      idxCols
    );

    r = addExcelKpiStrip(indexSheet, r + 1, [
      { label: 'Total Materials', value: items.length, colorArgb: THEME.xl.navy, bgArgb: THEME.xl.zebra },
      { label: 'Categories', value: categories.length, colorArgb: THEME.xl.indigo, bgArgb: THEME.xl.totalBg },
      { label: 'Inward Entries', value: inwardEntries.length, colorArgb: THEME.xl.emerald, bgArgb: THEME.xl.emeraldSoft },
      { label: 'Outward Entries', value: outwardEntries.length, colorArgb: THEME.xl.rose, bgArgb: THEME.xl.roseSoft },
      { label: 'Outward Value (₹)', value: `₹${Math.round(totalOutVal).toLocaleString('en-IN')}`, colorArgb: THEME.xl.amber, bgArgb: THEME.xl.goldSoft },
    ]);

    const idxHdrRowIdx = r;
    const headerRow = indexSheet.getRow(idxHdrRowIdx);
    headerRow.values = ['S.No.', 'Material Name', 'Category', 'Total Inward', 'Total Outward', 'Net / Approx Balance', 'Ledger Link'];
    styleExcelHeaderRow(headerRow, THEME.xl.navy, idxCols);

    indexSheet.columns = [
      { width: 8 },
      { width: 34 },
      { width: 24 },
      { width: 24 },
      { width: 24 },
      { width: 24 },
      { width: 16 },
    ];

    // 2. Category Summary Sheet
    const catSheet = workbook.addWorksheet('Category Summary', {
      views: [{ state: 'frozen', ySplit: 4 }],
    });
    const catCols = 6;
    addExcelBanner(
      catSheet,
      'CATEGORY-WISE INVENTORY SUMMARY',
      `${categories.length} Material Categories • Unit-wise Totals & Realized Value`,
      catCols,
      THEME.xl.indigo
    );
    const cHdr = catSheet.getRow(4);
    cHdr.values = ['S.No.', 'Category', 'Materials', 'Total Inward', 'Total Outward', 'Outward Value (₹)'];
    styleExcelHeaderRow(cHdr, THEME.xl.indigo, catCols);

    const catStartR = 5;
    categories.forEach((cat, ci) => {
      const cItems = items.filter(i => i.categoryId === cat.id);
      const cItemIds = new Set(cItems.map(i => i.id));
      const cIn = inwardEntries.filter(e => cItemIds.has(e.itemId));
      const cOut = outwardEntries.filter(e => cItemIds.has(e.itemId));
      const cInStr = Array.from(new Set(cIn.map(e => e.unitId)))
        .map(uid => `${cIn.filter(e => e.unitId === uid).reduce((s, e) => s + e.quantity, 0).toFixed(2)} ${unitMap.get(uid)}`)
        .join(' | ') || '—';
      const cOutStr = Array.from(new Set(cOut.map(e => e.unitId)))
        .map(uid => `${cOut.filter(e => e.unitId === uid).reduce((s, e) => s + e.quantity, 0).toFixed(2)} ${unitMap.get(uid)}`)
        .join(' | ') || '—';
      const cVal = cOut.reduce((s, e) => s + calcOutAmt(e), 0);

      const cRow = catSheet.getRow(catStartR + ci);
      cRow.values = [ci + 1, cat.name, cItems.length, cInStr, cOutStr, cVal];
      styleExcelDataRow(cRow, ci, catCols, { centerCols: [1, 3], rightCols: [6], boldCols: [2, 6] });
      cRow.getCell(6).numFmt = '₹#,##0;(₹#,##0);"-"';
    });
    if (categories.length > 0) {
      const catLastR = catStartR + categories.length - 1;
      const cTot = catSheet.getRow(catLastR + 1);
      cTot.values = ['TOTAL', `${categories.length} Categories`, { formula: `SUM(C${catStartR}:C${catLastR})` }, '', '', { formula: `SUM(F${catStartR}:F${catLastR})` }];
      styleExcelTotalRow(cTot, catCols, [6]);
      cTot.getCell(6).numFmt = '₹#,##0';
    }
    catSheet.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + categories.length, column: catCols } };
    catSheet.columns = [{ width: 8 }, { width: 28 }, { width: 12 }, { width: 28 }, { width: 28 }, { width: 18 }];
    configureExcelPrint(catSheet, 'landscape', 4);

    // 3. Build Individual Material Sheets & Populate Index
    let sno = 1;
    const idxFirstDataRow = idxHdrRowIdx + 1;

    for (const item of sortedItems) {
      const cat = catMap.get(item.categoryId);
      const categoryName = cat ? cat.name : 'Unknown';

      const itemInwards = inwardEntries.filter(e => e.itemId === item.id);
      const itemOutwards = outwardEntries.filter(e => e.itemId === item.id);

      const inStr = Array.from(new Set(itemInwards.map(e => e.unitId)))
        .map(uid => `${itemInwards.filter(e => e.unitId === uid).reduce((sum, e) => sum + e.quantity, 0)} ${unitMap.get(uid)}`)
        .join(' | ');
      const outStr = Array.from(new Set(itemOutwards.map(e => e.unitId)))
        .map(uid => `${itemOutwards.filter(e => e.unitId === uid).reduce((sum, e) => sum + e.quantity, 0)} ${unitMap.get(uid)}`)
        .join(' | ');

      const balance = balances.find(b => b.itemId === item.id);
      const balanceStr = balance ? `${balance.approxBalance} ${unitMap.get(balance.unitId)}` : '—';

      const autoBalances = calcAutoBalance(itemInwards, itemOutwards);
      const autoBalStr = autoBalances.length > 0
        ? autoBalances.map(b => `${b.balance} ${b.unit}`).join(' | ')
        : '';
      const hasNeg = autoBalances.some(b => b.balance < 0);

      let safeSheetName = item.name.replace(/[\\/?*\[\]:]/g, '').trim().substring(0, 31).trim() || `Item_${sno}`;
      const existingNames = workbook.worksheets.map(ws => ws.name);
      if (existingNames.includes(safeSheetName)) {
        safeSheetName = safeSheetName.substring(0, 27) + `_${sno}`;
      }

      const rowIdx = idxFirstDataRow + (sno - 1);
      const indexBalStr = autoBalStr || balanceStr;
      const row = indexSheet.getRow(rowIdx);
      row.values = [sno, item.name, categoryName, inStr || '—', outStr || '—', indexBalStr, 'Open Ledger →'];
      styleExcelDataRow(row, sno - 1, idxCols, { centerCols: [1, 4, 5, 6, 7], boldCols: [2, 6] });

      // Hyperlinks on Material Name & Action
      row.getCell(2).value = { text: item.name, hyperlink: `#'${safeSheetName}'!A1`, tooltip: `Open ${item.name} ledger` };
      row.getCell(2).font = { name: 'Calibri', size: 10, color: { argb: THEME.xl.blue }, underline: true, bold: true };
      row.getCell(7).value = { text: 'Open Ledger →', hyperlink: `#'${safeSheetName}'!A1`, tooltip: `Open ${item.name} ledger` };
      row.getCell(7).font = { name: 'Calibri', size: 9.5, color: { argb: THEME.xl.indigo }, underline: true, bold: true };

      if (hasNeg) {
        row.getCell(6).fill = xlFill(THEME.xl.roseSoft);
        row.getCell(6).font = { name: 'Calibri', size: 10, bold: true, color: { argb: THEME.xl.rose } };
      } else if (autoBalances.length > 0) {
        row.getCell(6).fill = xlFill(THEME.xl.emeraldSoft);
        row.getCell(6).font = { name: 'Calibri', size: 10, bold: true, color: { argb: THEME.xl.emerald } };
      }
      sno++;

      // --- INDIVIDUAL ITEM SHEET ---
      const itemCols = 9;
      const itemSheet = workbook.addWorksheet(safeSheetName);

      // Row 1: Back to Index
      itemSheet.mergeCells(1, 1, 1, itemCols);
      const backCell = itemSheet.getCell(1, 1);
      backCell.value = { text: '⬅ Back to Master Index', hyperlink: `#'Index'!A1` };
      backCell.font = { name: 'Calibri', size: 10.5, color: { argb: THEME.xl.blue }, underline: true, bold: true };
      backCell.fill = xlFill(THEME.xl.slate100);
      backCell.alignment = { vertical: 'middle', indent: 1 };
      itemSheet.getRow(1).height = 22;

      // Row 2: Executive Title Banner
      itemSheet.mergeCells(2, 1, 2, itemCols);
      const itemTitle = itemSheet.getCell(2, 1);
      itemTitle.value = `MATERIAL LEDGER: ${item.name.toUpperCase()}`;
      itemTitle.font = { name: 'Calibri', size: 15, bold: true, color: { argb: THEME.xl.white } };
      itemTitle.fill = xlFill(THEME.xl.navy);
      itemTitle.alignment = { horizontal: 'center', vertical: 'middle' };
      itemTitle.border = { bottom: { style: 'medium', color: { argb: THEME.xl.gold } } };
      itemSheet.getRow(2).height = 32;

      // Row 3: Summary Strip
      itemSheet.mergeCells(3, 1, 3, itemCols);
      const summaryCell = itemSheet.getCell(3, 1);
      const summaryBalStr = autoBalStr
        ? `Calculated Balance: ${autoBalStr}  |  Manual Balance: ${balanceStr}`
        : `Approx Balance: ${balanceStr}`;
      summaryCell.value = `Category: ${categoryName}  •  Total Inward: ${inStr || '0'}  •  Total Outward: ${outStr || '0'}  •  ${summaryBalStr}`;
      summaryCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: THEME.xl.navy } };
      summaryCell.fill = xlFill(THEME.xl.totalBg);
      summaryCell.alignment = { horizontal: 'center', vertical: 'middle' };
      itemSheet.getRow(3).height = 24;

      let eHdrRowNum = 5;
      if (autoBalances.length > 0) {
        const balRow = itemSheet.getRow(5);
        balRow.values = ['', 'CALCULATED BALANCE (Inward − Outward)', ...autoBalances.map(b => `${b.balance} ${b.unit}`)];
        balRow.height = 22;
        balRow.getCell(2).font = { name: 'Calibri', size: 10, bold: true, color: { argb: THEME.xl.navy } };
        autoBalances.forEach((b, bi) => {
          const c = balRow.getCell(3 + bi);
          c.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: b.balance >= 0 ? THEME.xl.emerald : THEME.xl.rose } };
          c.fill = xlFill(b.balance >= 0 ? THEME.xl.emeraldSoft : THEME.xl.roseSoft);
          c.alignment = { vertical: 'middle', horizontal: 'center' };
        });
        eHdrRowNum = 7;
      }

      const eHeaderRow = itemSheet.getRow(eHdrRowNum);
      eHeaderRow.values = ['Date', 'Type', 'Quantity', 'Unit', 'Lot Number', 'Rate (₹)', 'Value (₹)', 'Details / Source', 'Firm / Buyer'];
      styleExcelHeaderRow(eHeaderRow, THEME.xl.navy, itemCols);

      itemSheet.columns = [
        { width: 18 }, { width: 12 }, { width: 13 }, { width: 9 }, { width: 18 },
        { width: 13 }, { width: 15 }, { width: 24 }, { width: 24 },
      ];

      const safeFmtDate = (d?: string) => {
        if (!d) return '—';
        const dt = new Date(d);
        return Number.isNaN(dt.getTime()) ? d : format(dt, 'dd-MMM-yyyy');
      };
      const allEntries = [
        ...itemInwards.map(e => ({ ...e, _type: 'INWARD' as const, ts: new Date(e.date || '1970-01-01').getTime(), dateStr: safeFmtDate(e.date) })),
        ...itemOutwards.map(e => {
          const dt = e.dateDelivered || e.dateSold;
          return { ...e, _type: 'OUTWARD' as const, ts: new Date(dt || '1970-01-01').getTime(), dateStr: safeFmtDate(dt) };
        }),
      ].sort((a, b) => a.ts - b.ts);

      allEntries.forEach((entry, idx) => {
        const isOutward = entry._type === 'OUTWARD';
        const qtyStr = isOutward ? `-${entry.quantity}` : `+${entry.quantity}`;
        const unitName = unitMap.get(entry.unitId) || '';
        const lotNumber = (entry as any).lotNumber || '—';
        const rate = Number((entry as any).rate) || 0;
        const val = isOutward
          ? calcOutAmt(entry as OutwardEntry)
          : (Number((entry as InwardEntry).totalValue) || rate * (Number(entry.quantity) || 0));
        const details = isOutward ? '—' : `${(entry as any).machineType || ''} ${(entry as any).coverType || ''}`.trim() || '—';
        const firm = isOutward ? (entry as any).firmName || '—' : '—';

        const row = itemSheet.getRow(eHdrRowNum + 1 + idx);
        row.values = [entry.dateStr, entry._type, qtyStr, unitName, lotNumber, rate, val, details, firm];
        styleExcelDataRow(row, idx, itemCols, {
          centerCols: [1, 2, 3, 4, 5],
          rightCols: [6, 7],
          boldCols: [2, 3, 7],
        });
        row.getCell(2).fill = xlFill(isOutward ? THEME.xl.roseSoft : THEME.xl.emeraldSoft);
        row.getCell(2).font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: isOutward ? THEME.xl.rose : THEME.xl.emerald } };
        row.getCell(3).font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: isOutward ? THEME.xl.rose : THEME.xl.emerald } };
        row.getCell(6).numFmt = '₹#,##0.00;(₹#,##0.00);"-"';
        row.getCell(7).numFmt = '₹#,##0.00;(₹#,##0.00);"-"';
      });

      if (allEntries.length === 0) {
        const emptyRow = itemSheet.getRow(eHdrRowNum + 1);
        emptyRow.values = ['No inward or outward entries recorded for this material yet.'];
        itemSheet.mergeCells(emptyRow.number, 1, emptyRow.number, itemCols);
        emptyRow.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
        emptyRow.getCell(1).font = { name: 'Calibri', italic: true, color: { argb: THEME.xl.slate500 } };
      } else {
        itemSheet.autoFilter = { from: { row: eHdrRowNum, column: 1 }, to: { row: eHdrRowNum + allEntries.length, column: itemCols } };
      }

      itemSheet.views = [{ state: 'frozen', ySplit: eHdrRowNum }];
      configureExcelPrint(itemSheet, 'landscape', eHdrRowNum);
    }

    indexSheet.autoFilter = { from: { row: idxHdrRowIdx, column: 1 }, to: { row: idxHdrRowIdx + sortedItems.length, column: idxCols } };
    configureExcelPrint(indexSheet, 'landscape', idxHdrRowIdx);

    await downloadWorkbook(workbook, `Scrap_Ledger_Master_${todaySlug()}.xlsx`);
  };

  const exportToPDF = () => {
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const calcOutAmt = (e: OutwardEntry) => {
      const base = (Number(e.rate) || 0) * (Number(e.quantity) || 0);
      const gst = base * ((Number(e.gstRate) || 0) / 100);
      const tcs = e.tcsApplied ? (base + gst) * 0.01 : 0;
      return Number(e.totalAmount) || (base + gst + tcs);
    };

    const sortedItems = [...items].sort((a, b) => a.name.localeCompare(b.name));
    const totalOutVal = outwardEntries.reduce((s, e) => s + calcOutAmt(e), 0);

    let y = drawPdfHeader(
      doc,
      'INVENTORY MASTER LEDGER — STOCK POSITION',
      `Real-Time Material Inventory Summary • ${items.length} Materials across ${categories.length} Categories`,
      'MASTER LEDGER'
    );

    y = drawPdfKpiCards(doc, y, [
      { label: 'Active Materials', value: String(items.length), sub: `${categories.length} Categories`, accent: THEME.pdf.navy },
      { label: 'Total Inward', value: totalInwardStr, sub: `${inwardEntries.length} receipt entries`, accent: THEME.pdf.emerald },
      { label: 'Total Outward', value: totalOutwardStr, sub: `${outwardEntries.length} dispatch entries`, accent: THEME.pdf.amber },
      { label: 'Outward Value', value: fmtINR(totalOutVal), sub: 'Recorded auction / sale value', accent: THEME.pdf.indigo },
    ]);

    const body = sortedItems.map((item, i) => {
      const cat = catMap.get(item.categoryId)?.name || 'Unknown';
      const itemIn = inwardEntries.filter(e => e.itemId === item.id);
      const itemOut = outwardEntries.filter(e => e.itemId === item.id);
      const inStr = Array.from(new Set(itemIn.map(e => e.unitId)))
        .map(uid => `${itemIn.filter(e => e.unitId === uid).reduce((s, e) => s + e.quantity, 0)} ${unitMap.get(uid)}`)
        .join(' | ') || '—';
      const outStr = Array.from(new Set(itemOut.map(e => e.unitId)))
        .map(uid => `${itemOut.filter(e => e.unitId === uid).reduce((s, e) => s + e.quantity, 0)} ${unitMap.get(uid)}`)
        .join(' | ') || '—';
      const autoBals = calcAutoBalance(itemIn, itemOut);
      const manual = balances.find(b => b.itemId === item.id);
      const balStr = autoBals.length > 0
        ? autoBals.map(b => `${b.balance} ${b.unit}`).join(' | ')
        : manual ? `${manual.approxBalance} ${unitMap.get(manual.unitId)}` : '—';
      return [String(i + 1), item.name, cat, inStr, outStr, balStr, `${itemIn.length} / ${itemOut.length}`];
    });

    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, bottom: 14 },
      head: [['#', 'Material Name', 'Category', 'Total Inward', 'Total Outward', 'Net / Approx Balance', 'In / Out']],
      body,
      styles: { fontSize: 7.8, cellPadding: 2.2, lineColor: THEME.pdf.slate200, lineWidth: 0.15, valign: 'middle' },
      headStyles: { fillColor: THEME.pdf.navy, textColor: THEME.pdf.white, fontStyle: 'bold', halign: 'center' },
      alternateRowStyles: { fillColor: THEME.pdf.zebra },
      columnStyles: {
        0: { halign: 'center', cellWidth: 10 },
        1: { fontStyle: 'bold', cellWidth: 62 },
        2: { cellWidth: 44 },
        3: { halign: 'right', cellWidth: 44 },
        4: { halign: 'right', cellWidth: 44 },
        5: { halign: 'right', fontStyle: 'bold', cellWidth: 46 },
        6: { halign: 'center', cellWidth: 22 },
      },
      didParseCell: (hookData) => {
        if (hookData.section === 'body' && hookData.column.index === 5) {
          const t = String(hookData.cell.raw || '');
          if (t.includes('-')) {
            hookData.cell.styles.fillColor = THEME.pdf.roseBg;
            hookData.cell.styles.textColor = THEME.pdf.rose;
          } else if (t !== '—') {
            hookData.cell.styles.fillColor = THEME.pdf.emeraldBg;
            hookData.cell.styles.textColor = THEME.pdf.emerald;
          }
        }
      },
    });

    stampPdfFooters(doc, 'Inventory Master Ledger • Bhavnagar Workshop (Indian Railways)');
    doc.save(`Scrap_Ledger_Master_${todaySlug()}.pdf`);
  };
  
  const handlePinSubmit = (e: any) => {
    e.preventDefault();
    if(login(pin)) {
       setPinPrompt(false);
       setPin('');
    } else {
       alert("Incorrect PIN");
       setPin('');
    }
  };

  // ── Unit-wise totals for Dashboard KPI (correct representation) ──
  // Mixed units ko directly add karna galat hai, isliye unit-wise dikhao
  const inwardTotalsByUnit: Record<string, number> = {};
  const outwardTotalsByUnit: Record<string, number> = {};
  inwardEntries.forEach(e => {
    const u = unitMap.get(e.unitId) || 'Unknown';
    inwardTotalsByUnit[u] = (inwardTotalsByUnit[u] || 0) + e.quantity;
  });
  outwardEntries.forEach(e => {
    const u = unitMap.get(e.unitId) || 'Unknown';
    outwardTotalsByUnit[u] = (outwardTotalsByUnit[u] || 0) + e.quantity;
  });
  const totalInwardStr = Object.entries(inwardTotalsByUnit).map(([u, v]) => `${v.toFixed(1)} ${u}`).join(' + ') || '0';
  const totalOutwardStr = Object.entries(outwardTotalsByUnit).map(([u, v]) => `${v.toFixed(1)} ${u}`).join(' + ') || '0';

  return (
    <div className="animate-fade-in space-y-6">
      {/* Page Header — Title left, Actions right */}
      <div className="flex flex-col sm:flex-row justify-between items-center gap-3">
        <div className="flex-1">
          <h2 className="font-headline-lg-mobile md:font-headline-lg text-headline-lg-mobile md:text-headline-lg text-on-surface">The Ledger</h2>
          <p className="font-body-md text-body-md text-on-surface-variant mt-0.5">Real-time overview of industrial materials.</p>
        </div>
        <div className="flex gap-2 items-center flex-shrink-0">
          <div className="relative">
            <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-outline text-[16px]">search</span>
            <input
              type="text"
              placeholder="Search..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-8 pr-3 py-2 w-36 bg-white/60 border border-outline-variant/30 rounded-lg font-body-sm text-body-sm focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary/40 transition-all"
            />
          </div>
          <button onClick={exportToExcel} className="flex items-center gap-1.5 px-3 py-2 bg-gradient-to-r from-emerald-500 to-emerald-600 rounded-lg shadow-sm hover:shadow-md hover:from-emerald-600 hover:to-emerald-700 transition-all text-white text-sm font-medium whitespace-nowrap">
            <span className="material-symbols-outlined text-[16px]">table_view</span>
            Excel
          </button>
          <button onClick={exportToPDF} className="flex items-center gap-1.5 px-3 py-2 bg-gradient-to-r from-rose-500 to-rose-600 rounded-lg shadow-sm hover:shadow-md hover:from-rose-600 hover:to-rose-700 transition-all text-white text-sm font-medium whitespace-nowrap">
            <span className="material-symbols-outlined text-[16px]">picture_as_pdf</span>
            PDF
          </button>
        </div>
      </div>

      {/* Stats + WhatsApp — 3 columns in one row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Total Inward */}
        <div className="glass-card rounded-xl p-4 relative overflow-hidden group hover:shadow-lg transition-shadow duration-300 flex flex-col justify-between">
          <div className="absolute top-0 right-0 w-20 h-20 bg-tertiary-container/10 rounded-full blur-2xl -mr-4 -mt-4"></div>
          <div className="flex justify-between items-start relative z-10">
            <div>
              <p className="font-label-md text-label-md text-on-surface-variant uppercase tracking-wider text-[11px]">Total Inward</p>
              <h3 className="font-display-lg text-display-lg text-on-surface mt-1 text-lg leading-tight break-all">{totalInwardStr}</h3>
            </div>
            <div className="w-8 h-8 rounded-full bg-tertiary-container/20 flex items-center justify-center text-tertiary">
              <span className="material-symbols-outlined text-[18px]" style={{ fontVariationSettings: "'FILL' 1" }}>arrow_downward</span>
            </div>
          </div>
          <div className="mt-6 h-8 flex items-end gap-0.5 relative z-10 opacity-60">
            <div className="flex-1 bg-tertiary/20 h-1/4 rounded-t-sm"></div>
            <div className="flex-1 bg-tertiary/30 h-2/4 rounded-t-sm"></div>
            <div className="flex-1 bg-tertiary/40 h-1/3 rounded-t-sm"></div>
            <div className="flex-1 bg-tertiary/50 h-3/4 rounded-t-sm"></div>
            <div className="flex-1 bg-tertiary/60 h-2/3 rounded-t-sm"></div>
            <div className="flex-1 bg-tertiary h-full rounded-t-sm"></div>
          </div>
        </div>

        {/* Total Outward */}
        <div className="glass-card rounded-xl p-4 relative overflow-hidden group hover:shadow-lg transition-shadow duration-300 flex flex-col justify-between">
          <div className="absolute top-0 right-0 w-20 h-20 bg-secondary-container/10 rounded-full blur-2xl -mr-4 -mt-4"></div>
          <div className="flex justify-between items-start relative z-10">
            <div>
              <p className="font-label-md text-label-md text-on-surface-variant uppercase tracking-wider text-[11px]">Total Outward</p>
              <h3 className="font-display-lg text-display-lg text-on-surface mt-1 text-lg leading-tight break-all">{totalOutwardStr}</h3>
            </div>
            <div className="w-8 h-8 rounded-full bg-secondary-container/20 flex items-center justify-center text-secondary">
              <span className="material-symbols-outlined text-[18px]" style={{ fontVariationSettings: "'FILL' 1" }}>arrow_upward</span>
            </div>
          </div>
          <div className="mt-6 h-8 flex items-end gap-0.5 relative z-10 opacity-60">
            <div className="flex-1 bg-secondary/80 h-full rounded-t-sm"></div>
            <div className="flex-1 bg-secondary/60 h-3/4 rounded-t-sm"></div>
            <div className="flex-1 bg-secondary/50 h-2/3 rounded-t-sm"></div>
            <div className="flex-1 bg-secondary/30 h-1/3 rounded-t-sm"></div>
            <div className="flex-1 bg-secondary/40 h-2/4 rounded-t-sm"></div>
            <div className="flex-1 bg-secondary/20 h-1/4 rounded-t-sm"></div>
          </div>
        </div>

        {/* WhatsApp card — 3rd column */}
        <div className="col-span-1">
          <WhatsAppReportGenerator />
        </div>
      </div>

      <ScrapChart />

      {/* ── Negative Balance Alert ─────────────────────────────────────── */}
      {negativeBalanceItems.length > 0 && (
        <div className="flex items-start gap-3 p-4 bg-red-50 border border-red-200 rounded-xl">
          <span className="material-symbols-outlined text-red-600 text-[22px] flex-shrink-0 mt-0.5" style={{ fontVariationSettings: "'FILL' 1" }}>warning</span>
          <div>
            <p className="text-sm font-bold text-red-700">⚠️ {negativeBalanceItems.length} item{negativeBalanceItems.length > 1 ? 's mein' : ' mein'} stock negative hai!</p>
            <div className="flex flex-wrap gap-2 mt-2">
              {negativeBalanceItems.map((item, idx) => (
                <span key={idx} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-100 border border-red-200 text-red-800 text-xs font-semibold">
                  <span className="material-symbols-outlined text-[12px]">arrow_downward</span>
                  {item.itemName}: <span className="font-mono font-bold ml-1">{item.balance} {item.unit}</span>
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ── Top Materials + Activity Feed ──────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

        {/* Top Materials Chart */}
        <div className="glass-panel rounded-xl shadow-sm p-5">
          <h3 className="font-headline-md text-headline-md text-on-surface flex items-center gap-2 mb-4">
            <span className="material-symbols-outlined text-primary text-[20px]" style={{ fontVariationSettings: "'FILL' 1" }}>bar_chart</span>
            Top 5 Materials (Inward)
          </h3>
          {topMaterials.length > 0 ? (
            <div className="h-52">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topMaterials} layout="vertical" margin={{ top: 0, right: 20, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#E5E7EB" opacity={0.5} />
                  <XAxis type="number" axisLine={false} tickLine={false} tick={{ fontSize: 11, fill: '#737686' }} />
                  <YAxis type="category" dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 11, fill: '#374151' }} width={110} />
                  <Tooltip
                    contentStyle={{ borderRadius: '10px', border: '1px solid #E5E7EB', fontSize: '12px', fontFamily: 'Plus Jakarta Sans' }}
                    formatter={(val: any) => [`${val} units`, 'Inward Qty']}
                  />
                  <Bar dataKey="qty" radius={[0, 6, 6, 0]}>
                    {topMaterials.map((_, index) => (
                      <Cell key={index} fill={['#007d55','#4b41e1','#f59e0b','#ef4444','#8b5cf6'][index % 5]} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-52 flex items-center justify-center text-outline text-sm">Koi inward data nahi</div>
          )}
        </div>

        {/* Activity Feed */}
        <div className="glass-panel rounded-xl shadow-sm p-5">
          <h3 className="font-headline-md text-headline-md text-on-surface flex items-center gap-2 mb-4">
            <span className="material-symbols-outlined text-secondary text-[20px]" style={{ fontVariationSettings: "'FILL' 1" }}>rss_feed</span>
            Live Activity Feed
          </h3>
          <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
            {activityFeed.length === 0 && (
              <div className="text-center text-outline text-sm py-8">Koi activity nahi</div>
            )}
            {activityFeed.map((action, idx) => (
              <div key={idx} className={`flex items-center gap-3 p-2.5 rounded-xl border transition-colors hover:bg-white/50 ${
                action.type === 'INWARD' ? 'border-emerald-100 bg-emerald-50/50' : 'border-violet-100 bg-violet-50/50'
              }`}>
                <div className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 ${
                  action.type === 'INWARD' ? 'bg-emerald-100' : 'bg-violet-100'
                }`}>
                  <span className={`material-symbols-outlined text-[14px] ${
                    action.type === 'INWARD' ? 'text-emerald-600' : 'text-violet-600'
                  }`}>{action.type === 'INWARD' ? 'arrow_downward' : 'arrow_upward'}</span>
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-semibold text-on-surface truncate">{action.itemName}</p>
                  <p className="text-[10px] text-outline">
                    <span className={`font-bold ${
                      action.type === 'INWARD' ? 'text-emerald-700' : 'text-violet-700'
                    }`}>{action.type === 'INWARD' ? '+' : '-'}{action.qty} {action.unit}</span>
                    {action.type === 'OUTWARD' && (action as any).firm ? ` → ${(action as any).firm}` : ''}
                  </p>
                </div>
                <div className="text-right flex-shrink-0">
                  <p className="text-[10px] text-outline">{format(action.date, 'dd MMM')}</p>
                  {action.lot && <p className="text-[9px] text-outline-variant font-mono">{action.lot}</p>}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>


      {/* Main Data Table Section */}
      <div className="glass-panel rounded-xl overflow-hidden shadow-sm">
        <div className="px-6 py-4 border-b border-outline-variant/20 flex justify-between items-center bg-white/40">
          <h3 className="font-headline-md text-headline-md text-on-surface">Active Inventory Ledger</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-outline-variant/20 bg-surface-variant/30">
                <th className="px-6 py-4 font-label-md text-label-md text-on-surface-variant font-semibold">Item & Category</th>
                <th className="px-6 py-4 font-label-md text-label-md text-on-surface-variant font-semibold">Total Inward</th>
                <th className="px-6 py-4 font-label-md text-label-md text-on-surface-variant font-semibold">Total Outward</th>
                <th className="px-6 py-4 font-label-md text-label-md text-on-surface-variant font-semibold">Approx Balance</th>
                <th className="px-6 py-4 font-label-md text-label-md text-on-surface-variant font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="font-body-sm text-body-sm">
              {items
                .filter(a => a.name.toLowerCase().includes(searchTerm.toLowerCase()) || catMap.get(a.categoryId)?.name.toLowerCase().includes(searchTerm.toLowerCase()))
                .sort((a,b) => a.name.localeCompare(b.name))
                .map(item => {
                const itemInwards = inwardEntries.filter(e => e.itemId === item.id);
                const itemOutwards = outwardEntries.filter(e => e.itemId === item.id);
                
                const inTotals: Record<string, number> = {};
                itemInwards.forEach(e => {
                  const u = unitMap.get(e.unitId) || 'Unknown';
                  inTotals[u] = (inTotals[u] || 0) + e.quantity;
                });
                
                const outTotals: Record<string, number> = {};
                itemOutwards.forEach(e => {
                  const u = unitMap.get(e.unitId) || 'Unknown';
                  outTotals[u] = (outTotals[u] || 0) + e.quantity;
                });

                // RC/FC breakdown for cover items
                const isCoverItem = item.name.toLowerCase().includes('cover');
                const inRC = isCoverItem ? itemInwards.reduce((s, e) => s + ((e as any).rcCount || 0), 0) : 0;
                const inFC = isCoverItem ? itemInwards.reduce((s, e) => s + ((e as any).fcCount || 0), 0) : 0;
                const outRC = isCoverItem ? itemOutwards.reduce((s, e) => s + ((e as any).rcCount || 0), 0) : 0;
                const outFC = isCoverItem ? itemOutwards.reduce((s, e) => s + ((e as any).fcCount || 0), 0) : 0;

                // Auto balance: inward - outward, only for matching units
                const itemAutoBalances = calcAutoBalance(itemInwards, itemOutwards);

                const balanceRecord = balances.find(b => b.itemId === item.id);
                const cat = catMap.get(item.categoryId);
                const shortCode = item.name.substring(0, 2).toUpperCase();

                return (
                  <tr key={item.id} className="border-b border-outline-variant/10 hover:bg-white/60 hover:shadow-[0_2px_8px_-2px_rgba(0,0,0,0.05)] hover:scale-[1.002] transition-all duration-200 group cursor-pointer">
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-4">
                        <div className="w-10 h-10 rounded-xl bg-surface-container flex items-center justify-center shadow-sm border border-outline-variant/30 flex-shrink-0">
                          <span className="material-symbols-outlined text-outline-variant text-[20px]">category</span>
                        </div>
                        <div className="flex flex-col items-start gap-1.5">
                          <p className="font-headline-md text-on-surface text-[15px]">{item.name}</p>
                          {cat && <CategoryBadge category={cat} />}
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      {Object.entries(inTotals).length === 0 ? <span className="text-outline">-</span> : 
                        <div className="flex flex-col gap-1">
                          {Object.entries(inTotals).map(([u, val]) => (
                            <div key={u} className="flex flex-col">
                              <span className="font-data-mono font-medium text-on-surface">{val} {u}</span>
                              <span className="text-tertiary text-xs flex items-center"><span className="material-symbols-outlined text-[12px] mr-0.5">arrow_downward</span> IN</span>
                            </div>
                          ))}
                          {/* RC/FC breakdown for cover items */}
                          {isCoverItem && (inRC > 0 || inFC > 0) && (
                            <div className="mt-1 p-1.5 bg-blue-50 border border-blue-100 rounded-lg text-[11px]">
                              {inRC > 0 && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-blue-500 inline-block"></span><span className="text-blue-700 font-semibold">RC: {inRC} Nos</span></div>}
                              {inFC > 0 && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-purple-500 inline-block"></span><span className="text-purple-700 font-semibold">FC: {inFC} Nos</span></div>}
                              {inRC > 0 && inFC > 0 && <div className="text-gray-500 font-medium border-t border-blue-100 pt-0.5 mt-0.5">Total: {inRC + inFC} Nos</div>}
                            </div>
                          )}
                        </div>
                      }
                    </td>
                    <td className="px-6 py-4">
                      {Object.entries(outTotals).length === 0 ? <span className="text-outline">-</span> : 
                        <div className="flex flex-col gap-1">
                          {Object.entries(outTotals).map(([u, val]) => (
                            <div key={u} className="flex flex-col">
                              <span className="font-data-mono font-medium text-on-surface">{val} {u}</span>
                              <span className="text-secondary text-xs flex items-center"><span className="material-symbols-outlined text-[12px] mr-0.5">arrow_upward</span> OUT</span>
                            </div>
                          ))}
                          {/* RC/FC breakdown for cover items outward */}
                          {isCoverItem && (outRC > 0 || outFC > 0) && (
                            <div className="mt-1 p-1.5 bg-orange-50 border border-orange-100 rounded-lg text-[11px]">
                              {outRC > 0 && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-blue-500 inline-block"></span><span className="text-blue-700 font-semibold">RC: {outRC} Nos</span></div>}
                              {outFC > 0 && <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-purple-500 inline-block"></span><span className="text-purple-700 font-semibold">FC: {outFC} Nos</span></div>}
                              {outRC > 0 && outFC > 0 && <div className="text-gray-500 font-medium border-t border-orange-100 pt-0.5 mt-0.5">Total: {outRC + outFC} Nos</div>}
                            </div>
                          )}
                        </div>
                      }
                    </td>
                    <td className="px-6 py-4">
                      {/* Auto-calculated balance — always visible (units must match) */}
                      {itemAutoBalances.length > 0 && (
                        <div className="mb-2 flex flex-col gap-1">
                          {itemAutoBalances.map(b => (
                            <div key={b.unit} className="flex items-center gap-1.5">
                              <span className={`font-data-mono font-bold text-sm ${
                                b.balance >= 0 ? 'text-emerald-600' : 'text-red-600'
                              }`}>
                                {b.balance >= 0 ? '+' : ''}{b.balance} {b.unit}
                              </span>
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">AUTO</span>
                            </div>
                          ))}
                        </div>
                      )}
                      {isAdmin ? (
                         <BalanceInput 
                           item={item} 
                           initialBalance={balanceRecord?.approxBalance} 
                           initialUnitId={balanceRecord?.unitId}
                           units={units}
                         />
                      ) : (
                         <div 
                           className="flex items-center space-x-2 filter blur-[2px] opacity-70 cursor-pointer select-none"
                           onClick={() => setPinPrompt(true)}
                           title="Click to unlock"
                         >
                           <input type="number" disabled className="glass-input w-20 text-sm rounded py-1 px-2" value={balanceRecord ? balanceRecord.approxBalance : ''} />
                           <select disabled className="glass-input w-20 text-sm rounded py-1 px-2 bg-surface-container-lowest">
                              <option>{balanceRecord ? unitMap.get(balanceRecord.unitId) : 'Unit'}</option>
                           </select>
                         </div>
                      )}
                    </td>
                    <td className="px-6 py-4 text-right">
                      <div className="flex justify-end gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button 
                          onClick={() => setHistoryItem(item)}
                          className="p-1.5 text-outline hover:text-primary bg-white rounded shadow-sm border border-outline-variant/30" title="History"
                        >
                          <span className="material-symbols-outlined text-[18px]">history</span>
                        </button>
                        <button className="p-1.5 text-outline hover:text-error bg-white rounded shadow-sm border border-outline-variant/30" title="Lock" onClick={() => setPinPrompt(true)}>
                          <span className="material-symbols-outlined text-[18px]">{isAdmin ? 'lock_open' : 'lock'}</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      
      {/* PIN Prompt Modal */}
      {pinPrompt && !isAdmin && createPortal(
         <div style={{ position: 'fixed', inset: 0, width: '100vw', height: '100vh', zIndex: 99999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px', backgroundColor: 'rgba(15, 23, 42, 0.45)', backdropFilter: 'blur(4px)' }}>
            <div className="glass-card rounded-2xl p-8 max-w-sm w-full text-center flex flex-col items-center relative">
               <button onClick={() => setPinPrompt(false)} className="absolute top-4 right-4 text-outline hover:text-on-surface">
                  <span className="material-symbols-outlined">close</span>
               </button>
               <div className="w-16 h-16 bg-error-container rounded-full flex items-center justify-center mb-6">
                 <span className="material-symbols-outlined text-error" style={{ fontSize: '32px', fontVariationSettings: "'FILL' 1" }}>lock</span>
               </div>
               <h3 className="font-headline-lg text-headline-lg text-on-surface mb-2">Admin Unlock</h3>
               <p className="font-body-md text-body-md text-on-surface-variant mb-6">Enter PIN to edit manual balances.</p>
               <form onSubmit={handlePinSubmit} className="space-y-4 w-full">
                  <input
                     type="password"
                     maxLength={4}
                     value={pin}
                     onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                     className="glass-input w-full text-center tracking-widest text-2xl py-3 rounded-lg focus:outline-none"
                     placeholder="••••"
                     autoFocus
                  />
                  <button type="submit" className="w-full bg-gradient-to-r from-primary-container to-secondary-container text-white font-label-md text-label-md py-3 rounded-lg shadow-md hover:shadow-lg transition-all">
                     Unlock
                  </button>
               </form>
            </div>
         </div>,
         document.body
      )}

      {historyItem && createPortal(
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 99999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
        >
          {/* Backdrop */}
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: 'rgba(0,0,0,0.45)',
              backdropFilter: 'blur(4px)',
            }}
            onClick={() => setHistoryItem(null)}
          />
          {/* Modal Box */}
          <div style={{
            position: 'relative',
            width: '100%',
            maxWidth: '600px',
            maxHeight: '88vh',
            background: 'rgba(255,255,255,0.97)',
            borderRadius: '20px',
            boxShadow: '0 25px 60px rgba(0,0,0,0.25)',
            border: '1px solid rgba(255,255,255,0.4)',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}>
            <div className="px-6 py-4 border-b border-outline-variant/20 flex justify-between items-center bg-surface/50">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-primary/20 flex items-center justify-center border border-primary/30">
                  <span className="material-symbols-outlined text-primary">history</span>
                </div>
                <div>
                  <h3 className="font-headline-md text-[18px] font-bold text-on-surface leading-tight">{historyItem.name}</h3>
                  <p className="font-body-sm text-body-sm text-outline text-[12px]">Material History</p>
                </div>
              </div>
              <button className="p-2 text-outline hover:text-on-surface rounded-full hover:bg-surface-variant/50 transition-colors" onClick={() => setHistoryItem(null)}>
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1">
              {(() => {
                const timeline = getHistory(historyItem.id!);
                if (timeline.length === 0) return <div className="text-center text-outline py-8 font-body-sm text-body-sm">No records found.</div>;

                // RC/FC totals for cover items
                const isCoverHistory = historyItem.name.toLowerCase().includes('cover');
                const allInwards = timeline.filter(e => e._type === 'INWARD');
                const allOutwards = timeline.filter(e => e._type === 'OUTWARD');
                const totalInRC = allInwards.reduce((s, e) => s + ((e as any).rcCount || 0), 0);
                const totalInFC = allInwards.reduce((s, e) => s + ((e as any).fcCount || 0), 0);
                const totalOutRC = allOutwards.reduce((s, e) => s + ((e as any).rcCount || 0), 0);
                const totalOutFC = allOutwards.reduce((s, e) => s + ((e as any).fcCount || 0), 0);
                const balRC = totalInRC - totalOutRC;
                const balFC = totalInFC - totalOutFC;

                return (
                  <div className="space-y-4">
                    {/* RC/FC Summary Banner for cover items */}
                    {isCoverHistory && (totalInRC > 0 || totalInFC > 0) && (
                      <div className="rounded-xl border border-indigo-200 bg-gradient-to-br from-indigo-50 to-purple-50 p-4">
                        <h4 className="text-xs font-bold text-indigo-700 mb-3 flex items-center gap-1.5">
                          <span className="material-symbols-outlined text-[14px]">summarize</span>
                          RC / FC Breakdown Summary
                        </h4>
                        <div className="grid grid-cols-3 gap-2">
                          {/* INWARD */}
                          <div className="bg-white rounded-lg p-2.5 border border-blue-100 shadow-sm">
                            <p className="text-[10px] text-gray-400 font-medium uppercase mb-1.5">Total Inward</p>
                            {totalInRC > 0 && <div className="flex items-center gap-1 mb-1"><span className="w-2 h-2 rounded-full bg-blue-500"></span><span className="text-xs font-bold text-blue-700">RC: {totalInRC} Nos</span></div>}
                            {totalInFC > 0 && <div className="flex items-center gap-1 mb-1"><span className="w-2 h-2 rounded-full bg-purple-500"></span><span className="text-xs font-bold text-purple-700">FC: {totalInFC} Nos</span></div>}
                            <div className="text-[11px] font-bold text-gray-600 border-t border-gray-100 pt-1 mt-1">Total: {totalInRC + totalInFC} Nos</div>
                          </div>
                          {/* OUTWARD */}
                          <div className="bg-white rounded-lg p-2.5 border border-orange-100 shadow-sm">
                            <p className="text-[10px] text-gray-400 font-medium uppercase mb-1.5">Total Outward</p>
                            {totalOutRC > 0 && <div className="flex items-center gap-1 mb-1"><span className="w-2 h-2 rounded-full bg-blue-500"></span><span className="text-xs font-bold text-blue-700">RC: {totalOutRC} Nos</span></div>}
                            {totalOutFC > 0 && <div className="flex items-center gap-1 mb-1"><span className="w-2 h-2 rounded-full bg-purple-500"></span><span className="text-xs font-bold text-purple-700">FC: {totalOutFC} Nos</span></div>}
                            <div className="text-[11px] font-bold text-gray-600 border-t border-gray-100 pt-1 mt-1">Total: {totalOutRC + totalOutFC} Nos</div>
                          </div>
                          {/* BALANCE */}
                          <div className="bg-white rounded-lg p-2.5 border border-emerald-100 shadow-sm">
                            <p className="text-[10px] text-gray-400 font-medium uppercase mb-1.5">Balance Left</p>
                            <div className="flex items-center gap-1 mb-1"><span className="w-2 h-2 rounded-full bg-blue-500"></span><span className={`text-xs font-bold ${balRC >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>RC: {balRC} Nos</span></div>
                            <div className="flex items-center gap-1 mb-1"><span className="w-2 h-2 rounded-full bg-purple-500"></span><span className={`text-xs font-bold ${balFC >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>FC: {balFC} Nos</span></div>
                            <div className={`text-[11px] font-bold border-t border-gray-100 pt-1 mt-1 ${(balRC + balFC) >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>Total: {balRC + balFC} Nos</div>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="relative pl-4 space-y-8 before:absolute before:inset-y-0 before:left-[23px] before:w-px before:bg-outline-variant/40">
                      {timeline.map((entry, idx) => {
                        const isIdxOutward = entry._type === 'OUTWARD';
                        const u = unitMap.get(entry.unitId) || '';
                        const entryRC = (entry as any).rcCount;
                        const entryFC = (entry as any).fcCount;
                        const hasRCFC = isCoverHistory && (entryRC || entryFC);
                        return (
                          <div key={idx} className="relative pl-8">
                            <div className={cn("absolute left-[-5px] top-1 w-3 h-3 rounded-full ring-4 ring-white z-10", isIdxOutward ? 'bg-secondary' : 'bg-tertiary')}></div>
                            <div className="flex justify-between items-start mb-1">
                              <span className={cn("font-label-md text-label-md font-bold", isIdxOutward ? 'text-secondary' : 'text-tertiary')}>{entry._type}</span>
                              <span className="font-body-sm text-body-sm text-outline text-[12px]">
                                 {isIdxOutward
                                   ? format(new Date((entry as any).dateDelivered), 'MMM d, HH:mm')
                                   : format(new Date((entry as any).date), 'MMM d, HH:mm')
                                 }
                              </span>
                            </div>
                            <div className="bg-surface rounded-lg p-3 border border-outline-variant/20 mt-2 shadow-sm hover:shadow transition-shadow">
                              <div className="flex justify-between items-center">
                                <span className="font-data-mono text-data-mono font-medium">{isIdxOutward ? '-' : '+'}{entry.quantity} {u}</span>
                                <span className="text-xs text-outline font-medium bg-white px-2 py-1 rounded border border-outline-variant/10">{(entry as any).lotNumber || 'No Lot'}</span>
                              </div>

                              {/* RC/FC inline badge for this entry */}
                              {hasRCFC && (
                                <div className="mt-2 flex gap-2 flex-wrap">
                                  {entryRC ? <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 text-[11px] font-bold border border-blue-200"><span className="w-1.5 h-1.5 rounded-full bg-blue-500"></span>RC: {entryRC} Nos</span> : null}
                                  {entryFC ? <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-purple-100 text-purple-700 text-[11px] font-bold border border-purple-200"><span className="w-1.5 h-1.5 rounded-full bg-purple-500"></span>FC: {entryFC} Nos</span> : null}
                                  {entryRC && entryFC ? <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 text-[11px] font-semibold border border-gray-200">= {entryRC + entryFC} Total</span> : null}
                                </div>
                              )}

                              <div className="mt-2 text-xs text-on-surface-variant space-y-1">
                                 {isIdxOutward ? (
                                   <>
                                     {(entry as any).firmName && <p><span className="text-outline">Buyer:</span> <span className="font-medium">{(entry as any).firmName}</span></p>}
                                     {(entry as any).dateSold && <p><span className="text-outline">Date Sold:</span> <span className="font-medium">{(entry as any).dateSold}</span></p>}
                                     <p className="flex items-center gap-1">
                                       <span className="text-outline">Lot Applied:</span>{' '}
                                       {(entry as any).dateLotApplied
                                         ? <span className="font-medium">{(entry as any).dateLotApplied}</span>
                                         : <span className="text-amber-500 font-semibold bg-amber-50 px-1.5 py-0.5 rounded text-[10px] border border-amber-200">Pending</span>}
                                     </p>
                                     {(entry as any).weightPerNos && <p><span className="text-outline">Wt/Nos:</span> <span className="font-medium">{(entry as any).weightPerNos} Kg</span></p>}
                                   </>
                                 ) : (
                                   <>
                                     {(entry as any).machineType && (
                                       <p><span className="text-outline">Machine Type:</span> <span className="font-medium">{(entry as any).machineType}</span></p>
                                     )}
                                   </>
                                 )}
                              </div>

                              {isAdmin && (
                                  <div className="mt-3 pt-2 border-t border-outline-variant/20 flex justify-end space-x-3">
                                    <button onClick={() => isIdxOutward ? setEditingOutwardEntry(entry as OutwardEntry) : setEditingEntry(entry as InwardEntry)} className="text-primary hover:text-primary-container flex items-center text-xs font-label-md transition-colors">
                                      <span className="material-symbols-outlined text-[16px] mr-1">edit</span> Edit
                                    </button>
                                    <button onClick={() => isIdxOutward ? handleDeleteOutwardEntry((entry as any).id) : handleDeleteEntry((entry as any).id)} className="text-error flex items-center hover:text-error-container text-xs font-label-md transition-colors">
                                      <span className="material-symbols-outlined text-[16px] mr-1">delete</span> Delete
                                    </button>
                                  </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
            </div>

            <div className="px-6 py-4 border-t border-outline-variant/20 bg-surface/50 flex justify-end">
              <button className="px-4 py-2 bg-white border border-outline-variant/30 text-on-surface font-label-md text-label-md rounded-lg hover:bg-surface-variant/30 transition-colors" onClick={() => setHistoryItem(null)}>
                Close
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {editingEntry && historyItem && (
        <EditInwardModal 
          entry={editingEntry}
          item={historyItem}
          onClose={() => setEditingEntry(null)}
        />
      )}

      {editingOutwardEntry && historyItem && (
        <EditOutwardModal 
          entry={editingOutwardEntry}
          item={historyItem}
          onClose={() => setEditingOutwardEntry(null)}
        />
      )}
    </div>
  );
}

function BalanceInput({ 
  item, 
  initialBalance = undefined, 
  initialUnitId = undefined,
  units
}: { 
  item: Item, 
  initialBalance?: number, 
  initialUnitId?: number,
  units: any[] 
}) {
  const [val, setVal] = useState(initialBalance !== undefined ? String(initialBalance) : '');
  const [uId, setUId] = useState(initialUnitId !== undefined ? String(initialUnitId) : '');
  const [saving, setSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);

  const handleSave = async () => {
    if (!val) {
      if (initialBalance !== undefined) await db.inventoryBalances.delete(item.id!);
      setIsDirty(false);
      return;
    }
    
    const selectedUId = uId || String(units.find(u => u.name === 'MT')?.id || units[0]?.id);
    setUId(selectedUId);

    setSaving(true);
    await db.inventoryBalances.put({
      itemId: item.id!,
      approxBalance: Number(val),
      unitId: Number(selectedUId)
    });
    setSaving(false);
    setIsDirty(false);
  };

  return (
    <div className="flex items-center space-x-2">
      <input 
        type="number" 
        step="0.01"
        placeholder="Qty"
        className="glass-input w-20 text-sm rounded py-1 px-2 font-data-mono focus:outline-none"
        value={val}
        onChange={(e) => {
          setVal(e.target.value);
          setIsDirty(true);
        }}
      />
      <select 
        className="glass-input w-20 text-sm rounded py-1 px-2 focus:outline-none appearance-none"
        value={uId}
        onChange={(e) => {
          setUId(e.target.value);
          setIsDirty(true);
        }}
      >
        <option value="">Unit</option>
        {units.filter(u => ['MT', 'Kg'].includes(u.name)).map(u => (
          <option key={u.id} value={u.id}>{u.name}</option>
        ))}
      </select>
      
      {isDirty && (
        <button 
          onClick={handleSave}
          disabled={saving}
          className="p-1.5 bg-primary/10 text-primary hover:bg-primary/20 rounded-md transition-colors flex items-center"
        >
          <span className="material-symbols-outlined text-[16px]">save</span>
        </button>
      )}
    </div>
  )
}
