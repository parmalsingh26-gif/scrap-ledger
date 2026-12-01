import { createPortal } from 'react-dom';
import { QRCodeSVG } from 'qrcode.react';
import { escapeHtml } from '../lib/apiClient';

export interface LotQRData {
  type: 'INWARD' | 'OUTWARD';
  lotNumber: string;
  itemName: string;
  quantity: number;
  unit: string;
  date: string;
  firmName?: string;
  hsnCode?: string;
  rate?: number;
  totalAmount?: number;
  deliveries?: { date: string; quantity: number; isFinal: boolean }[];
}

export function LotQRModal({ data, onClose }: { data: LotQRData; onClose: () => void }) {
  const qrValue = data.lotNumber || `${data.type}-${data.itemName}`;

  const handlePrint = () => {
    const svgEl = document.getElementById('lot-qr-svg-wrap')?.innerHTML || '';
    const win = window.open('', '_blank', 'width=700,height=700');
    if (!win) { alert('Popup blocked — please allow popups to print.'); return; }
    const isOut = data.type === 'OUTWARD';
    const deliveriesHtml = isOut && data.deliveries?.length
      ? `<div style="margin-top:10px;border-top:1px dashed #cbd5e1;padding-top:8px;">
          <div style="font-size:10px;font-weight:700;color:#475569;margin-bottom:4px;">DELIVERY SCHEDULE</div>
          ${data.deliveries.map((d, i) => `<div style="font-size:11px;">#${i + 1}: ${escapeHtml(d.date)} — <b>${escapeHtml(d.quantity)} ${escapeHtml(data.unit)}</b> ${d.isFinal ? '(FINAL)' : ''}</div>`).join('')}
        </div>`
      : '';

    win.document.write(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${isOut ? 'Gate Pass' : 'Lot QR Tag'} — ${escapeHtml(qrValue)}</title>
  <style>
    body { font-family: Arial, sans-serif; padding: 20px; color: #0f172a; }
    .card { border: 2px solid #12213d; border-radius: 12px; padding: 20px; max-width: 440px; margin: 0 auto; }
    .hdr { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #12213d; padding-bottom: 10px; margin-bottom: 14px; }
    .grid { display: flex; gap: 16px; align-items: center; }
    .meta { font-size: 12px; line-height: 1.7; flex: 1; }
    .sig { margin-top: 24px; display: flex; justify-content: space-between; font-size: 11px; color: #475569; padding-top: 12px; border-top: 1px solid #e2e8f0; }
    @media print { body { padding: 4mm; } }
  </style>
</head>
<body>
  <div class="card">
    <div class="hdr">
      <div>
        <div style="font-size:15px;font-weight:800;color:#12213d;">SCRAP LEDGER — BVP WORKSHOP</div>
        <div style="font-size:11px;color:#475569;">${isOut ? 'OUTWARD DELIVERY GATE PASS' : 'INWARD YARD LOT TAG'}</div>
      </div>
      <div style="font-size:11px;font-weight:700;background:#f1f5f9;padding:4px 8px;border-radius:6px;">${escapeHtml(data.date)}</div>
    </div>
    <div class="grid">
      <div style="padding:8px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;">${svgEl}</div>
      <div class="meta">
        <div><b>Lot No:</b> <span style="font-family:monospace;font-size:14px;">${escapeHtml(qrValue)}</span></div>
        <div><b>Material:</b> ${escapeHtml(data.itemName)}</div>
        <div><b>Quantity:</b> ${escapeHtml(data.quantity)} ${escapeHtml(data.unit)}</div>
        ${data.firmName ? `<div><b>Buyer Firm:</b> ${escapeHtml(data.firmName)}</div>` : ''}
        ${data.hsnCode ? `<div><b>HSN Code:</b> ${escapeHtml(data.hsnCode)}</div>` : ''}
        ${data.rate ? `<div><b>Rate:</b> ₹${escapeHtml(data.rate)} / ${escapeHtml(data.unit)}</div>` : ''}
        ${data.totalAmount ? `<div><b>Total Value:</b> ₹${escapeHtml(data.totalAmount.toLocaleString('en-IN'))}</div>` : ''}
      </div>
    </div>
    ${deliveriesHtml}
    <div class="sig">
      <span>Prepared By: ____________</span>
      <span>SSE / Scrap-BVPW: ____________</span>
    </div>
  </div>
  <script>window.onload = () => { window.print(); };</script>
</body>
</html>`);
    win.document.close();
  };

  return createPortal(
    <div
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100vh',
        zIndex: 120000,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        style={{
          backgroundColor: '#ffffff',
          borderRadius: '16px',
          width: '100%',
          maxWidth: '420px',
          maxHeight: '90vh',
          overflowY: 'auto',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35)',
          border: '1px solid #e2e8f0',
        }}
        onClick={e => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-primary">qr_code_2</span>
            <h3 className="font-bold text-slate-900 text-base">
              {data.type === 'OUTWARD' ? 'Outward Gate Pass & QR' : 'Inward Lot QR Tag'}
            </h3>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-full hover:bg-gray-200 text-gray-500">
            <span className="material-symbols-outlined text-[18px]">close</span>
          </button>
        </div>

        <div className="p-6 flex flex-col items-center gap-4">
          <div id="lot-qr-svg-wrap" className="p-4 bg-white rounded-xl border-2 border-slate-200 shadow-sm">
            <QRCodeSVG value={qrValue} size={148} level="M" />
          </div>
          <div className="text-center space-y-1 w-full">
            <p className="font-mono font-extrabold text-lg text-slate-900 tracking-wide">{qrValue}</p>
            <p className="text-sm font-semibold text-primary">{data.itemName} — {data.quantity} {data.unit}</p>
            {data.firmName && <p className="text-xs text-slate-600">Buyer: <b>{data.firmName}</b></p>}
            {data.totalAmount ? (
              <p className="text-xs text-emerald-700 font-bold">Total: ₹{data.totalAmount.toLocaleString('en-IN')}</p>
            ) : null}
            <p className="text-[11px] text-slate-400">Scan this QR in Outward Entry to auto-fill Lot &amp; Material</p>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-gray-100 bg-slate-50 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-xl border border-gray-300 text-xs font-semibold text-gray-700 hover:bg-gray-100">
            Close
          </button>
          <button onClick={handlePrint} className="px-4 py-2 rounded-xl bg-primary text-white text-xs font-bold hover:bg-primary/90 flex items-center gap-1.5 shadow-sm">
            <span className="material-symbols-outlined text-[16px]">print</span>
            Print {data.type === 'OUTWARD' ? 'Gate Pass' : 'QR Sticker'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
