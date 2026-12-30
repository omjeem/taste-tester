import '@fontsource-variable/atkinson-hyperlegible-next/wght.css';
import '@fontsource-variable/atkinson-hyperlegible-mono/wght.css';
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { Layout } from './components/layout.tsx';
import { CrashedPage } from './pages/crashed.tsx';
import { HomePage } from './pages/home.tsx';
import { MyTestsPage } from './pages/my-tests.tsx';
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
      { path: '/my-tests', element: <MyTestsPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
}
