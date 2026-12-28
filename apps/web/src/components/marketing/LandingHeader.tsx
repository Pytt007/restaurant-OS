"use client";

import { BrandLogo } from "@/components/BrandLogo";
import { PreferenceControls, usePreferences } from "@/components/PreferencesProvider";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowCircleIcon, MenuBurgerIcon } from "./LandingIcons";

export function LandingHeader() {
  const { locale } = usePreferences();
  const isEn = locale === "en";
  const [menuOpen, setMenuOpen] = useState(false);
  const headerRef = useRef<HTMLElement | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && menuOpen) {
        setMenuOpen(false);
        toggleRef.current?.focus();
      }
    }
    function onClickOutside(e: MouseEvent) {
      if (menuOpen && headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("click", onClickOutside);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("click", onClickOutside);
    };
  }, [menuOpen]);

  return (
    <header ref={headerRef} className="ros-topbar">
      <div className="ros-logo-area">
        <Link
          href="/"
          className="ros-brand"
          aria-label={isEn ? "DJI'DÈDI, home" : "DJI'DÈDI, accueil"}
        >
          <BrandLogo variant="full" tone="auto" height={28} />
        </Link>
      </div>

      <nav
        id="landing-navigation"
        aria-label={isEn ? "Main navigation" : "Navigation principale"}
        className={`ros-nav ${menuOpen ? "open" : ""}`}
      >
        <a href="#produit" onClick={() => setMenuOpen(false)}>
          {isEn ? "Product" : "Le produit"}
        </a>
        <a href="#offres" onClick={() => setMenuOpen(false)}>
          {isEn ? "Plans" : "Les offres"}
        </a>
        <a href="#fonctionnalites" onClick={() => setMenuOpen(false)}>
          {isEn ? "Features" : "Fonctionnalités"}
        </a>
        <a href="#apercu" onClick={() => setMenuOpen(false)}>
          {isEn ? "Preview" : "Aperçu"}
        </a>
        <div className="ros-nav-mobile-actions">
          <div className="flex items-center justify-center pb-1">
            <PreferenceControls tone="dark" />
          </div>
          <Link
            href="/connexion"
            onClick={() => setMenuOpen(false)}
            className="ros-login-link w-full"
          >
            {isEn ? "Sign in" : "Connexion"}
          </Link>
          <Link
            href="/inscription"
            onClick={() => setMenuOpen(false)}
            className="ros-cta-btn small w-full"
          >
            {isEn ? "Create account" : "Créer un compte"}
            <ArrowCircleIcon className="h-4 w-4" />
          </Link>
        </div>
      </nav>

      <div className="ros-login-area">
        <PreferenceControls tone="light" />
        <Link href="/connexion" className="ros-login-link">
          {isEn ? "Sign in" : "Connexion"}
        </Link>
        <Link href="/inscription" className="ros-cta-btn small">
          {isEn ? "Create account" : "Créer un compte"}
          <ArrowCircleIcon className="h-4 w-4" />
        </Link>
        <button
          ref={toggleRef}
          type="button"
          className="ros-menu-toggle"
          aria-label={
            menuOpen
              ? isEn
                ? "Close menu"
                : "Fermer le menu"
              : isEn
                ? "Open menu"
                : "Ouvrir le menu"
          }
          aria-expanded={menuOpen}
          aria-controls="landing-navigation"
          onClick={() => setMenuOpen((prev) => !prev)}
        >
          <MenuBurgerIcon className="h-5 w-5" />
        </button>
      </div>
    </header>
  );
}
