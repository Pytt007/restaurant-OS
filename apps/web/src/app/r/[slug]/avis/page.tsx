"use client";

import { useI18n } from "@/lib/i18n";
import { ActionButton, AlertBanner, Card, FieldInput, LoadingSkeleton } from "@ros/ui";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState, type FormEvent } from "react";

interface PublicReviewFormInfo {
  restaurantName: string;
  restaurantSlug: string;
  reviewFilterEnabled: boolean;
  reviewFilterMinStars: 4 | 5;
  hasGoogleReviewUrl: boolean;
  prefilledGuestName: string | null;
  alreadySubmitted: boolean;
}

interface SubmitReviewResult {
  reviewId: string;
  rating: number;
  shouldRedirectToGoogle: boolean;
  isPrivateRecoveryAlert: boolean;
  googleReviewUrl: string | null;
}

function StarSelector({
  value,
  onChange,
  size = "lg",
  label,
}: {
  value: number;
  onChange: (stars: number) => void;
  size?: "lg" | "sm";
  label: string;
}) {
  const btnClass =
    size === "lg"
      ? "h-12 w-12 text-3xl sm:h-14 sm:w-14"
      : "h-9 w-9 text-lg";

  return (
    <div className="flex items-center gap-1.5" role="radiogroup" aria-label={label}>
      {[1, 2, 3, 4, 5].map((star) => {
        const active = star <= value;
        return (
          <button
            key={star}
            type="button"
            role="radio"
            aria-checked={value === star}
            aria-label={`${star} / 5`}
            onClick={() => onChange(star)}
            className={`inline-flex cursor-pointer items-center justify-center rounded-xl border transition ${btnClass} ${
              active
                ? "border-[var(--ros-brand-primary)] bg-[var(--ros-brand-primary)]/15 text-[var(--ros-brand-primary)]"
                : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-text-muted)] hover:border-[var(--ros-brand-primary)]"
            }`}
          >
            ★
          </button>
        );
      })}
    </div>
  );
}

function GuestSatisfactionContent() {
  const params = useParams<{ slug: string }>();
  const searchParams = useSearchParams();
  const slug = params?.slug ?? "";
  const reservationRef = searchParams.get("ref") ?? "";
  const { tr, locale } = useI18n();

  const [info, setInfo] = useState<PublicReviewFormInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [guestName, setGuestName] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [rating, setRating] = useState<number>(5);
  const [foodRating, setFoodRating] = useState<number>(5);
  const [serviceRating, setServiceRating] = useState<number>(5);
  const [ambianceRating, setAmbianceRating] = useState<number>(5);
  const [comment, setComment] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<SubmitReviewResult | null>(null);
  const [copiedComment, setCopiedComment] = useState(false);

  const loadInfo = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setError(null);
    try {
      const qs = reservationRef
        ? `?ref=${encodeURIComponent(reservationRef)}`
        : "";
      const res = await fetch(
        `/api/v1/public/restaurants/${encodeURIComponent(slug)}/reviews${qs}`,
        { cache: "no-store" },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: PublicReviewFormInfo;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Établissement introuvable.");
      }
      setInfo(json.data);
      if (json.data.prefilledGuestName) {
        setGuestName(json.data.prefilledGuestName);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur de chargement.");
    } finally {
      setLoading(false);
    }
  }, [slug, reservationRef]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!slug || !guestName.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v1/public/restaurants/${encodeURIComponent(slug)}/reviews`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            reservationReference: reservationRef || null,
            guestName: guestName.trim(),
            guestEmail: guestEmail.trim() || null,
            rating,
            foodRating,
            serviceRating,
            ambianceRating,
            comment: comment.trim() || null,
            locale: locale === "en" ? "en" : "fr",
          }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: SubmitReviewResult;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Impossible d'enregistrer votre avis.");
      }
      setResult(json.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur lors de l'envoi.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCopyCommentAndOpenGoogle(googleUrl: string) {
    if (comment.trim()) {
      try {
        await navigator.clipboard.writeText(comment.trim());
        setCopiedComment(true);
      } catch {
        // Ignorer si presse-papiers indisponible
      }
    }
    window.open(googleUrl, "_blank", "noopener,noreferrer");
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-lg px-4 py-10">
        <Card className="flex flex-col gap-4 p-6">
          <LoadingSkeleton className="h-7 w-56" />
          <LoadingSkeleton className="h-12 w-full" />
          <LoadingSkeleton className="h-28 w-full" />
        </Card>
      </div>
    );
  }

  if (!info) {
    return (
      <div className="mx-auto max-w-lg px-4 py-10">
        <AlertBanner variant="danger">
          {error ?? tr("Établissement introuvable.", "Restaurant not found.")}
        </AlertBanner>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--ros-bg)] px-4 py-8 sm:py-12">
      <div className="mx-auto flex max-w-lg flex-col gap-5">
        <div className="rounded-[var(--ros-radius-card)] bg-[#181411] px-6 py-5 text-white shadow-sm">
          <p className="text-xs font-bold tracking-wider text-[var(--ros-brand-primary)] uppercase">
            {tr("Votre expérience client", "Your dining experience")}
          </p>
          <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-white">
            {info.restaurantName}
          </h1>
          <p className="mt-1 text-xs text-[#C8BBAE]">
            {tr(
              "Votre avis en 30 secondes aide directement notre équipe.",
              "Your 30-second feedback directly helps our team.",
            )}
          </p>
        </div>

        {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}

        {result ? (
          <Card className="flex flex-col gap-4 p-6">
            {result.shouldRedirectToGoogle && result.googleReviewUrl ? (
              <>
                <div className="flex flex-col items-center gap-2 text-center">
                  <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-[var(--ros-success-bg)] text-2xl text-[var(--ros-success)]">
                    ★
                  </span>
                  <h2 className="text-xl font-extrabold text-[var(--ros-ink)]">
                    {tr(
                      `Merci infiniment pour vos ${result.rating} étoiles !`,
                      `Thank you so much for your ${result.rating}-star rating!`,
                    )}
                  </h2>
                  <p className="text-sm text-[var(--ros-text-muted)]">
                    {tr(
                      `Un dernier clic sur Google Maps aide énormément ${info.restaurantName} à se faire connaître. Si vous avez écrit un commentaire, nous le copions automatiquement pour vous éviter de le retaper !`,
                      `One final tap on Google Maps helps ${info.restaurantName} tremendously. If you wrote a comment, we automatically copy it so you can paste it in 1 second!`,
                    )}
                  </p>
                </div>

                <ActionButton
                  variant="primary"
                  className="w-full justify-center py-3 text-base"
                  onClick={() =>
                    void handleCopyCommentAndOpenGoogle(result.googleReviewUrl!)
                  }
                >
                  {tr(
                    "Publier mon avis sur Google Maps ★",
                    "Post my review on Google Maps ★",
                  )}
                </ActionButton>

                {copiedComment ? (
                  <p className="text-center text-xs font-semibold text-[var(--ros-success)]">
                    {tr(
                      "✓ Votre texte a été copié : collez-le simplement sur Google Maps !",
                      "✓ Your comment is copied to clipboard: simply paste it on Google Maps!",
                    )}
                  </p>
                ) : null}
              </>
            ) : (
              <div className="flex flex-col items-center gap-2 text-center">
                <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-[var(--ros-brand-primary)]/15 text-xl font-bold text-[var(--ros-brand-primary)]">
                  ✓
                </span>
                <h2 className="text-xl font-extrabold text-[var(--ros-ink)]">
                  {result.isPrivateRecoveryAlert
                    ? tr(
                        "Merci pour votre franchise — la direction a été alertée",
                        "Thank you for your honesty — management has been notified",
                      )
                    : tr(
                        "Merci chaleureusement pour votre retour !",
                        "Thank you warmly for your feedback!",
                      )}
                </h2>
                <p className="text-sm text-[var(--ros-text-muted)]">
                  {result.isPrivateRecoveryAlert
                    ? tr(
                        `Votre message a été transmis en privé directement au responsable de ${info.restaurantName} afin que nous puissions corriger ces points et vous recontacter personnellement.`,
                        `Your note has been sent privately straight to the manager of ${info.restaurantName} so we can make things right and follow up with you personally.`,
                      )
                    : tr(
                        `Toute l'équipe de ${info.restaurantName} vous remercie et espère vous revoir très bientôt.`,
                        `The entire ${info.restaurantName} team thanks you and hopes to welcome you back soon.`,
                      )}
                </p>
              </div>
            )}

            <div className="border-t border-[var(--ros-border)] pt-3 text-center">
              <Link
                href={`/r/${encodeURIComponent(info.restaurantSlug)}`}
                className="text-xs font-semibold text-[var(--ros-brand-primary)] hover:underline"
              >
                {tr(
                  `← Retour à la page de ${info.restaurantName}`,
                  `← Back to ${info.restaurantName}`,
                )}
              </Link>
            </div>
          </Card>
        ) : (
          <Card className="p-6">
            <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-5">
              <div className="flex flex-col items-center gap-2">
                <p className="text-sm font-bold text-[var(--ros-ink)]">
                  {tr(
                    "Quelle note globale donnez-vous à votre visite ?",
                    "How would you rate your overall visit?",
                  )}
                </p>
                <StarSelector
                  value={rating}
                  onChange={setRating}
                  size="lg"
                  label={tr("Note globale sur 5", "Overall rating out of 5")}
                />
                <span className="text-xs font-semibold text-[var(--ros-text-muted)]">
                  {rating === 5
                    ? tr("Excellent (5/5) ★", "Excellent (5/5) ★")
                    : rating === 4
                      ? tr("Très bien (4/5)", "Very good (4/5)")
                      : rating === 3
                        ? tr("Moyen (3/5)", "Average (3/5)")
                        : tr("Décevant — message privé à la direction", "Disappointing — private note to manager")}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ros-ink)]">
                    {tr("Cuisine & Plats", "Food & Kitchen")}
                  </span>
                  <StarSelector
                    value={foodRating}
                    onChange={setFoodRating}
                    size="sm"
                    label={tr("Note cuisine", "Food rating")}
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ros-ink)]">
                    {tr("Accueil & Service", "Welcome & Service")}
                  </span>
                  <StarSelector
                    value={serviceRating}
                    onChange={setServiceRating}
                    size="sm"
                    label={tr("Note service", "Service rating")}
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ros-ink)]">
                    {tr("Cadre & Ambiance", "Setting & Atmosphere")}
                  </span>
                  <StarSelector
                    value={ambianceRating}
                    onChange={setAmbianceRating}
                    size="sm"
                    label={tr("Note ambiance", "Atmosphere rating")}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FieldInput
                  id="review-guest-name"
                  label={tr("Votre prénom ou nom *", "Your name *")}
                  required
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder={tr("Ex. Awa", "E.g. Awa")}
                />
                <FieldInput
                  id="review-guest-email"
                  type="email"
                  label={
                    rating <= 3
                      ? tr("Votre e-mail (pour être recontacté)", "Your email (for manager follow-up)")
                      : tr("Votre e-mail (optionnel)", "Your email (optional)")
                  }
                  value={guestEmail}
                  onChange={(e) => setGuestEmail(e.target.value)}
                  placeholder="client@exemple.com"
                />
              </div>

              <div>
                <label
                  htmlFor="review-comment"
                  className="mb-1.5 block text-xs font-semibold text-[var(--ros-ink)]"
                >
                  {rating <= 3
                    ? tr(
                        "Que s'est-il passé ? (transmis en privé uniquement au responsable)",
                        "What happened? (sent privately to the manager only)",
                      )
                    : tr(
                        "Un mot pour l'équipe ? (optionnel)",
                        "A quick word for the team? (optional)",
                      )}
                </label>
                <textarea
                  id="review-comment"
                  rows={3}
                  maxLength={2000}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder={
                    rating <= 3
                      ? tr(
                          "Dites-nous ce que nous devons améliorer...",
                          "Tell us how we can make things right...",
                        )
                      : tr(
                          "Plat coup de cœur, qualité de l'accueil, ambiance...",
                          "Favorite dish, warm hospitality, atmosphere...",
                        )
                  }
                  className="w-full rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-3 text-sm text-[var(--ros-ink)] outline-none focus:border-[var(--ros-brand-primary)]"
                />
              </div>

              <ActionButton
                type="submit"
                variant="primary"
                disabled={submitting || !guestName.trim()}
                className="w-full justify-center py-2.5"
              >
                {submitting
                  ? tr("Envoi en cours...", "Sending...")
                  : tr("Envoyer mon avis", "Submit my feedback")}
              </ActionButton>
            </form>
          </Card>
        )}
      </div>
    </div>
  );
}

export default function PublicGuestSatisfactionPage() {
  return (
    <Suspense fallback={<div className="p-8" />}>
      <GuestSatisfactionContent />
    </Suspense>
  );
}
