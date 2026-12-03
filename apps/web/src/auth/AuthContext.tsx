import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { User } from "@ft/shared";
import { api, setAuthToken } from "../api/client";

interface AuthState {
  user: User | null;
  login(email: string, password: string): Promise<void>;
  logout(): void;
}

const AuthContext = createContext<AuthState | null>(null);
const STORAGE_KEY = "ft.session";

function readSession(): { token: string; user: User } | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as { token: string; user: User }) : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(() => {
    const s = readSession();
    if (s) setAuthToken(s.token);
    return s?.user ?? null;
  });

  const login = useCallback(async (email: string, password: string) => {
    const { token, user: u } = await api.login(email, password);
    setAuthToken(token);
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ token, user: u }));
    setUser(u);
  }, []);

  const logout = useCallback(() => {
    setAuthToken(null);
    sessionStorage.removeItem(STORAGE_KEY);
    setUser(null);
  }, []);

  const value = useMemo(() => ({ user, login, logout }), [user, login, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
