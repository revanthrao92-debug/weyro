import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useState,
  ReactNode,
} from 'react';
import { Platform as RNPlatform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, apiClient, isSessionRejected, setAccessToken, setTokenRefresher, setSessionExpiredHandler, startSession } from '@/services/api-client';
import {
  roleMatches,
  roleMismatchMessage,
  type EntryRole,
} from '@/auth/entryRole';
import { tokenStorage } from '@/services/token-storage';
import { stopJobLocationUpdates } from '@/services/background-location';
import { clearOfflineQueue, setQueueOwner } from '@/services/offline-queue';
import {
  UserRole,
  User,
  CustomerProfile,
  ProviderProfile,
} from '@weyro/api-contracts';
import { confirmAction, notice } from '@/lib/confirm';

type AuthUser = User & {
  customerProfile?: CustomerProfile | null;
  providerProfile?: ProviderProfile | null;
};

interface AuthContextType {
  user: AuthUser | null;
  customerProfile: CustomerProfile | null;
  providerProfile: ProviderProfile | null;
  role: UserRole | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (
    emailOrPhone: string,
    password: string,
    expectedRole?: EntryRole,
    totpCode?: string,
  ) => Promise<AuthUser>;
  register: (data: RegisterData) => Promise<void>;
  verifyOtp: (phone: string, code: string, purpose?: string) => Promise<void>;
  resetPassword: (phone: string, code: string, newPassword: string) => Promise<void>;
  logout: () => Promise<void>;
  /** Asks first; returns true once the account is deleted and the user signed out. */
  deleteAccount: () => Promise<boolean>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/**
 * H6: the actual /auth/refresh call, kept at module scope so both the
 * AuthProvider's `refresh` (context consumers) and the api-client's
 * single-flight interceptor use the same implementation.
 */
export async function performTokenRefresh(): Promise<{
  accessToken: string;
  refreshToken: string;
  user: AuthUser;
}> {
  const refreshToken = await tokenStorage.getRefreshToken();
  if (!refreshToken) {
    // No saved session: treated like a rejected one.
    throw new ApiError(401, 'No refresh token');
  }

  const res = await apiClient<{
    accessToken: string;
    refreshToken: string;
    user: AuthUser;
  }>('/auth/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken }),
  });

  // Signed out (or into another account) while this refresh was in flight: never install the old
  // account's tokens over the new session. Not a 401, so the current session isn't ended.
  if ((await tokenStorage.getRefreshToken()) !== refreshToken) {
    throw new Error('The session changed during a token refresh');
  }
  await tokenStorage.setAccessToken(res.accessToken);
  await tokenStorage.setRefreshToken(res.refreshToken);
  // The api-client reads its in-memory copy first; without this the retried
  // request still sent the expired token and the user was logged out.
  setAccessToken(res.accessToken);
  return res;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const queryClient = useQueryClient();

  const customerProfile = (user as any)?.customerProfile ?? null;
  const providerProfile = (user as any)?.providerProfile ?? null;
  const role = user?.role ?? null;
  const isAuthenticated = !!user;

  const registerStoredPushToken = useCallback(async () => {
    try {
      const stored = await SecureStore.getItemAsync('weyro_push_token');
      if (!stored) return;

      const deviceOs = RNPlatform.OS === 'ios' ? 'ios' : 'android';
      await apiClient('/notifications/push-token', {
        method: 'POST',
        body: JSON.stringify({ token: stored, deviceOs }),
      }).catch(() => {
        // Non-blocking: token registration failure shouldn't block auth
      });
    } catch {
      // Non-blocking
    }
  }, []);

  const bootstrapAuth = useCallback(async () => {
    try {
      const token = await tokenStorage.getAccessToken();
      if (!token) {
        return;
      }
      startSession(token);
      // A weak signal at start-up must not log anyone out: retry, and only clear the saved login
      // when the server actually rejects it.
      let me: AuthUser | null = null;
      for (let attempt = 0; attempt < 3 && !me; attempt += 1) {
        try {
          me = await apiClient<AuthUser>('/auth/me');
        } catch (error) {
          if (isSessionRejected(error)) throw error;
          if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
        }
      }
      if (!me) return; // still unreachable: keep the saved login for the next start
      setUser(me);

      // Auto-register push token if stored locally
      await registerStoredPushToken();
    } catch {
      // The server rejected the saved login: clear it and stay unauthenticated.
      await tokenStorage.clearAll();
      startSession(null);
    } finally {
      setIsLoading(false);
    }
  }, [registerStoredPushToken]);

  // Mount bootstrap; bootstrapAuth is a stable useCallback so the deps are complete.
  useEffect(() => {
    void (async () => {
      await bootstrapAuth();
    })();
  }, [bootstrapAuth]);

  // Register push token after auth bootstraps
  useEffect(() => {
    if (user) {
      void registerStoredPushToken();
    }
  }, [user, registerStoredPushToken]);

  const login = useCallback(
    async (
      emailOrPhone: string,
      password: string,
      expectedRole?: EntryRole,
      totpCode?: string,
    ) => {
      const res = await apiClient<{
        accessToken: string;
        refreshToken: string;
        user: AuthUser;
      }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ emailOrPhone, password, ...(totpCode ? { totpCode } : {}) }),
      });

      // Validate the selected interface before storing tokens or setting the
      // user, so a mismatch can never flash the app open and bounce back.
      if (expectedRole && !roleMatches(res.user, expectedRole)) {
        throw new Error(roleMismatchMessage(res.user));
      }

      await tokenStorage.setAccessToken(res.accessToken);
      await tokenStorage.setRefreshToken(res.refreshToken);
      startSession(res.accessToken); // a new sign-in is a new session (audit #24)
      setUser(res.user);
      return res.user;
    },
    []
  );

  const register = useCallback(
    async (data: RegisterData) => {
      const res = await apiClient<{
        accessToken: string;
        refreshToken: string;
        user: AuthUser;
      }>('/auth/register', {
        method: 'POST',
        body: JSON.stringify(data),
      });

      await tokenStorage.setAccessToken(res.accessToken);
      await tokenStorage.setRefreshToken(res.refreshToken);
      startSession(res.accessToken); // a new sign-in is a new session (audit #24)
      setUser(res.user);
    },
    []
  );

  const verifyOtp = useCallback(
    async (phone: string, code: string, purpose = 'login') => {
      const res = await apiClient<{
        accessToken: string;
        refreshToken: string;
        user: AuthUser;
        isNewUser: boolean;
      }>('/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({ phone, code, purpose }),
      });

      await tokenStorage.setAccessToken(res.accessToken);
      await tokenStorage.setRefreshToken(res.refreshToken);
      startSession(res.accessToken); // a new sign-in is a new session (audit #24)
      setUser(res.user);
    },
    []
  );

  const resetPassword = useCallback(
    async (phone: string, code: string, newPassword: string) => {
      await apiClient('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ phone, code, newPassword }),
      });
      notice(
        'Success',
        'Password reset. Please log in with your new password.'
      );
    },
    []
  );

  const clearLocalSession = useCallback(async () => {
    // M8: never keep reporting a provider's location after they sign out.
    await stopJobLocationUpdates();
    await tokenStorage.clearAll();
    await clearOfflineQueue();
    startSession(null); // signed out: a new (empty) session, so stale 401s can't act (audit #24)
    setUser(null);
    // The next account on this phone must not see the previous one's cached bookings, chats, addresses.
    queryClient.clear();
  }, [queryClient]);

  const logout = useCallback(async () => {
    try {
      const refreshToken = await tokenStorage.getRefreshToken();
      const pushToken = await SecureStore.getItemAsync('weyro_push_token');
      if (refreshToken) {
        await apiClient('/auth/logout', {
          method: 'POST',
          body: JSON.stringify({ refreshToken, pushToken }),
        });
      } else if (pushToken) {
        await apiClient('/auth/logout', {
          method: 'POST',
          body: JSON.stringify({ pushToken }),
        });
      }
    } catch {
      // Ignore logout errors — always clear local state
    } finally {
      await clearLocalSession();
    }
  }, [clearLocalSession]);

  const deleteAccount = useCallback(async () => {
    const ok = await confirmAction(
      'Delete your account?',
      'Your name, phone number, email, cars, addresses and photos will be erased. Records of past jobs and payments are kept without your name, as the law requires. This cannot be undone.',
      'Delete account',
    );
    if (!ok) return false;
    try {
      await apiClient('/auth/me', { method: 'DELETE' });
    } catch (error) {
      // 409 explains what is still open (a job, a payout, an order).
      notice('Could not delete your account', error instanceof ApiError ? error.message : 'Check your connection and try again.');
      return false;
    }
    await clearLocalSession();
    notice('Your account has been deleted.');
    return true;
  }, [clearLocalSession]);

  const refresh = useCallback(async () => {
    // H6: the api-client owns the single-flight refresh. Calling this
    // joins the shared in-flight promise (or starts it) — parallel calls
    // to /auth/refresh become impossible.
    const res = await performTokenRefresh();
    setAccessToken(res.accessToken);
    setUser(res.user);
  }, []);

  // M1: queued offline actions are stamped with, and only replayed for, the signed-in user.
  useEffect(() => {
    setQueueOwner(user?.id ?? null);
  }, [user?.id]);

  // Module-level registration so the api-client's 401 interceptor can use
  // the same single-flight refresh and force clean logout on failure.
  useEffect(() => {
    // Errors are NOT swallowed here: the api-client decides whether the failure ends the session
    // (server rejected it) or not (no network). Returning null for every error meant the
    // "session expired" step never ran and the user saw endless 401s.
    setTokenRefresher(async () => (await performTokenRefresh()).accessToken);
  }, []);

  useEffect(() => {
    // A server-ended session (suspension, password reset, stolen login) is a sign-out like any other:
    // same clean-up, including the query cache and background location.
    setSessionExpiredHandler(clearLocalSession);
  }, [clearLocalSession]);

  return (
    <AuthContext.Provider value={{
      user,
      customerProfile,
      providerProfile,
      role,
      isAuthenticated,
      isLoading,
      login,
      register,
      verifyOtp,
      resetPassword,
      logout,
      deleteAccount,
      refresh,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}

interface RegisterData {
  email: string;
  phone: string;
  /** 6-digit code from POST /auth/send-otp (purpose: register). */
  otpCode: string;
  password: string;
  role: UserRole;
  firstName: string;
  lastName: string;
  businessName?: string;
  providerType?: string;
  description?: string;
  address?: string;
  latitude?: number;
  longitude?: number;
  towingVehicleTypes?: string[];
}
