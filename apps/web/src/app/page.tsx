import { LandingPageContent } from "@/components/marketing/LandingPageContent";
import { resolvePublicPricingConfig } from "@/lib/pricing-config";
import type { Metadata } from "next";
import "./landing.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: {
    absolute: "DJI'DÈDI — Réservations & gestion de salle",
  },
  description:
    "DJI'DÈDI : centralisez vos réservations en ligne, votre plan de salle, votre équipe et votre fichier clients dans un seul espace simple.",
};

/**
 * Site vitrine commercial DJI'DÈDI (Obsidian & Orange, Clair/Sombre, FR/EN).
 *
 * Garde-fous impératifs V4.2 préservés :
 * - DEC-076 : tarifs officiels publiés uniquement lorsque PRICING_PUBLIC_ENABLED=true (« Sur demande » sinon).
 * - DEC-075 : aucune promesse hors V1 (ni caisse, ni gestion de stocks, ni acompte client).
 * - DEC-013 : essai Pro 14 jours démarrant uniquement après configuration et activation, sans carte.
 */
export default function CommercialHomePage() {
  const pricing = resolvePublicPricingConfig();
  return <LandingPageContent pricing={pricing} />;
}
