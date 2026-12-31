import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { formatLocalDate } from "./reservation-helpers";

/**
 * Maintient la date locale `YYYY-MM-DD` du restaurant à jour, y compris lors du passage
 * de minuit pendant un service du soir ou au retour de l'application au premier plan.
 */
export function useCurrentLocalDate(timeZone = "Africa/Abidjan"): string {
  const [todayDate, setTodayDate] = useState<string>(() =>
    formatLocalDate(new Date(), timeZone),
  );

  useEffect(() => {
    const refresh = () => {
      const next = formatLocalDate(new Date(), timeZone);
      setTodayDate((prev) => (prev === next ? prev : next));
    };

    refresh();

    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        refresh();
      }
    });

    const timer = setInterval(refresh, 60_000);
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [timeZone]);

  return todayDate;
}
