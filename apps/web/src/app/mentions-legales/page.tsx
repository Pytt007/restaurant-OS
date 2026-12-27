import type { Metadata } from "next";
import { LegalPageLayout } from "@/components/marketing/LegalPageLayout";
import { getLegalEntityConfig } from "@/lib/legal-config";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Mentions légales",
  description:
    "Mentions légales officielles de la plateforme Restaurant OS : éditeur, siège social, immatriculation RCCM, hébergement et propriété intellectuelle.",
};

export default function MentionsLegalesPage() {
  const legal = getLegalEntityConfig();

  return (
    <LegalPageLayout
      activeSlug="mentions-legales"
      eyebrow="Informations réglementaires"
      title="Mentions légales"
      subtitle="Identification de l'entité exploitante, de l'infrastructure technique et des droits applicables à la plateforme Restaurant OS."
      lastUpdated={legal.lastUpdated}
    >
      <section>
        <h2>1. Éditeur de la plateforme</h2>
        <p>
          La plateforme logicielle <strong>Restaurant OS</strong> est exploitée par :
        </p>
        <ul>
          <li>
            <strong>Raison sociale &amp; forme juridique :</strong>{" "}
            {legal.companyName ? (
              <span>{legal.companyName}</span>
            ) : (
              <em>
                [À compléter avant mise en production commerciale — entité exploitante en Côte
                d&apos;Ivoire]
              </em>
            )}
          </li>
          <li>
            <strong>Siège social :</strong>{" "}
            {legal.address ? (
              <span>{legal.address}</span>
            ) : (
              <em>[Adresse complète à Abidjan, Côte d&apos;Ivoire — à compléter]</em>
            )}
          </li>
          <li>
            <strong>Immatriculation (RCCM / IDU CEPICI / Rattachement DGI) :</strong>{" "}
            {legal.rccmNcc ? (
              <span>{legal.rccmNcc}</span>
            ) : (
              <em>[À compléter lors de l&apos;immatriculation FNE DGI — Gate EXT-02]</em>
            )}
          </li>
          <li>
            <strong>Directeur de la publication :</strong>{" "}
            {legal.directorName ? (
              <span>{legal.directorName}</span>
            ) : (
              <em>[Nom du représentant légal]</em>
            )}
          </li>
          <li>
            <strong>Contact support &amp; conformité :</strong>{" "}
            {legal.contactEmail ? (
              <span>{legal.contactEmail}</span>
            ) : (
              <em>[Adresse e-mail officielle du domaine à activer]</em>
            )}
          </li>
        </ul>
      </section>

      <section>
        <h2>2. Hébergement et infrastructure technique</h2>
        <p>
          La plateforme Restaurant OS fonctionne sur une infrastructure cloud isolée par
          établissement (PostgreSQL managé avec Row-Level Security stricte et exécution edge
          Cloudflare Workers) :
        </p>
        <ul>
          <li>
            <strong>Exécution applicative &amp; réseau :</strong> Cloudflare Workers (TLS strict,
            isolation réseau et contrôle de débit).
          </li>
          <li>
            <strong>Base de données relationnelle :</strong> PostgreSQL managé avec sauvegardes et
            chiffrement au repos et en transit (TLS).
          </li>
        </ul>
      </section>

      <section>
        <h2>3. Propriété intellectuelle</h2>
        <p>
          L&apos;ensemble des interfaces, marques, éléments graphiques, textes, schémas de données et
          codes sources composant Restaurant OS demeure la propriété exclusive de l&apos;éditeur.
          Toute reproduction, extraction automatisée ou réutilisation sans autorisation écrite
          préalable est interdite.
        </p>
        <p>
          Les données saisies ou importées par chaque restaurant client (clients, réservations,
          horaires, plans de salle) restent l&apos;entière propriété de l&apos;établissement
          concerné, qui dispose à tout moment d&apos;un export complet portable en archive ZIP.
        </p>
      </section>

      <section>
        <h2>4. Signalement et disponibilité</h2>
        <p>
          Durant la phase pilote et d&apos;audit technique, les environnements de démonstration
          n&apos;impliquent aucun paiement réel ni facturation fiscale officielle. Tout incident de
          sécurité ou anomalie peut être signalé via le canal support communiqué aux établissements
          pilotes.
        </p>
      </section>
    </LegalPageLayout>
  );
}
