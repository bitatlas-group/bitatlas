'use client';

import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  type ReactNode,
} from 'react';
import {
  authApi,
  setTokens,
  clearTokens,
  setUnauthorizedHandler,
  restoreSession,
  type User,
} from '@/lib/api';
import { createAccountKeys } from '@/lib/crypto/accountKeys';
import { signIn } from '@/lib/signIn';

interface AuthContextValue {
  user: User | null;
  /** True until the initial restore attempt finishes — gate UI on this. */
  bootstrapped: boolean;
  /** Both return the master key, which only ever exists in this browser. */
  login: (email: string, password: string) => Promise<CryptoKey>;
  register: (email: string, password: string) => Promise<CryptoKey>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [bootstrapped, setBootstrapped] = useState(false);

  const logout = useCallback(() => {
    clearTokens();
    setUser(null);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(logout);
  }, [logout]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const restored = await restoreSession();
      if (cancelled) return;
      if (restored) setUser(restored);
      setBootstrapped(true);
    })();
    return () => { cancelled = true; };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const { session, masterKey } = await signIn(email, password);
    setTokens(session.accessToken, session.refreshToken);
    setUser(session.user);
    return masterKey;
  }, []);

  const register = useCallback(async (email: string, password: string) => {
    const { keys, masterKey } = await createAccountKeys(password);
    const session = await authApi.register(email, keys);
    setTokens(session.accessToken, session.refreshToken);
    setUser(session.user);
    return masterKey;
  }, []);

  return (
    <AuthContext.Provider value={{ user, bootstrapped, login, register, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
