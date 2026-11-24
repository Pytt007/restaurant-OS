import type { MetadataRoute } from "next";

/**
 * Manifest PWA minimal (priorité web responsive & PWA — aucune app iOS/Android native).
 * Couleurs strictement conformes au Design System Figé V0.4.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Restaurant OS",
    short_name: "Restaurant OS",
    description: "Plateforme SaaS de réservation et gestion des restaurants",
    start_url: "/",
    display: "standalone",
    background_color: "#F8F9FD",
    theme_color: "#6647F0",
    lang: "fr",
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
    ],
  };
}
