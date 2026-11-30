"use client";

import React from "react";
import { AuthProvider } from "@/providers/auth-provider";
import { UiProvider } from "@/providers/ui-provider";
import { BosProvider } from "@/lib/services/bos-context";

export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <UiProvider>
      <AuthProvider>
        <BosProvider>{children}</BosProvider>
      </AuthProvider>
    </UiProvider>
  );
}
