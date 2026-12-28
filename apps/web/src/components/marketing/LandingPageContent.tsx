"use client";

import { BrandLogo } from "@/components/BrandLogo";
import { LandingHeader } from "@/components/marketing/LandingHeader";
import {
  ArrowCircleIcon,
  CalendarCheckIcon,
  ChartBarsIcon,
  ChevronRightIcon,
  ClocheIcon,
  CupIcon,
  ForkKnifeIcon,
  GridIcon,
  HomeBuildingIcon,
  SparkStarIcon,
  UsersGroupIcon,
} from "@/components/marketing/LandingIcons";
import { LandingInteractivePreview } from "@/components/marketing/LandingInteractivePreview";
import { LandingScrollReveal } from "@/components/marketing/LandingScrollReveal";
import { useI18n } from "@/lib/i18n";
import type { PublicPricingConfig } from "@/lib/pricing-config";
import Link from "next/link";

export function LandingPageContent({ pricing }: { pricing: PublicPricingConfig }) {
  const { tr, isEn } = useI18n();

  const cadenceEn = (raw: string) =>
    raw.includes("mois") ? "/ month" : raw;
  const fullLabelEn = (raw: string) =>
    /sur demande/i.test(raw) ? "On request" : raw.replace("/ mois", "/ month");

  return (
    <div className="ros-landing-root">
      <LandingScrollReveal />
      <a className="ros-landing-skip" href="#contenu">
        {tr("Aller au contenu", "Skip to content")}
      </a>

      <div className="ros-landing-page">
        <div className="ros-landing-wrap">
          <LandingHeader />

          <main id="contenu">
            {/* Hero sombre plein cadre avec photo locale */}
            <section className="ros-hero" id="accueil" aria-labelledby="hero-title">
              <img
                className="ros-hero-photo"
                src="/images/hero-chef.jpg"
                alt={tr(
                  "Un chef dresse soigneusement une assiette sous la lumière chaude de sa cuisine.",
                  "A chef carefully plating a dish under the warm light of the kitchen.",
                )}
                width={1100}
                height={1693}
                fetchPriority="high"
              />

              <div className="ros-hero-copy">
                <p className="ros-eyebrow">
                  <span className="ros-dot" />
                  {tr("Gestion des réservations & de la salle", "Reservations & floor management")}
                </p>
                <h1 id="hero-title">
                  {isEn ? (
                    <>
                      Less admin.
                      <br />
                      More <span>flavor.</span>
                      <br />
                      Every day.
                    </>
                  ) : (
                    <>
                      Moins de gestion.
                      <br />
                      Plus de <span>saveur.</span>
                      <br />
                      Chaque jour.
                    </>
                  )}
                </h1>
                <p className="ros-hero-lead">
                  {tr(
                    "Recevez vos réservations en ligne sans risque de doublon, pilotez vos tables selon votre capacité réelle et organisez votre équipe au même endroit.",
                    "Accept online table bookings with zero double-bookings, manage tables against real room capacity, and coordinate your whole team in one place.",
                  )}
                </p>
                <div className="ros-hero-actions">
                  <Link href="/inscription" className="ros-cta-btn">
                    {tr("Configurer mon restaurant", "Set up my restaurant")}
                    <ArrowCircleIcon className="h-4 w-4" />
                  </Link>
                  <a className="ros-text-link" href="#apercu">
                    {tr("Découvrir l'aperçu ↗", "Explore preview ↗")}
                  </a>
                </div>
                <div className="ros-hero-foot">
                  <div className="ros-mini-icons" aria-hidden="true">
                    <span>
                      <CalendarCheckIcon className="h-3.5 w-3.5" />
                    </span>
                    <span>
                      <GridIcon className="h-3.5 w-3.5" />
                    </span>
                    <span>
                      <UsersGroupIcon className="h-3.5 w-3.5" />
                    </span>
                  </div>
                  <span>
                    {tr(
                      "Vos clients réservent sans créer de compte · Essai Pro 14 j après activation, sans carte.",
                      "Guests book with no account needed · 14-day Pro trial after activation, no card required.",
                    )}
                  </span>
                </div>
              </div>

              <div className="ros-hero-note">
                <span className="ros-hero-note-icon">
                  <ClocheIcon className="h-5 w-5" />
                </span>
                <div>
                  <strong>
                    {tr(
                      "L'accueil mérite toute votre attention.",
                      "Hospitality deserves your full focus.",
                    )}
                  </strong>
                  <small>
                    {tr(
                      "DJI'DÈDI veille sur vos créneaux et vos tables à chaque service.",
                      "DJI'DÈDI keeps your time slots and tables organized every service.",
                    )}
                  </small>
                </div>
              </div>
            </section>

            {/* Typologies d'établissements */}
            <div
              className="ros-audiences"
              aria-label={tr("Pour chaque type d'établissement", "Built for every dining venue")}
            >
              <span>
                <ForkKnifeIcon className="h-5 w-5" />
                {tr("Restaurants", "Restaurants")}
              </span>
              <span>
                <CupIcon className="h-5 w-5" />
                {tr("Cafés & bistrots", "Cafés & bistros")}
              </span>
              <span>
                <ClocheIcon className="h-5 w-5" />
                {tr("Tables gastronomiques", "Fine dining")}
              </span>
              <span>
                <HomeBuildingIcon className="h-5 w-5" />
                {tr("Hôtels-restaurants", "Hotel restaurants")}
              </span>
              <span>
                <SparkStarIcon className="h-5 w-5" />
                {tr("Lieux de partage", "Lounges & dining")}
              </span>
            </div>

            {/* Section Intro + repères concrets */}
            <section className="ros-intro" id="produit" aria-labelledby="intro-title">
              <div data-ros-reveal="">
                <h2 id="intro-title">
                  {isEn ? (
                    <>
                      A well-paced floor.
                      <br />
                      A calm team.
                      <br />
                      <span className="ros-underline">Happy</span> guests.
                    </>
                  ) : (
                    <>
                      Une salle bien pensée.
                      <br />
                      Une équipe sereine.
                      <br />
                      Des clients <span className="ros-underline">heureux.</span>
                    </>
                  )}
                </h2>
                <p>
                  {tr(
                    "Paramétrez vos horaires (y compris les services tardifs après minuit), vos espaces et vos tables à votre rythme. L'essai gratuit Pro de 14 jours ne démarre qu'une fois votre restaurant activé, sans carte bancaire. DJI'DÈDI se concentre uniquement sur les réservations et la salle : pas de logiciel de caisse, pas de gestion de stocks et pas d'acompte demandé aux clients.",
                    "Configure your service hours (including late-night shifts past midnight), dining zones, and tables at your own pace. Your 14-day Pro trial starts only once you activate your venue — no credit card required. DJI'DÈDI stays focused on bookings and floor management: no POS, no inventory bloat, and no online guest deposits.",
                  )}
                </p>
                <a className="ros-cta-btn small" href="#fonctionnalites">
                  {tr("Voir comment ça fonctionne", "See how it works")}
                  <ArrowCircleIcon className="h-4 w-4" />
                </a>
              </div>

              <div
                className="ros-metrics"
                aria-label={tr("Repères opérationnels DJI'DÈDI", "DJI'DÈDI operational highlights")}
              >
                <div className="ros-metric" data-ros-reveal="" data-reveal-delay="1">
                  <strong>15 min</strong>
                  <span>
                    {tr(
                      "Créneaux précis pour lisser vos arrivées",
                      "Precise booking steps to pace arrivals",
                    )}
                  </span>
                </div>
                <div className="ros-metric" data-ros-reveal="" data-reveal-delay="2">
                  <strong>{tr("90 j", "90 d")}</strong>
                  <span>
                    {tr(
                      "Réservation ouverte à l'avance (préavis 30 min)",
                      "Advance booking window (30-min notice)",
                    )}
                  </span>
                </div>
                <div className="ros-metric" data-ros-reveal="" data-reveal-delay="3">
                  <strong>{tr("14 j", "14 d")}</strong>
                  <span>
                    {tr(
                      "Essai Pro offert après activation, sans carte",
                      "Free Pro trial after activation, no card",
                    )}
                  </span>
                </div>
                <div className="ros-metric" data-ros-reveal="" data-reveal-delay="4">
                  <strong>0</strong>
                  <span>
                    {tr(
                      "Double réservation sur une même table",
                      "Double bookings on the same table",
                    )}
                  </span>
                </div>
              </div>
            </section>

            {/* Section Offres */}
            <section className="ros-pricing" id="offres" aria-labelledby="pricing-title">
              <div className="ros-section-head" data-ros-reveal="">
                <p className="ros-eyebrow">
                  {tr("À chaque restaurant, sa formule", "A plan for every restaurant")}
                </p>
                <h2 id="pricing-title">
                  {tr("Des offres simples. Une ambition commune.", "Simple plans. One shared goal.")}
                </h2>
                <p>
                  {isEn
                    ? pricing.pricingPublicEnabled
                      ? "Transparent monthly plans in FCFA. 14-day free Pro trial after activation, no credit card required."
                      : "Pricing available on request. Start with a 14-day free Pro trial once your venue is activated."
                    : pricing.sectionSubtitle}
                </p>
              </div>

              <div className="ros-plans">
                {/* Starter */}
                <article
                  className="ros-plan"
                  data-ros-card="true"
                  data-ros-reveal=""
                  data-reveal-delay="1"
                >
                  <div className="ros-plan-top">
                    <h3>Starter</h3>
                    <span className="ros-plan-tag light">{tr("Essentiel", "Essentials")}</span>
                  </div>
                  <p className="ros-price">
                    {pricing.pricingPublicEnabled ? (
                      <>
                        {pricing.plans.starter.formattedAmount}
                        <span className="ros-price-period">
                          {isEn
                            ? cadenceEn(pricing.plans.starter.cadenceLabel)
                            : pricing.plans.starter.cadenceLabel}
                        </span>
                      </>
                    ) : isEn ? (
                      fullLabelEn(pricing.plans.starter.fullLabel)
                    ) : (
                      pricing.plans.starter.fullLabel
                    )}
                  </p>
                  <p className="ros-plan-description">
                    {tr(
                      "L'essentiel pour recevoir vos réservations en ligne sans stress.",
                      "Everything you need to take online table bookings stress-free.",
                    )}
                  </p>
                  <Link href="/inscription" className="ros-cta-btn">
                    {tr("Démarrer avec Starter", "Start with Starter")}
                    <ArrowCircleIcon className="h-4 w-4" />
                  </Link>
                  <ul>
                    <li>
                      {tr(
                        "Jusqu'à 100 réservations par mois",
                        "Up to 100 bookings per month",
                      )}
                    </li>
                    <li>
                      {tr("1 accès utilisateur (propriétaire)", "1 user seat (owner)")}
                    </li>
                    <li>
                      {tr(
                        "1 espace de salle et gestion des tables en liste (sans plan 2D)",
                        "1 dining zone with list table management (no 2D floor plan)",
                      )}
                    </li>
                    <li>
                      <span>
                        {tr(
                          "Page de réservation en ligne dédiée avec votre logo (sans widget intégrable)",
                          "Dedicated public booking page with your logo (no embeddable widget)",
                        )}
                      </span>
                    </li>
                    <li>
                      {tr(
                        "Fichier clients, statistiques et exports essentiels",
                        "Guest directory, core analytics, and essential exports",
                      )}
                    </li>
                    <li>
                      {tr(
                        "Import guidé et export complet de vos données (ZIP propriétaire)",
                        "Guided import and full owner data export (ZIP archive)",
                      )}
                    </li>
                  </ul>
                  <details id="detail-starter">
                    <summary>
                      {tr("À qui s'adresse cette formule ?", "Who is this plan for?")}
                    </summary>
                    <p>
                      {tr(
                        "Aux établissements indépendants qui souhaitent centraliser leurs réservations en ligne simplement, éviter les doublons et garder la maîtrise totale de leur fichier clients.",
                        "Independent restaurants looking to centralize online bookings simply, prevent double-bookings, and stay in full control of their guest database.",
                      )}
                    </p>
                  </details>
                </article>

                {/* Pro */}
                <article
                  className="ros-plan featured"
                  data-ros-card="true"
                  data-ros-reveal=""
                  data-reveal-delay="2"
                >
                  <div className="ros-plan-top">
                    <h3>Pro</h3>
                    <span className="ros-plan-tag">
                      {tr("Essai 14 j après activation", "14-day trial after activation")}
                    </span>
                  </div>
                  <p className="ros-price">
                    {pricing.pricingPublicEnabled ? (
                      <>
                        {pricing.plans.pro.formattedAmount}
                        <span className="ros-price-period">
                          {isEn
                            ? cadenceEn(pricing.plans.pro.cadenceLabel)
                            : pricing.plans.pro.cadenceLabel}
                        </span>
                      </>
                    ) : isEn ? (
                      fullLabelEn(pricing.plans.pro.fullLabel)
                    ) : (
                      pricing.plans.pro.fullLabel
                    )}
                  </p>
                  <p className="ros-plan-description">
                    {tr(
                      "Pour coordonner votre équipe, visualiser votre salle en 2D et réserver depuis votre site.",
                      "Coordinate your staff, map your room in 2D, and embed booking on your website.",
                    )}
                  </p>
                  <Link href="/inscription" className="ros-cta-btn">
                    {tr("Essayer Pro gratuitement", "Try Pro for free")}
                    <ArrowCircleIcon className="h-4 w-4" />
                  </Link>
                  <ul>
                    <li>
                      {tr(
                        "Réservations sans limite mensuelle fixe",
                        "No fixed monthly booking cap",
                      )}
                    </li>
                    <li>
                      {tr(
                        "Jusqu'à 5 accès équipe (propriétaire, membres actifs et invitations)",
                        "Up to 5 team seats (owner, active members & invitations)",
                      )}
                    </li>
                    <li>
                      {tr(
                        "Plusieurs espaces de salle, vue liste et plan de salle 2D interactif",
                        "Multiple dining zones, list view, and interactive 2D floor plan",
                      )}
                    </li>
                    <li>
                      {tr(
                        "Page de réservation dédiée + module de réservation sécurisé à intégrer sur votre site web",
                        "Dedicated booking page + secure embeddable booking widget for your website",
                      )}
                    </li>
                    <li>
                      {tr(
                        "Rôles prêts à l'emploi (propriétaire, manager, réceptionniste)",
                        "Ready-made roles (owner, manager, receptionist)",
                      )}
                    </li>
                    <li>
                      {tr(
                        "Fichier clients, statistiques, exports avancés et export complet ZIP",
                        "Guest CRM, advanced reports, and full ZIP portability",
                      )}
                    </li>
                  </ul>
                  <details id="detail-pro">
                    <summary>
                      {tr(
                        "Comment démarre l'essai Pro de 14 jours ?",
                        "How does the 14-day Pro trial start?",
                      )}
                    </summary>
                    <p>
                      {tr(
                        "Vous prenez le temps de régler vos horaires, espaces et tables avant de vous lancer. L'essai gratuit de 14 jours démarre uniquement lorsque vous activez votre établissement, sans carte bancaire.",
                        "Take all the time you need to configure hours, zones, and tables first. The 14-day free trial begins only when you activate your venue — no credit card required.",
                      )}
                    </p>
                  </details>
                </article>

                {/* Premium */}
                <article
                  className="ros-plan"
                  data-ros-card="true"
                  data-ros-reveal=""
                  data-reveal-delay="3"
                >
                  <div className="ros-plan-top">
                    <h3>Premium</h3>
                    <span className="ros-plan-tag light">
                      {tr("Contrôle avancé", "Advanced control")}
                    </span>
                  </div>
                  <p className="ros-price">
                    {pricing.pricingPublicEnabled ? (
                      <>
                        {pricing.plans.premium.formattedAmount}
                        <span className="ros-price-period">
                          {isEn
                            ? cadenceEn(pricing.plans.premium.cadenceLabel)
                            : pricing.plans.premium.cadenceLabel}
                        </span>
                      </>
                    ) : isEn ? (
                      fullLabelEn(pricing.plans.premium.fullLabel)
                    ) : (
                      pricing.plans.premium.fullLabel
                    )}
                  </p>
                  <p className="ros-plan-description">
                    {tr(
                      "Pour piloter finement votre activité, vos accès d'équipe et vos rapports.",
                      "Fine-grained control over operations, custom team roles, and shared reports.",
                    )}
                  </p>
                  <Link href="/inscription" className="ros-cta-btn">
                    {tr("Choisir Premium", "Choose Premium")}
                    <ArrowCircleIcon className="h-4 w-4" />
                  </Link>
                  <ul>
                    <li>
                      {tr(
                        "Réservations et accès équipe sans limite fixe",
                        "No fixed cap on bookings or team seats",
                      )}
                    </li>
                    <li>
                      {tr(
                        "Plusieurs espaces, plan de salle 2D et module intégrable sur votre site",
                        "Multi-zone floor, 2D editor, and embeddable website widget",
                      )}
                    </li>
                    <li>
                      {tr(
                        "Droits d'équipe sur mesure (les actions sensibles restent réservées au propriétaire)",
                        "Custom staff permissions (sensitive actions stay owner-only)",
                      )}
                    </li>
                    <li>
                      {tr(
                        "Rapports enregistrés privés par défaut, partageables en lecture seule avec votre équipe",
                        "Saved reports private by default, shareable read-only with staff",
                      )}
                    </li>
                    <li>
                      {tr(
                        "Suivi d'activité et historique détaillé des actions consultable",
                        "Complete audit trail and detailed activity log",
                      )}
                    </li>
                    <li>
                      {tr(
                        "Export CSV des rapports autorisés + export complet de vos données (ZIP)",
                        "CSV report exports + full ZIP data portability",
                      )}
                    </li>
                  </ul>
                  <details id="detail-premium">
                    <summary>
                      {tr(
                        "Comment vos accès sensibles sont-ils protégés ?",
                        "How are sensitive actions protected?",
                      )}
                    </summary>
                    <p>
                      {tr(
                        "La facturation, le transfert de propriété et l'export global des données restent strictement réservés au propriétaire, avec validation en deux étapes et historique complet des actions.",
                        "Billing, ownership transfers, and full data exports remain strictly restricted to the primary owner, backed by two-factor authentication and full audit logs.",
                      )}
                    </p>
                  </details>
                </article>
              </div>
            </section>

            {/* Section Fonctionnalités en accordéon */}
            <section
              className="ros-features"
              id="fonctionnalites"
              aria-labelledby="features-title"
            >
              <div data-ros-reveal="">
                <p className="ros-eyebrow">
                  <span className="ros-round-mark">
                    <ClocheIcon className="h-3.5 w-3.5" />
                  </span>
                  {tr("Pensé pour le rythme du service", "Designed for live service rhythm")}
                </p>
                <h2 id="features-title">
                  {isEn ? (
                    <>
                      Everything you need.
                      <br />
                      Right where you need it.
                      <br />
                      Right on time.
                    </>
                  ) : (
                    <>
                      Tout ce qu&apos;il faut.
                      <br />
                      Là où il le faut.
                      <br />
                      Au bon moment.
                    </>
                  )}
                </h2>
                <p className="ros-features-lead">
                  {tr(
                    "Chaque demande vérifie en temps réel vos horaires, vos tables libres, vos tables jumelables et vos blocages ponctuels avant d'être confirmée.",
                    "Every booking request checks your schedules, free tables, combinable groups, and table blocks in real time before confirming.",
                  )}
                </p>
                <a className="ros-cta-btn small" href="#apercu">
                  {tr("Explorer le tableau de bord", "Explore the dashboard")}
                  <ArrowCircleIcon className="h-4 w-4" />
                </a>
              </div>

              <div className="ros-feature-list" data-ros-reveal="" data-reveal-delay="1">
                <details open>
                  <summary>
                    <span className="ros-feature-icon">
                      <CalendarCheckIcon className="h-5 w-5" />
                    </span>
                    <div>
                      <h3>{tr("Réservations & plan de salle", "Bookings & floor plan")}</h3>
                      <p>
                        {tr(
                          "Anticipez chaque arrivée sans jamais attribuer deux fois la même table.",
                          "Stay ahead of every arrival without ever double-assigning a table.",
                        )}
                      </p>
                    </div>
                    <ChevronRightIcon className="ros-feature-chevron h-4 w-4" />
                  </summary>
                  <p className="ros-feature-content">
                    {tr(
                      "Choisissez entre confirmation immédiate ou validation manuelle (avec délai de réponse réglable de 15 à 120 minutes). Gérez plusieurs services par jour, les services tardifs après minuit, les jours exceptionnels, les tables jumelables pour les groupes et le blocage ponctuel de tables. Vos clients reçoivent un lien personnel pour consulter ou annuler leur venue sans créer de compte.",
                      "Choose instant confirmation or manual review (configurable 15 to 120-minute response window). Manage multiple daily shifts, late-night services past midnight, holiday exceptions, combinable group tables, and temporary blocks. Guests get a private link to view or cancel with no account required.",
                    )}
                  </p>
                </details>

                <details>
                  <summary>
                    <span className="ros-feature-icon">
                      <UsersGroupIcon className="h-5 w-5" />
                    </span>
                    <div>
                      <h3>{tr("Clients, équipe & sérénité", "Guests, team & peace of mind")}</h3>
                      <p>
                        {tr(
                          "Personnalisez l'accueil et donnez à chacun les bons accès, rien de plus.",
                          "Personalize hospitality and grant every teammate the exact permissions they need.",
                        )}
                      </p>
                    </div>
                    <ChevronRightIcon className="ros-feature-chevron h-4 w-4" />
                  </summary>
                  <p className="ros-feature-content">
                    {tr(
                      "Retrouvez l'historique de vos convives dans un fichier clients privé propre à votre établissement. Définissez clairement qui consulte les réservations, place les clients ou modifie la salle, tout en protégeant votre compte par validation en deux étapes et transfert de propriété encadré.",
                      "Access guest history in a private CRM isolated to your venue. Define exactly who can view bookings, seat guests, or edit the floor plan, backed by 2FA TOTP and controlled ownership transfers.",
                    )}
                  </p>
                </details>

                <details>
                  <summary>
                    <span className="ros-feature-icon">
                      <ChartBarsIcon className="h-5 w-5" />
                    </span>
                    <div>
                      <h3>
                        {tr(
                          "Rapports, liberté de vos données & cadre clair",
                          "Reports, full data ownership & clear scope",
                        )}
                      </h3>
                      <p>
                        {tr(
                          "Comprenez vos services et restez propriétaire de vos données à chaque instant.",
                          "Track real demand and own your data at all times.",
                        )}
                      </p>
                    </div>
                    <ChevronRightIcon className="ros-feature-chevron h-4 w-4" />
                  </summary>
                  <p className="ros-feature-content">
                    {tr(
                      "Suivez votre fréquentation réelle, créez et partagez des rapports en lecture seule sur Premium, et importez ou exportez l'intégralité de vos données en fichier ZIP dès la formule Starter. Périmètre transparent : DJI'DÈDI est dédié aux réservations et à la salle (sans caisse, sans gestion de stocks et sans acompte client).",
                      "Monitor actual occupancy, save and share read-only Premium reports, and import or export your complete dataset as a ZIP archive starting from Starter. Clear focus: DJI'DÈDI is dedicated to reservations and floor operations (no POS, no stock management, no guest deposits).",
                    )}
                  </p>
                </details>
              </div>
            </section>

            {/* Aperçu interactif du tableau de bord */}
            <LandingInteractivePreview />

            {/* Bloc de clôture */}
            <section className="ros-closing" aria-labelledby="closing-title" data-ros-reveal="">
              <p className="ros-eyebrow">
                {tr(
                  "Vous faites vivre le lieu. Nous simplifions le reste.",
                  "You bring the room to life. We simplify the rest.",
                )}
              </p>
              <h2 id="closing-title">
                {tr("Plus de temps pour l'art de recevoir.", "More time for the art of hosting.")}
              </h2>
              <p>
                {tr(
                  "Créez votre espace, réglez vos horaires et vos tables, puis activez votre établissement quand vous êtes prêt.",
                  "Create your workspace, set your hours and tables, and activate your venue whenever you're ready.",
                )}
              </p>
              <div className="ros-closing-actions">
                <Link href="/inscription" className="ros-cta-btn">
                  {tr("Créer mon espace restaurant", "Create my restaurant workspace")}
                  <ArrowCircleIcon className="h-4 w-4" />
                </Link>
                <Link href="/connexion" className="ros-login-link">
                  {tr("Déjà client ? Connexion", "Already a member? Sign in")}
                </Link>
              </div>
            </section>
          </main>

          <footer className="ros-footer">
            <Link
              className="ros-brand"
              href="/"
              aria-label={tr("DJI'DÈDI, accueil", "DJI'DÈDI, home")}
            >
              <BrandLogo variant="full" tone="auto" height={24} />
            </Link>
            <span>
              {tr(
                "© 2026 DJI'DÈDI · Plateforme de réservation et gestion de salle.",
                "© 2026 DJI'DÈDI · Reservations & floor management platform.",
              )}
            </span>
            <div className="ros-footer-links">
              <Link href="/connexion">{tr("Connexion", "Sign in")}</Link>
              <Link href="/inscription">{tr("Créer un compte", "Create account")}</Link>
              <Link href="/app">{tr("Espace restaurant", "Dashboard")}</Link>
              <Link href="/mentions-legales">{tr("Mentions légales", "Legal notice")}</Link>
              <Link href="/cgu">{tr("CGU", "Terms")}</Link>
              <Link href="/confidentialite">{tr("Confidentialité", "Privacy")}</Link>
              <a href="#offres">{tr("Les offres", "Plans")}</a>
              <a href="#accueil">{tr("Retour en haut ↑", "Back to top ↑")}</a>
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
}
