import { useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { ApiError } from "./api/client";
import { AuthProvider, useAuth } from "./auth/AuthContext";
import { LoginPage } from "./pages/LoginPage";
import { TicketDetailPage } from "./pages/TicketDetailPage";
import { TicketsPage } from "./pages/TicketsPage";

function RequireAuth({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return user ? children : <Navigate to="/login" replace />;
}

function Header() {
  const { user, logout } = useAuth();
  return (
    <header className="topbar">
      <span className="brand">Field Tickets</span>
      {user && (
        <span>
          {user.name}{" "}
          <button type="button" className="link" onClick={logout}>
            Sign out
          </button>
        </span>
      )}
    </header>
  );
}

/** An expired/invalid session anywhere in the app sends the user back to sign in. */
function SessionGuard({ client }: { client: QueryClient }) {
  const { logout } = useAuth();
  useEffect(() => {
    const onError = (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) logout();
    };
    const unsubQueries = client.getQueryCache().subscribe((e) => {
      if (e.type === "updated" && e.action.type === "error") onError(e.action.error);
    });
    const unsubMutations = client.getMutationCache().subscribe((e) => {
      if (e.type === "updated" && e.action.type === "error") onError(e.action.error);
    });
    return () => {
      unsubQueries();
      unsubMutations();
    };
  }, [client, logout]);
  return null;
}

export function App() {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: (n, err) => n < 1 && !(err instanceof ApiError && err.status < 500 && err.status > 0) } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <AuthProvider>
        <BrowserRouter>
          <SessionGuard client={client} />
          <Header />
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/" element={<RequireAuth><TicketsPage /></RequireAuth>} />
            <Route path="/tickets/:id" element={<RequireAuth><TicketDetailPage /></RequireAuth>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}
