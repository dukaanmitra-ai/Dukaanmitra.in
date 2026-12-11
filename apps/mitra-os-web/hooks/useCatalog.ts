import { useState, useEffect, useCallback } from "react";
import {
  CatalogLocale,
  CatalogSnapshot,
  fetchRuntimeCatalog,
  getCachedCatalogSync,
  getStoredLocale,
  setStoredLocale,
} from "../lib/catalogClient";

export function useCatalog() {
  const [snapshot, setSnapshot] = useState<CatalogSnapshot>(() => getCachedCatalogSync());
  const [locale, setLocaleState] = useState<CatalogLocale>(() => getStoredLocale());

  const refresh = useCallback(async (force = false) => {
    const next = await fetchRuntimeCatalog(force);
    setSnapshot(next);
    return next;
  }, []);

  useEffect(() => {
    let mounted = true;
    fetchRuntimeCatalog(false).then((next) => {
      if (mounted) setSnapshot(next);
    });

    const handleInvalidated = () => {
      fetchRuntimeCatalog(true).then((next) => {
        if (mounted) setSnapshot(next);
      });
    };

    const handleLocaleChanged = (e: Event) => {
      const detail = (e as CustomEvent<CatalogLocale>).detail;
      if (detail === "en" || detail === "hinglish") {
        setLocaleState(detail);
      }
    };

    if (typeof window !== "undefined") {
      window.addEventListener("dm:catalog-invalidated", handleInvalidated);
      window.addEventListener("dm:locale-changed", handleLocaleChanged);
    }

    return () => {
      mounted = false;
      if (typeof window !== "undefined") {
        window.removeEventListener("dm:catalog-invalidated", handleInvalidated);
        window.removeEventListener("dm:locale-changed", handleLocaleChanged);
      }
    };
  }, []);

  const setLocale = useCallback((nextLocale: CatalogLocale) => {
    setLocaleState(nextLocale);
    setStoredLocale(nextLocale);
  }, []);

  const activePlans = snapshot.plans.plans.filter((p) => p.active);
  const copy = snapshot.brandCopy.locales[locale] || snapshot.brandCopy.locales.en;
  const brand = snapshot.brandCopy.brand;
  const trialPolicy = snapshot.plans.trialPolicy;

  const minPriceInr = activePlans.length
    ? Math.min(...activePlans.map((p) => p.priceInr))
    : 0;
  const maxPriceInr = activePlans.length
    ? Math.max(...activePlans.map((p) => p.priceInr))
    : 899;

  return {
    snapshot,
    plans: activePlans,
    allPlans: snapshot.plans.plans,
    trialPolicy,
    brand,
    copy,
    locale,
    setLocale,
    minPriceInr,
    maxPriceInr,
    isFallback: snapshot.source === "fallback",
    refresh,
  };
}
