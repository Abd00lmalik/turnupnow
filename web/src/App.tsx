/**
 * App shell: routing for the marketing landing page and the on-chain app.
 */
import { BrowserRouter, Route, Routes, Outlet } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WalletProvider } from "./wallet/WalletContext";
import { TxProvider } from "./lib/tx";
import { Nav } from "./components/Nav";
import { TxOverlay } from "./components/TxOverlay";
import { Landing } from "./pages/Landing";
import { Explore } from "./pages/Explore";
import { EventDetail } from "./pages/EventDetail";
import { CreateEvent } from "./pages/CreateEvent";
import { Organizer } from "./pages/Organizer";
import { MyTickets } from "./pages/MyTickets";
import { Profile } from "./pages/Profile";
import { HAS_CONTRACT } from "./lib/stellar/config";
import { EmptyState } from "./components/ui";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: true,
      staleTime: 15_000,
    },
  },
});

function AppLayout() {
  return (
    <>
      <Nav />
      <main className="shell app-main">
        {HAS_CONTRACT ? (
          <Outlet />
        ) : (
          <EmptyState>
            This deployment has no <span className="mono">VITE_TURNUP_CONTRACT_ID</span>{" "}
            configured yet. Set the environment variable (see the repo README)
            and rebuild.
          </EmptyState>
        )}
      </main>
      <TxOverlay />
    </>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <WalletProvider>
        <TxProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/" element={<Landing />} />
              <Route path="/app" element={<AppLayout />}>
                <Route index element={<Explore />} />
                <Route path="explore" element={<Explore />} />
                <Route path="event/:id" element={<EventDetail />} />
                <Route path="create" element={<CreateEvent />} />
                <Route path="organizer" element={<Organizer />} />
                <Route path="tickets" element={<MyTickets />} />
                <Route path="profile" element={<Profile />} />
              </Route>
              <Route
                path="*"
                element={
                  <div className="shell" style={{ padding: "4rem 0" }}>
                    <EmptyState>
                      Page not found. <a href="/app/explore">Go to the app →</a>
                    </EmptyState>
                  </div>
                }
              />
            </Routes>
          </BrowserRouter>
        </TxProvider>
      </WalletProvider>
    </QueryClientProvider>
  );
}
