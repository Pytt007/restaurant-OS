import { ROS_TOKENS } from "@ros/ui";
import type { MetadataRoute } from "next";

/**
 * Manifest PWA minimal (priorité web responsive & PWA — aucune app iOS/Android native).
 * Couleurs conformes au Design System Obsidian & Ambre via ROS_TOKENS.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "DJI'DÈDI",
    short_name: "DJI'",
    description: "Plateforme SaaS de réservation et gestion des restaurants — DJI'DÈDI",
    start_url: "/",
    display: "standalone",
    background_color: ROS_TOKENS.surface.bg,
    theme_color: ROS_TOKENS.shell.bg,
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
