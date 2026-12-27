import { LandingHeader } from "@/features/landing/LandingHeader";
import { Hero } from "@/features/landing/sections/Hero";
import { HowItWorks } from "@/features/landing/sections/HowItWorks";
import { Features } from "@/features/landing/sections/Features";
import { EventPreview } from "@/features/landing/sections/EventPreview";
import { Organizers } from "@/features/landing/sections/Organizers";
import { Footer } from "@/features/landing/sections/Footer";

/* The landing page tells the public story of TurnUp:
   hero → how it works → features → event preview → organizers → footer. */
export function LandingPage() {
  return (
    <div className="min-h-dvh bg-cream">
      <LandingHeader />
      <main id="main-content">
        <Hero />
        <HowItWorks />
        <Features />
        <EventPreview />
        <Organizers />
      </main>
      <Footer />
    </div>
  );
}
