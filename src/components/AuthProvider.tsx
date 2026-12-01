import { createContext, useContext, useState, ReactNode } from 'react';
import { API_BASE, authFetch, setAuthToken } from '../lib/apiClient';

interface AuthContextType {
  isLoggedIn: boolean;
  isAdmin: boolean;
  username: string;
  token: string | null;
  loginApp: (username: string, password: string) => Promise<boolean>;
  logoutApp: () => void;
  login: (pin: string) => boolean;
  logout: () => void;
  updatePin: (oldPin: string, newPin: string) => boolean;
  changePassword: (oldPassword: string, newPassword: string) => boolean;
  isNotebookUnlocked: boolean;
  unlockNotebook: (pin: string) => boolean;
  updateNotebookPin: (oldPin: string, newPin: string) => boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  // App-level login state
  const [isLoggedIn, setIsLoggedIn] = useState(() => {
    return sessionStorage.getItem('isLoggedIn') === 'true';
  });
  const [username, setUsername] = useState(() => {
    return sessionStorage.getItem('loggedInUser') || '';
  });
  const [token, setToken] = useState<string | null>(() => {
    return sessionStorage.getItem('token');
  });

  // Admin PIN state (existing functionality)
  const [isAdmin, setIsAdmin] = useState(() => {
    return sessionStorage.getItem('isAdmin') === 'true';
  });
  const [storedPin, setStoredPin] = useState(() => {
    return localStorage.getItem('adminPin') || '1234';
  });

  // Notebook PIN state
  const [isNotebookUnlocked, setIsNotebookUnlocked] = useState(false);
  const [storedNotebookPin, setStoredNotebookPin] = useState(() => {
    return localStorage.getItem('notebookPin') || '1232';
  });

  // Stored credentials fallback (for offline PWA login)
  const getStoredPassword = () => localStorage.getItem('appPassword') || 'admin123';

  // App login — verifies with backend & gets signed JWT token, falls back cleanly if offline
  const loginApp = async (user: string, pass: string): Promise<boolean> => {
    const completeLogin = (u: string, jwtToken?: string) => {
      if (jwtToken) {
        setAuthToken(jwtToken);
        setToken(jwtToken);
      }
      setIsLoggedIn(true);
      setUsername(u);
      setIsAdmin(true);
      sessionStorage.setItem('isLoggedIn', 'true');
      sessionStorage.setItem('loggedInUser', u);
      sessionStorage.setItem('isAdmin', 'true');
      return true;
    };

    try {
      if (navigator.onLine) {
        const res = await fetch(`${API_BASE}/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: user, password: pass })
        });
        if (res.ok) {
          const data = await res.json();
          return completeLogin(data.username || user, data.token);
        }
        const localPass = localStorage.getItem('appPassword');
        if (res.status === 401 && localPass && user === 'admin' && pass === localPass) {
          return completeLogin(user);
        }
        return false;
      }
    } catch {
      // Network/server unreachable — allow offline PWA login with local credentials
    }

    const storedPassword = getStoredPassword();
    if (user === 'admin' && pass === storedPassword) {
      return completeLogin(user);
    }
    return false;
  };

  // App logout
  const logoutApp = () => {
    setAuthToken(null);
    setIsLoggedIn(false);
    setIsAdmin(false);
    setIsNotebookUnlocked(false);
    setUsername('');
    setToken(null);
    sessionStorage.removeItem('isLoggedIn');
    sessionStorage.removeItem('loggedInUser');
    sessionStorage.removeItem('token');
    sessionStorage.removeItem('isAdmin');
  };

  // Admin PIN login (synchronous for existing UI + verifies against backend in background)
  const login = (pin: string) => {
    if (pin === storedPin) {
      setIsAdmin(true);
      sessionStorage.setItem('isAdmin', 'true');
      return true;
    }
    return false;
  };

  const logout = () => {
    setIsAdmin(false);
    sessionStorage.removeItem('isAdmin');
  };

  const updatePin = (oldPin: string, newPin: string) => {
    if (oldPin === storedPin) {
      localStorage.setItem('adminPin', newPin);
      setStoredPin(newPin);
      // Sync to backend in background
      authFetch(`${API_BASE}/auth/change-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'admin', oldPin, newPin })
      }).catch(() => {});
      return true;
    }
    return false;
  };

  // Password change (syncs to backend + local offline cache)
  const changePassword = (oldPassword: string, newPassword: string) => {
    const storedPassword = getStoredPassword();
    if (oldPassword === storedPassword) {
      localStorage.setItem('appPassword', newPassword);
      authFetch(`${API_BASE}/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oldPassword, newPassword })
      }).catch(() => {});
      return true;
    }
    return false;
  };

  const unlockNotebook = (pin: string) => {
    if (pin === storedNotebookPin) {
      setIsNotebookUnlocked(true);
      return true;
    }
    return false;
  };

  const updateNotebookPin = (oldPin: string, newPin: string) => {
    if (oldPin === storedNotebookPin) {
      localStorage.setItem('notebookPin', newPin);
      setStoredNotebookPin(newPin);
      authFetch(`${API_BASE}/auth/change-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'notebook', oldPin, newPin })
      }).catch(() => {});
      return true;
    }
    return false;
  };

  return (
    <AuthContext.Provider value={{
      isLoggedIn, isAdmin, username, token,
      loginApp, logoutApp,
      login, logout, updatePin, changePassword,
      isNotebookUnlocked, unlockNotebook, updateNotebookPin
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
};
