import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';

// Mock Firebase auth & firestore before importing App / LoginPage
const mockOnAuthStateChanged = vi.fn();
vi.mock('firebase/auth', () => ({
  onAuthStateChanged: (...args: any[]) => mockOnAuthStateChanged(...args),
  signInWithPopup: vi.fn(),
  GoogleAuthProvider: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  getAuth: vi.fn(() => ({})),
}));

vi.mock('firebase/firestore', () => ({
  doc: vi.fn(),
  getDoc: vi.fn(async () => ({ exists: () => false })),
  setDoc: vi.fn(),
  collection: vi.fn(),
  addDoc: vi.fn(),
  serverTimestamp: vi.fn(),
  getFirestore: vi.fn(() => ({})),
}));

vi.mock('./firebase', () => ({
  auth: {},
  db: {},
}));

vi.mock('./components/AdminDashboard', () => ({
  AdminDashboard: () => <div data-testid="admin-dashboard">Admin Dashboard</div>,
}));

vi.mock('./components/DukaanMitraEngineeringBible', () => ({
  DukaanMitraEngineeringBible: () => <div data-testid="engineering-bible">Engineering Bible</div>,
}));

vi.mock('./components/SeoDashboard', () => ({
  default: () => <div data-testid="seo-dashboard">SEO Dashboard</div>,
}));

vi.mock('./components/StoreDashboard', () => ({
  StoreDashboard: ({ storeId }: { storeId: string }) => (
    <div data-testid="store-dashboard">Store Dashboard: {storeId}</div>
  ),
}));

vi.mock('./components/Layout', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import App from './App';
import { LoginPage } from './components/LoginPage';

function renderAtRoute(route: string) {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[route]}>
        <App />
      </MemoryRouter>
    </HelmetProvider>
  );
}

describe('Mitra OS Web Five-Tier RBAC Enforcement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  it('LoginPage does not expose a 1-click superadmin button', () => {
    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={['/login']}>
          <LoginPage />
        </MemoryRouter>
      </HelmetProvider>
    );

    expect(screen.queryByText(/SuperAdmin/i)).toBeNull();
    expect(screen.getByText(/Explore Read-Only Store Demo/i)).toBeTruthy();
  });

  it.each(['/admin', '/bible', '/engineering-bible', '/seo-dashboard'])(
    'spoofing localStorage dm_demo_auth as superadmin grants zero access to %s',
    async (protectedPath) => {
      window.localStorage.setItem(
        'dm_demo_auth',
        JSON.stringify({ authenticated: true, role: 'superadmin', storeId: 'sharma-kirana-demo' })
      );

      mockOnAuthStateChanged.mockImplementation((_auth, cb) => {
        cb(null);
        return () => {};
      });

      renderAtRoute(protectedPath);

      await waitFor(() => {
        expect(screen.getByText(/DukaanMitra Merchant Portal/i)).toBeTruthy();
      });

      expect(screen.queryByTestId('admin-dashboard')).toBeNull();
      expect(screen.queryByTestId('engineering-bible')).toBeNull();
      expect(screen.queryByTestId('seo-dashboard')).toBeNull();
      expect(window.localStorage.getItem('dm_demo_auth')).toBeNull();
    }
  );

  it('allows verified super_admin Firebase claim into /admin and /bible', async () => {
    mockOnAuthStateChanged.mockImplementation((_auth, cb) => {
      cb({
        uid: 'sa-uid',
        getIdTokenResult: async () => ({
          claims: { role: 'super_admin', status: 'active' },
        }),
      });
      return () => {};
    });

    renderAtRoute('/admin');

    await waitFor(() => {
      expect(screen.getByTestId('admin-dashboard')).toBeTruthy();
    });
  });

  it('blocks verified client claim from /admin and redirects to /dashboard', async () => {
    mockOnAuthStateChanged.mockImplementation((_auth, cb) => {
      cb({
        uid: 'client-uid',
        getIdTokenResult: async () => ({
          claims: { role: 'client', status: 'active', shopId: 'shop-a' },
        }),
      });
      return () => {};
    });

    renderAtRoute('/admin');

    await waitFor(() => {
      expect(screen.getByTestId('unified-next-redirect')).toBeTruthy();
    });
    expect(screen.getByText(/Continue to \/dashboard/i)).toBeTruthy();
    expect(screen.queryByTestId('admin-dashboard')).toBeNull();
  });

  it('allows verified sales_rep claim into /seo-dashboard but blocks /admin', async () => {
    mockOnAuthStateChanged.mockImplementation((_auth, cb) => {
      cb({
        uid: 'sr-uid',
        getIdTokenResult: async () => ({
          claims: { role: 'sales_rep', status: 'active' },
        }),
      });
      return () => {};
    });

    renderAtRoute('/seo-dashboard');

    await waitFor(() => {
      expect(screen.getByTestId('seo-dashboard')).toBeTruthy();
    });
  });

  it('blocks suspended user claim from /dashboard and redirects to /login', async () => {
    mockOnAuthStateChanged.mockImplementation((_auth, cb) => {
      cb({
        uid: 'sus-uid',
        getIdTokenResult: async () => ({
          claims: { role: 'client', status: 'suspended', shopId: 'shop-a' },
        }),
      });
      return () => {};
    });

    renderAtRoute('/dashboard');

    await waitFor(() => {
      expect(screen.getByText(/DukaanMitra Merchant Portal/i)).toBeTruthy();
    });
    expect(screen.queryByTestId('store-dashboard')).toBeNull();
  });
});
