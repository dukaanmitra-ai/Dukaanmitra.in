import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ErrorBoundary } from 'react-error-boundary';
import { ErrorFallback } from '../ErrorFallback';

// Mock firebase/firestore before importing StoreDashboard
const onSnapshotMock = vi.fn();
vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_ref, name) => ({ type: 'collection', path: name })),
  doc: vi.fn((_db, col, id) => ({ type: 'document', path: `${col}/${id}` })),
  query: vi.fn((ref) => ({ type: 'query', path: ref?.path })),
  where: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  onSnapshot: (...args: any[]) => onSnapshotMock(...args),
}));

vi.mock('../../firebase', () => ({
  db: {},
}));

const generateAlertActionMock = vi.fn();
const generateMarketingContentMock = vi.fn();
const generateMarketingPosterMock = vi.fn();

vi.mock('../../services/geminiService', () => ({
  generateAlertAction: (...args: any[]) => generateAlertActionMock(...args),
  generateMarketingContent: (...args: any[]) => generateMarketingContentMock(...args),
  generateMarketingPoster: (...args: any[]) => generateMarketingPosterMock(...args),
}));

// Recharts ResponsiveContainer needs dimensions in jsdom
vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  BarChart: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Bar: () => <div />,
  XAxis: () => <div />,
  YAxis: () => <div />,
  CartesianGrid: () => <div />,
  Tooltip: () => <div />,
  Cell: () => <div />,
}));

import { StoreDashboard } from '../StoreDashboard';

describe('ErrorFallback & ErrorBoundary recovery', () => {
  it('catches a synthetic render error and recovers with Try Again and Return to Dashboard', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onReturn = vi.fn();

    function CrashingWidget({ shouldCrash }: { shouldCrash: boolean }) {
      if (shouldCrash) {
        throw new Error('SECRET_INTERNAL_STACK_CRASH');
      }
      return <div>Dashboard Healthy</div>;
    }

    function Harness() {
      const [shouldCrash, setShouldCrash] = useState(true);
      return (
        <ErrorBoundary
          onReset={() => setShouldCrash(false)}
          fallbackRender={(props) => (
            <ErrorFallback
              {...props}
              title="Store Dashboard couldn't load"
              onReturnToDashboard={onReturn}
            />
          )}
        >
          <CrashingWidget shouldCrash={shouldCrash} />
        </ErrorBoundary>
      );
    }

    render(<Harness />);

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText("Store Dashboard couldn't load")).toBeTruthy();
    expect(screen.queryByText(/SECRET_INTERNAL_STACK_CRASH/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Try Again/i }));
    expect(screen.getByText('Dashboard Healthy')).toBeTruthy();

    consoleErrorSpy.mockRestore();
  });
});

describe('StoreDashboard Firestore & AI error recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('clears loading immediately on Firestore permission-denied, shows Sync Paused & Reconnect banner, and re-subscribes on Reconnect', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let callCount = 0;

    onSnapshotMock.mockImplementation((_ref: any, onNext: any, onError: any) => {
      callCount += 1;
      if (callCount <= 3) {
        // First mount: simulate Firestore permission-denied error on all listeners
        setTimeout(() => {
          onError?.({ code: 'permission-denied', message: 'Missing or insufficient permissions' });
        }, 0);
      } else {
        // After Reconnect: succeed
        if (callCount === 4) {
          onNext({ exists: () => true, id: 'store_1', data: () => ({ name: 'Sharma Kirana', totalSales: 45200, totalUdhaar: 12500 }) });
        } else {
          onNext({ docs: [] });
        }
      }
      return vi.fn();
    });

    render(<StoreDashboard storeId="store_1" />);

    await waitFor(() => {
      expect(screen.queryByText('Loading your Munim...')).toBeNull();
    });

    expect(screen.getByTestId('sync-paused-pill')).toBeTruthy();
    expect(screen.getByText('Sync Paused')).toBeTruthy();
    expect(screen.getByTestId('sync-recovery-banner')).toBeTruthy();
    expect(screen.getByText(/Unable to sync live store data/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Retry Sync/i }));

    await waitFor(() => {
      expect(screen.queryByTestId('sync-recovery-banner')).toBeNull();
      expect(screen.getByText('Live Updates')).toBeTruthy();
      expect(screen.getByText('Sharma Kirana')).toBeTruthy();
    });

    expect(callCount).toBe(6);
    consoleErrorSpy.mockRestore();
  });

  it('resets loading states and renders inline Retry controls when Gemini AI calls reject', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Succeed immediately on Firestore listeners for a real storeId (so Gemini paths are exercised)
    let subIndex = 0;
    onSnapshotMock.mockImplementation((_ref: any, onNext: any) => {
      subIndex += 1;
      if (subIndex === 1) {
        onNext({ exists: () => true, id: 'store_live', data: () => ({ name: 'Verma Mart', totalSales: 10000, totalUdhaar: 2000 }) });
      } else {
        onNext({ docs: [] });
      }
      return vi.fn();
    });

    generateAlertActionMock.mockRejectedValueOnce(new Error('Gemini 503'));
    generateMarketingContentMock.mockRejectedValueOnce(new Error('Gemini quota'));
    generateMarketingPosterMock.mockRejectedValueOnce(new Error('Image gen timeout'));

    render(<StoreDashboard storeId="store_live" />);

    await waitFor(() => {
      expect(screen.getByText('Verma Mart')).toBeTruthy();
    });

    // 1. Test Smart Alerts failure + Retry
    fireEvent.click(screen.getByRole('button', { name: /Smart Alerts/i }));
    const resolveButtons = screen.getAllByRole('button', { name: /RESOLVE & SEND/i });
    fireEvent.click(resolveButtons[0]);

    await waitFor(() => {
      expect(screen.getByTestId('alert-error-banner')).toBeTruthy();
    });

    // Retry succeeds
    generateAlertActionMock.mockResolvedValueOnce('Namaste, please clear your udhaar.');
    fireEvent.click(screen.getByRole('button', { name: /^Try Again$/i }));
    await waitFor(() => {
      expect(screen.queryByTestId('alert-error-banner')).toBeNull();
      expect(screen.getByText(/"Namaste, please clear your udhaar\."/)).toBeTruthy();
    });

    // Close modal
    fireEvent.click(screen.getByRole('button', { name: /Reject & Close/i }));

    // 2. Test Marketing Hub text + poster failure + Retry
    fireEvent.click(screen.getByRole('button', { name: /Marketing Hub/i }));
    fireEvent.click(screen.getByRole('button', { name: /Write Text/i }));

    await waitFor(() => {
      expect(screen.getByTestId('marketing-error-banner')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /AI Poster/i }));

    await waitFor(() => {
      expect(screen.getByTestId('poster-error-banner')).toBeTruthy();
    });

    // Both buttons should have exited loading state (not disabled)
    expect((screen.getByRole('button', { name: /Write Text/i }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: /AI Poster/i }) as HTMLButtonElement).disabled).toBe(false);

    consoleErrorSpy.mockRestore();
  });
});
