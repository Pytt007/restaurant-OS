"use client";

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
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-10">
      <Card>
        <p className="text-sm text-[var(--ros-text-muted)]">
          Redirection sécurisée vers votre invitation…
        </p>
      </Card>
    </main>
  );
}
