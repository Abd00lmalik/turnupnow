import { Link, useLocation, useNavigate } from "react-router-dom";
import { LogoLockup } from "@/design/Logo";
import { Button } from "@/components/ui/Button";

/**
 * Public-site header - shared by the landing page and the roadmap page.
 * Brand chrome is identical on both; only the current-page marker moves.
 */
export function LandingHeader() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const onRoadmap = pathname === "/roadmap";

  return (
    <header className="sticky top-0 z-[var(--z-nav)] border-b border-border/70 bg-cream/85 backdrop-blur-md">
      <nav
        aria-label="Primary"
        className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-3.5 sm:gap-3 sm:px-6"
      >
        <Link to="/" aria-label="TurnUp home" className="shrink-0">
          <LogoLockup size={24} />
        </Link>
        <div className="flex items-center gap-1.5 sm:gap-3">
          {/* Hidden below sm: on small phones the header keeps just the
              primary CTA (Explore is one screen away in the hero + app). */}
          <span className="hidden sm:inline-block">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate("/app/explore")}
            >
              Explore
            </Button>
          </span>
          <span className="hidden sm:inline-block">
            <Button
              variant={onRoadmap ? "secondary" : "ghost"}
              size="sm"
              onClick={() => navigate("/roadmap")}
              aria-current={onRoadmap ? "page" : undefined}
            >
              Roadmap
            </Button>
          </span>
          <Button size="sm" onClick={() => navigate("/app/home")}>
            Open app
          </Button>
        </div>
      </nav>
    </header>
  );
}
