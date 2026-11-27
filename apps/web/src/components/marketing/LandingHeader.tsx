"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowCircleIcon, ClocheIcon, MenuBurgerIcon } from "./LandingIcons";

export function LandingHeader() {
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
        <Link href="/" className="ros-brand" aria-label="Restaurant OS, accueil">
          <span className="ros-brandmark">
            <ClocheIcon className="h-6 w-6" />
          </span>
          Restaurant<span><em>OS</em></span>
        </Link>
      </div>

      <nav
        id="landing-navigation"
        aria-label="Navigation principale"
        className={`ros-nav ${menuOpen ? "open" : ""}`}
      >
        <a href="#produit" onClick={() => setMenuOpen(false)}>
          Le produit
        </a>
        <a href="#offres" onClick={() => setMenuOpen(false)}>
          Les offres
        </a>
        <a href="#fonctionnalites" onClick={() => setMenuOpen(false)}>
          Fonctionnalités
        </a>
        <a href="#apercu" onClick={() => setMenuOpen(false)}>
          Aperçu
        </a>
        <div className="ros-nav-mobile-actions">
          <Link
            href="/connexion"
            onClick={() => setMenuOpen(false)}
            className="ros-login-link w-full"
          >
            Connexion
          </Link>
          <Link
            href="/inscription"
            onClick={() => setMenuOpen(false)}
            className="ros-cta-btn small w-full"
          >
            Créer un compte
            <ArrowCircleIcon className="h-4 w-4" />
          </Link>
        </div>
      </nav>

      <div className="ros-login-area">
        <Link href="/connexion" className="ros-login-link">
          Connexion
        </Link>
        <Link href="/inscription" className="ros-cta-btn small">
          Créer un compte
          <ArrowCircleIcon className="h-4 w-4" />
        </Link>
        <button
          ref={toggleRef}
          type="button"
          className="ros-menu-toggle"
          aria-label={menuOpen ? "Fermer le menu" : "Ouvrir le menu"}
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
