"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";

export type ThemeMode = "light" | "dark" | "system";

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  tone: "success" | "warning" | "error" | "info";
}

interface UiContextValue {
  isInitialized: boolean;
  demoModeEnabled: boolean;
  setDemoModeEnabled: (enabled: boolean) => void;
  theme: ThemeMode;
  resolvedDark: boolean;
  setTheme: (mode: ThemeMode) => void;
  toasts: ToastItem[];
  pushToast: (toast: Omit<ToastItem, "id">) => void;
  dismissToast: (id: string) => void;
  enabledWidgets: string[];
  toggleDashboardWidget: (widgetId: string) => void;
  moveDashboardWidget: (widgetId: string, direction: "up" | "down") => void;
  resetDashboardWidgets: () => void;
}

const DEFAULT_WIDGETS = [
  "kpi_row",
  "revenue_fulfillment_chart",
  "operational_intelligence",
  "fefo_expiry_radar",
  "pending_approvals",
  "recent_orders_table",
];

const STORAGE_KEY_THEME = "agro_bos_theme_v1";
const STORAGE_KEY_WIDGETS = "agro_bos_widgets_v1";
const STORAGE_KEY_DEMO = "agro_bos_demo_mode_v1";

const UiContext = createContext<UiContextValue | undefined>(undefined);

export function UiProvider({ children }: { children: React.ReactNode }) {
  const [isInitialized, setIsInitialized] = useState(false);
  const [demoModeEnabled, setDemoModeState] = useState(false);
  const [theme, setThemeState] = useState<ThemeMode>("light");
  const [resolvedDark, setResolvedDark] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [enabledWidgets, setEnabledWidgets] = useState<string[]>(DEFAULT_WIDGETS);

  const pushToast = useCallback((toast: Omit<ToastItem, "id">) => {
    const id = `tst-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((previous) => [...previous.slice(-3), { ...toast, id }]);
    setTimeout(() => {
      setToasts((previous) => previous.filter((item) => item.id !== id));
    }, 4200);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  useEffect(() => {
    try {
      const savedTheme = localStorage.getItem(STORAGE_KEY_THEME) as ThemeMode | null;
      if (savedTheme && ["light", "dark", "system"].includes(savedTheme)) {
        setThemeState(savedTheme);
      }

      const savedWidgets = localStorage.getItem(STORAGE_KEY_WIDGETS);
      if (savedWidgets) {
        const parsed = JSON.parse(savedWidgets);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setEnabledWidgets(parsed as string[]);
        }
      }

      if (localStorage.getItem(STORAGE_KEY_DEMO) === "true") {
        setDemoModeState(true);
      }
    } catch {
      // Ignore local UI preference storage errors.
    } finally {
      setIsInitialized(true);
    }
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");

    const applyMode = () => {
      const isDark = theme === "dark" || (theme === "system" && mediaQuery.matches);
      setResolvedDark(isDark);
      root.classList.toggle("dark", isDark);
    };

    applyMode();
    mediaQuery.addEventListener("change", applyMode);
    return () => mediaQuery.removeEventListener("change", applyMode);
  }, [theme]);

  const setTheme = (mode: ThemeMode) => {
    setThemeState(mode);
    try {
      localStorage.setItem(STORAGE_KEY_THEME, mode);
    } catch {
      // Ignore storage errors.
    }
  };

  const setDemoModeEnabled = (enabled: boolean) => {
    setDemoModeState(enabled);
    try {
      localStorage.setItem(STORAGE_KEY_DEMO, String(enabled));
    } catch {
      // Ignore storage errors.
    }
    pushToast({
      title: enabled ? "Prototype Evaluation Mode Enabled" : "Prototype Mode Hidden",
      description: enabled
        ? "Persona testing controls are now available in Settings → Preferences."
        : "Production UI mode active.",
      tone: "info",
    });
  };

  const persistWidgets = (widgets: string[]) => {
    try {
      localStorage.setItem(STORAGE_KEY_WIDGETS, JSON.stringify(widgets));
    } catch {
      // Ignore storage errors.
    }
  };

  const toggleDashboardWidget = (widgetId: string) => {
    setEnabledWidgets((previous) => {
      const next = previous.includes(widgetId)
        ? previous.filter((id) => id !== widgetId)
        : [...previous, widgetId];
      persistWidgets(next);
      return next;
    });
  };

  const moveDashboardWidget = (widgetId: string, direction: "up" | "down") => {
    setEnabledWidgets((previous) => {
      const index = previous.indexOf(widgetId);
      if (index === -1) return previous;
      const targetIndex = direction === "up" ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= previous.length) return previous;
      const next = [...previous];
      const [widget] = next.splice(index, 1);
      next.splice(targetIndex, 0, widget);
      persistWidgets(next);
      return next;
    });
  };

  const resetDashboardWidgets = () => {
    setEnabledWidgets(DEFAULT_WIDGETS);
    persistWidgets(DEFAULT_WIDGETS);
    pushToast({
      title: "Dashboard Layout Reset",
      description: "Restored default role-aware operational widget arrangement.",
      tone: "info",
    });
  };

  return (
    <UiContext.Provider
      value={{
        isInitialized,
        demoModeEnabled,
        setDemoModeEnabled,
        theme,
        resolvedDark,
        setTheme,
        toasts,
        pushToast,
        dismissToast,
        enabledWidgets,
        toggleDashboardWidget,
        moveDashboardWidget,
        resetDashboardWidgets,
      }}
    >
      {children}
    </UiContext.Provider>
  );
}

export function useUi() {
  const context = useContext(UiContext);
  if (!context) throw new Error("useUi must be used within a UiProvider");
  return context;
}
