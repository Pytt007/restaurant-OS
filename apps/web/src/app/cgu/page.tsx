import type { Metadata } from "next";
import { LegalPageLayout } from "@/components/marketing/LegalPageLayout";
import { getLegalEntityConfig } from "@/lib/legal-config";
import { resolvePublicPricingConfig } from "@/lib/pricing-config";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Conditions générales d'utilisation",
  description:
    "Conditions générales d'utilisation de Restaurant OS : périmètre V1, accès, sécurité, formules Starter/Pro/Premium et portabilité des données.",
};

export default function CguPage() {
  const legal = getLegalEntityConfig();
  const pricing = resolvePublicPricingConfig();
  return (
    <LegalPageLayout
      activeSlug="cgu"
      eyebrow="Cadre contractuel"
      title="Conditions générales d'utilisation (CGU)"
      subtitle="Règles d'accès et d'utilisation de la plateforme SaaS Restaurant OS pour les établissements et leurs collaborateurs."
      lastUpdated={legal.lastUpdated}
    >
      <section>
        <h2>1. Objet et périmètre exact du service (V1)</h2>
        <p>
          Restaurant OS fournit aux restaurants, maquis, bistros et hôtels-restaurants un outil en
          ligne dédié exclusivement à la gestion des réservations, du plan de salle, des horaires de
          service, du fichier clients privé et de l&apos;organisation d&apos;équipe.
        </p>
        <p>
          Conformément au périmètre V1 du service, Restaurant OS n&apos;inclut pas de logiciel de
          caisse certifié, pas de gestion de stocks ni d&apos;encaissement d&apos;acompte auprès des
          convives finaux. Les convives réservent sans créer de compte et gèrent leur venue via un
          lien privé dédié.
        </p>
      </section>

      <section>
        <h2>2. Accès, comptes et sécurité</h2>
        <ul>
          <li>
            L&apos;inscription d&apos;un établissement est effectuée par un propriétaire principal
            habilité, responsable des droits accordés à ses collaborateurs (rôles système et rôles
            personnalisés sur formule Premium).
          </li>
          <li>
            Les opérations sensibles (transfert de propriété, actions financières et d&apos;administration)
            exigent une réauthentification récente et une validation en deux étapes (2FA TOTP).
          </li>
          <li>
            Chaque établissement est isolé logiquement et en base de données afin qu&apos;aucun tiers
            non autorisé ne puisse consulter ses réservations ou ses fiches clients.
          </li>
        </ul>
      </section>

      <section>
        <h2>3. Formules, essai et conditions tarifaires</h2>
        <p>
          Restaurant OS est structuré autour de trois offres complémentaires :{" "}
          <strong>Starter</strong>, <strong>Pro</strong> et <strong>Premium</strong>.
          L&apos;activation d&apos;un premier établissement au sein d&apos;une organisation ouvre un
          essai Pro de 14 jours sans carte bancaire préalable.
        </p>
        {pricing.pricingPublicEnabled ? (
          <p>
            <strong>Tarification mensuelle officielle :</strong> la grille tarifaire mensuelle
            applicable aux trois formules est affichée publiquement sur la page d&apos;accueil ainsi
            que dans l&apos;espace Abonnement de chaque établissement. Aucun prélèvement automatique
            n&apos;est effectué sans validation explicite du propriétaire.
          </p>
        ) : (
          <p>
            <strong>Tarifs sur demande :</strong> la grille tarifaire officielle et les conditions
            générales de vente (CGV) feront l&apos;objet d&apos;une publication et d&apos;une
            approbation formelle avant toute commercialisation active (Gate EXT-04). Aucun paiement
            réel ni facturation FNE n&apos;est actif durant la phase pré-commerciale.
          </p>
        )}
      </section>

      <section>
        <h2>4. Propriété et portabilité universelle des données</h2>
        <p>
          Chaque propriétaire principal conserve l&apos;entière propriété des données de son
          établissement. Quelle que soit la formule souscrite (y compris Starter ou en période
          restreinte), le propriétaire peut importer des données (CSV UTF-8 / XLSX sans macro) et
          exporter l&apos;intégralité de ses données métier (clients, réservations, zones, tables,
          plans 2D, horaires et reçus) sous forme d&apos;archive ZIP structurée.
        </p>
      </section>

      <section>
        <h2>5. Engagements de l&apos;utilisateur et droit applicable</h2>
        <p>
          L&apos;établissement s&apos;engage à n&apos;importer aucune donnée sensible interdite (données
          médicales, bancaires, pièces d&apos;identité, opinions religieuses ou politiques) et à ne
          solliciter ses clients à des fins marketing qu&apos;avec un consentement prouvé.
        </p>
        <p>
          Les présentes conditions ont vocation à être régies par le droit ivoirien, sous réserve de
          leur validation juridique définitive avant mise en production commerciale.
        </p>
      </section>
    </LegalPageLayout>
  );
}
