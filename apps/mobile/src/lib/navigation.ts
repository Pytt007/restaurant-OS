export interface RouterLike {
  canGoBack?: () => boolean;
  back: () => void;
  replace: (href: string) => void;
}

/**
 * Retour sécurisé : utilise `router.back()` si une pile d'historique existe,
 * sinon redirige vers `fallbackHref` (indispensable pour les deep-links `restaurantos://...`
 * et les rechargements directs sur Web).
 */
export function safeNavigateBack(
  router: RouterLike,
  fallbackHref = "/(tabs)",
): void {
  if (typeof router.canGoBack === "function" && !router.canGoBack()) {
    router.replace(fallbackHref);
    return;
  }
  router.back();
}
