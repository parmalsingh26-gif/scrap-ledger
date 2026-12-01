import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import ExcelJS from 'exceljs';

import { cn } from '../lib/utils';
import { authFetch, safeJsonParse } from '../lib/apiClient';
import allMonthsDataRaw from '../../all_months_attendance.json';
import {
  THEME,
  configureExcelPrint,
  downloadWorkbook,
  drawPdfHeader,
  stampPdfFooters,
} from '../utils/exportTheme';

const allMonthsData: Record<string, Employee[]> = allMonthsDataRaw as any;

const STATUS = ["P","A","LAP","LHAP","CL","LEAVE","1/2 LEAVE","CR","NH","DUTY","SUNDAY",""];
const MONTHS = ["JANUARY","FEBRUARY","MARCH","APRIL","MAY","JUNE","JULY","AUGUST","SEPTEMBER","OCTOBER","NOVEMBER","DECEMBER"];
const DEFAULT_CAT_CODES: Record<string,number> = {MCF:0,JE:1,'Gr.-I':2,'Gr.-II':3,'Gr.-III':4,'Asst/WS':5};

interface Day { num: number; isSunday: boolean; }

interface TsOverride { cr?: number; leave?: number; nh?: number; duty?: number; }

interface Employee {
  id: string; sr: number; name: string; pf: string;
  tno: string; category: string; workOrder: string;
  status: string[];
  tsOverride?: TsOverride; // Manual TS overrides (saved to DB)
}

function buildDays(y: number, m: number): Day[] {
  const n = new Date(y, m + 1, 0).getDate();
  return Array.from({length: n}, (_,i) => ({num: i+1, isSunday: new Date(y,m,i+1).getDay()===0}));
}

function getAutoFillUpTo(y: number, m: number, numDays: number): number {
  const now = new Date();
  if (y < now.getFullYear() || (y===now.getFullYear() && m<now.getMonth())) return numDays-1;
  if (y===now.getFullYear() && m===now.getMonth()) return Math.max(-1, now.getDate()-2);
  return -1;
}

function mkEmp(sr:number,name:string,pf:string,tno:string,cat:string,wo:string,days:Day[],fillUpTo:number): Employee {
  return {
    id: crypto.randomUUID(), sr, name, pf, tno, category:cat, workOrder:wo,
    status: days.map((d,i) => d.isSunday?'SUNDAY': i<=fillUpTo?'P': ''),
  };
}

function seedEmployees(days: Day[], fillUpTo: number): Employee[] {
  const emps = [
    mkEmp(1,"AMARSINGH MEENA","50818612313","SSE","JE","30695028",days,fillUpTo),
    mkEmp(2,"PREM PRAKASH MEENA","50818610250","2335/JE","JE","30695028",days,fillUpTo),
    mkEmp(3,"AMAN RAJ KUMAR","50818613469","2628/FTR-I","Gr.-I","30695028",days,fillUpTo),
    mkEmp(4,"MUNESH KUMR MEENA","247IQ130013","2651/FTR-I","Gr.-I","30695028",days,fillUpTo),
    mkEmp(5,"PARMAL SINGH GURJAR","22229804512","2909/FTR-III","Gr.-III","30695028",days,fillUpTo),
    mkEmp(6,"JHUNNA KUMAR","22229804599","2995/FTR-III","Gr.-III","30695028",days,fillUpTo),
    mkEmp(7,"MANNU KUMAR","22229804641","3004/WELD-III","Gr.-III","30695028",days,fillUpTo),
    mkEmp(8,"NAVRATAN KUMAR","22229804671","3025/Asst. WS","Asst/WS","30695028",days,fillUpTo),
  ];
  // Apply leave variety from original HTML (only on already-filled, non-Sunday days)
  const setRange = (ei:number,from:number,to:number,code:string) => {
    const e = emps[ei]; if(!e) return;
    for(let i=from-1; i<to && i<e.status.length; i++)
      if(!days[i].isSunday && i<=fillUpTo) e.status[i]=code;
  };
  setRange(3,17,20,'LAP');  // MUNESH KUMR MEENA — days 17-20
  setRange(5, 6,10,'LAP');  // JHUNNA KUMAR      — days 6-10
  setRange(6, 1, 2,'LAP');  // MANNU KUMAR       — days 1-2
  setRange(7, 1,10,'LHAP'); // NAVRATAN KUMAR    — days 1-10
  return emps;
}

function computeTotals(e: Employee, n: number) {
  const present=e.status.filter(s=>s==='P').length;
  const absent=e.status.filter(s=>s==='A').length;
  const crHrs=e.status.filter(s=>s==='CR').length*8;
  const leaveHrs=e.status.filter(s=>['LEAVE','CL','LAP','LHAP'].includes(s)).length*8 + e.status.filter(s=>s==='1/2 LEAVE').length*4;
  const nhHrs=e.status.filter(s=>s==='NH').length*8;
  const dutyHrs=e.status.filter(s=>s==='DUTY').length*8;
  const sundayCount=e.status.filter(s=>s==='SUNDAY').length;
  const monthDutyHr=(n-sundayCount)*8-absent*8;
  return {present,absent,crHrs,leaveHrs,nhHrs,dutyHrs,totalHrs:crHrs+leaveHrs+nhHrs+dutyHrs,monthDutyHr,sundayCount};
}

/** Effective TS values: uses manual override if set, else computed from daily status */
function getTsVals(e: Employee, days: number) {
  const t = computeTotals(e, days);
  const cr    = e.tsOverride?.cr    ?? t.crHrs;
  const leave = e.tsOverride?.leave ?? t.leaveHrs;
  const nh    = e.tsOverride?.nh    ?? t.nhHrs;
  const duty  = e.tsOverride?.duty  ?? t.dutyHrs;
  const lncod = cr + leave + nh + duty;
  const total = t.monthDutyHr;
  const rawHours = total - lncod;
  return { cr, leave, nh, duty, lncod, total, hours: Math.max(0, rawHours), isNegative: rawHours < 0 };
}

function sortByCategory(emps: Employee[], cc: Record<string,number>): Employee[] {
  const sorted = [...emps].sort((a,b) => {
    // Keep SSE at the absolute top
    if (a.tno === 'SSE' && b.tno !== 'SSE') return -1;
    if (b.tno === 'SSE' && a.tno !== 'SSE') return 1;
    
    // Sort by category
    const co = (cc[a.category] ?? 999) - (cc[b.category] ?? 999);
    
    // Maintain relative order within category using original sr
    return co !== 0 ? co : a.sr - b.sr;
  });
  
  // Re-assign serial numbers sequentially so it always looks clean (1, 2, 3...)
  return sorted.map((e, i) => ({ ...e, sr: i + 1 }));
}

function getStatusStyle(v:string) {
  if(v==='P')    return 'bg-[#E4F3E9] text-[#2E7D4F] border-[#2E7D4F]';         // green
  if(v==='A')    return 'bg-[#FBE7E4] text-[#B23A2E] border-[#B23A2E]';         // red
  if(['LAP','LHAP','CL','LEAVE','1/2 LEAVE'].includes(v))
                 return 'bg-[#F1E9F4] text-[#6E4A7E] border-[#6E4A7E]';         // purple
  if(v==='CR')   return 'bg-[#DBEAFE] text-[#1565C0] border-[#1565C0]';         // blue (distinct)
  if(v==='DUTY') return 'bg-[#FFF8E1] text-[#F57F17] border-[#F57F17]';         // amber-orange
  if(v==='NH')   return 'bg-[#FFF3E0] text-[#E0A526] border-[#E0A526]';         // gold
  if(v==='SUNDAY') return 'bg-[#ECEAE4] text-[#8A8377] border-[#8A8377]';       // grey
  return 'bg-white text-[#12213D] border-[#D8D3C4]';
}


const TH_DARK = "bg-[#12213D] text-white font-['IBM_Plex_Mono',monospace] font-semibold text-[11px] border border-[#D8D3C4] px-1 py-1 whitespace-nowrap";
const TD_TS   = "border border-[#D8D3C4] p-0 text-center text-[11.5px]";
const TD_NE   = "border border-[#D8D3C4] p-1 text-center text-[11.5px]";

/** Editable number cell — shows ⚠ badge when value differs from auto-computed */
function TsCell({val, computed, disabled, onChange, onReset}: {val:number; computed:number; disabled?:boolean; onChange:(v:number)=>void; onReset:()=>void}) {
  const mismatch = val !== computed;
  return (
    <div className="relative flex items-center justify-center">
      {mismatch && !disabled && (
        <button
          title={`Auto-computed: ${computed} hrs. Click to reset.`}
          onClick={onReset}
          className="absolute -top-0.5 -right-0.5 text-[8px] text-[#E0A526] leading-none z-10 hover:text-[#B23A2E] no-print"
        >⚠</button>
      )}
      <input
        type="number" min={0} value={val}
        disabled={disabled}
        onChange={e => onChange(Math.max(0, Number(e.target.value) || 0))}
        className={cn(
          "w-full min-w-[42px] text-center border-none text-[11.5px] focus:bg-yellow-50 focus:outline focus:outline-1 focus:outline-[#E0A526] py-1 px-0.5 disabled:opacity-75",
          mismatch ? "bg-yellow-50 font-semibold" : "bg-transparent"
        )}
      />
    </div>
  );
}

/** Double-click to edit any text inline */
function InlineEdit({value, disabled, onChange, className, printClass}: {value:string; disabled?:boolean; onChange:(v:string)=>void; className?:string; printClass?:string}) {
  const [editing, setEditing] = React.useState(false);
  const [local, setLocal]     = React.useState(value);
  React.useEffect(()=>setLocal(value),[value]);
  if (editing && !disabled) {
    return (
      <input
        autoFocus
        value={local}
        onChange={e=>setLocal(e.target.value)}
        onBlur={()=>{ onChange(local); setEditing(false); }}
        onKeyDown={e=>{
          if(e.key==='Enter'){ onChange(local); setEditing(false); }
          if(e.key==='Escape'){ setLocal(value); setEditing(false); }
        }}
        className={cn("border border-[#E0A526] bg-white px-1 py-0.5 rounded text-[11.5px] min-w-[60px]", className)}
      />
    );
  }
  return (
    <span
      onDoubleClick={()=>{ if(!disabled){ setLocal(value); setEditing(true); } }}
      title={disabled ? 'Month is locked' : 'Double-click to edit'}
      className={cn(disabled ? "cursor-default" : "cursor-text border-b border-dashed border-transparent hover:border-[#E0A526] no-print-editable", className, printClass)}
    >{value}</span>
  );
}

// Default TS header values
const TS_HDR_DEFAULT = { title:'TIME SHEET   PAY GROUP 0827   FOR DIRECT WORKER   BVP WORKSHOP', section:'Scrap', secCode:'632', consignee:'93798', signatory:'SSE/Scrap-BVPW', place:'BVP WORKSHOP', dutyWorkOrder:'30726244' };

export function AttendanceTimesheet() {
  const now = new Date();
  const [year,setYear]   = useState(now.getFullYear());
  const [yearInput, setYearInput] = useState(String(now.getFullYear()));
  const [month,setMonth] = useState(now.getMonth());
  const [days,setDays]   = useState<Day[]>([]);
  const [employees,setEmployees] = useState<Employee[]>([]);
  const [activeTab,setActiveTab] = useState<'entry'|'preview'>('entry');
  const [loading,setLoading]   = useState(false);
  const [saving,setSaving]     = useState(false);
  const [saveErr,setSaveErr]   = useState('');
  const [dataLoaded,setDataLoaded] = useState(false);
  const [monthLocked, setMonthLocked] = useState(false);
  const [showAddEmp,setShowAddEmp] = useState(false);
  const [showImport,setShowImport] = useState(false);
  const [importData,setImportData] = useState<any>(null);
  const [importPreview,setImportPreview] = useState<{key:string, count:number}[]>([]);
  const [selectedImportKey,setSelectedImportKey] = useState<string>('');
  const saveTimer = useRef<ReturnType<typeof setTimeout>|null>(null);
  const isDirtyRef = useRef(false);       // true ONLY after actual user edit
  const activeYmRef = useRef({ year: now.getFullYear(), month: now.getMonth() });
  const latestEmployeesRef = useRef<Employee[]>([]);
  latestEmployeesRef.current = employees;

  const [catCodes,setCatCodes] = useState<Record<string,number>>(()=>{
    return {...DEFAULT_CAT_CODES, ...safeJsonParse(localStorage.getItem('catCodes'), {})};
  });
  useEffect(()=>{try{localStorage.setItem('catCodes',JSON.stringify(catCodes));}catch{}},[catCodes]);
  const allCats=useMemo(()=>Object.keys(catCodes).sort((a,b)=>(catCodes[a]??999)-(catCodes[b]??999)),[catCodes]);

  // ── TS Header (synced to MongoDB + localStorage fallback) ────────────
  const tsHdrKey = `tsHeader-${year}-${month}`;
  const [tsHdr, setTsHdr] = useState(TS_HDR_DEFAULT);
  const updHdr = (k: keyof typeof TS_HDR_DEFAULT, v: string) => {
    if (monthLocked) return;
    setTsHdr(p => {
      const n = { ...p, [k]: v };
      try { localStorage.setItem(tsHdrKey, JSON.stringify(n)); } catch {}
      authFetch(`/api/attendance/${year}/${month}/meta`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tsHeader: n }),
      }).catch(() => {});
      return n;
    });
  };

  // Toggle Month Lock / Freeze (persisted in MongoDB)
  const toggleMonthLock = async () => {
    const nextLocked = !monthLocked;
    if (nextLocked && isDirtyRef.current) {
      await flushPendingSave();
    }
    setMonthLocked(nextLocked);
    try {
      await authFetch(`/api/attendance/${year}/${month}/meta`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locked: nextLocked }),
      });
    } catch {
      setSaveErr('Could not sync lock state.');
    }
  };

  // Flush any pending unsaved edits immediately (before switching months/years)
  const flushPendingSave = useCallback(async () => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (!isDirtyRef.current || latestEmployeesRef.current.length === 0) return;
    const { year: sy, month: sm } = activeYmRef.current;
    const payload = latestEmployeesRef.current;
    isDirtyRef.current = false;
    try {
      await authFetch(`/api/attendance/${sy}/${sm}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ employees: payload }),
      });
    } catch {
      // ignore flush error, offline cache still preserved
    }
  }, []);

  // Load tsHeader + lock state from cloud (falling back to localStorage)
  useEffect(() => {
    const localHdr = safeJsonParse<Partial<typeof TS_HDR_DEFAULT>>(localStorage.getItem(`tsHeader-${year}-${month}`), {});
    setTsHdr({ ...TS_HDR_DEFAULT, ...localHdr });
    setMonthLocked(false);
    authFetch(`/api/attendance/${year}/${month}/meta`)
      .then(r => (r.ok ? r.json() : null))
      .then(meta => {
        if (!meta) return;
        if (meta.tsHeader) {
          const merged = { ...TS_HDR_DEFAULT, ...meta.tsHeader };
          setTsHdr(merged);
          try { localStorage.setItem(`tsHeader-${year}-${month}`, JSON.stringify(merged)); } catch {}
        }
        setMonthLocked(!!meta.locked);
      })
      .catch(() => {});
  }, [year, month]);

  // ── Load from MongoDB ──────────────────────────────────────────────
  const loadMonth = useCallback(async (y:number,m:number,forceSeed=false) => {
    await flushPendingSave();
    activeYmRef.current = { year: y, month: m };
    isDirtyRef.current = false;
    setLoading(true); setDataLoaded(false); setSaveErr('');
    const nd = buildDays(y,m); setDays(nd);
    const fillUpTo = getAutoFillUpTo(y,m,nd.length);

    // ── Ultimate fallback: JSON or hardcoded seed ──
    const applyJsonOrSeed = () => {
      const monthKey = `${MONTHS[m]} ${y}`;
      if (allMonthsData[monthKey] && allMonthsData[monthKey].length > 0) {
        const jsonEmps = allMonthsData[monthKey].map(e => {
          const s = [...(e.status || [])];
          while(s.length < nd.length) s.push('');
          nd.forEach((d,i)=>{ if(d.isSunday && !s[i]) s[i]='SUNDAY'; });
          return { ...e, status: s.slice(0, nd.length) };
        });
        setEmployees(sortByCategory(jsonEmps, catCodes));
      } else {
        setEmployees(sortByCategory(seedEmployees(nd,fillUpTo),catCodes));
      }
      if (forceSeed) isDirtyRef.current = true;
    };

    // ── Try previous month's saved data for carry-forward ──
    const loadPrevMonthEmployees = async (): Promise<Employee[] | null> => {
      const prevM = m === 0 ? 11 : m - 1;
      const prevY = m === 0 ? y - 1 : y;
      try {
        const prevSaved = await authFetch(`/api/attendance/${prevY}/${prevM}`).then(r => {
          if (!r.ok) return [];
          return r.json();
        });
        if (Array.isArray(prevSaved) && prevSaved.length > 0) {
          return prevSaved.map(e => ({
            ...e,
            id: crypto.randomUUID(),
            status: nd.map(d => d.isSunday ? 'SUNDAY' : ''),
            tsOverride: undefined,
          })) as Employee[];
        }
      } catch { /* ignore */ }
      return null;
    };

    const applySeedFallback = async () => {
      if (!forceSeed) {
        const prevEmps = await loadPrevMonthEmployees();
        if (prevEmps && prevEmps.length > 0) {
          setEmployees(sortByCategory(prevEmps, catCodes));
          return;
        }
      }
      applyJsonOrSeed();
    };

    // If saved employees exist but NO status is filled, treat as untouched → try carry-forward
    const hasRealStatus = (emps: Employee[]) =>
      emps.some(e => e.status.some(s => s !== '' && s !== 'SUNDAY'));

    try {
      const saved: Employee[] = forceSeed ? [] : await authFetch(`/api/attendance/${y}/${m}`).then(r => (r.ok ? r.json() : []));
      if(Array.isArray(saved) && saved.length>0 && hasRealStatus(saved)) {
        // Month has actual user-entered data — preserve ALL user edits (never overwrite from static JSON!)
        const aligned = saved.map(e => {
          const s=[...(e.status || [])];
          while(s.length<nd.length) s.push('');
          nd.forEach((d,i)=>{ if(d.isSunday&&!s[i]) s[i]='SUNDAY'; });
          return {...e, status:s.slice(0,nd.length)};
        });
        setEmployees(sortByCategory(aligned,catCodes));
      } else {
        // No data OR all-blank → try previous month carry-forward first
        await applySeedFallback();
      }
    } catch {
      await applySeedFallback();
    } finally { setLoading(false); setDataLoaded(true); }

  }, [catCodes, flushPendingSave]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(()=>{ loadMonth(year,month); },[loadMonth]);

  // ── Debounced auto-save (ONLY when user actually made edits!) ──────
  useEffect(()=>{
    if(!dataLoaded||employees.length===0||!isDirtyRef.current||monthLocked) return;
    if(saveTimer.current) clearTimeout(saveTimer.current);
    setSaveErr('');
    const targetY = activeYmRef.current.year;
    const targetM = activeYmRef.current.month;
    saveTimer.current = setTimeout(async()=>{
      setSaving(true);
      try {
        const r = await authFetch(`/api/attendance/${targetY}/${targetM}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ employees }),
        });
        if(!r.ok) {
          const errBody = await r.json().catch(() => ({}));
          throw new Error(errBody.error || 'Auto-save failed.');
        }
        isDirtyRef.current = false;
      } catch (err: any) { setSaveErr(err?.message || 'Auto-save failed.'); }
      finally { setSaving(false); }
    },1200);
    return ()=>{ if(saveTimer.current) clearTimeout(saveTimer.current); };
  },[employees,dataLoaded,monthLocked]);

  // Helper to mark state dirty on any user mutation
  const mutateEmployees = (updater: (prev: Employee[]) => Employee[]) => {
    if (monthLocked) return;
    isDirtyRef.current = true;
    setEmployees(updater);
  };

  // ── Controls ──────────────────────────────────────────────────────
  const handleAdd = () => {
    if (monthLocked) return;
    setShowAddEmp(true);
  };
  const doAddEmp = (name:string, pf:string, tno:string, cat:string, wo:string) => {
    const nd=buildDays(year,month); const fu=getAutoFillUpTo(year,month,nd.length);
    const newSr=Math.max(0,...employees.map(e=>e.sr))+1;
    mutateEmployees(p=>sortByCategory([...p,mkEmp(newSr,name,pf,tno,cat,wo,nd,fu)],catCodes));
    setShowAddEmp(false);
  };
  const updField = (id:string,f:keyof Employee,v:string) =>
    mutateEmployees(p=>{const u=p.map(e=>e.id===id?{...e,[f]:v}:e);return f==='category'?sortByCategory(u,catCodes):u;});
  const updStatus = (id:string,di:number,v:string) =>
    mutateEmployees(p=>p.map(e=>{if(e.id!==id)return e;const s=[...e.status];s[di]=v;return{...e,status:s};}));
  const removeEmp = (id:string) => {
    if (monthLocked) return;
    const emp = employees.find(e => e.id === id);
    if (!window.confirm(`Remove employee "${emp?.name || 'this employee'}" from ${MONTHS[month]} ${year}?`)) return;
    mutateEmployees(p=>p.filter(e=>e.id!==id).map((e,i)=>({...e,sr:i+1})));
  };

  // ── Bulk Mark: mark all employees on a given day with a status ────────────────
  const [quickFillStatus, setQuickFillStatus] = useState<string>('P');
  const markDayStatus = (di: number, status: string) => {
    mutateEmployees(p => p.map(e => {
      const s = [...e.status];
      if (s[di] !== 'SUNDAY') s[di] = status;
      return { ...e, status: s };
    }));
  };
  const markAllDaysStatus = (status: string) => {
    mutateEmployees(p => p.map(e => ({
      ...e,
      status: e.status.map(s => s === 'SUNDAY' ? 'SUNDAY' : status),
    })));
  };

  // TS override setter & clean reset (deletes key instead of pinning old computed value)
  const setTsOv = (id:string, field:keyof TsOverride, v:number) =>
    mutateEmployees(p=>p.map(e=>e.id!==id?e:{...e, tsOverride:{...e.tsOverride,[field]:v}}));
  const clearTsOv = (id:string, field:keyof TsOverride) =>
    mutateEmployees(p=>p.map(e=>{
      if(e.id!==id) return e;
      const next: TsOverride = {...(e.tsOverride || {})};
      delete next[field];
      return {...e, tsOverride: Object.keys(next).length ? next : undefined};
    }));

  const exportMonthJSON = () => {
    const dataStr = JSON.stringify(employees, null, 2);
    const blob = new Blob([dataStr], {type: "application/json"});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `Attendance-${MONTHS[month]}-${year}.json`; a.click(); URL.revokeObjectURL(url);
  };

  const dailyPres = useMemo(
    ()=>days.map((_,di)=>employees.filter(e=>e.status[di]==='P').length),
    [employees,days]
  );

  // ── Derived TS data ───────────────────────────────────────────────
  const tsEmployees = useMemo(()=>employees.filter(e=>e.tno!=='SSE'),[employees]);
  const workOrders  = useMemo(()=>Array.from(new Set(tsEmployees.map(e=>e.workOrder).filter(Boolean))),[tsEmployees]);
  const tsCatOrder  = useMemo(()=>{const cats=Array.from(new Set(tsEmployees.map(e=>e.category)));return cats.sort((a,b)=>(catCodes[a]??999)-(catCodes[b]??999));},[tsEmployees,catCodes]);

  // ── PDF Export — Executive Portrait A4, official Railways TS format ────────
  const downloadPDF = () => {
    const doc = new jsPDF({ orientation: 'portrait', format: 'a4', unit: 'mm' });
    const PW = 210, ML = 12;

    let y = drawPdfHeader(
      doc,
      tsHdr.title.toUpperCase(),
      `Pay Group: 0827  •  Period: ${MONTHS[month]} ${year}  •  Section: ${tsHdr.section}`,
      'TIME SHEET'
    );

    // Bordered Official Metadata Strip
    doc.setFillColor(...THEME.pdf.zebra);
    doc.setDrawColor(...THEME.pdf.slate200);
    doc.setLineWidth(0.3);
    doc.roundedRect(ML, y, PW - ML * 2, 10, 1.5, 1.5, 'FD');

    doc.setFontSize(7.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...THEME.pdf.navy);
    const fromStr = `01/${String(month + 1).padStart(2, '0')}/${year}`;
    const toStr = `${String(days.length).padStart(2, '0')}/${String(month + 1).padStart(2, '0')}/${year}`;
    doc.text(`Date From: ${fromStr}   To: ${toStr}`, ML + 4, y + 6.3);
    doc.text(`Section: ${tsHdr.section}  |  Sec. Code: ${tsHdr.secCode}  |  Consignee: ${tsHdr.consignee}`, PW - ML - 4, y + 6.3, { align: 'right' });
    y += 13.5;

    // Per-category tables with properly merged Work Order colSpan headers
    tsCatOrder.forEach(cat => {
      const rows = tsEmployees.filter(e => e.category === cat);
      if (!rows.length) return;
      type WoSums = { cr: number; leave: number; nh: number; duty: number; lncod: number; hours: number; total: number };
      const wos: Record<string, WoSums> = {};
      workOrders.forEach(wo => { wos[wo] = { cr: 0, leave: 0, nh: 0, duty: 0, lncod: 0, hours: 0, total: 0 }; });
      let catTot = 0;

      const head: any[][] = [
        [
          { content: 'Category', rowSpan: 2, styles: { valign: 'middle' } },
          { content: 'Code', rowSpan: 2, styles: { valign: 'middle' } },
          { content: 'T.No', rowSpan: 2, styles: { valign: 'middle' } },
          ...workOrders.map(wo => ({ content: `WORK ORDER: ${wo}`, colSpan: 6, styles: { halign: 'center' } })),
          { content: 'Total', rowSpan: 2, styles: { valign: 'middle' } },
        ],
        [
          ...workOrders.flatMap(() => ['CR', 'LEAVE', 'NH', 'ON DUTY', 'L+NH+CR+OD', 'Hours']),
        ],
      ];

      const body: (string | number)[][] = [];
      rows.forEach((e, ri) => {
        const tv = getTsVals(e, days.length);
        catTot += tv.total;
        const wo = e.workOrder;
        if (wos[wo]) {
          wos[wo].cr += tv.cr; wos[wo].leave += tv.leave; wos[wo].nh += tv.nh;
          wos[wo].duty += tv.duty; wos[wo].lncod += tv.lncod; wos[wo].hours += tv.hours; wos[wo].total += tv.total;
        }
        body.push([
          ri === 0 ? cat : '',
          ri === 0 ? (catCodes[cat] ?? '') : '',
          e.tno.split('/')[0],
          ...workOrders.flatMap(wo2 => {
            const is = wo === wo2;
            return [is ? tv.cr : '', is ? tv.leave : '', is ? tv.nh : '', is ? tv.duty : '', is ? tv.lncod : '', is ? tv.hours : ''];
          }),
          tv.total,
        ]);
      });

      const foot: any[][] = [[
        { content: 'Total Hours', colSpan: 3, styles: { halign: 'right', fontStyle: 'bold' } },
        ...workOrders.flatMap(wo2 => [wos[wo2].cr, wos[wo2].leave, wos[wo2].nh, wos[wo2].duty, wos[wo2].lncod, wos[wo2].hours]),
        catTot,
      ]];

      autoTable(doc, {
        head,
        body,
        foot,
        startY: y,
        styles: { fontSize: 6.5, cellPadding: 1.2, font: 'helvetica', lineColor: THEME.pdf.slate200, lineWidth: 0.18 },
        headStyles: { fillColor: THEME.pdf.navy, textColor: THEME.pdf.white, fontStyle: 'bold', halign: 'center' },
        footStyles: { fillColor: THEME.pdf.totalBg, textColor: THEME.pdf.navy, fontStyle: 'bold', halign: 'center' },
        alternateRowStyles: { fillColor: THEME.pdf.zebra },
        bodyStyles: { halign: 'center' },
        columnStyles: { 0: { fontStyle: 'bold' }, 2: { fontStyle: 'bold' } },
        margin: { left: ML, right: ML, bottom: 16 },
      });
      y = ((doc as any).lastAutoTable?.finalY || y) + 3.5;
    });

    // Grand summary — per-category, per-work-order
    if (y > doc.internal.pageSize.getHeight() - 62) {
      doc.addPage();
      y = 14;
    } else {
      y += 2;
    }

    doc.setFillColor(...THEME.pdf.indigo);
    doc.roundedRect(ML, y, PW - ML * 2, 6.5, 1.2, 1.2, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(...THEME.pdf.white);
    doc.text('GRAND SUMMARY — CATEGORY & WORK ORDER WISE HOURS', ML + 4, y + 4.4);
    y += 8.5;

    type GS = { cr: number; leave: number; nh: number; duty: number; lncod: number; hours: number };
    const gs: Record<string, GS> = {};
    workOrders.forEach(wo => { gs[wo] = { cr: 0, leave: 0, nh: 0, duty: 0, lncod: 0, hours: 0 }; });
    const catSummaryRows: (string | number)[][] = [];
    let grandTot = 0;

    tsCatOrder.forEach(cat => {
      const cr2 = tsEmployees.filter(e => e.category === cat);
      const csByWo: Record<string, GS> = {};
      workOrders.forEach(wo => { csByWo[wo] = { cr: 0, leave: 0, nh: 0, duty: 0, lncod: 0, hours: 0 }; });
      let ct2 = 0;
      cr2.forEach(e => {
        const tv = getTsVals(e, days.length);
        ct2 += tv.total; grandTot += tv.total;
        const wo = e.workOrder;
        if (gs[wo]) { gs[wo].cr += tv.cr; gs[wo].leave += tv.leave; gs[wo].nh += tv.nh; gs[wo].duty += tv.duty; gs[wo].lncod += tv.lncod; gs[wo].hours += tv.hours; }
        if (csByWo[wo]) { csByWo[wo].cr += tv.cr; csByWo[wo].leave += tv.leave; csByWo[wo].nh += tv.nh; csByWo[wo].duty += tv.duty; csByWo[wo].lncod += tv.lncod; csByWo[wo].hours += tv.hours; }
      });
      catSummaryRows.push([
        cat,
        catCodes[cat] ?? '',
        ...workOrders.flatMap(wo2 => {
          const c = csByWo[wo2] || { cr: 0, leave: 0, nh: 0, duty: 0, lncod: 0, hours: 0 };
          return [c.cr, c.leave, c.nh, c.duty, c.lncod, c.hours];
        }),
        ct2,
      ]);
    });

    const sumHead: any[][] = [
      [
        { content: 'Category', rowSpan: 2, styles: { valign: 'middle' } },
        { content: 'Code', rowSpan: 2, styles: { valign: 'middle' } },
        ...workOrders.map(wo => ({ content: `WORK ORDER: ${wo}`, colSpan: 6, styles: { halign: 'center' } })),
        { content: 'Total', rowSpan: 2, styles: { valign: 'middle' } },
      ],
      [
        ...workOrders.flatMap(() => ['CR', 'LEAVE', 'NH', 'ON DUTY', 'L+NH+CR+OD', 'Hours']),
      ],
    ];
    const sumFoot: any[][] = [[
      { content: 'GRAND TOTAL HOURS', colSpan: 2, styles: { halign: 'right', fontStyle: 'bold' } },
      ...workOrders.flatMap(wo2 => [gs[wo2].cr, gs[wo2].leave, gs[wo2].nh, gs[wo2].duty, gs[wo2].lncod, gs[wo2].hours]),
      grandTot,
    ]];

    autoTable(doc, {
      head: sumHead,
      body: catSummaryRows,
      foot: sumFoot,
      startY: y,
      styles: { fontSize: 6.6, cellPadding: 1.3, font: 'helvetica', lineColor: THEME.pdf.slate200, lineWidth: 0.18 },
      headStyles: { fillColor: THEME.pdf.navy, textColor: THEME.pdf.white, fontStyle: 'bold', halign: 'center' },
      footStyles: { fillColor: THEME.pdf.navy, textColor: THEME.pdf.white, fontStyle: 'bold', halign: 'center' },
      alternateRowStyles: { fillColor: THEME.pdf.zebra },
      bodyStyles: { halign: 'center' },
      columnStyles: { 0: { fontStyle: 'bold' } },
      margin: { left: ML, right: ML, bottom: 18 },
    });
    y = ((doc as any).lastAutoTable?.finalY || y) + 12;

    if (y > doc.internal.pageSize.getHeight() - 24) {
      doc.addPage();
      y = 22;
    }

    // Place (left) & Signatory (right)
    doc.setFontSize(8);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...THEME.pdf.slate900);
    doc.text(`Place: ${tsHdr.place}`, ML, y + 4);
    doc.text(tsHdr.signatory, PW - ML, y, { align: 'right' });
    doc.setDrawColor(...THEME.pdf.navy);
    doc.setLineWidth(0.35);
    doc.line(PW - ML - 44, y + 5, PW - ML, y + 5);
    doc.setFontSize(7);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...THEME.pdf.slate600);
    doc.text('Signature & Official Stamp', PW - ML - 22, y + 9, { align: 'center' });

    stampPdfFooters(doc, `Time Sheet (${MONTHS[month]} ${year}) • ${tsHdr.section} • Bhavnagar Workshop`);
    doc.save(`TimeSheet-${MONTHS[month]}-${year}.pdf`);
  };

  // ── Excel Export — Styled (ExcelJS) ──────────────────────────────
  const downloadExcel = async () => {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Attendance Register'; wb.created = new Date();

    // ── Shared style helpers ──
    const NAVY='FF12213D', CREAM='FFF5F3EC', CREAM2='FFEFECDF', TOTBG='FFF0EEE6', WHITE='FFFFFFFF';
    const navyFill  = (a?:string): ExcelJS.Fill => ({type:'pattern',pattern:'solid',fgColor:{argb:a||NAVY}});
    const solidFill = (a:string):  ExcelJS.Fill => ({type:'pattern',pattern:'solid',fgColor:{argb:a}});
    const thinBorder = (color='FFD8D3C4'): Partial<ExcelJS.Borders> => ({
      top:{style:'thin',color:{argb:color}}, bottom:{style:'thin',color:{argb:color}},
      left:{style:'thin',color:{argb:color}}, right:{style:'thin',color:{argb:color}},
    });
    const medBorder = (): Partial<ExcelJS.Borders> => ({
      top:{style:'medium',color:{argb:NAVY}}, bottom:{style:'medium',color:{argb:NAVY}},
      left:{style:'medium',color:{argb:NAVY}}, right:{style:'medium',color:{argb:NAVY}},
    });
    const hdrFont  = (sz=9): Partial<ExcelJS.Font> => ({bold:true,size:sz,color:{argb:WHITE},name:'Calibri'});
    const bodyFont = (sz=9,bold=false,color='FF12213D'): Partial<ExcelJS.Font> => ({bold,size:sz,color:{argb:color},name:'Calibri'});
    const ctrAlign: Partial<ExcelJS.Alignment> = {horizontal:'center',vertical:'middle',wrapText:false};
    const leftAlign: Partial<ExcelJS.Alignment> = {horizontal:'left',vertical:'middle'};

    const statusFill = (s:string): ExcelJS.Fill => {
      if(s==='P')       return solidFill('FFE4F3E9');
      if(s==='A')       return solidFill('FFFBE7E4');
      if(['LAP','LHAP','CL','LEAVE','1/2 LEAVE'].includes(s)) return solidFill('FFF1E9F4');
      if(s==='NH')      return solidFill('FFFFF3E0');
      if(s==='CR')      return solidFill('FFDBEAFE');
      if(s==='DUTY')    return solidFill('FFE3F0EE');
      if(s==='SUNDAY')  return solidFill('FFECEAE4');
      return solidFill(WHITE);
    };
    const statusFont = (s:string): Partial<ExcelJS.Font> => {
      if(s==='P')       return {color:{argb:'FF2E7D4F'},bold:true,size:8,name:'Calibri'};
      if(s==='A')       return {color:{argb:'FFB23A2E'},bold:true,size:8,name:'Calibri'};
      if(['LAP','LHAP','CL','LEAVE','1/2 LEAVE'].includes(s)) return {color:{argb:'FF6E4A7E'},bold:true,size:7,name:'Calibri'};
      if(s==='NH')      return {color:{argb:'FFB45309'},bold:true,size:8,name:'Calibri'};
      if(s==='CR')      return {color:{argb:'FF1D4ED8'},bold:true,size:8,name:'Calibri'};
      if(s==='DUTY')    return {color:{argb:'FF0F766E'},bold:true,size:8,name:'Calibri'};
      if(s==='SUNDAY')  return {color:{argb:'FF8A8377'},size:7,name:'Calibri'};
      return {color:{argb:'FF12213D'},size:8,name:'Calibri'};
    };

    // ════════════════════════════════════════════════════════════
    // SHEET 1 — Attendance Register
    // ════════════════════════════════════════════════════════════
    const ws1 = wb.addWorksheet(`Attendance ${MONTHS[month].slice(0,3)} ${year}`, {
      views:[{state:'frozen',ySplit:3}],
      properties:{tabColor:{argb:'FF12213D'}},
    });
    const INFO_COLS = 6; const TOT_COLS = 8; const nDays = days.length;
    const totalC = INFO_COLS + nDays + TOT_COLS;

    // Row 1 — Title
    ws1.mergeCells(1,1,1,totalC);
    const t1 = ws1.getCell(1,1);
    t1.value = `ATTENDANCE REGISTER  —  ${MONTHS[month]} ${year}  |  PAY GROUP 0827  |  BVP WORKSHOP`;
    t1.style = {font:hdrFont(13),fill:navyFill(),alignment:{horizontal:'center',vertical:'middle'},border:medBorder()};
    ws1.getRow(1).height = 24;

    // Row 2 — Sub-info
    ws1.mergeCells(2,1,2,totalC);
    const t2 = ws1.getCell(2,1);
    t2.value = `Section: Scrap  |  Pay Group: 0827  |  Unit: BVP Workshop  |  ${MONTHS[month]} ${year}`;
    t2.style = {font:{...hdrFont(9),bold:false},fill:solidFill('FF1F3560'),alignment:{horizontal:'center',vertical:'middle'},border:medBorder()};
    ws1.getRow(2).height = 16;

    // Row 3 — Column headers
    const dayHeaders = days.map(d => d.num);
    ws1.addRow(['Sr.','Name','PF No.','T.No / Desig.','Category','Work Order',...dayHeaders,'P','A','CR','LV','NH','DT','TOT','MDH']);
    const hRow = ws1.getRow(3); hRow.height = 18;
    hRow.eachCell((cell, col) => {
      const isSunDay = col > INFO_COLS && col <= INFO_COLS+nDays && days[col-INFO_COLS-1].isSunday;
      cell.style = {
        font: hdrFont(isSunDay?8:9),
        fill: isSunDay ? solidFill('FF5B5648') : navyFill(),
        alignment: ctrAlign, border: thinBorder(),
      };
    });

    // Data rows
    employees.forEach((e, ei) => {
      const t = computeTotals(e, days.length);
      const rowData: (string|number)[] = [e.sr,e.name,e.pf,e.tno,e.category,e.workOrder,
        ...e.status, t.present,t.absent,t.crHrs,t.leaveHrs,t.nhHrs,t.dutyHrs,t.totalHrs,t.monthDutyHr];
      const row = ws1.addRow(rowData);
      row.height = 16;
      const rowBg = ei%2===0 ? solidFill(WHITE) : solidFill(CREAM);
      row.eachCell((cell, col) => {
        cell.style = {font:bodyFont(9), fill:rowBg, alignment:ctrAlign, border:thinBorder()};
      });
      row.getCell(2).style = {...row.getCell(2).style, alignment:leftAlign};

      // Status cells
      e.status.forEach((s, si) => {
        const cell = row.getCell(INFO_COLS+1+si);
        cell.style = {font:statusFont(s), fill:statusFill(s), alignment:ctrAlign, border:thinBorder()};
      });
      // Totals
      for(let i=0;i<TOT_COLS;i++) {
        const cell = row.getCell(INFO_COLS+nDays+1+i);
        cell.style = {font:bodyFont(9,true), fill:solidFill(CREAM2), alignment:ctrAlign, border:thinBorder()};
      }
    });

    // Footer: Daily totals
    const dailyP = days.map((_,di)=>employees.filter(e=>e.status[di]==='P').length);
    const ftData: (string|number)[] = ['','','','','','DAILY P →',...dailyP,'','','','','','','',''];
    const ft = ws1.addRow(ftData);
    ft.height = 16;
    ft.eachCell(cell => {
      cell.style = {font:bodyFont(9,true,'FF12213D'), fill:solidFill(TOTBG), alignment:ctrAlign, border:thinBorder()};
    });
    ft.getCell(6).style = {...ft.getCell(6).style, alignment:{horizontal:'right',vertical:'middle'}};

    // Column widths
    ws1.getColumn(1).width=5; ws1.getColumn(2).width=24; ws1.getColumn(3).width=15;
    ws1.getColumn(4).width=14; ws1.getColumn(5).width=9; ws1.getColumn(6).width=12;
    for(let i=7;i<=6+nDays;i++) ws1.getColumn(i).width=5.5;
    for(let i=7+nDays;i<=totalC;i++) ws1.getColumn(i).width=5.5;

    // ════════════════════════════════════════════════════════════
    // SHEET 2 — Time Sheet (matching preview layout)
    // ════════════════════════════════════════════════════════════
    const ws2 = wb.addWorksheet(`TimeSheet ${MONTHS[month].slice(0,3)} ${year}`, {
      properties:{tabColor:{argb:'FF1F7A6C'}},
    });
    const tsWOs: string[] = Array.from(new Set(tsEmployees.map(e=>e.workOrder).filter(Boolean))) as string[];
    const tsCatOrd = (Array.from(new Set(tsEmployees.map(e=>e.category))) as string[]).sort((a,b)=>(catCodes[a]??999)-(catCodes[b]??999));
    const perWOCols = 6; // CR LEAVE NH DUTY LNCOD HOURS
    const tsTotalC = 3 + tsWOs.length*perWOCols + 1; // Cat+Code+TNo + WOs + Total

    // Column widths for TS sheet
    ws2.getColumn(1).width=10; ws2.getColumn(2).width=7; ws2.getColumn(3).width=8;
    for(let i=4;i<=3+tsWOs.length*perWOCols;i++) ws2.getColumn(i).width=11;
    ws2.getColumn(3+tsWOs.length*perWOCols+1).width=9;

    let tsRow = 1;

    // Title row
    ws2.mergeCells(tsRow,1,tsRow,tsTotalC);
    const ts1 = ws2.getCell(tsRow,1);
    ts1.value = tsHdr.title;
    ts1.style = {font:hdrFont(13),fill:navyFill(),alignment:{horizontal:'center',vertical:'middle'},border:medBorder()};
    ws2.getRow(tsRow).height=24; tsRow++;

    // Info row
    ws2.mergeCells(tsRow,1,tsRow,tsTotalC);
    const ts2 = ws2.getCell(tsRow,1);
    ts2.value = `Section: ${tsHdr.section}  |  Sec. Code: ${tsHdr.secCode}  |  Consignee Code: ${tsHdr.consignee}  |  From: 01/${String(month+1).padStart(2,'0')}/${year}  To: ${days.length}/${String(month+1).padStart(2,'0')}/${year}`;
    ts2.style = {font:{...hdrFont(9),bold:false},fill:solidFill('FF1F3560'),alignment:{horizontal:'center',vertical:'middle'},border:medBorder()};
    ws2.getRow(tsRow).height=16; tsRow++;

    const addTSBlankRow = () => {
      ws2.mergeCells(tsRow,1,tsRow,tsTotalC);
      ws2.getRow(tsRow).height=5;
      tsRow++;
    };
    addTSBlankRow();

    // Helper: add category table header
    const addCatHeader = (title:string) => {
      // Row: WORK ORDER header
      ws2.getCell(tsRow,1).value='Category';
      ws2.getCell(tsRow,2).value='Code';
      ws2.getCell(tsRow,3).value='T.No.';
      tsWOs.forEach((wo,wi)=>{
        const startC=4+wi*perWOCols;
        ws2.mergeCells(tsRow,startC,tsRow,startC+perWOCols-1);
        ws2.getCell(tsRow,startC).value='WORK ORDER NUMBER';
      });
      ws2.getCell(tsRow,3+tsWOs.length*perWOCols+1).value='Total';
      const r1=ws2.getRow(tsRow); r1.height=14;
      r1.eachCell((c,col)=>{if(col<=tsTotalC)c.style={font:hdrFont(9),fill:navyFill(),alignment:ctrAlign,border:thinBorder()};});
      tsRow++;

      // Row: WO numbers
      ws2.getCell(tsRow,1).value=''; ws2.getCell(tsRow,2).value=''; ws2.getCell(tsRow,3).value='';
      tsWOs.forEach((wo,wi)=>{
        const startC=4+wi*perWOCols;
        ws2.mergeCells(tsRow,startC,tsRow,startC+perWOCols-1);
        ws2.getCell(tsRow,startC).value=wo;
      });
      ws2.getCell(tsRow,3+tsWOs.length*perWOCols+1).value='';
      const r2=ws2.getRow(tsRow); r2.height=14;
      r2.eachCell((c,col)=>{if(col<=tsTotalC)c.style={font:hdrFont(9),fill:navyFill(),alignment:ctrAlign,border:thinBorder()};});
      tsRow++;

      // Row: CR LEAVE NH ON DUTY L+NH+CR+ON DUTY HOURS
      ws2.getCell(tsRow,1).value=''; ws2.getCell(tsRow,2).value=''; ws2.getCell(tsRow,3).value='';
      tsWOs.forEach((_,wi)=>{
        ['CR','LEAVE','NH','ON DUTY','L+NH+CR+ON DUTY','Hours'].forEach((h,hi)=>{
          const c=ws2.getCell(tsRow,4+wi*perWOCols+hi);
          c.value=h;
        });
      });
      ws2.getCell(tsRow,3+tsWOs.length*perWOCols+1).value='';
      const r3=ws2.getRow(tsRow); r3.height=15;
      r3.eachCell((c,col)=>{if(col<=tsTotalC)c.style={font:bodyFont(8,true,NAVY),fill:solidFill(CREAM2),alignment:ctrAlign,border:thinBorder()};});
      tsRow++;
    };

    // Per-category tables
    const grandSums: Record<string,{cr:number;leave:number;nh:number;duty:number;lncod:number;hours:number}> = {};
    tsWOs.forEach(wo=>{grandSums[wo]={cr:0,leave:0,nh:0,duty:0,lncod:0,hours:0};});
    let grandTotal=0;
    const catSummary: {cat:string; cs:Record<string,number[]>; ct:number}[] = [];

    tsCatOrd.forEach(cat=>{
      const rows=tsEmployees.filter(e=>e.category===cat);
      if(!rows.length) return;
      addCatHeader(cat);

      const woCatSums: Record<string,number[]>={};
      tsWOs.forEach(wo=>{woCatSums[wo]=[0,0,0,0,0,0];});
      let catTot=0;
      const dataStartRow=tsRow;

      rows.forEach((e,ri)=>{
        const tv=getTsVals(e,days.length);
        catTot+=tv.total; grandTotal+=tv.total;
        const wo=e.workOrder;
        if(woCatSums[wo]){woCatSums[wo][0]+=tv.cr;woCatSums[wo][1]+=tv.leave;woCatSums[wo][2]+=tv.nh;woCatSums[wo][3]+=tv.duty;woCatSums[wo][4]+=tv.lncod;woCatSums[wo][5]+=tv.hours;}
        if(grandSums[wo]){grandSums[wo].cr+=tv.cr;grandSums[wo].leave+=tv.leave;grandSums[wo].nh+=tv.nh;grandSums[wo].duty+=tv.duty;grandSums[wo].lncod+=tv.lncod;grandSums[wo].hours+=tv.hours;}

        const rowBg = ri%2===0 ? solidFill(WHITE) : solidFill(CREAM);
        ws2.getCell(tsRow,3).value=e.tno.split('/')[0];
        tsWOs.forEach((wo2,wi)=>{
          const isThis=wo===wo2;
          const vals=isThis?[tv.cr,tv.leave,tv.nh,tv.duty,tv.lncod,tv.hours]:['','','','','',''];
          vals.forEach((v,vi)=>{ ws2.getCell(tsRow,4+wi*perWOCols+vi).value=v; });
        });
        ws2.getCell(tsRow,3+tsWOs.length*perWOCols+1).value=tv.total;
        const dr=ws2.getRow(tsRow); dr.height=15;
        dr.eachCell((c,col)=>{if(col<=tsTotalC)c.style={font:bodyFont(9),fill:rowBg,alignment:ctrAlign,border:thinBorder()};});
        ws2.getCell(tsRow,3+tsWOs.length*perWOCols+1).style={font:bodyFont(9,true),fill:rowBg,alignment:ctrAlign,border:thinBorder()};
        tsRow++;
      });

      // Merge Cat + Code cells
      if(rows.length>1) {
        ws2.mergeCells(dataStartRow,1,dataStartRow+rows.length-1,1);
        ws2.mergeCells(dataStartRow,2,dataStartRow+rows.length-1,2);
      }
      ws2.getCell(dataStartRow,1).value=cat;
      ws2.getCell(dataStartRow,1).style={font:bodyFont(9,true),fill:solidFill(CREAM),alignment:ctrAlign,border:thinBorder()};
      ws2.getCell(dataStartRow,2).value=catCodes[cat]??'';
      ws2.getCell(dataStartRow,2).style={font:bodyFont(9),fill:solidFill(CREAM),alignment:ctrAlign,border:thinBorder()};

      // Total row
      ws2.getCell(tsRow,1).value='Total Hours';
      ws2.mergeCells(tsRow,1,tsRow,3);
      tsWOs.forEach((wo2,wi)=>{
        [woCatSums[wo2][0],woCatSums[wo2][1],woCatSums[wo2][2],woCatSums[wo2][3],woCatSums[wo2][4],woCatSums[wo2][5]].forEach((v,vi)=>{ ws2.getCell(tsRow,4+wi*perWOCols+vi).value=v; });
      });
      ws2.getCell(tsRow,3+tsWOs.length*perWOCols+1).value=catTot;
      const totRow=ws2.getRow(tsRow); totRow.height=15;
      totRow.eachCell((c,col)=>{if(col<=tsTotalC)c.style={font:bodyFont(9,true),fill:solidFill(TOTBG),alignment:ctrAlign,border:thinBorder()};});
      catSummary.push({cat, cs: Object.fromEntries(Object.entries(woCatSums).map(([k,v])=>[k,v] as [string,number[]])) as Record<string,number[]>, ct:catTot});
      tsRow++;
      addTSBlankRow();
    });

    // Grand summary table
    addCatHeader('GRAND SUMMARY');
    catSummary.forEach(({cat,cs,ct},ri)=>{
      ws2.getCell(tsRow,1).value=cat;
      ws2.getCell(tsRow,2).value=catCodes[cat]??'';
      tsWOs.forEach((wo,wi)=>{
        (cs[wo]||[0,0,0,0,0,0]).forEach((v:number,vi:number)=>{ ws2.getCell(tsRow,4+wi*perWOCols+vi).value=v; });
      });
      ws2.getCell(tsRow,3+tsWOs.length*perWOCols+1).value=ct;
      const r=ws2.getRow(tsRow); r.height=15;
      r.eachCell((c,col)=>{if(col<=tsTotalC)c.style={font:bodyFont(9,ri%2===0),fill:ri%2===0?solidFill(WHITE):solidFill(CREAM),alignment:ctrAlign,border:thinBorder()};});
      tsRow++;
    });
    // Grand total
    ws2.getCell(tsRow,1).value='Total Hours'; ws2.mergeCells(tsRow,1,tsRow,3);
    tsWOs.forEach((wo,wi)=>{
      [grandSums[wo].cr,grandSums[wo].leave,grandSums[wo].nh,grandSums[wo].duty,grandSums[wo].lncod,grandSums[wo].hours].forEach((v,vi)=>{ ws2.getCell(tsRow,4+wi*perWOCols+vi).value=v; });
    });
    ws2.getCell(tsRow,3+tsWOs.length*perWOCols+1).value=grandTotal;
    const gtRow=ws2.getRow(tsRow); gtRow.height=16;
    gtRow.eachCell((c,col)=>{if(col<=tsTotalC)c.style={font:hdrFont(9),fill:navyFill(),alignment:ctrAlign,border:thinBorder()};});
    tsRow+=2;

    // Signature
    ws2.mergeCells(tsRow,1,tsRow,3);
    ws2.getCell(tsRow,1).value=`Place: ${tsHdr.place}`;
    ws2.getCell(tsRow,1).style={font:bodyFont(9),alignment:leftAlign};
    ws2.mergeCells(tsRow,tsTotalC-1,tsRow,tsTotalC);
    ws2.getCell(tsRow,tsTotalC-1).value=tsHdr.signatory;
    ws2.getCell(tsRow,tsTotalC-1).style={font:bodyFont(9,true),alignment:{horizontal:'center',vertical:'middle'},border:{bottom:{style:'medium',color:{argb:NAVY}}}};

    configureExcelPrint(ws1, 'landscape', 3);
    configureExcelPrint(ws2, 'portrait');

    // ── Save ──
    await downloadWorkbook(wb, `Attendance-${MONTHS[month]}-${year}.xlsx`);
  };


  // ── Render ────────────────────────────────────────────────────────
  return (
    <>
      {/* Print: only TS preview prints, portrait A4 */}
      <style>{`
        @media print {
          .no-print { display: none !important; }
          .only-print-ts { display: block !important; }
          thead { display: table-header-group; }
          tr    { page-break-inside: avoid; }
          table {
            font-size: 8.5px !important;
            border-collapse: collapse !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          td, th {
            border: 0.6px solid #000 !important;
            padding: 1.5px 3px !important;
          }
          @page { size: A4 portrait; margin: 7mm; }
        }
        .only-print-ts { display: none; }
      `}</style>


      {/* ── TOP HEADER — hidden on print ── */}
      <div className="no-print w-full max-w-[1400px] mx-auto bg-[#F5F3EC] text-[#12213D] font-['IBM_Plex_Sans',sans-serif] px-6 pt-6">
        <div className="flex justify-between items-end border-b-[3px] border-[#12213D] pb-3">
          <div>
            <h1 className="font-['Rajdhani',sans-serif] font-bold text-[32px] m-0">Attendance Register</h1>
            <div className="text-[12px] text-[#3C4A66] mt-1 font-['IBM_Plex_Mono',monospace]">Daily status entry → auto totals → category-wise Time Sheet</div>
          </div>
          <div className="font-['IBM_Plex_Mono',monospace] text-[11px] text-right text-[#3C4A66] leading-[1.7]">
            PAY GROUP <b className="text-[#12213D]">0827</b> · DIRECT WORKER<br /><b className="text-[#12213D]">BVP WORKSHOP</b>
          </div>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-2 bg-white border border-[#D8D3C4] px-3 py-2.5 my-3 rounded-sm">
          <label className="text-[12px] text-[#3C4A66] font-semibold">Month</label>
          <select className="border border-[#D8D3C4] bg-white px-2 py-1.5 text-[13px] text-[#12213D] rounded-sm" value={month} onChange={e=>{const m=Number(e.target.value); setMonth(m); loadMonth(year,m);}}>
            {MONTHS.map((m,i)=><option key={m} value={i}>{m}</option>)}
          </select>
          <label className="text-[12px] text-[#3C4A66] font-semibold ml-2">Year</label>
          <input
            type="number"
            min={2000}
            max={2100}
            className="w-20 border border-[#D8D3C4] bg-white px-2 py-1.5 text-[13px] rounded-sm"
            value={yearInput}
            onChange={e => {
              const val = e.target.value;
              setYearInput(val);
              const parsed = Number(val);
              if (/^\d{4}$/.test(val) && parsed >= 2000 && parsed <= 2100) {
                setYear(parsed);
                loadMonth(parsed, month);
              }
            }}
            onBlur={() => {
              const parsed = Number(yearInput);
              if (!/^\d{4}$/.test(yearInput) || parsed < 2000 || parsed > 2100) {
                setYearInput(String(year));
              }
            }}
          />
          <button
            onClick={toggleMonthLock}
            title={monthLocked ? 'Month locked hai — unlock karke edit karein' : 'Finalized month ko lock karein taaki accidental edits na hon'}
            className={cn(
              "px-2.5 py-1 text-[12px] font-semibold rounded-sm border hover:opacity-80",
              monthLocked ? "bg-[#B23A2E] text-white border-[#B23A2E]" : "border-[#3C4A66] text-[#3C4A66] bg-white"
            )}
          >{monthLocked ? '🔒 Locked' : '🔓 Lock Month'}</button>
          <button disabled={monthLocked} onClick={()=>{ if(window.confirm('Are you sure you want to clear saved data and reset to default? This cannot be undone.')) loadMonth(year,month,true); }} title="Clear saved data and reload default seed" className="border border-[#B23A2E] text-[#B23A2E] px-2.5 py-1 text-[12px] font-semibold rounded-sm hover:opacity-80 disabled:opacity-40">Reset Seed</button>
          <span className={`no-print text-[11px] ml-1 ${saving?'text-[#E0A526]':saveErr?'text-[#B23A2E]':'text-[#2E7D4F]'}`}>
            {saving?'⏳ Saving…':saveErr?'⚠ '+saveErr:monthLocked?'🔒 Frozen':dataLoaded?'✓ Saved':''}
          </span>

          {/* ── Quick Fill: Bulk status setter ── */}
          <span className="w-px h-5 bg-[#D8D3C4] mx-1" />
          <label className="text-[11px] text-[#3C4A66] font-semibold">Quick Fill:</label>
          <select
            value={quickFillStatus}
            disabled={monthLocked}
            onChange={e => setQuickFillStatus(e.target.value)}
            className="border border-[#D8D3C4] bg-white px-2 py-1.5 text-[12px] text-[#12213D] rounded-sm disabled:opacity-50"
            title="Yeh status select karo phir niche buttons se apply karo"
          >
            {STATUS.filter(s=>s!=='').map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <button
            disabled={monthLocked}
            title={`Sab employees ke sab din ${quickFillStatus} karo (SUNDAY chhodke)`}
            onClick={() => { if(window.confirm(`Sab employees ke SAARE din '${quickFillStatus}' mark karo? (SUNDAY skip hogi)`)) markAllDaysStatus(quickFillStatus); }}
            className="border border-[#12213D] bg-[#12213D] text-white px-3 py-1 text-[11px] font-semibold rounded-sm hover:opacity-80 disabled:opacity-40"
          >All Days ✓</button>

          <span className="flex-1" />
          <button disabled={monthLocked} onClick={handleAdd} className="border border-[#12213D] px-4 py-2 text-[13px] font-semibold rounded-sm hover:opacity-80 disabled:opacity-40">+ Add Employee</button>
          <button disabled={monthLocked} onClick={()=>setShowImport(true)} className="border border-[#12213D] px-4 py-2 text-[13px] font-semibold rounded-sm hover:opacity-80 disabled:opacity-40">↓ Import</button>
          <button onClick={exportMonthJSON} className="border border-[#12213D] px-4 py-2 text-[13px] font-semibold rounded-sm hover:opacity-80">↑ Export</button>
          <button onClick={()=>setActiveTab('preview')} className="bg-[#E0A526] text-[#12213D] border border-[#E0A526] px-4 py-2 text-[13px] font-semibold rounded-sm hover:opacity-80">Generate Time Sheet</button>
          <button onClick={()=>window.print()} className="border border-[#12213D] px-4 py-2 text-[13px] font-semibold rounded-sm hover:opacity-80">🖨 Print</button>
          <button onClick={downloadPDF} className="bg-[#12213D] text-white px-4 py-2 text-[13px] font-semibold rounded-sm hover:opacity-80">↓ PDF</button>
          <button onClick={downloadExcel} className="bg-[#1F7A6C] text-white px-4 py-2 text-[13px] font-semibold rounded-sm hover:opacity-80">↓ Excel</button>
        </div>

        {/* Tabs */}
        <div className="flex gap-0.5">
          {(['entry','preview'] as const).map(t=>(
            <button key={t} onClick={()=>setActiveTab(t)}
              className={cn("border border-b-0 px-5 py-2 text-[13px] rounded-t-sm",
                activeTab===t?"bg-white border-[#12213D] font-bold text-[#12213D]":"bg-transparent border-[#D8D3C4] text-[#3C4A66]")}>
              {t==='entry'?'Attendance Entry':'Time Sheet Preview'}
            </button>
          ))}
        </div>
      </div>

      {/* ── MAIN CONTENT AREA ── */}
      <div className="w-full max-w-[1400px] mx-auto px-6 pb-20 font-['IBM_Plex_Sans',sans-serif]">

        {loading && <div className="bg-white border border-[#D8D3C4] p-8 text-center text-[#3C4A66]">Loading attendance data…</div>}

        {/* ENTRY TABLE — hidden on print */}
        {!loading && activeTab==='entry' && (
          <div className="no-print bg-white border border-[#D8D3C4] border-t-0 p-3 overflow-x-auto">
            <table className="border-collapse w-full text-[12px]">
              <thead>
                <tr>
                  <th className={TH_DARK} style={{position:'sticky',top:0,left:0,zIndex:20}}>Sr.</th>
                  <th className={TH_DARK} style={{position:'sticky',top:0,left:'28px',zIndex:20}}>Name</th>
                  <th className={TH_DARK} style={{position:'sticky',top:0,left:'168px',zIndex:20}}>PF No.</th>
                  <th className={TH_DARK} style={{position:'sticky',top:0,left:'288px',zIndex:20}}>T.No/Desig.</th>
                  <th className={TH_DARK} style={{position:'sticky',top:0,zIndex:10}}>Category</th>
                  <th className={TH_DARK} style={{position:'sticky',top:0,zIndex:10}}>Work Order</th>
                  {days.map((d,di)=>(
                    <th key={d.num} className={cn(TH_DARK, d.isSunday && "bg-[#5B5648]")} style={{position:'sticky',top:0,zIndex:10}}>
                      <div className="flex flex-col items-center gap-0" style={{minWidth:'52px'}}>
                        <span className="mb-0.5">{d.num}</span>
                        {!d.isSunday ? (
                          <select
                            title={`Day ${d.num}: sab employees ke liye status choose karo`}
                            value=""
                            onChange={e => { if(e.target.value) markDayStatus(di, e.target.value); }}
                            onClick={e => e.stopPropagation()}
                            className="no-print text-[8px] w-full bg-white/20 hover:bg-white/30 border-0 rounded text-white font-bold cursor-pointer focus:outline-none py-0.5 px-0"
                            style={{appearance:'none', WebkitAppearance:'none', textAlignLast:'center'}}
                          >
                            <option value="" disabled style={{background:'#12213D'}}>▾</option>
                            {STATUS.filter(s=>s!==''&&s!=='SUNDAY').map(s=>(
                              <option key={s} value={s} style={{background:'#12213D',color:'#fff'}}>{s}</option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-[8px] opacity-50 no-print">SUN</span>
                        )}
                      </div>
                    </th>
                  ))}

                  {["P","A","CR","LV","NH","DT","TOT","MDH",""].map((h,i)=>(
                    <th key={i} className={TH_DARK} style={{position:'sticky',top:0,zIndex:10}}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {employees.map(e=>{
                  const t=computeTotals(e,days.length);
                  return (
                    <tr key={e.id}>
                      <td className="font-['IBM_Plex_Mono',monospace] border border-[#D8D3C4] p-1 text-center text-[11px] text-[#3C4A66] bg-white sticky left-0 z-10">{e.sr}</td>
                      <td className="border border-[#D8D3C4] p-0.5 min-w-[140px] text-left bg-white sticky left-[28px] z-10">
                        <input type="text" className="w-full border-none bg-transparent text-[12px] text-[#12213D] px-0.5 focus:outline focus:outline-1 focus:outline-[#12213D] focus:bg-white" value={e.name} onChange={ev=>updField(e.id,'name',ev.target.value)} />
                      </td>
                      <td className="border border-[#D8D3C4] p-0.5 min-w-[120px] bg-white sticky left-[168px] z-10">
                        <input type="text" className="w-full border-none bg-transparent text-[12px] text-[#12213D] px-0.5 focus:outline focus:outline-1 focus:outline-[#12213D] focus:bg-white" value={e.pf} onChange={ev=>updField(e.id,'pf',ev.target.value)} />
                      </td>
                      <td className="border border-[#D8D3C4] p-0.5 min-w-[90px] bg-white sticky left-[288px] z-10">
                        <input type="text" className="w-full border-none bg-transparent text-[12px] text-[#12213D] px-0.5 focus:outline focus:outline-1 focus:outline-[#12213D] focus:bg-white" value={e.tno} onChange={ev=>updField(e.id,'tno',ev.target.value)} />
                      </td>
                      {([['category','min-w-[70px]'],['workOrder','min-w-[75px]']] as [keyof Employee,string][]).map(([f,cls])=>(
                        <td key={f} className={cn("border border-[#D8D3C4] p-0.5",cls)}>
                          <input type="text" className="w-full border-none bg-transparent text-[12px] text-[#12213D] px-0.5 focus:outline focus:outline-1 focus:outline-[#12213D] focus:bg-white" value={String(e[f]??'')} onChange={ev=>updField(e.id,f,ev.target.value)} />
                        </td>
                      ))}
                      {days.map((d,di)=>(
                        <td key={di} className={cn("border border-[#D8D3C4] p-0.5 text-center",d.isSunday&&"bg-[#EFEDE6]")}>
                          <select className={cn("w-[58px] text-[10.5px] p-0.5 border font-['IBM_Plex_Mono',monospace] font-semibold text-center rounded-[2px]",getStatusStyle(e.status[di]))}
                            value={e.status[di]} onChange={ev=>updStatus(e.id,di,ev.target.value)}>
                            {STATUS.map(s=><option key={s} value={s}>{s||'—'}</option>)}
                          </select>
                        </td>
                      ))}
                      {[t.present,t.absent,t.crHrs,t.leaveHrs,t.nhHrs,t.dutyHrs,t.totalHrs,t.monthDutyHr].map((v,i)=>(
                        <td key={i} className="bg-[#EFECDF] font-semibold font-['IBM_Plex_Mono',monospace] border border-[#D8D3C4] p-1 text-center text-[11px]">{v}</td>
                      ))}
                      <td className="border border-[#D8D3C4] p-1 text-center">
                        <button className="text-[#B23A2E] text-[11px] hover:bg-red-50 px-1.5 rounded" onClick={()=>removeEmp(e.id)}>✕</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={6} className="bg-[#F0EEE6] font-bold font-['IBM_Plex_Mono',monospace] border border-[#D8D3C4] p-1 text-right text-[11px]">DAILY TOTAL (Present)</td>
                  {days.map((_,di)=>(
                    <td key={di} className="bg-[#F0EEE6] font-bold font-['IBM_Plex_Mono',monospace] border border-[#D8D3C4] p-1 text-center text-[11px]">{dailyPres[di]}</td>
                  ))}
                  {Array(9).fill(null).map((_,i)=><td key={i} className="bg-[#F0EEE6] border border-[#D8D3C4]" />)}
                </tr>
              </tfoot>
            </table>
            {/* Legend */}
            <div className="flex gap-3 flex-wrap mt-2 text-[11px] text-[#3C4A66]">
              {[
                ['#2E7D4F','P — Present'],
                ['#B23A2E','A — Absent'],
                ['#6E4A7E','LAP/LHAP/CL/LEAVE'],
                ['#1565C0','CR'],
                ['#F57F17','DUTY'],
                ['#E0A526','NH'],
                ['#8A8377','SUNDAY'],
              ].map(([c,l])=>(
                <span key={l} className="inline-flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-[2px] inline-block" style={{background:c}} />{l}</span>
              ))}
              <span className="ml-auto text-[10px]">Blank = entry pending &nbsp;|&nbsp; Time Sheet CR/LEAVE/NH/ON DUTY cells are editable</span>
            </div>

          </div>
        )}

        {/* TIME SHEET PREVIEW — mounted hidden in Entry tab so Print works from BOTH tabs! */}
        {!loading && (
          <div className={cn("bg-white border border-[#D8D3C4] border-t-0 p-4 overflow-x-auto", activeTab !== 'preview' && "only-print-ts")} style={{fontFamily:'IBM Plex Mono,monospace'}}>

            {/* Mismatch warning bar */}
            {(()=>{
              const cnt=tsEmployees.filter(e=>{
                const t=computeTotals(e,days.length);
                const ov=e.tsOverride;
                return ov&&(ov.cr!==undefined&&ov.cr!==t.crHrs||ov.leave!==undefined&&ov.leave!==t.leaveHrs||ov.nh!==undefined&&ov.nh!==t.nhHrs||ov.duty!==undefined&&ov.duty!==t.dutyHrs);
              }).length;
              return cnt>0?(
                <div className="no-print mb-2 px-3 py-2 bg-yellow-50 border border-[#E0A526] rounded-sm text-[11.5px] text-[#7A5500] flex items-center gap-3">
                  <span>⚠ <b>{cnt} employee(s)</b> have manual overrides that differ from Attendance Entry data.</span>
                  <button disabled={monthLocked} onClick={()=>mutateEmployees(p=>p.map(e=>({...e,tsOverride:undefined})))} className="ml-auto border border-[#E0A526] px-2 py-0.5 rounded text-[11px] hover:bg-yellow-100 disabled:opacity-40">
                    Reset All to Computed
                  </button>
                </div>
              ):null;
            })()}

            {/* Header — double-click any field to edit */}
            <p className="no-print text-[10px] text-[#3C4A66] mb-1">💡 Double-click any heading, section, work order, or signature text to edit it. CR / LEAVE / NH / ON DUTY cells are directly editable.</p>
            <table className="w-full border-collapse text-[11.5px] mb-0" style={{WebkitPrintColorAdjust:'exact', printColorAdjust:'exact'}}>
              <tbody>
                <tr>
                  <td colSpan={workOrders.length*5+5} className="border border-[#12213D] p-0">
                    <div className="flex">
                      <div className="flex-1 flex items-center justify-center font-bold text-[13px] py-2 px-4 border-r border-[#12213D]">
                        <InlineEdit disabled={monthLocked} value={tsHdr.title} onChange={v=>updHdr('title',v)} className="font-bold text-[13px] text-center w-full" />
                      </div>
                      <div className="text-[10.5px] p-2 grid grid-cols-2 gap-x-3">
                        <span className="font-semibold">Section</span>
                        <InlineEdit disabled={monthLocked} value={tsHdr.section} onChange={v=>updHdr('section',v)} />
                        <span className="font-semibold">Sec. Code</span>
                        <InlineEdit disabled={monthLocked} value={tsHdr.secCode} onChange={v=>updHdr('secCode',v)} />
                        <span className="font-semibold">Consignee Code</span>
                        <InlineEdit disabled={monthLocked} value={tsHdr.consignee} onChange={v=>updHdr('consignee',v)} />
                      </div>
                    </div>
                  </td>
                </tr>
                <tr className="text-[11px]">
                  <td className="border border-[#D8D3C4] p-1 font-semibold">Date</td>
                  <td className="border border-[#D8D3C4] p-1 font-semibold">From</td>
                  <td className="border border-[#D8D3C4] p-1">01/{String(month+1).padStart(2,'0')}/{year}</td>
                  <td className="border border-[#D8D3C4] p-1 font-semibold">To</td>
                  <td className="border border-[#D8D3C4] p-1" colSpan={workOrders.length*5+1}>{days.length}/{String(month+1).padStart(2,'0')}/{year}</td>
                </tr>
              </tbody>
            </table>

            {/* Per-category tables with EDITABLE cells */}
            {tsCatOrder.map(cat=>{
              const rows=tsEmployees.filter(e=>e.category===cat);
              if(!rows.length) return null;
              type WS={cr:number;leave:number;nh:number;duty:number;lncod:number;hours:number};
              const woCatSums:Record<string,WS>={};
              workOrders.forEach(wo=>{woCatSums[wo]={cr:0,leave:0,nh:0,duty:0,lncod:0,hours:0};});
              let catTot=0; let catHoursTot=0;

              return (
                <table key={cat} className="w-full border-collapse text-[11.5px] mt-0" style={{WebkitPrintColorAdjust:'exact', printColorAdjust:'exact'}}>
                  <thead>
                    <tr className="bg-[#F5F3EC]">
                      <td className="border border-[#D8D3C4] p-1 font-bold text-center" rowSpan={2}>Category</td>
                      <td className="border border-[#D8D3C4] p-1 font-bold text-center" rowSpan={2}>Code</td>
                      <td className="border border-[#D8D3C4] p-1 font-bold text-center" rowSpan={2}>T.No.</td>
                      <td className="border border-[#D8D3C4] p-1 font-bold text-center" colSpan={workOrders.length*5+1}>WORK ORDER NUMBER</td>
                      <td className="border border-[#D8D3C4] p-1 font-bold text-center" rowSpan={2}>Total</td>
                    </tr>
                    <tr className="bg-[#F5F3EC]">
                      {workOrders.map(wo=>(
                        <React.Fragment key={wo}>
                          <td colSpan={4} className="border border-[#D8D3C4] p-0.5" />
                          <td className="border border-[#D8D3C4] p-1 font-bold text-center text-[10px]">{wo}</td>
                        </React.Fragment>
                      ))}
                      <td className="border border-[#D8D3C4] p-1 font-bold text-center text-[10px]">
                        <InlineEdit disabled={monthLocked} value={tsHdr.dutyWorkOrder} onChange={v=>updHdr('dutyWorkOrder',v)} className="text-center font-bold text-[10px]" />
                      </td>
                    </tr>
                    <tr className="bg-[#EFECDF] text-[10.5px]">
                      <td className="border border-[#D8D3C4] p-0.5"/><td className="border border-[#D8D3C4] p-0.5"/><td className="border border-[#D8D3C4] p-0.5"/>
                      {workOrders.map(wo=>(
                        <React.Fragment key={wo}>
                          {['CR','LEAVE','NH','ON DUTY','L+NH+CR+ON DUTY'].map(h=>(
                            <td key={h} className="border border-[#D8D3C4] p-0.5 text-center font-bold">{h}</td>
                          ))}
                        </React.Fragment>
                      ))}
                      <td className="border border-[#D8D3C4] p-0.5"/><td className="border border-[#D8D3C4] p-0.5"/>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((e,ri)=>{
                      const tv=getTsVals(e,days.length);
                      const tc=computeTotals(e,days.length); // computed (for mismatch check)
                      catTot+=tv.total; catHoursTot+=tv.hours;
                      const wo=e.workOrder;
                      if(woCatSums[wo]){woCatSums[wo].cr+=tv.cr;woCatSums[wo].leave+=tv.leave;woCatSums[wo].nh+=tv.nh;woCatSums[wo].duty+=tv.duty;woCatSums[wo].lncod+=tv.lncod;woCatSums[wo].hours+=tv.hours;}
                      return (
                        <tr key={e.id} className={ri%2===0?'bg-white':'bg-[#FAFAF7]'}>
                          {ri===0&&<td className="border border-[#D8D3C4] p-1 text-center font-semibold" rowSpan={rows.length}>{cat}</td>}
                          {ri===0&&<td className="border border-[#D8D3C4] p-1 text-center" rowSpan={rows.length}>{catCodes[cat]??''}</td>}
                          <td className={TD_NE}>{e.tno.split('/')[0]}</td>
                          {workOrders.map(wo2=>{
                            const isThis=wo===wo2;
                            return (
                              <React.Fragment key={wo2}>
                                <td className={TD_TS}>{isThis?<TsCell disabled={monthLocked} val={tv.cr} computed={tc.crHrs} onChange={v=>setTsOv(e.id,'cr',v)} onReset={()=>clearTsOv(e.id,'cr')}/>:''}</td>
                                <td className={TD_TS}>{isThis?<TsCell disabled={monthLocked} val={tv.leave} computed={tc.leaveHrs} onChange={v=>setTsOv(e.id,'leave',v)} onReset={()=>clearTsOv(e.id,'leave')}/>:''}</td>
                                <td className={TD_TS}>{isThis?<TsCell disabled={monthLocked} val={tv.nh} computed={tc.nhHrs} onChange={v=>setTsOv(e.id,'nh',v)} onReset={()=>clearTsOv(e.id,'nh')}/>:''}</td>
                                <td className={TD_TS}>{isThis?<TsCell disabled={monthLocked} val={tv.duty} computed={tc.dutyHrs} onChange={v=>setTsOv(e.id,'duty',v)} onReset={()=>clearTsOv(e.id,'duty')}/>:''}</td>
                                <td className={TD_NE}>{isThis?tv.lncod:''}</td>
                              </React.Fragment>
                            );
                          })}
                          <td className={cn(TD_NE, tv.isNegative && "bg-red-50 text-[#B23A2E] font-bold")} title={tv.isNegative ? 'Deductions exceed Month Duty Hours!' : undefined}>
                            {tv.hours}{tv.isNegative && ' ⚠'}
                          </td>
                          <td className="border border-[#D8D3C4] p-1 text-center font-semibold text-[11.5px]">{tv.total}</td>
                        </tr>
                      );
                    })}
                    {/* Category total row */}
                    <tr className="bg-[#F0EEE6] font-bold">
                      <td colSpan={3} className="border border-[#D8D3C4] p-1 text-center text-[11.5px]">Total Hours</td>
                      {workOrders.map(wo=>(
                        <React.Fragment key={wo}>
                          {(['cr','leave','nh','duty','lncod'] as const).map(k=>(
                            <td key={k} className={TD_NE}>{woCatSums[wo]?.[k]??0}</td>
                          ))}
                        </React.Fragment>
                      ))}
                      <td className={TD_NE}>{catHoursTot}</td>
                      <td className={TD_NE}>{catTot}</td>
                    </tr>
                  </tbody>
                </table>
              );
            })}

            {/* Grand Summary table — properly tracked per category AND per work order */}
            {(()=>{
              type GS2={cr:number;leave:number;nh:number;duty:number;lncod:number;hours:number};
              const gs2:Record<string,GS2>={};
              workOrders.forEach(wo=>{gs2[wo]={cr:0,leave:0,nh:0,duty:0,lncod:0,hours:0};});
              let grandHoursTot=0;
              let grandTot2=0;
              const sumRows=tsCatOrder.map(cat=>{
                const cr=tsEmployees.filter(e=>e.category===cat);
                const csByWo:Record<string,GS2>={};
                workOrders.forEach(wo=>{csByWo[wo]={cr:0,leave:0,nh:0,duty:0,lncod:0,hours:0};});
                let ct=0; let chours=0;
                cr.forEach(e=>{
                  const tv=getTsVals(e,days.length);
                  ct+=tv.total; chours+=tv.hours; grandTot2+=tv.total; grandHoursTot+=tv.hours;
                  const wo=e.workOrder;
                  if(gs2[wo]){gs2[wo].cr+=tv.cr;gs2[wo].leave+=tv.leave;gs2[wo].nh+=tv.nh;gs2[wo].duty+=tv.duty;gs2[wo].lncod+=tv.lncod;gs2[wo].hours+=tv.hours;}
                  if(csByWo[wo]){csByWo[wo].cr+=tv.cr;csByWo[wo].leave+=tv.leave;csByWo[wo].nh+=tv.nh;csByWo[wo].duty+=tv.duty;csByWo[wo].lncod+=tv.lncod;csByWo[wo].hours+=tv.hours;}
                });
                return {cat,csByWo,ct,chours};
              });
              return (
                <table className="w-full border-collapse text-[11.5px] mt-4" style={{WebkitPrintColorAdjust:'exact', printColorAdjust:'exact'}}>
                  <thead>
                    <tr className="bg-[#F5F3EC]">
                      <td className="border border-[#D8D3C4] p-1 font-bold text-center">Category</td>
                      <td className="border border-[#D8D3C4] p-1 font-bold text-center">Code</td>
                      <td className="border border-[#D8D3C4] p-1 font-bold text-center" colSpan={workOrders.length*5+1}>WORK ORDER NUMBER</td>
                      <td className="border border-[#D8D3C4] p-1 font-bold text-center">Total</td>
                    </tr>
                    <tr className="bg-[#F5F3EC]">
                      <td className="border border-[#D8D3C4] p-1"/><td className="border border-[#D8D3C4] p-1"/>
                       {workOrders.map(wo=>(
                         <React.Fragment key={wo}>
                           <td colSpan={4} className="border border-[#D8D3C4] p-0.5" />
                           <td className="border border-[#D8D3C4] p-1 font-bold text-center text-[10px]">{wo}</td>
                         </React.Fragment>
                       ))}
                       <td className="border border-[#D8D3C4] p-1 font-bold text-center text-[10px]">{tsHdr.dutyWorkOrder}</td>
                      <td className="border border-[#D8D3C4] p-1"/>
                    </tr>
                    <tr className="bg-[#EFECDF] text-[10.5px]">
                      <td className="border border-[#D8D3C4] p-0.5"/><td className="border border-[#D8D3C4] p-0.5"/>
                      {workOrders.map(wo=>(
                        <React.Fragment key={wo}>
                          {['CR','LEAVE','NH','ON DUTY','L+NH+CR+ON DUTY'].map(h=>(
                            <td key={h} className="border border-[#D8D3C4] p-0.5 text-center font-bold">{h}</td>
                          ))}
                        </React.Fragment>
                      ))}
                      <td className="border border-[#D8D3C4] p-0.5"/>
                      <td className="border border-[#D8D3C4] p-0.5"/>
                    </tr>
                  </thead>
                  <tbody>
                    {sumRows.map(({cat,csByWo,ct,chours})=>(
                      <tr key={cat} className="italic text-[11px]">
                        <td className="border border-[#D8D3C4] p-1 text-center font-semibold not-italic">{cat}</td>
                        <td className={TD_NE}>{catCodes[cat]??''}</td>
                        {workOrders.map(wo=>(
                          <React.Fragment key={wo}>
                            {(['cr','leave','nh','duty','lncod'] as const).map(k=>(
                              <td key={k} className={TD_NE}>{csByWo[wo]?.[k]??0}</td>
                            ))}
                          </React.Fragment>
                        ))}
                        <td className={TD_NE}>{chours}</td>
                        <td className={TD_NE}>{ct}</td>
                      </tr>
                    ))}
                    <tr className="bg-[#F0EEE6] font-bold">
                      <td colSpan={2} className="border border-[#D8D3C4] p-1 text-center text-[11.5px]">Total Hours</td>
                      {workOrders.map(wo=>(
                        <React.Fragment key={wo}>
                          {(['cr','leave','nh','duty','lncod'] as const).map(k=>(
                            <td key={k} className={TD_NE}>{gs2[wo]?.[k]??0}</td>
                          ))}
                        </React.Fragment>
                      ))}
                      <td className={TD_NE}>{grandHoursTot}</td>
                      <td className={TD_NE + " font-bold"}>{grandTot2}</td>
                    </tr>
                  </tbody>
                </table>
              );
            })()}

            {/* Signature box — all text double-click editable */}
            <div className="mt-8 flex justify-between items-end border-t border-[#D8D3C4] pt-4" style={{fontFamily:'IBM Plex Mono,monospace'}}>
              <div className="text-[11px] text-[#3C4A66]">
                <div>Date: _______________</div>
                <div className="mt-1">Place: <InlineEdit disabled={monthLocked} value={tsHdr.place} onChange={v=>updHdr('place',v)} /></div>
              </div>
              <div className="text-center text-[11px] text-[#12213D]">
                <div className="mt-8 w-44 border-t border-[#12213D] pt-1">
                  <InlineEdit disabled={monthLocked} value={tsHdr.signatory} onChange={v=>updHdr('signatory',v)} className="font-semibold" />
                </div>
                <div className="text-[10px] text-[#3C4A66]">Signature &amp; Stamp</div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ── Add Employee Modal ── */}
      {showAddEmp && createPortal(
        <div style={{ position: 'fixed', inset: 0, width: '100vw', height: '100vh', zIndex: 99999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px', backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <div className="bg-white p-6 rounded shadow-xl w-[350px] max-w-[90vw] shrink-0">
            <h2 className="font-bold text-lg mb-4 text-[#12213D]">Add New Employee</h2>
            <form onSubmit={e=>{
              e.preventDefault(); const fd=new FormData(e.currentTarget);
              doAddEmp(fd.get('name') as string, fd.get('pf') as string, fd.get('tno') as string, fd.get('category') as string, fd.get('wo') as string);
            }} className="flex flex-col gap-3">
              <input required name="name" placeholder="Name" className="border border-gray-300 p-2.5 rounded text-[13px] text-black bg-white placeholder-gray-500 focus:outline-[#12213D] w-full" />
              <input name="pf" placeholder="PF No." className="border border-gray-300 p-2.5 rounded text-[13px] text-black bg-white placeholder-gray-500 focus:outline-[#12213D] w-full" />
              <input name="tno" placeholder="T.No / Desig." className="border border-gray-300 p-2.5 rounded text-[13px] text-black bg-white placeholder-gray-500 focus:outline-[#12213D] w-full" />
              <input name="wo" placeholder="Work Order" className="border border-gray-300 p-2.5 rounded text-[13px] text-black bg-white placeholder-gray-500 focus:outline-[#12213D] w-full" />
              <select name="category" className="border border-gray-300 p-2.5 rounded text-[13px] text-black bg-white focus:outline-[#12213D] w-full" required>
                <option value="">Select Category...</option>
                {allCats.map(c=><option key={c} value={c}>{c} (Code {catCodes[c]})</option>)}
              </select>
              <div className="flex justify-end gap-2 mt-3">
                <button type="button" onClick={()=>setShowAddEmp(false)} className="px-4 py-2 border border-gray-300 rounded hover:bg-gray-100 text-[13px] text-black font-medium">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-[#12213D] text-white rounded hover:bg-opacity-90 text-[13px] font-medium">Add</button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* ── JSON Import Modal ── */}
      {showImport && createPortal(
        <div style={{ position: 'fixed', inset: 0, width: '100vw', height: '100vh', zIndex: 99999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px', backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <div className="bg-white p-6 rounded shadow-xl w-[450px] max-w-[90vw] shrink-0">
            <h2 className="font-bold text-lg mb-4 text-[#12213D]">Import Month Data (JSON)</h2>
            <input type="file" accept=".json" onChange={async (e)=>{
              const file=e.target.files?.[0]; if(!file)return;
              try {
                const text=await file.text(); const parsed=JSON.parse(text);
                setImportData(parsed);
                if (Array.isArray(parsed)) {
                  setImportPreview([{key: 'Array Data (Current Month)', count: parsed.length}]);
                  setSelectedImportKey('Array Data (Current Month)');
                } else {
                  const keys = Object.keys(parsed);
                  setImportPreview(keys.map(k => ({key: k, count: Array.isArray(parsed[k]) ? parsed[k].length : 0})));
                  setSelectedImportKey(keys[0] || '');
                }
              } catch { alert('Invalid JSON format'); }
            }} className="border p-2 w-full text-[13px] mb-4" />
            
            {importPreview.length > 0 && (
              <div className="mb-4">
                <label className="text-[12px] text-[#3C4A66] font-semibold mb-1 block">Select Month to Import:</label>
                <select className="border border-gray-300 p-2 rounded text-[13px] w-full" value={selectedImportKey} onChange={e=>setSelectedImportKey(e.target.value)}>
                  {importPreview.map(p => (
                    <option key={p.key} value={p.key}>{p.key} ({p.count} records)</option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex justify-end mt-4 gap-2">
              <button type="button" onClick={()=>{setShowImport(false); setImportData(null); setImportPreview([]);}} className="px-3 py-1.5 border rounded hover:bg-gray-50 text-[13px]">Cancel</button>
              <button type="button" disabled={!importData || !selectedImportKey} onClick={()=>{
                let toImport = [];
                if (selectedImportKey === 'Array Data (Current Month)') {
                  toImport = importData;
                } else {
                  toImport = importData[selectedImportKey] || [];
                }
                
                if (Array.isArray(toImport)) {
                  const nd = buildDays(year, month);
                  const aligned = toImport.map((e: any) => {
                    const s = [...(e.status || [])];
                    while (s.length < nd.length) s.push('');
                    nd.forEach((d, i) => { if (d.isSunday) s[i] = 'SUNDAY'; else if(s[i]==='SUNDAY') s[i]=''; });
                    // Always regenerate ID so import is treated as fresh data
                    return { ...e, id: crypto.randomUUID(), status: s.slice(0, nd.length), category: e.category || '' };
                  });
                  mutateEmployees(() => sortByCategory(aligned, catCodes));
                  alert('Import successful. Will auto-save shortly.');
                  setShowImport(false);
                  setImportData(null);
                  setImportPreview([]);
                }
              }} className="px-3 py-1.5 bg-[#12213D] text-white rounded hover:bg-opacity-90 text-[13px] disabled:opacity-50">Import</button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
