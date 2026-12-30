import '@fontsource-variable/atkinson-hyperlegible-next/wght.css';
import '@fontsource-variable/atkinson-hyperlegible-mono/wght.css';
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { Layout } from './components/layout.tsx';
import { AccountProvider } from './lib/hooks.tsx';
import { AdminPage } from './pages/admin.tsx';
import { CrashedPage } from './pages/crashed.tsx';
import { DashboardPage } from './pages/dashboard.tsx';
import { HomePage } from './pages/home.tsx';
import { NotFoundPage } from './pages/not-found.tsx';
import { PackagesPage } from './pages/packages.tsx';
import { ReportPage } from './pages/report.tsx';
import { ScanPage } from './pages/scan.tsx';

const router = createBrowserRouter([
  {
    element: <Layout />,
    errorElement: <CrashedPage />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/packages', element: <PackagesPage /> },
      // The rest of the path is "name/version" or "@scope/name/version".
      { path: '/packages/*', element: <ReportPage /> },
      { path: '/scans/:id', element: <ScanPage /> },
      { path: '/dashboard', element: <DashboardPage /> },
      { path: '/admin', element: <AdminPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <AccountProvider>
        <RouterProvider router={router} />
      </AccountProvider>
    </StrictMode>,
  );
}
