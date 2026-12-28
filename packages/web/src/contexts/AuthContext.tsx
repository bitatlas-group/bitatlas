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
  ApiError,
  authApi,
  setTokens,
  clearTokens,
  setUnauthorizedHandler,
  restoreSession,
  type AuthResponse,
  type User,
} from '@/lib/api';
import {
  createAccountKeys,
  derivePasswordKeys,
  unwrapMasterKey,
  upgradeAccountKeys,
} from '@/lib/crypto/accountKeys';
import { unwrapRawFileKey } from '@/lib/crypto/fileEncryption';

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

/** Sign in without sending the password. Version 1 accounts are upgraded on the way. */
async function signIn(email: string, password: string): Promise<{ session: AuthResponse; masterKey: CryptoKey }> {
  const prelogin = await authApi.prelogin(email);

  if (prelogin.authVersion === 1) {
    const { keys, masterKey } = await upgradeAccountKeys(password, prelogin.encryptionSalt);
    let session = await authApi.loginAndUpgrade(email, password, keys);

    if ('confirmWith' in session) {
      // The server can't check the end of a long password. If our key opens a file, it was right.
      const opened = await Promise.allSettled(
        session.confirmWith.map((file) => unwrapRawFileKey(file.ownerEncryptedKey, file.ownerIv, masterKey))
      );
      if (opened.some((result) => result.status === 'fulfilled')) {
        session = await authApi.loginAndUpgrade(email, password, keys, true);
      }
      if ('confirmWith' in session) {
        throw new Error('That password does not open your files, so nothing was changed. Check the end of it and try again.');
      }
    }
    return { session, masterKey };
  }

  const { loginKey, wrappingKey } = await derivePasswordKeys(password, prelogin.loginSalt, prelogin.kdfIterations);
  const session = await authApi.login(email, loginKey);
  return { session, masterKey: await unwrapMasterKey(session, wrappingKey) };
}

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
    const { session, masterKey } = await signIn(email, password).catch((err) => {
      // Another tab or device upgraded the account while we were doing the same: use its keys.
      if (err instanceof ApiError && err.status === 409) return signIn(email, password);
      throw err;
    });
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
