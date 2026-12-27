import type { Metadata } from "next";
import { LegalPageLayout } from "@/components/marketing/LegalPageLayout";
import { getLegalEntityConfig } from "@/lib/legal-config";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Politique de confidentialité",
  description:
    "Politique de confidentialité de Restaurant OS conforme à la loi ivoirienne n° 2013-450 (ARTCI).",
};

export default function ConfidentialitePage() {
  const legal = getLegalEntityConfig();
  return (
    <LegalPageLayout
      activeSlug="confidentialite"
      eyebrow="Protection des données personnelles"
      title="Politique de confidentialité"
      subtitle="Principes de collecte, d'isolation, de conservation et d'exercice des droits relatifs aux données personnelles sur Restaurant OS."
      lastUpdated={legal.lastUpdated}
    >
      <section>
        <h2>1. Cadre réglementaire visé (Loi n° 2013-450 / ARTCI)</h2>
        <p>
          Le traitement des données personnelles sur Restaurant OS est conçu pour s&apos;inscrire
          dans le respect de la <strong>Loi n° 2013-450 du 19 juin 2013</strong> relative à la
          protection des données à caractère personnel en Côte d&apos;Ivoire (ARTCI). Les
          formalités déclaratives, la qualification juridique définitive des rôles et
          l&apos;encadrement contractuel des transferts hors Côte d&apos;Ivoire font partie des
          prérequis obligatoires avant lancement commercial (Gate EXT-03).
        </p>
      </section>

      <section>
        <h2>2. Données traitées et minimisation</h2>
        <ul>
          <li>
            <strong>Comptes restaurateurs et équipe :</strong> nom, adresse e-mail professionnelle,
            rôle dans l&apos;établissement, paramètres 2FA TOTP (jamais exposés en clair ni exportés).
          </li>
          <li>
            <strong>Convives finaux (sans création de compte) :</strong> nom de réservation,
            coordonnées de contact (téléphone E.164 et/ou e-mail), nombre de couverts, horaire et
            notes ordinaires de service.
          </li>
          <li>
            <strong>Exclusions strictes :</strong> aucune donnée de carte bancaire client, ni pièce
            d&apos;identité, ni donnée médicale ou sensible n&apos;est requise ni autorisée à
            l&apos;import.
          </li>
        </ul>
      </section>

      <section>
        <h2>3. Isolation multi-établissements et sécurité</h2>
        <p>
          Chaque restaurant dispose d&apos;un périmètre cloisonné en base de données PostgreSQL
          (<code>FORCE ROW LEVEL SECURITY</code>). Les liens privés de suivi ou d&apos;annulation
          transmis aux convives ainsi que les jetons d&apos;invitation d&apos;équipe sont stockés
          uniquement sous forme d&apos;empreinte cryptographique SHA-256 et ne sont jamais indexés ni
          journalisés en clair.
        </p>
      </section>

      <section>
        <h2>4. Durées de conservation (références techniques provisoires)</h2>
        <ul>
          <li>
            <strong>Fiches clients &amp; historique de réservations :</strong> référence technique
            provisoire de 24 mois d&apos;inactivité avant examen d&apos;anonymisation (aucune purge
            automatique activée tant que le conseil juridique ivoirien n&apos;a pas validé les
            durées légales définitives).
          </li>
          <li>
            <strong>Journaux techniques et d&apos;audit :</strong> référence provisoire de 12 mois
            pour les journaux opérationnels ; conservation des pièces financières selon les
            obligations légales applicables.
          </li>
          <li>
            <strong>Archives d&apos;export ZIP temporaires :</strong> lien de téléchargement valable
            15 minutes et purge technique sous 24 heures.
          </li>
        </ul>
      </section>

      <section>
        <h2>5. Vos droits</h2>
        <p>
          Conformément à la réglementation applicable, toute personne concernée dispose d&apos;un
          droit d&apos;information, d&apos;accès, de rectification, d&apos;opposition et
          d&apos;effacement/anonymisation de ses données personnelles (sous réserve des obligations
          légales de conservation). Le mécanisme officiel de contact DPO/ARTCI sera activé avant
          l&apos;ouverture commerciale.
        </p>
      </section>
    </LegalPageLayout>
  );
}
