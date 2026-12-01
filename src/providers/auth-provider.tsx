"use client";

import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { fetchInternalUserProfile } from "@/lib/services/auth-profile";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import type { AccountStatus, InternalUser } from "@/types/domain/bos";

export interface AuthLoginResult {
  ok: boolean;
  error?: string;
  status?: AccountStatus;
  user?: InternalUser;
}

export type EditableProfileDetails = Pick<
  InternalUser,
  "fullName" | "nickname" | "phone" | "department" | "branch"
>;

interface AuthContextValue {
  currentUser: InternalUser | null;
  isInitialized: boolean;
  updateProfileDetails: (updates: EditableProfileDetails) => void;
  loginWithCredentials: (email: string, password: string) => Promise<AuthLoginResult>;
  logout: () => Promise<{ ok: boolean; error?: string }>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const pathname = usePathname();
  const [currentUser, setCurrentUser] = useState<InternalUser | null>(null);
  const [isInitialized, setIsInitialized] = useState(false);

  useEffect(() => {
    let disposed = false;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let refreshGeneration = 0;
    const isCurrentRefresh = (generation: number) =>
      !disposed && generation === refreshGeneration;

    const refresh = async (generation: number) => {
      if (pathname === "/reset-password") {
        if (isCurrentRefresh(generation)) {
          setCurrentUser(null);
          setIsInitialized(true);
        }
        return;
      }

      try {
        const {
          data: { user },
          error,
        } = await supabase.auth.getUser();
        if (error || !user) {
          if (isCurrentRefresh(generation)) setCurrentUser(null);
          return;
        }

        const { user: profile, reason } = await fetchInternalUserProfile(
          supabase,
          user.id,
        );
        if (profile?.status === "Active") {
          if (isCurrentRefresh(generation)) setCurrentUser(profile);
        } else {
          if (isCurrentRefresh(generation)) setCurrentUser(null);
          if (reason === "missing-profile" || profile?.status) {
            await supabase.auth.signOut();
          }
        }
      } catch {
        if (isCurrentRefresh(generation)) setCurrentUser(null);
      } finally {
        if (isCurrentRefresh(generation)) setIsInitialized(true);
      }
    };

    const scheduleRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      const generation = ++refreshGeneration;
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        void refresh(generation);
      }, 0);
    };

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        refreshGeneration++;
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = undefined;
        setCurrentUser(null);
        setIsInitialized(true);
        return;
      }

      if (pathname === "/reset-password") {
        if (event === "PASSWORD_RECOVERY") {
          refreshGeneration++;
          if (refreshTimer) clearTimeout(refreshTimer);
          refreshTimer = undefined;
          setCurrentUser(null);
          setIsInitialized(true);
        }
        return;
      }

      if (event === "INITIAL_SESSION" || session) {
        scheduleRefresh();
      } else {
        setCurrentUser(null);
        setIsInitialized(true);
      }
    });

    if (pathname === "/reset-password") {
      setCurrentUser(null);
      setIsInitialized(true);
    } else {
      scheduleRefresh();
    }

    return () => {
      disposed = true;
      if (refreshTimer) clearTimeout(refreshTimer);
      subscription.unsubscribe();
    };
  }, [pathname, supabase]);

  const updateProfileDetails = (updates: EditableProfileDetails) => {
    setCurrentUser((current) => (current ? { ...current, ...updates } : current));
  };

  const loginWithCredentials = async (
    email: string,
    password: string,
  ): Promise<AuthLoginResult> => {
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail || !password) {
      return { ok: false, error: "Enter your work email and password." };
    }

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password,
      });
      if (error || !data.user) {
        return { ok: false, error: "Invalid work email or password." };
      }

      const { user: profile, error: profileError } =
        await fetchInternalUserProfile(supabase, data.user.id);
      if (profileError || !profile) {
        await supabase.auth.signOut();
        return {
          ok: false,
          error: "Your account does not have an internal operator profile. Please contact an Administrator.",
        };
      }

      if (profile.status !== "Active") {
        await supabase.auth.signOut();
        return {
          ok: false,
          status: profile.status,
          error: `Your internal operator account is currently ${profile.status}. Access to the Business Operating System is blocked.`,
        };
      }

      setCurrentUser(profile);
      return { ok: true, status: profile.status, user: profile };
    } catch {
      return {
        ok: false,
        error: "Unable to authenticate at this time. Please try again.",
      };
    }
  };

  const logout = async (): Promise<{ ok: boolean; error?: string }> => {
    const { error } = await supabase.auth.signOut();
    if (error) return { ok: false, error: error.message };
    setCurrentUser(null);
    return { ok: true };
  };

  return (
    <AuthContext.Provider
      value={{
        currentUser,
        isInitialized,
        updateProfileDetails,
        loginWithCredentials,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within an AuthProvider");
  return context;
}
