"use client";

import { AuthShell } from "@/components/AuthShell";
import { extractInvitationToken, storePendingInvitationToken } from "@/lib/invitation-client";
import { Card } from "@ros/ui";
import { useParams, useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Route de compatibilité `/invitations/[token]` (P0-2) :
 * transfère immédiatement le jeton dans `sessionStorage` et remplace l'URL par `/invitations/rejoindre`
 * pour purger le jeton de la barre d'adresse et de l'historique navigateur.
 */
export default function InvitationTokenRedirectPage() {
  const params = useParams<{ token: string }>();
  const router = useRouter();

  useEffect(() => {
    const raw = extractInvitationToken(String(params?.token ?? ""));
    if (raw) {
      storePendingInvitationToken(raw);
    }
    router.replace("/invitations/rejoindre");
  }, [params?.token, router]);

  return (
    <AuthShell
      asideBadge="Invitation équipe"
      asideTitle="Ouverture sécurisée de votre invitation."
      asideDescription="Votre jeton est transféré de manière sécurisée afin de ne jamais rester dans l'historique du navigateur."
    >
      <Card className="p-6 sm:p-7">
        <p className="text-sm text-[var(--ros-text-muted)]">
          Redirection sécurisée vers votre invitation…
        </p>
      </Card>
    </AuthShell>
  );
}
