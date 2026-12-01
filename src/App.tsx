/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { AuthProvider, useAuth } from './components/AuthProvider';
import { SyncStatus } from './components/SyncStatus';
import { ErrorBoundary } from './components/ErrorBoundary';

// Route-level code splitting — drastically reduces initial bundle size & speeds up load
const Dashboard = lazy(() => import('./pages/Dashboard').then(m => ({ default: m.Dashboard })));
const InwardEntry = lazy(() => import('./pages/InwardEntry').then(m => ({ default: m.InwardEntry })));
const OutwardEntry = lazy(() => import('./pages/OutwardEntry').then(m => ({ default: m.OutwardEntry })));
const EntryHistory = lazy(() => import('./pages/EntryHistory').then(m => ({ default: m.EntryHistory })));
const TotalScrapPosition = lazy(() => import('./pages/TotalScrapPosition').then(m => ({ default: m.TotalScrapPosition })));
const BvpScrapPosition = lazy(() => import('./pages/BvpScrapPosition').then(m => ({ default: m.BvpScrapPosition })));
const DocumentManager = lazy(() => import('./pages/DocumentManager').then(m => ({ default: m.DocumentManager })));
const McrView = lazy(() => import('./pages/McrView').then(m => ({ default: m.McrView })));
const AttendanceTimesheet = lazy(() => import('./pages/AttendanceTimesheet').then(m => ({ default: m.AttendanceTimesheet })));
const ContractManager = lazy(() => import('./pages/ContractManager').then(m => ({ default: m.ContractManager })));
const AdminSettings = lazy(() => import('./pages/AdminSettings').then(m => ({ default: m.AdminSettings })));
const TaskPlanner = lazy(() => import('./pages/TaskPlanner').then(m => ({ default: m.TaskPlanner })));
const NoteBook = lazy(() => import('./pages/NoteBook').then(m => ({ default: m.NoteBook })));

function PageLoader() {
  return (
    <div className="flex items-center justify-center min-h-[50vh]">
      <div className="flex flex-col items-center gap-3">
        <div className="w-9 h-9 rounded-full border-4 border-primary/25 border-t-primary animate-spin" />
        <p className="text-xs font-medium text-outline">Loading module...</p>
      </div>
    </div>
  );
}

function AppContent() {
  const { isLoggedIn } = useAuth();

  if (!isLoggedIn) {
    return <LoginPage />;
  }

  return (
    <Router>
      <Layout>
        <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/inward" element={<InwardEntry />} />
            <Route path="/history" element={<EntryHistory />} />
            <Route path="/outward" element={<OutwardEntry />} />
            <Route path="/total-scrap" element={<TotalScrapPosition />} />
            <Route path="/bvp-scrap" element={<BvpScrapPosition />} />
            <Route path="/documents" element={<DocumentManager />} />
            <Route path="/mcr" element={<McrView />} />
            <Route path="/attendance" element={<AttendanceTimesheet />} />
            <Route path="/contracts" element={<ContractManager />} />
            <Route path="/admin" element={<AdminSettings />} />
            <Route path="/tasks" element={<TaskPlanner />} />
            <Route path="/notebook" element={<NoteBook />} />
          </Routes>
        </Suspense>
      </Layout>
    </Router>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <SyncStatus />
      <ErrorBoundary>
        <AppContent />
      </ErrorBoundary>
    </AuthProvider>
  );
}
