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
import { resolvePublicPricingConfig } from "@/lib/pricing-config";
import type { Metadata } from "next";
import Link from "next/link";
import "./landing.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: {
    absolute: "Restaurant OS — Réservations & gestion de salle",
  },
  description:
    "Restaurant OS : centralisez vos réservations en ligne, votre plan de salle, votre équipe et votre fichier clients dans un seul espace simple.",
};

/**
 * Site vitrine commercial Restaurant OS (Refonte Obsidian & Ambre — textes clarifiés).
 *
 * Garde-fous impératifs V4.2 préservés :
 * - DEC-076 : tarifs officiels publiés uniquement lorsque PRICING_PUBLIC_ENABLED=true (« Sur demande » sinon).
 * - DEC-075 : aucune promesse hors V1 (ni caisse, ni gestion de stocks, ni acompte client).
 * - DEC-013 : essai Pro 14 jours démarrant uniquement après configuration et activation, sans carte.
 * - DEC-009, DEC-039 & DEC-081 : matrice exacte Starter / Pro / Premium + portabilité propriétaire.
 */
export default function CommercialHomePage() {
  const pricing = resolvePublicPricingConfig();
  return (
    <div className="ros-landing-root">
      <LandingScrollReveal />
      <a className="ros-landing-skip" href="#contenu">
        Aller au contenu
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
                alt="Un chef dresse soigneusement une assiette sous la lumière chaude de sa cuisine."
                width={1100}
                height={1693}
                fetchPriority="high"
              />

              <div className="ros-hero-copy">
                <p className="ros-eyebrow">
                  <span className="ros-dot" />
                  Gestion des réservations &amp; de la salle
                </p>
                <h1 id="hero-title">
                  Moins de gestion.
                  <br />
                  Plus de <span>saveur.</span>
                  <br />
                  Chaque jour.
                </h1>
                <p className="ros-hero-lead">
                  Recevez vos réservations en ligne sans risque de doublon, pilotez vos tables selon
                  votre capacité réelle et organisez votre équipe au même endroit.
                </p>
                <div className="ros-hero-actions">
                  <Link href="/inscription" className="ros-cta-btn">
                    Configurer mon restaurant
                    <ArrowCircleIcon className="h-4 w-4" />
                  </Link>
                  <a className="ros-text-link" href="#apercu">
                    Découvrir l&apos;aperçu ↗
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
                    Vos clients réservent sans créer de compte · Essai Pro 14 j après activation,
                    sans carte.
                  </span>
                </div>
              </div>

              <div className="ros-hero-note">
                <span className="ros-hero-note-icon">
                  <ClocheIcon className="h-5 w-5" />
                </span>
                <div>
                  <strong>L&apos;accueil mérite toute votre attention.</strong>
                  <small>Restaurant OS veille sur vos créneaux et vos tables à chaque service.</small>
                </div>
              </div>
            </section>

            {/* Typologies d'établissements */}
            <div className="ros-audiences" aria-label="Pour chaque type d'établissement">
              <span>
                <ForkKnifeIcon className="h-5 w-5" />
                Restaurants
              </span>
              <span>
                <CupIcon className="h-5 w-5" />
                Cafés &amp; bistrots
              </span>
              <span>
                <ClocheIcon className="h-5 w-5" />
                Tables gastronomiques
              </span>
              <span>
                <HomeBuildingIcon className="h-5 w-5" />
                Hôtels-restaurants
              </span>
              <span>
                <SparkStarIcon className="h-5 w-5" />
                Lieux de partage
              </span>
            </div>

            {/* Section Intro crème + repères concrets V4.2 */}
            <section className="ros-intro" id="produit" aria-labelledby="intro-title">
              <div data-ros-reveal="">
                <h2 id="intro-title">
                  Une salle bien pensée.
                  <br />
                  Une équipe sereine.
                  <br />
                  Des clients <span className="ros-underline">heureux.</span>
                </h2>
                <p>
                  Paramétrez vos horaires (y compris les services tardifs après minuit), vos espaces
                  et vos tables à votre rythme. L&apos;essai gratuit Pro de 14 jours ne démarre
                  qu&apos;une fois votre restaurant activé, sans carte bancaire. Restaurant OS se
                  concentre uniquement sur les réservations et la salle : pas de logiciel de caisse,
                  pas de gestion de stocks et pas d&apos;acompte demandé aux clients.
                </p>
                <a className="ros-cta-btn small" href="#fonctionnalites">
                  Voir comment ça fonctionne
                  <ArrowCircleIcon className="h-4 w-4" />
                </a>
              </div>

              <div className="ros-metrics" aria-label="Repères opérationnels Restaurant OS">
                <div className="ros-metric" data-ros-reveal="" data-reveal-delay="1">
                  <strong>15 min</strong>
                  <span>Créneaux précis pour lisser vos arrivées</span>
                </div>
                <div className="ros-metric" data-ros-reveal="" data-reveal-delay="2">
                  <strong>90 j</strong>
                  <span>Réservation ouverte à l&apos;avance (préavis 30 min)</span>
                </div>
                <div className="ros-metric" data-ros-reveal="" data-reveal-delay="3">
                  <strong>14 j</strong>
                  <span>Essai Pro offert après activation, sans carte</span>
                </div>
                <div className="ros-metric" data-ros-reveal="" data-reveal-delay="4">
                  <strong>0</strong>
                  <span>Double réservation sur une même table</span>
                </div>
              </div>
            </section>

            {/* Section Offres — Matrice exacte V4.2, tarifs officiels pilotés par PRICING_PUBLIC_ENABLED (DEC-076) */}
            <section className="ros-pricing" id="offres" aria-labelledby="pricing-title">
              <div className="ros-section-head" data-ros-reveal="">
                <p className="ros-eyebrow">À chaque restaurant, sa formule</p>
                <h2 id="pricing-title">Des offres simples. Une ambition commune.</h2>
                <p>{pricing.sectionSubtitle}</p>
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
                    <span className="ros-plan-tag light">Essentiel</span>
                  </div>
                  <p className="ros-price">
                    {pricing.pricingPublicEnabled ? (
                      <>
                        {pricing.plans.starter.formattedAmount}
                        <span className="ros-price-period">
                          {pricing.plans.starter.cadenceLabel}
                        </span>
                      </>
                    ) : (
                      pricing.plans.starter.fullLabel
                    )}
                  </p>
                  <p className="ros-plan-description">
                    L&apos;essentiel pour recevoir vos réservations en ligne sans stress.
                  </p>
                  <Link href="/inscription" className="ros-cta-btn">
                    Démarrer avec Starter
                    <ArrowCircleIcon className="h-4 w-4" />
                  </Link>
                  <ul>
                    <li>Jusqu&apos;à 100 réservations par mois</li>
                    <li>1 accès utilisateur (propriétaire)</li>
                    <li>1 espace de salle et gestion des tables en liste (sans plan 2D)</li>
                    <li>
                      <span>
                        Page de réservation en ligne dédiée à votre établissement (sans module
                        intégrable sur votre site)
                      </span>
                    </li>
                    <li>Fichier clients, statistiques et exports essentiels</li>
                    <li>Import guidé et export complet de vos données (ZIP propriétaire)</li>
                  </ul>
                  <details id="detail-starter">
                    <summary>À qui s&apos;adresse cette formule ?</summary>
                    <p>
                      Aux établissements indépendants qui souhaitent centraliser leurs réservations
                      en ligne simplement, éviter les doublons et garder la maîtrise totale de leur
                      fichier clients.
                    </p>
                  </details>
                </article>

                {/* Pro (featured dark) */}
                <article
                  className="ros-plan featured"
                  data-ros-card="true"
                  data-ros-reveal=""
                  data-reveal-delay="2"
                >
                  <div className="ros-plan-top">
                    <h3>Pro</h3>
                    <span className="ros-plan-tag">Essai 14 j après activation</span>
                  </div>
                  <p className="ros-price">
                    {pricing.pricingPublicEnabled ? (
                      <>
                        {pricing.plans.pro.formattedAmount}
                        <span className="ros-price-period">{pricing.plans.pro.cadenceLabel}</span>
                      </>
                    ) : (
                      pricing.plans.pro.fullLabel
                    )}
                  </p>
                  <p className="ros-plan-description">
                    Pour coordonner votre équipe, visualiser votre salle en 2D et réserver depuis
                    votre site.
                  </p>
                  <Link href="/inscription" className="ros-cta-btn">
                    Essayer Pro gratuitement
                    <ArrowCircleIcon className="h-4 w-4" />
                  </Link>
                  <ul>
                    <li>Réservations sans limite mensuelle fixe</li>
                    <li>Jusqu&apos;à 5 accès équipe (propriétaire, membres actifs et invitations)</li>
                    <li>Plusieurs espaces de salle, vue liste et plan de salle 2D interactif</li>
                    <li>
                      Page de réservation dédiée + module de réservation sécurisé à intégrer sur
                      votre site web
                    </li>
                    <li>Rôles prêts à l&apos;emploi (propriétaire, manager, réceptionniste)</li>
                    <li>Fichier clients, statistiques, exports avancés et export complet ZIP</li>
                  </ul>
                  <details id="detail-pro">
                    <summary>Comment démarre l&apos;essai Pro de 14 jours ?</summary>
                    <p>
                      Vous prenez le temps de régler vos horaires, espaces et tables avant de vous
                      lancer. L&apos;essai gratuit de 14 jours démarre uniquement lorsque vous
                      activez votre établissement, sans carte bancaire.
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
                    <span className="ros-plan-tag light">Contrôle avancé</span>
                  </div>
                  <p className="ros-price">
                    {pricing.pricingPublicEnabled ? (
                      <>
                        {pricing.plans.premium.formattedAmount}
                        <span className="ros-price-period">
                          {pricing.plans.premium.cadenceLabel}
                        </span>
                      </>
                    ) : (
                      pricing.plans.premium.fullLabel
                    )}
                  </p>
                  <p className="ros-plan-description">
                    Pour piloter finement votre activité, vos accès d&apos;équipe et vos rapports.
                  </p>
                  <Link href="/inscription" className="ros-cta-btn">
                    Choisir Premium
                    <ArrowCircleIcon className="h-4 w-4" />
                  </Link>
                  <ul>
                    <li>Réservations et accès équipe sans limite fixe</li>
                    <li>Plusieurs espaces, plan de salle 2D et module intégrable sur votre site</li>
                    <li>
                      Droits d&apos;équipe sur mesure (les actions sensibles restent réservées au
                      propriétaire)
                    </li>
                    <li>
                      Rapports enregistrés privés par défaut, partageables en lecture seule avec
                      votre équipe
                    </li>
                    <li>Suivi d&apos;activité et historique détaillé des actions consultable</li>
                    <li>Export CSV des rapports autorisés + export complet de vos données (ZIP)</li>
                  </ul>
                  <details id="detail-premium">
                    <summary>Comment vos accès sensibles sont-ils protégés ?</summary>
                    <p>
                      La facturation, le transfert de propriété et l&apos;export global des données
                      restent strictement réservés au propriétaire, avec validation en deux étapes
                      et historique complet des actions.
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
                  Pensé pour le rythme du service
                </p>
                <h2 id="features-title">
                  Tout ce qu&apos;il faut.
                  <br />
                  Là où il le faut.
                  <br />
                  Au bon moment.
                </h2>
                <p className="ros-features-lead">
                  Chaque demande vérifie en temps réel vos horaires, vos tables libres, vos tables
                  jumelables et vos blocages ponctuels avant d&apos;être confirmée.
                </p>
                <a className="ros-cta-btn small" href="#apercu">
                  Explorer le tableau de bord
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
                      <h3>Réservations &amp; plan de salle</h3>
                      <p>
                        Anticipez chaque arrivée sans jamais attribuer deux fois la même table.
                      </p>
                    </div>
                    <ChevronRightIcon className="ros-feature-chevron h-4 w-4" />
                  </summary>
                  <p className="ros-feature-content">
                    Choisissez entre confirmation immédiate ou validation manuelle (avec délai de
                    réponse réglable de 15 à 120 minutes). Gérez plusieurs services par jour, les
                    services tardifs après minuit, les jours exceptionnels, les tables jumelables
                    pour les groupes et le blocage ponctuel de tables. Vos clients reçoivent un lien
                    personnel pour consulter ou annuler leur venue sans créer de compte.
                  </p>
                </details>

                <details>
                  <summary>
                    <span className="ros-feature-icon">
                      <UsersGroupIcon className="h-5 w-5" />
                    </span>
                    <div>
                      <h3>Clients, équipe &amp; sérénité</h3>
                      <p>
                        Personnalisez l&apos;accueil et donnez à chacun les bons accès, rien de plus.
                      </p>
                    </div>
                    <ChevronRightIcon className="ros-feature-chevron h-4 w-4" />
                  </summary>
                  <p className="ros-feature-content">
                    Retrouvez l&apos;historique de vos convives dans un fichier clients privé propre
                    à votre établissement. Définissez clairement qui consulte les réservations,
                    place les clients ou modifie la salle, tout en protégeant votre compte par
                    validation en deux étapes et transfert de propriété encadré.
                  </p>
                </details>

                <details>
                  <summary>
                    <span className="ros-feature-icon">
                      <ChartBarsIcon className="h-5 w-5" />
                    </span>
                    <div>
                      <h3>Rapports, liberté de vos données &amp; cadre clair</h3>
                      <p>
                        Comprenez vos services et restez propriétaire de vos données à chaque
                        instant.
                      </p>
                    </div>
                    <ChevronRightIcon className="ros-feature-chevron h-4 w-4" />
                  </summary>
                  <p className="ros-feature-content">
                    Suivez votre fréquentation réelle, créez et partagez des rapports en lecture
                    seule sur Premium, et importez ou exportez l&apos;intégralité de vos données en
                    fichier ZIP dès la formule Starter. Périmètre transparent : Restaurant OS est
                    dédié aux réservations et à la salle (sans caisse, sans gestion de stocks et
                    sans acompte client).
                  </p>
                </details>
              </div>
            </section>

            {/* Aperçu interactif du tableau de bord */}
            <LandingInteractivePreview />

            {/* Bloc de clôture */}
            <section className="ros-closing" aria-labelledby="closing-title" data-ros-reveal="">
              <p className="ros-eyebrow">Vous faites vivre le lieu. Nous simplifions le reste.</p>
              <h2 id="closing-title">Plus de temps pour l&apos;art de recevoir.</h2>
              <p>
                Créez votre espace, réglez vos horaires et vos tables, puis activez votre
                établissement quand vous êtes prêt.
              </p>
              <div className="ros-closing-actions">
                <Link href="/inscription" className="ros-cta-btn">
                  Créer mon espace restaurant
                  <ArrowCircleIcon className="h-4 w-4" />
                </Link>
                <Link href="/connexion" className="ros-login-link">
                  Déjà client ? Connexion
                </Link>
              </div>
            </section>
          </main>

          <footer className="ros-footer">
            <Link className="ros-brand" href="/">
              <span className="ros-brandmark">
                <ClocheIcon className="h-4 w-4" />
              </span>
              Restaurant <em>OS</em>
            </Link>
            <span>© 2026 Restaurant OS · Plateforme de réservation et gestion de salle.</span>
            <div className="ros-footer-links">
              <Link href="/connexion">Connexion</Link>
              <Link href="/inscription">Créer un compte</Link>
              <Link href="/app">Espace restaurant</Link>
              <Link href="/mentions-legales">Mentions légales</Link>
              <Link href="/cgu">CGU</Link>
              <Link href="/confidentialite">Confidentialité</Link>
              <a href="#offres">Les offres</a>
              <a href="#accueil">Retour en haut ↑</a>
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
}
