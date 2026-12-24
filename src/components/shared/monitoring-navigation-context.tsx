"use client";

import { createContext, useContext } from "react";

type NavigateToMonitoring = (query: Record<string, string>) => void;
export const MonitoringNavigationContext = createContext<NavigateToMonitoring | undefined>(undefined);

export function useMonitoringNavigation() {
  return useContext(MonitoringNavigationContext);
}
