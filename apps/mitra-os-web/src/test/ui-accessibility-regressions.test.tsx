import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import Layout from '../../components/Layout';
import { AuthSessionProvider } from '../../contexts/AuthSessionContext';
import { StoreDashboard } from '../../components/StoreDashboard';
import { AlertsModule } from '../../components/dashboard/AlertsModule';
import { ToastProvider } from '../../components/ui/ToastProvider';
import { WhatsAppSimulation } from '../../components/WhatsAppSimulation';
import { PrivacyPolicy } from '../../components/PrivacyPolicy';
import { TermsOfService } from '../../components/TermsOfService';
import App from '../../App';

const APP_ROOT = path.resolve(__dirname, '../..');

afterEach(() => {
  cleanup();
});

describe('Visual assets and static Tailwind utilities', () => {
  it('provides user1.svg through user3.svg in public/assets/avatars/', () => {
    for (const fileName of ['user1.svg', 'user2.svg', 'user3.svg']) {
      const avatarPath = path.join(APP_ROOT, 'public/assets/avatars', fileName);
      expect(fs.existsSync(avatarPath), `Expected ${fileName} to exist`).toBe(true);
      const svg = fs.readFileSync(avatarPath, 'utf8');
      expect(svg).toContain('<svg');
      expect(svg).toContain('</svg>');
    }
  });

  it('uses static Tailwind color classes in LandingPage Munim Flow and avoids dynamic color interpolation', () => {
    const landingSource = fs.readFileSync(
      path.join(APP_ROOT, 'components/LandingPage.tsx'),
      'utf8',
    );

    expect(landingSource).not.toMatch(/bg-\$\{[^}]+\}-600/);
    expect(landingSource).not.toMatch(/shadow-\$\{[^}]+\}-900\/50/);

    expect(landingSource).toContain('bg-indigo-600 shadow-indigo-900/50');
    expect(landingSource).toContain('bg-emerald-600 shadow-emerald-900/50');
    expect(landingSource).toContain('bg-blue-600 shadow-blue-900/50');
    expect(landingSource).toContain('bg-amber-600 shadow-amber-900/50');

    const componentsDir = path.join(APP_ROOT, 'components');
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return walk(full);
        return /\.(tsx|ts)$/.test(entry.name) ? [full] : [];
      });

    for (const file of walk(componentsDir)) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `Dynamic Tailwind class found in ${file}`).not.toMatch(
        /(?:bg|shadow)-\$\{[^}]+\}/,
      );
    }
  });

  it('uses overflow-x: clip on html, body so sticky navigation works', () => {
    const css = fs.readFileSync(path.join(APP_ROOT, 'index.css'), 'utf8');
    expect(css).toContain('overflow-x: clip;');
    expect(css).not.toMatch(/html,\s*body\s*\{[^}]*overflow-x:\s*hidden/);
  });

  it('has no text-[8px], text-[9px], or text-[10px] classes in components/', () => {
    const componentsDir = path.join(APP_ROOT, 'components');
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return walk(full);
        return /\.(tsx|ts)$/.test(entry.name) ? [full] : [];
      });

    for (const file of walk(componentsDir)) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `Micro-typography found in ${file}`).not.toMatch(
        /text-\[(8|9|10)px\]/,
      );
    }
  });
});

describe('Modal ARIA semantics and Escape key closing', () => {
  it('StoreDashboard alert modal exposes role="dialog", aria-modal, aria-labelledby, accessible close button, and closes on Escape', () => {
    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/demo/alerts']}>
          <Routes>
            <Route path="/demo" element={<StoreDashboard storeId="demo-mode" />}>
              <Route path="alerts" element={<AlertsModule />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </ToastProvider>,
    );

    const resolveButtons = screen.getAllByRole('button', {
      name: /RESOLVE & SEND/i,
    });
    fireEvent.click(resolveButtons[0]);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy!)).toHaveTextContent(
      /Smart Reminder Preview/i,
    );

    expect(
      screen.getByRole('button', { name: /Close alert dialog/i }),
    ).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('Icon-only button accessible names', () => {
  it('Layout exposes accessible names on public and merchant mobile menu and close buttons', () => {
    render(
      <AuthSessionProvider>
        <MemoryRouter initialEntries={['/']}>
          <Layout isAdmin={false} user={null} onLogin={() => {}}>
            <div>Public Content</div>
          </Layout>
        </MemoryRouter>
      </AuthSessionProvider>,
    );

    const publicOpenBtn = screen.getByRole('button', {
      name: /Open navigation menu/i,
    });
    expect(publicOpenBtn).toBeInTheDocument();
    fireEvent.click(publicOpenBtn);
    expect(
      screen.getByRole('button', { name: /Close navigation menu/i }),
    ).toBeInTheDocument();

    cleanup();

    render(
      <AuthSessionProvider>
        <MemoryRouter initialEntries={['/dashboard']}>
          <Layout isAdmin={false} user={null} onLogin={() => {}}>
            <div>Merchant Content</div>
          </Layout>
        </MemoryRouter>
      </AuthSessionProvider>,
    );

    const merchantOpenBtn = screen.getByRole('button', {
      name: /Open navigation menu/i,
    });
    expect(merchantOpenBtn).toBeInTheDocument();
    fireEvent.click(merchantOpenBtn);
    expect(
      screen.getByRole('button', { name: /Close navigation menu/i }),
    ).toBeInTheDocument();
  });

  it('WhatsAppSimulation send button exposes an accessible name', () => {
    render(<WhatsAppSimulation storeId="demo-mode" />);
    expect(
      screen.getByRole('button', { name: /Send message/i }),
    ).toBeInTheDocument();
  });
});

describe('Legal page headers and Back to Home navigation', () => {
  it('PrivacyPolicy and TermsOfService render inline Back to Home without fixed top-0 z-50 navbars', () => {
    const onBack = vi.fn();
    const { container: privacyContainer } = render(
      <PrivacyPolicy onBack={onBack} />,
    );
    expect(privacyContainer.querySelector('nav.fixed')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Back to Home/i }));
    expect(onBack).toHaveBeenCalledTimes(1);

    cleanup();
    onBack.mockClear();

    const { container: termsContainer } = render(
      <TermsOfService onBack={onBack} />,
    );
    expect(termsContainer.querySelector('nav.fixed')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Back to Home/i }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('navigates to / when clicking Back to Home on /privacy and /terms routes', async () => {
    const LocationDisplay = () => {
      const location = useLocation();
      return <div data-testid="current-path">{location.pathname}</div>;
    };

    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={['/privacy']}>
          <App />
          <LocationDisplay />
        </MemoryRouter>
      </HelmetProvider>,
    );

    expect(screen.getByTestId('current-path')).toHaveTextContent('/privacy');
    fireEvent.click(await screen.findByRole('button', { name: /Back to Home/i }));
    expect(screen.getByTestId('current-path')).toHaveTextContent('/');

    cleanup();

    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={['/terms']}>
          <App />
          <LocationDisplay />
        </MemoryRouter>
      </HelmetProvider>,
    );

    expect(screen.getByTestId('current-path')).toHaveTextContent('/terms');
    fireEvent.click(await screen.findByRole('button', { name: /Back to Home/i }));
    expect(screen.getByTestId('current-path')).toHaveTextContent('/');
  });
});
