/**
 * Contract Manager — Executive Export Utilities (Equipment & Manpower)
 * Unified Indian Railways Navy + Gold design via exportTheme.ts
 */
import ExcelJS from "exceljs";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { entryNetHours, recalcManpowerMonth } from "./contractUtils";
import {
  THEME,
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
} from "./exportTheme";

function colLetter(colNum: number): string {
  let s = "";
  let n = colNum;
  while (n > 0) {
    const mod = (n - 1) % 26;
    s = String.fromCharCode(65 + mod) + s;
    n = Math.floor((n - mod) / 26);
  }
  return s;
}

function getWorkerDayCode(w: any, month: any, d: number): string {
  if (month.sundays?.includes(d)) return "S";
  if (month.holidays?.includes(d)) return "H";
  const raw = w.attendance?.[d];
  if (raw) {
    const u = String(raw).toUpperCase();
    if (u === "SUNDAY") return "S";
    if (u === "HOLIDAY") return "H";
    if (u === "PRESENT") return "P";
    if (u === "ABSENT") return "A";
    return u;
  }
  // Fallback for legacy YYYY-MM-DD keyed attendance
  const dd = String(d).padStart(2, "0");
  const mm = String((month.monthIdx ?? 0) + 1).padStart(2, "0");
  const leg = w.attendance?.[`${month.year}-${mm}-${dd}`];
  if (!leg) return "";
  const ul = String(leg).toUpperCase();
  if (ul === "PRESENT" || ul === "P") return "P";
  if (ul === "ABSENT" || ul === "A") return "A";
  if (ul === "HOLIDAY" || ul === "H") return "H";
  return ul;
}

/* ═══════════════════════════════════════════════════════════════════════════
   EXCEL EXPORT (Manpower + Equipment)
   ═══════════════════════════════════════════════════════════════════════════ */
export const exportToExcel = async (contract: any, month: any, used = 0, remaining = 0) => {
  const wb = new ExcelJS.Workbook();
  const isManpower = contract.type === "manpower";
  const isSplit = contract.timeMode === "split";
  const restMins = month.restMins ?? 0;

  if (isManpower) {
    const totalDays = month.totalDays || 31;
    const daysArr = Array.from({ length: totalDays }, (_, i) => i + 1);
    const workers = month.workers || [];
    const { totalPresent, totalAbsent } = recalcManpowerMonth({ ...month, totalDays, workers });
    const attPct = totalPresent + totalAbsent > 0 ? Math.round((totalPresent / (totalPresent + totalAbsent)) * 100) : 0;

    // Columns: Sr, Name, Section, [1..totalDays], P, A, Att%
    const totalCols = totalDays + 6;
    const ws = wb.addWorksheet(month.label.slice(0, 31), {
      views: [{ state: "frozen", xSplit: 3, ySplit: 7 }],
    });

    let r = addExcelBanner(
      ws,
      `${contract.name.toUpperCase()} — FORM-D ATTENDANCE REGISTER (${month.label.toUpperCase()})`,
      `Firm: ${contract.firm || "—"}  •  LOA: ${contract.loaNo || "—"}  •  Legend: P=Present, A=Absent, S=Sunday, H=Holiday`,
      totalCols,
      THEME.xl.indigo
    );

    r = addExcelKpiStrip(ws, r + 1, [
      { label: "Total Workers", value: workers.length, colorArgb: THEME.xl.indigo, bgArgb: THEME.xl.totalBg },
      { label: "Total Present", value: totalPresent, colorArgb: THEME.xl.emerald, bgArgb: THEME.xl.emeraldSoft },
      { label: "Total Absent", value: totalAbsent, colorArgb: THEME.xl.rose, bgArgb: THEME.xl.roseSoft },
      { label: "Attendance Rate", value: `${attPct}%`, colorArgb: THEME.xl.blue, bgArgb: THEME.xl.zebra },
    ]);

    const hdrIdx = r;
    const hdrRow = ws.getRow(hdrIdx);
    hdrRow.values = ["Sr.", "Worker Name", "Section", ...daysArr, "P", "A", "Att %"];
    styleExcelHeaderRow(hdrRow, THEME.xl.navy, totalCols);

    const firstDayCol = colLetter(4);
    const lastDayCol = colLetter(3 + totalDays);
    const pCol = colLetter(4 + totalDays);
    const aCol = colLetter(5 + totalDays);
    const firstR = hdrIdx + 1;

    workers.forEach((w: any, wi: number) => {
      const rIdx = firstR + wi;
      const row = ws.getRow(rIdx);
      const dayVals = daysArr.map((d) => getWorkerDayCode(w, month, d));
      row.values = [
        w.srNo ?? wi + 1,
        w.name || "",
        w.section || "",
        ...dayVals,
        { formula: `COUNTIF(${firstDayCol}${rIdx}:${lastDayCol}${rIdx},"P")` },
        { formula: `COUNTIF(${firstDayCol}${rIdx}:${lastDayCol}${rIdx},"A")` },
        { formula: `IF((${pCol}${rIdx}+${aCol}${rIdx})>0, ${pCol}${rIdx}/(${pCol}${rIdx}+${aCol}${rIdx}), 0)` },
      ];
      styleExcelDataRow(row, wi, totalCols, {
        centerCols: [1, 3, ...daysArr.map((_, i) => i + 4), 4 + totalDays, 5 + totalDays, 6 + totalDays],
        boldCols: [2, 4 + totalDays, 5 + totalDays, 6 + totalDays],
      });
      dayVals.forEach((code, di) => {
        const cell = row.getCell(4 + di);
        if (code === "P") {
          cell.fill = xlFill(THEME.xl.emeraldSoft);
          cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: THEME.xl.emerald } };
        } else if (code === "A") {
          cell.fill = xlFill(THEME.xl.roseSoft);
          cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: THEME.xl.rose } };
        } else if (code === "S") {
          cell.fill = xlFill(THEME.xl.amberSoft);
          cell.font = { name: "Calibri", size: 9, bold: true, color: { argb: THEME.xl.amber } };
        } else if (code === "H") {
          cell.fill = xlFill(THEME.xl.totalBg);
          cell.font = { name: "Calibri", size: 9, bold: true, color: { argb: THEME.xl.indigo } };
        }
      });
      row.getCell(4 + totalDays).font = { name: "Calibri", size: 10, bold: true, color: { argb: THEME.xl.emerald } };
      row.getCell(5 + totalDays).font = { name: "Calibri", size: 10, bold: true, color: { argb: THEME.xl.rose } };
      row.getCell(6 + totalDays).numFmt = "0%";
    });

    if (workers.length > 0) {
      const lastR = firstR + workers.length - 1;
      const totIdx = lastR + 1;
      const totRow = ws.getRow(totIdx);
      totRow.values = [
        "",
        "DAILY PRESENT TOTAL",
        "",
        ...daysArr.map((_, di) => {
          const cl = colLetter(4 + di);
          return { formula: `COUNTIF(${cl}${firstR}:${cl}${lastR},"P")` };
        }),
        { formula: `SUM(${pCol}${firstR}:${pCol}${lastR})` },
        { formula: `SUM(${aCol}${firstR}:${aCol}${lastR})` },
        { formula: `IF((${pCol}${totIdx}+${aCol}${totIdx})>0, ${pCol}${totIdx}/(${pCol}${totIdx}+${aCol}${totIdx}), 0)` },
      ];
      styleExcelTotalRow(totRow, totalCols);
      totRow.getCell(6 + totalDays).numFmt = "0%";
    }

    ws.columns = [
      { width: 6 },
      { width: 24 },
      { width: 12 },
      ...daysArr.map(() => ({ width: 4.5 })),
      { width: 7 },
      { width: 7 },
      { width: 8.5 },
    ];
    configureExcelPrint(ws, "landscape", hdrIdx);
  } else {
    // Equipment Log Sheet
    const cols = isSplit ? 8 : 6;
    const ws = wb.addWorksheet(month.label.slice(0, 31), {
      views: [{ state: "frozen", ySplit: 7 }],
    });

    let r = addExcelBanner(
      ws,
      `${contract.name.toUpperCase()} — ${month.label.toUpperCase()}`,
      `Firm: ${contract.firm || "—"}  •  LOA: ${contract.loaNo || "—"}${restMins > 0 ? `  •  Rest Deducted: ${restMins} mins/entry` : ""}`,
      cols
    );

    r = addExcelKpiStrip(ws, r + 1, [
      { label: "Opening Balance", value: `${month.previousRemaining ?? 0} ${contract.unit}`, colorArgb: THEME.xl.blue, bgArgb: THEME.xl.zebra },
      { label: "Used This Month", value: `${used} ${contract.unit}`, colorArgb: THEME.xl.amber, bgArgb: THEME.xl.amberSoft },
      { label: "Remaining", value: `${remaining} ${contract.unit}`, colorArgb: remaining < 0 ? THEME.xl.rose : THEME.xl.emerald, bgArgb: remaining < 0 ? THEME.xl.roseSoft : THEME.xl.emeraldSoft },
      { label: "Sanctioned Qty", value: `${contract.sanctionedQty || 0} ${contract.unit}`, colorArgb: THEME.xl.navy, bgArgb: THEME.xl.totalBg },
    ]);

    const hdrIdx = r;
    const hdrRow = ws.getRow(hdrIdx);
    hdrRow.values = isSplit
      ? ["Sr", "Date", "Vehicle", "B/N In", "B/N Out", "A/N In", "A/N Out", `Net ${contract.unit}`]
      : ["Sr", "Date", "Vehicle", "In Time", "Out Time", `Net ${contract.unit}`];
    styleExcelHeaderRow(hdrRow, THEME.xl.navy, cols);

    const entries = month.entries || [];
    const firstR = hdrIdx + 1;
    entries.forEach((e: any, i: number) => {
      const row = ws.getRow(firstR + i);
      const net = Number(entryNetHours(e, contract.timeMode, restMins)) || 0;
      row.values = isSplit
        ? [i + 1, e.date || "", e.vehicle || "", e.inTime || "", e.outTime || "", e.inTime2 || "", e.outTime2 || "", net]
        : [i + 1, e.date || "", e.vehicle || "", e.inTime || "", e.outTime || "", net];
      styleExcelDataRow(row, i, cols, {
        centerCols: isSplit ? [1, 2, 4, 5, 6, 7] : [1, 2, 4, 5],
        rightCols: [cols],
        boldCols: [3, cols],
      });
      row.getCell(cols).numFmt = "0.00";
    });

    const lastR = firstR + Math.max(entries.length - 1, 0);
    const totIdx = firstR + entries.length;
    const totRow = ws.getRow(totIdx);
    const hrsColLetter = isSplit ? "H" : "F";
    totRow.values = isSplit
      ? ["TOTAL", `${entries.length} entries`, "", "", "", "", "", entries.length > 0 ? { formula: `SUM(${hrsColLetter}${firstR}:${hrsColLetter}${lastR})` } : 0]
      : ["TOTAL", `${entries.length} entries`, "", "", "", entries.length > 0 ? { formula: `SUM(${hrsColLetter}${firstR}:${hrsColLetter}${lastR})` } : 0];
    styleExcelTotalRow(totRow, cols, [cols]);
    totRow.getCell(cols).numFmt = "0.00";

    // Optional MB / Bill Summary if ratePerUnit configured
    if (contract.ratePerUnit) {
      let br = totIdx + 2;
      ws.mergeCells(br, 1, br, 4);
      const bHead = ws.getCell(br, 1);
      bHead.value = `MONTHLY BILL / MB SUMMARY (${month.label.toUpperCase()})`;
      bHead.font = { name: "Calibri", size: 10.5, bold: true, color: { argb: THEME.xl.white } };
      bHead.fill = xlFill(THEME.xl.emerald);
      bHead.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
      ws.getRow(br).height = 23;
      br++;

      const gstPct = (Number(contract.gstRate) || 0) / 100;
      const billRows: [string, any, string][] = [
        [`Rate per ${contract.unit}`, Number(contract.ratePerUnit) || 0, "₹#,##0.00"],
        [`Total Used (${contract.unit})`, { formula: `${hrsColLetter}${totIdx}` }, "0.00"],
        ["Base Amount (₹)", { formula: `B${br}*B${br + 1}` }, "₹#,##0.00"],
        [`GST (${contract.gstRate || 0}%)`, { formula: `B${br + 2}*${gstPct}` }, "₹#,##0.00"],
        ["NET PAYABLE TOTAL (₹)", { formula: `B${br + 2}+B${br + 3}` }, "₹#,##0.00"],
      ];
      billRows.forEach(([lbl, val, fmt], bi) => {
        const row = ws.getRow(br + bi);
        row.values = [lbl, val, "", ""];
        ws.mergeCells(br + bi, 2, br + bi, 4);
        if (bi === billRows.length - 1) styleExcelTotalRow(row, 4, [2]);
        else styleExcelDataRow(row, bi, 4, { rightCols: [2], boldCols: [1, 2] });
        row.getCell(2).numFmt = fmt;
      });
    }

    if (entries.length > 0) {
      ws.autoFilter = { from: { row: hdrIdx, column: 1 }, to: { row: lastR, column: cols } };
    }
    ws.columns = isSplit
      ? [{ width: 7 }, { width: 14 }, { width: 22 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 14 }]
      : [{ width: 7 }, { width: 15 }, { width: 26 }, { width: 14 }, { width: 14 }, { width: 15 }];
    configureExcelPrint(ws, "portrait", hdrIdx);
  }

  await downloadWorkbook(wb, `${contract.name.replace(/[^a-z0-9]/gi, "_")}_${month.label.replace(/\s+/g, "_")}.xlsx`);
};

/* ═══════════════════════════════════════════════════════════════════════════
   PDF EXPORT (Manpower + Equipment)
   ═══════════════════════════════════════════════════════════════════════════ */
export const exportToPDF = (contract: any, month: any, used = 0, remaining = 0) => {
  const isManpower = contract.type === "manpower";
  const isSplit = contract.timeMode === "split";
  const restMins = month.restMins ?? 0;

  if (isManpower) {
    const totalDays = month.totalDays || 31;
    const daysArr = Array.from({ length: totalDays }, (_, i) => i + 1);
    const workers = month.workers || [];
    const { perDay, totalPresent, totalAbsent } = recalcManpowerMonth({ ...month, totalDays, workers });
    const attPct = totalPresent + totalAbsent > 0 ? Math.round((totalPresent / (totalPresent + totalAbsent)) * 100) : 0;

    const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
    const pw = doc.internal.pageSize.getWidth();

    let y = drawPdfHeader(
      doc,
      `${contract.name.toUpperCase()} — FORM-D ATTENDANCE REGISTER`,
      `Establishment / Firm: ${contract.firm || "—"}  •  LOA: ${contract.loaNo || "—"}  •  Period: ${month.label}`,
      "MANPOWER ROLL"
    );

    y = drawPdfKpiCards(doc, y, [
      { label: "Total Workers", value: String(workers.length), sub: `${totalDays} days in ${month.label}`, accent: THEME.pdf.indigo },
      { label: "Total Present", value: `${totalPresent} man-days`, sub: "Verified attendance", accent: THEME.pdf.emerald },
      { label: "Total Absent", value: `${totalAbsent} man-days`, sub: "Leave / Absent", accent: THEME.pdf.rose },
      { label: "Attendance Rate", value: `${attPct}%`, sub: "Present / (P + A)", accent: THEME.pdf.blue },
    ]);

    const head = [["#", "Worker Name", "Section", ...daysArr.map(String), "P", "A", "%"]];
    const body = workers.map((w: any, wi: number) => {
      let pCnt = 0;
      let aCnt = 0;
      const cells = daysArr.map((d) => {
        const code = getWorkerDayCode(w, month, d);
        if (code === "P") pCnt++;
        else if (code === "A") aCnt++;
        return code || "";
      });
      const pct = pCnt + aCnt > 0 ? `${Math.round((pCnt / (pCnt + aCnt)) * 100)}%` : "—";
      return [String(w.srNo ?? wi + 1), w.name || "", w.section || "—", ...cells, String(pCnt), String(aCnt), pct];
    });

    const foot = [[
      "",
      "DAILY PRESENT TOTAL",
      "",
      ...daysArr.map((d) => String(perDay[d] || 0)),
      String(totalPresent),
      String(totalAbsent),
      `${attPct}%`,
    ]];

    const dayW = (pw - 24 - 7 - 34 - 16 - 8 - 8 - 10) / totalDays;
    const colStyles: Record<number, any> = {
      0: { halign: "center", cellWidth: 7 },
      1: { halign: "left", fontStyle: "bold", cellWidth: 34 },
      2: { halign: "center", cellWidth: 16 },
      [totalDays + 3]: { halign: "center", fontStyle: "bold", cellWidth: 8, textColor: THEME.pdf.emerald },
      [totalDays + 4]: { halign: "center", fontStyle: "bold", cellWidth: 8, textColor: THEME.pdf.rose },
      [totalDays + 5]: { halign: "center", fontStyle: "bold", cellWidth: 10, textColor: THEME.pdf.navy },
    };
    daysArr.forEach((_, i) => {
      colStyles[i + 3] = { halign: "center", cellWidth: dayW };
    });

    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, bottom: 18 },
      head,
      body,
      foot,
      styles: { fontSize: 6.2, cellPadding: 1.1, lineColor: THEME.pdf.slate200, lineWidth: 0.15, valign: "middle" },
      headStyles: { fillColor: THEME.pdf.navy, textColor: THEME.pdf.white, fontStyle: "bold", halign: "center", fontSize: 6.4 },
      footStyles: { fillColor: THEME.pdf.totalBg, textColor: THEME.pdf.navy, fontStyle: "bold", halign: "center", fontSize: 6.6 },
      alternateRowStyles: { fillColor: THEME.pdf.zebra },
      columnStyles: colStyles,
      didParseCell: (hookData) => {
        if (hookData.section === "body" && hookData.column.index >= 3 && hookData.column.index < 3 + totalDays) {
          const val = String(hookData.cell.raw || "");
          if (val === "P") {
            hookData.cell.styles.fillColor = THEME.pdf.emeraldBg;
            hookData.cell.styles.textColor = THEME.pdf.emerald;
            hookData.cell.styles.fontStyle = "bold";
          } else if (val === "A") {
            hookData.cell.styles.fillColor = THEME.pdf.roseBg;
            hookData.cell.styles.textColor = THEME.pdf.rose;
            hookData.cell.styles.fontStyle = "bold";
          } else if (val === "S") {
            hookData.cell.styles.fillColor = THEME.pdf.amberBg;
            hookData.cell.styles.textColor = THEME.pdf.amber;
          } else if (val === "H") {
            hookData.cell.styles.fillColor = THEME.pdf.totalBg;
            hookData.cell.styles.textColor = THEME.pdf.indigo;
          }
        }
      },
    });

    let fy = ((doc as any).lastAutoTable?.finalY || 140) + 14;
    if (fy > doc.internal.pageSize.getHeight() - 22) {
      doc.addPage();
      fy = 24;
    }
    const sigW = (pw - 24) / 3;
    ["Contractor Supervisor", "SSE / In-Charge (BVP)", "Controlling Officer"].forEach((label, i) => {
      const sx = 12 + i * sigW;
      doc.setDrawColor(...THEME.pdf.slate400);
      doc.setLineWidth(0.3);
      doc.line(sx + 14, fy, sx + sigW - 14, fy);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.setTextColor(...THEME.pdf.slate600);
      doc.text(label, sx + sigW / 2, fy + 4.5, { align: "center" });
    });

    stampPdfFooters(doc, `Manpower Register: ${contract.name} (${month.label}) • Bhavnagar Workshop`);
    doc.save(`${contract.name.replace(/[^a-z0-9]/gi, "_")}_Attendance_${month.label.replace(/\s+/g, "_")}.pdf`);
    return;
  }

  // Equipment PDF
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pw = doc.internal.pageSize.getWidth();
  const entries = month.entries || [];

  let y = drawPdfHeader(
    doc,
    contract.name.toUpperCase(),
    `Firm: ${contract.firm || "—"}  •  LOA: ${contract.loaNo || "—"}  •  Period: ${month.label}`,
    "EQUIPMENT LOG"
  );

  y = drawPdfKpiCards(doc, y, [
    { label: "Opening Balance", value: `${month.previousRemaining ?? 0} ${contract.unit}`, sub: contract.sanctionedQty ? `Sanctioned: ${contract.sanctionedQty} ${contract.unit}` : undefined, accent: THEME.pdf.blue },
    { label: "Used This Month", value: `${used} ${contract.unit}`, sub: restMins > 0 ? `Rest ${restMins}m/entry deducted` : `${entries.length} log entries`, accent: THEME.pdf.amber },
    { label: "Remaining Balance", value: `${remaining} ${contract.unit}`, sub: remaining < 0 ? "Over-utilized!" : "Carried forward", accent: remaining < 0 ? THEME.pdf.rose : THEME.pdf.emerald },
    { label: "Contract Status", value: String(contract.status || "active").toUpperCase(), sub: contract.expiryDate ? `Exp: ${contract.expiryDate}` : "Active log", accent: THEME.pdf.indigo },
  ]);

  const head = isSplit
    ? [["#", "Date", "Vehicle", "B/N In", "B/N Out", "A/N In", "A/N Out", `Net ${contract.unit}`]]
    : [["#", "Date", "Vehicle", "In Time", "Out Time", `Net ${contract.unit}`]];

  const body = entries.map((e: any, i: number) =>
    isSplit
      ? [String(i + 1), e.date || "—", e.vehicle || "—", e.inTime || "—", e.outTime || "—", e.inTime2 || "—", e.outTime2 || "—", Number(entryNetHours(e, contract.timeMode, restMins)).toFixed(2)]
      : [String(i + 1), e.date || "—", e.vehicle || "—", e.inTime || "—", e.outTime || "—", Number(entryNetHours(e, contract.timeMode, restMins)).toFixed(2)]
  );

  const foot = isSplit
    ? [["", "TOTAL USED", `${entries.length} entries`, "", "", "", "", `${used} ${contract.unit}`]]
    : [["", "TOTAL USED", `${entries.length} entries`, "", "", `${used} ${contract.unit}`]];

  autoTable(doc, {
    startY: y,
    margin: { left: 12, right: 12, bottom: 16 },
    head,
    body,
    foot,
    styles: { fontSize: 8.5, cellPadding: 2.5, lineColor: THEME.pdf.slate200, lineWidth: 0.2, valign: "middle" },
    headStyles: { fillColor: THEME.pdf.navy, textColor: THEME.pdf.white, fontStyle: "bold", halign: "center" },
    footStyles: { fillColor: THEME.pdf.totalBg, textColor: THEME.pdf.navy, fontStyle: "bold", halign: "right" },
    alternateRowStyles: { fillColor: THEME.pdf.zebra },
    columnStyles: isSplit
      ? { 0: { halign: "center", cellWidth: 10 }, 1: { halign: "center" }, 2: { fontStyle: "bold" }, 3: { halign: "center" }, 4: { halign: "center" }, 5: { halign: "center" }, 6: { halign: "center" }, 7: { halign: "right", fontStyle: "bold" } }
      : { 0: { halign: "center", cellWidth: 12 }, 1: { halign: "center" }, 2: { fontStyle: "bold" }, 3: { halign: "center" }, 4: { halign: "center" }, 5: { halign: "right", fontStyle: "bold" } },
  });

  let fy = ((doc as any).lastAutoTable?.finalY || 120) + 8;

  if (contract.ratePerUnit) {
    const billBase = +(used * Number(contract.ratePerUnit)).toFixed(2);
    const billGst = +((billBase * (Number(contract.gstRate) || 0)) / 100).toFixed(2);
    const billTotal = +(billBase + billGst).toFixed(2);

    if (fy > doc.internal.pageSize.getHeight() - 52) {
      doc.addPage();
      fy = 16;
    }
    doc.setFillColor(...THEME.pdf.emeraldBg);
    doc.setDrawColor(...THEME.pdf.emerald);
    doc.setLineWidth(0.4);
    doc.roundedRect(12, fy, pw - 24, 24, 2, 2, "FD");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(...THEME.pdf.emerald);
    doc.text(`MONTHLY BILL / MEASUREMENT BOOK (MB) ESTIMATE — ${month.label.toUpperCase()}`, 16, fy + 6.5);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(...THEME.pdf.slate900);
    doc.text(`Rate: ${fmtINR(contract.ratePerUnit)} / ${contract.unit}   •   Billed Qty: ${used} ${contract.unit}`, 16, fy + 13);
    doc.text(`Base Amount: ${fmtINR(billBase)}   |   GST (${contract.gstRate || 0}%): ${fmtINR(billGst)}`, 16, fy + 19);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.setTextColor(...THEME.pdf.navy);
    doc.text(`NET PAYABLE: ${fmtINR(billTotal)}`, pw - 16, fy + 16, { align: "right" });
    fy += 32;
  }

  if (fy > doc.internal.pageSize.getHeight() - 32) {
    doc.addPage();
    fy = 20;
  }
  fy += 10;
  const sigW = (pw - 24) / 3;
  ["Contractor Representative", "SSE / Supervisor (BVP)", "Verifying Officer"].forEach((label, i) => {
    const sx = 12 + i * sigW;
    doc.setDrawColor(...THEME.pdf.slate400);
    doc.setLineWidth(0.3);
    doc.line(sx + 6, fy, sx + sigW - 6, fy);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(...THEME.pdf.slate600);
    doc.text(label, sx + sigW / 2, fy + 4.5, { align: "center" });
  });

  stampPdfFooters(doc, `Contract Log: ${contract.name} (${month.label}) • Bhavnagar Workshop`);
  doc.save(`${contract.name.replace(/[^a-z0-9]/gi, "_")}_${month.label.replace(/\s+/g, "_")}.pdf`);
};
