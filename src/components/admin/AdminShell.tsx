'use client';

import { useEffect, useState } from 'react';

import AdminSidebar from './AdminSidebar';
import AdminHeader from './AdminHeader';
import { ToastProvider } from './ui/Toaster';
import type { AdminSession } from '@/lib/admin/auth';

export default function AdminShell({
  admin,
  pendingReturns = 0,
  children,
}: {
  admin: AdminSession;
  pendingReturns?: number;
  children: React.ReactNode;
}) {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  useEffect(() => {
    if (!isSidebarOpen) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setIsSidebarOpen(false); };
    const viewport = window.matchMedia('(min-width: 1024px)');
    const reset = () => { if (viewport.matches) setIsSidebarOpen(false); };
    document.addEventListener('keydown', close);
    viewport.addEventListener('change', reset);
    return () => {
      document.removeEventListener('keydown', close);
      viewport.removeEventListener('change', reset);
    };
  }, [isSidebarOpen]);

  return (
    <ToastProvider>
    <div className="min-h-screen bg-cream">
      <AdminSidebar
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        pendingReturns={pendingReturns}
      />

      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        <AdminHeader admin={admin} onMenuClick={() => setIsSidebarOpen(true)} />
        <main className="min-w-0 flex-1 px-3 py-5 sm:p-6 lg:p-8">{children}</main>
      </div>
    </div>
    </ToastProvider>
  );
}
