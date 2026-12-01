import React, { useState, useMemo } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { cn } from '../lib/utils';
import type { ReactNode } from 'react';
import { GlobalSearch } from './GlobalSearch';
import { useAuth } from './AuthProvider';
import { db, useLiveQuery } from '../db/db';

const navItems = [
  { name: 'Dashboard', path: '/', icon: 'dashboard' },
  { name: 'Inward Entry', path: '/inward', icon: 'login' },
  { name: 'Entry History', path: '/history', icon: 'history' },
  { name: 'Outward Entry', path: '/outward', icon: 'logout' },
  { name: 'Total Scrap Position', path: '/total-scrap', icon: 'analytics' },
  { name: 'BVP Scrap Position', path: '/bvp-scrap', icon: 'precision_manufacturing' },
  { name: 'Documents', path: '/documents', icon: 'folder_open' },
  { name: 'MCR Report', path: '/mcr', icon: 'description' },
  { name: 'Attendance', path: '/attendance', icon: 'co_present' },
  { name: 'Contracts', path: '/contracts', icon: 'handshake' },
  { name: 'Task Planner', path: '/tasks', icon: 'checklist' },
  { name: 'Notebook', path: '/notebook', icon: 'menu_book' },
  { name: 'Admin Settings', path: '/admin', icon: 'admin_panel_settings' },
];

export function Layout({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { isAdmin, logout, login, logoutApp } = useAuth();
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isDesktopSidebarOpen, setIsDesktopSidebarOpen] = useState(true);
  const [showNotifPanel, setShowNotifPanel] = useState(false);

  // Live alerts derived from warm deduplicated cache (zero extra network overhead)
  const items = useLiveQuery(() => db.items.toArray());
  const units = useLiveQuery(() => db.units.toArray());
  const inwardEntries = useLiveQuery(() => db.inwardEntries.toArray());
  const outwardEntries = useLiveQuery(() => db.outwardEntries.toArray());

  const alerts = useMemo(() => {
    const list: { id: string; tone: 'error' | 'warn'; title: string; sub: string; to: string }[] = [];
    if (outwardEntries) {
      const pendingLot = outwardEntries.filter(e => !e.dateLotApplied);
      if (pendingLot.length > 0) {
        list.push({
          id: 'pending-lot',
          tone: 'warn',
          title: `${pendingLot.length} Pending Lot Applied`,
          sub: 'Outward entries missing Lot Applied date',
          to: '/history?filter=pending'
        });
      }
    }
    if (items && inwardEntries && outwardEntries && units) {
      const unitMap = new Map(units.map(u => [u.id, u.name]));
      let negCount = 0;
      items.forEach(item => {
        const inByU: Record<number, number> = {};
        const outByU: Record<number, number> = {};
        inwardEntries.filter(e => e.itemId === item.id).forEach(e => { inByU[e.unitId] = (inByU[e.unitId] || 0) + e.quantity; });
        outwardEntries.filter(e => e.itemId === item.id).forEach(e => { outByU[e.unitId] = (outByU[e.unitId] || 0) + e.quantity; });
        Object.keys(outByU).forEach(uid => {
          const u = Number(uid);
          if (inByU[u] !== undefined && inByU[u] - outByU[u] < 0) negCount++;
        });
      });
      if (negCount > 0) {
        list.push({
          id: 'neg-stock',
          tone: 'error',
          title: `${negCount} Negative Stock Alert${negCount > 1 ? 's' : ''}`,
          sub: `Outward exceeds Inward (${unitMap.size} units tracked)`,
          to: '/'
        });
      }
    }
    return list;
  }, [items, units, inwardEntries, outwardEntries]);

  const handleAuthToggle = (e: React.MouseEvent) => {
    e.preventDefault();
    if (isAdmin) {
      logout();
    } else {
      const pin = prompt('Enter Admin PIN:');
      if (pin) {
        if (!login(pin)) {
           alert('Incorrect PIN');
        }
      }
    }
  };

  const closeMobileSidebar = () => setIsMobileSidebarOpen(false);
  const toggleDesktopSidebar = () => setIsDesktopSidebarOpen(!isDesktopSidebarOpen);

  return (
    <div className="bg-surface text-on-surface font-body-md min-h-screen antialiased flex selection:bg-primary-container selection:text-white overflow-hidden">
      {/* Background Ambient Gradients */}
      <div className="fixed inset-0 z-[-1] pointer-events-none opacity-40">
        <div className="absolute top-[-10%] left-[-10%] w-1/2 h-1/2 bg-primary-fixed-dim rounded-full blur-[120px]"></div>
        <div className="absolute bottom-[-10%] right-[-10%] w-1/2 h-1/2 bg-secondary-fixed-dim rounded-full blur-[120px]"></div>
      </div>

      {/* Mobile Sidebar Overlay */}
      {isMobileSidebarOpen && (
        <div 
          className="fixed inset-0 bg-inverse-surface/40 backdrop-blur-sm z-40 md:hidden"
          onClick={closeMobileSidebar}
        ></div>
      )}

      {/* SideNavBar */}
      <nav className={cn(
        "h-screen w-64 fixed left-0 top-0 flex-col bg-white/70 dark:bg-inverse-surface/70 backdrop-blur-md border-r border-white/20 dark:border-outline-variant/10 shadow-sm z-50 transition-transform duration-300 md:flex print:hidden",
        isMobileSidebarOpen ? "translate-x-0 flex" : "-translate-x-full",
        isDesktopSidebarOpen ? "md:translate-x-0" : "md:-translate-x-full"
      )}>
        <div className="p-lg border-b border-white/20 flex justify-between items-center">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-primary-container flex items-center justify-center">
              <span className="material-symbols-outlined text-on-primary-container" style={{ fontVariationSettings: "'FILL' 1" }}>widgets</span>
            </div>
            <div>
              <h1 className="font-headline-md text-headline-md font-extrabold tracking-tight text-primary dark:text-inverse-primary text-[20px] leading-tight">Scrap Ledger</h1>
              <p className="font-label-md text-label-md text-outline">Industrial Inventory</p>
            </div>
          </div>
          <button className="md:hidden text-outline hover:text-on-surface" onClick={closeMobileSidebar}>
             <span className="material-symbols-outlined">close</span>
          </button>
        </div>
        
        <div className="flex flex-col h-full p-lg overflow-y-auto gap-2">
          {navItems.map((item) => {
            const isActive = location.pathname === item.path;
            
            return (
              <Link
                key={item.path}
                to={item.path}
                onClick={closeMobileSidebar}
                className={cn(
                  'flex items-center gap-3 px-4 py-3 rounded-xl font-label-md text-label-md transition-all duration-200 hover:-translate-y-0.5 active:scale-95',
                  isActive 
                    ? 'bg-primary/10 dark:bg-primary-container/20 text-primary dark:text-inverse-primary font-bold border-r-4 border-primary' 
                    : 'text-on-surface-variant dark:text-outline-variant hover:text-on-surface dark:hover:text-inverse-on-surface hover:bg-white/40 dark:hover:bg-white/5'
                )}
              >
                <span className="material-symbols-outlined" style={{ fontVariationSettings: isActive ? "'FILL' 1" : "'FILL' 0" }}>
                  {item.icon}
                </span>
                {item.name}
                {(!isAdmin && (item.path === '/outward' || item.path === '/admin')) && (
                  <span className="material-symbols-outlined ml-auto text-[16px] opacity-50">lock</span>
                )}
              </Link>
            );
          })}
          
          <div className="mt-auto flex flex-col gap-2 pt-4 border-t border-surface-variant">
            <button 
              onClick={handleAuthToggle}
              className="flex items-center gap-3 px-4 py-3 text-on-surface-variant hover:text-error transition-all duration-200 hover:-translate-y-0.5 rounded-xl font-label-md text-label-md w-full text-left"
            >
              <span className="material-symbols-outlined text-sm">
                {isAdmin ? 'lock_open' : 'lock'}
              </span>
              <span>{isAdmin ? 'Lock Admin' : 'Unlock Admin'}</span>
            </button>
            <button 
              onClick={() => { if(confirm('Are you sure you want to logout?')) logoutApp(); }}
              className="flex items-center gap-3 px-4 py-3 text-on-surface-variant hover:text-error transition-all duration-200 hover:-translate-y-0.5 rounded-xl font-label-md text-label-md w-full text-left"
            >
              <span className="material-symbols-outlined text-sm" style={{ fontVariationSettings: "'FILL' 1" }}>power_settings_new</span>
              <span>Logout</span>
            </button>
          </div>
          
          {/* Designer Credit */}
          <div className="mt-4 pt-4 border-t border-surface-variant text-center pb-2">
            <p className="text-[10px] text-outline-variant font-medium tracking-wider uppercase mb-1">Designed & Developed by</p>
            <div className="group relative inline-block">
              <span className="font-bold text-primary dark:text-inverse-primary text-sm tracking-wide transition-all duration-300 inline-block group-hover:scale-105 group-hover:-translate-y-1 group-hover:text-transparent group-hover:bg-clip-text group-hover:bg-gradient-to-r group-hover:from-emerald-500 group-hover:to-blue-500">
                Parmal Singh Gurjar
              </span>
              <div className="absolute -inset-x-2 -inset-y-1 bg-gradient-to-r from-emerald-500/10 to-blue-500/10 rounded-lg blur opacity-0 group-hover:opacity-100 transition-opacity duration-300"></div>
              <p className="text-[9px] text-outline opacity-0 group-hover:opacity-100 transition-all duration-300 transform translate-y-2 group-hover:translate-y-0 absolute w-full left-0 mt-0.5 font-medium">Web Architect</p>
            </div>
          </div>
        </div>
      </nav>

      {/* TopNavBar */}
      <header className={cn(
        "fixed top-0 right-0 h-16 z-30 bg-surface/80 dark:bg-inverse-surface/80 backdrop-blur-xl border-b border-white/20 dark:border-outline-variant/10 shadow-sm flex justify-between items-center px-margin-mobile md:px-margin-desktop transition-all duration-300 w-full print:hidden",
        isDesktopSidebarOpen ? "md:w-[calc(100%-256px)]" : "md:w-full"
      )}>
        <div className="flex items-center gap-4">
          <button className="md:hidden text-on-surface-variant hover:text-primary transition-colors p-2 rounded-full hover:bg-white/50" onClick={() => setIsMobileSidebarOpen(true)}>
             <span className="material-symbols-outlined">menu</span>
          </button>
          <button className="hidden md:block text-on-surface-variant hover:text-primary transition-colors p-2 rounded-full hover:bg-white/50" onClick={toggleDesktopSidebar}>
             <span className="material-symbols-outlined">menu</span>
          </button>
          <span className="font-headline-md text-headline-md font-bold text-primary dark:text-inverse-primary md:hidden">Scrap Ledger</span>
          <nav className="hidden md:flex gap-6 h-full items-center">
            <a href="#" className="text-primary dark:text-inverse-primary font-bold border-b-2 border-primary pb-1 font-label-md text-label-md h-full flex items-center">Live Ledger</a>
          </nav>
        </div>
        <div className="flex items-center gap-4">
          <div className="hidden sm:block">
            <GlobalSearch />
          </div>
          <div className="relative">
            <button
              onClick={() => setShowNotifPanel(v => !v)}
              className="relative text-on-surface-variant hover:text-primary transition-colors p-2 rounded-full hover:bg-white/50"
              title="Live Alerts & Notifications"
            >
              <span className="material-symbols-outlined">notifications</span>
              {alerts.length > 0 && (
                <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center">
                  {alerts.length}
                </span>
              )}
            </button>
            {showNotifPanel && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowNotifPanel(false)} />
                <div className="absolute right-0 top-full mt-2 w-72 bg-white rounded-2xl shadow-2xl border border-gray-200 z-50 overflow-hidden">
                  <div className="px-4 py-3 bg-slate-50 border-b border-gray-100 flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">Live Alerts</span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-primary/10 text-primary">{alerts.length}</span>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-gray-100">
                    {alerts.length === 0 ? (
                      <div className="p-6 text-center text-xs text-gray-400">
                        ✅ Sab kuch normal hai — koi urgent alert nahi!
                      </div>
                    ) : (
                      alerts.map(a => (
                        <button
                          key={a.id}
                          onClick={() => { setShowNotifPanel(false); navigate(a.to); }}
                          className="w-full text-left px-4 py-3 hover:bg-slate-50 transition-colors flex items-start gap-2.5"
                        >
                          <span className={`material-symbols-outlined text-[18px] mt-0.5 ${a.tone === 'error' ? 'text-red-500' : 'text-amber-500'}`}>
                            {a.tone === 'error' ? 'error' : 'warning'}
                          </span>
                          <div>
                            <p className="text-xs font-bold text-slate-800">{a.title}</p>
                            <p className="text-[11px] text-slate-500 mt-0.5">{a.sub}</p>
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
          <div className="h-8 w-8 rounded-full bg-primary-container text-white flex items-center justify-center font-bold text-sm shadow-sm cursor-pointer" onClick={handleAuthToggle}>
            {isAdmin ? 'AD' : 'G'}
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className={cn(
        "pt-20 pb-12 px-margin-mobile md:px-margin-desktop min-h-screen w-full transition-all duration-300 overflow-x-hidden print:ml-0 print:pt-2 print:px-0",
        isDesktopSidebarOpen ? "md:ml-64" : "md:ml-0"
      )}>
        <div className="max-w-[1440px] mx-auto">
          {children}
        </div>
      </main>
    </div>
  );
}
