export type GeminiFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type ConciergeActionIntent =
  | { readonly action: "reply_only"; readonly replyText: string }
  | {
      readonly action: "check_availability";
      readonly date: string;
      readonly partySize: number;
      readonly preferredTime?: string | null;
      readonly replyText?: string;
    }
  | {
      readonly action: "create_reservation";
      readonly date: string;
      readonly time: string;
      readonly partySize: number;
      readonly guestName: string;
      readonly notes?: string | null;
      readonly replyText?: string;
    }
  | {
      readonly action: "join_waitlist";
      readonly date: string;
      readonly partySize: number;
      readonly guestName: string;
      readonly preferredTime?: string | null;
      readonly replyText?: string;
    };

export interface ConciergeContext {
  readonly restaurantName: string;
  readonly timezone: string;
  readonly todayLocalDate: string;
  readonly tomorrowLocalDate: string;
  readonly publicBookingUrl: string | null;
  readonly publicMenuUrl?: string | null;
  readonly customInstructions: string | null;
  readonly scheduleSummary: string;
  readonly depositPolicySummary: string | null;
  readonly menuSummary?: string | null;
  readonly upcomingEventsSummary?: string | null;
  readonly guestName: string | null;
  readonly guestPhoneE164: string;
  readonly recentHistory: ReadonlyArray<{
    readonly role: "guest" | "assistant";
    readonly text: string;
  }>;
  readonly latestGuestMessage: string;
}

export interface GeminiConciergeConfig {
  readonly apiKey: string;
  readonly apiBaseUrl: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: GeminiFetchLike;
}

function detectMessageLocale(text: string): "fr" | "en" {
  const lower = text.toLowerCase();
  const enHits =
    /\b(hello|hi|book|table for|tonight|tomorrow|guests|people|available|availability|please|thank|menu|hours|cancel)\b/.test(
      lower,
    );
  const frHits =
    /\b(bonjour|bonsoir|salut|réserver|reserver|table pour|demain|ce soir|personnes|couverts|disponible|horaires|merci)\b/.test(
      lower,
    );
  if (enHits && !frHits) return "en";
  return "fr";
}

function extractDateFromText(text: string, today: string, tomorrow: string): string | null {
  const isoMatch = /\b(202[6-9]-\d{2}-\d{2})\b/.exec(text);
  if (isoMatch?.[1]) return isoMatch[1];

  const dmyMatch = /\b(\d{1,2})[/-](\d{1,2})(?:[/-](202[6-9]))?\b/.exec(text);
  if (dmyMatch?.[1] && dmyMatch[2]) {
    const year = dmyMatch[3] ?? today.slice(0, 4);
    const day = dmyMatch[1].padStart(2, "0");
    const month = dmyMatch[2].padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  const lower = text.toLowerCase();
  if (/\b(demain|tomorrow)\b/.test(lower)) return tomorrow;
  if (/\b(aujourd'hui|aujourdhui|ce soir|ce midi|today|tonight)\b/.test(lower)) return today;
  return null;
}

function extractTimeFromText(text: string): string | null {
  const hMatch = /\b([01]?\d|2[0-3])\s*(?:h|:)\s*([0-5]\d)?\b/i.exec(text);
  if (hMatch?.[1]) {
    const hh = hMatch[1].padStart(2, "0");
    const mm = (hMatch[2] ?? "00").padStart(2, "0");
    return `${hh}:${mm}`;
  }
  return null;
}

function extractPartySizeFromText(text: string): number | null {
  const match =
    /\b(?:pour|for|de)\s+(\d{1,2})\s*(?:personnes?|pers\.?|couverts?|guests?|people|pax)?\b/i.exec(
      text,
    ) ??
    /\b(\d{1,2})\s*(?:personnes?|pers\.?|couverts?|guests?|people|pax)\b/i.exec(text);
  if (match?.[1]) {
    const n = Number.parseInt(match[1], 10);
    if (n >= 1 && n <= 40) return n;
  }
  return null;
}

function extractNameFromText(text: string): string | null {
  const m =
    /(?:au nom de|sous le nom de|je m'appelle|mon nom est|under the name|name is|i am)\s+([A-Za-zÀ-ÖØ-öø-ÿ' -]{2,50})/i.exec(
      text,
    );
  if (m?.[1]) {
    return m[1].trim().replace(/[.,!?]+$/, "");
  }
  return null;
}

/**
 * Moteur NLU déterministe bilingue FR/EN intégré (0 FCFA, zéro dépendance externe).
 * Sert à la fois de mode autonome prêt à l'emploi et de repli instantané si l'API LLM est absente ou en timeout.
 */
export function evaluateDeterministicConciergeIntent(
  ctx: ConciergeContext,
): ConciergeActionIntent {
  const combinedHistoryText = [
    ...ctx.recentHistory.slice(-4).map((h) => h.text),
    ctx.latestGuestMessage,
  ].join(" | ");
  const msg = ctx.latestGuestMessage.trim();
  const locale = detectMessageLocale(msg);
  const isEn = locale === "en";

  const date =
    extractDateFromText(msg, ctx.todayLocalDate, ctx.tomorrowLocalDate) ??
    extractDateFromText(combinedHistoryText, ctx.todayLocalDate, ctx.tomorrowLocalDate);
  const time = extractTimeFromText(msg) ?? extractTimeFromText(combinedHistoryText);
  const partySize =
    extractPartySizeFromText(msg) ?? extractPartySizeFromText(combinedHistoryText);
  const explicitName =
    extractNameFromText(msg) ??
    ctx.guestName ??
    extractNameFromText(combinedHistoryText);

  const lower = msg.toLowerCase();
  const asksWaitlist = /\b(liste d'attente|attente|waitlist)\b/.test(lower);
  const asksMenuOrDishes =
    /\b(menu|carte|plat|plats|spécialité|specialite|poisson|viande|végétarien|vegetarien|vegan|halal|allerg|prix|tarif|fcfa|boisson|cocktail|dessert|dish|dishes|food|price|vegetarian)\b/.test(
      lower,
    );
  const asksEvents =
    /\b(événement|evenement|soirée|soiree|brunch|concert|live|billet|ticket|event|events)\b/.test(
      lower,
    );
  const asksHoursOrInfo =
    /\b(horaires?|ouvert|fermé|adresse|parking|terrasse|hours|open|address|where)\b/.test(
      lower,
    ) ||
    asksMenuOrDishes ||
    asksEvents;
  const wantsBookingOrSlots =
    /\b(réserv|reserv|table|dispo|créneau|creneau|place|book|slot|availab|confirmer|confirm)\b/.test(
      lower,
    ) || Boolean(date && partySize);

  if (asksWaitlist && date && partySize) {
    return {
      action: "join_waitlist",
      date,
      partySize,
      guestName: explicitName || (isEn ? "WhatsApp Guest" : "Client WhatsApp"),
      preferredTime: time,
    };
  }

  if (wantsBookingOrSlots && date && time && partySize && explicitName) {
    return {
      action: "create_reservation",
      date,
      time,
      partySize,
      guestName: explicitName,
    };
  }

  if (wantsBookingOrSlots && date && partySize) {
    return {
      action: "check_availability",
      date,
      partySize,
      preferredTime: time,
    };
  }

  if (asksHoursOrInfo && !wantsBookingOrSlots) {
    if (asksMenuOrDishes && ctx.menuSummary) {
      const menuLink = ctx.publicMenuUrl
        ? isEn
          ? `\n\nFull digital menu: ${ctx.publicMenuUrl}`
          : `\n\nCarte complète en ligne : ${ctx.publicMenuUrl}`
        : "";
      return {
        action: "reply_only",
        replyText: isEn
          ? `Here is a live overview of our menu at *${ctx.restaurantName}*:\n${ctx.menuSummary}${menuLink}\n\nWould you like to book a table? Tell me the *date*, *time*, *party size*, and *your name*!`
          : `Voici un aperçu en direct de la carte de *${ctx.restaurantName}* :\n${ctx.menuSummary}${menuLink}\n\nSouhaitez-vous réserver une table ? Indiquez-moi la *date*, l'*heure*, le *nombre de personnes* et *votre nom* !`,
      };
    }

    if (asksEvents && ctx.upcomingEventsSummary) {
      const bookLink = ctx.publicBookingUrl
        ? isEn
          ? `\n\nTickets & reservations: ${ctx.publicBookingUrl}`
          : `\n\nBillets & réservations : ${ctx.publicBookingUrl}`
        : "";
      return {
        action: "reply_only",
        replyText: isEn
          ? `Here are our upcoming special events at *${ctx.restaurantName}*:\n${ctx.upcomingEventsSummary}${bookLink}`
          : `Voici nos prochains événements chez *${ctx.restaurantName}* :\n${ctx.upcomingEventsSummary}${bookLink}`,
      };
    }

    const infoExtra = ctx.customInstructions
      ? `\n\n${ctx.customInstructions}`
      : "";
    const depExtra = ctx.depositPolicySummary ? `\n${ctx.depositPolicySummary}` : "";
    const menuHint = ctx.publicMenuUrl
      ? isEn
        ? `\nDigital menu: ${ctx.publicMenuUrl}`
        : `\nCarte digitale : ${ctx.publicMenuUrl}`
      : "";
    return {
      action: "reply_only",
      replyText: isEn
        ? `Welcome to *${ctx.restaurantName}*! Here are our service hours:\n${ctx.scheduleSummary}${infoExtra}${depExtra}${menuHint}\n\nTo book a table right here, simply tell me the *date*, *time*, *number of guests*, and *your name* (e.g. "Table for 4 tomorrow at 20:00 under Awa Koné").`
        : `Bienvenue chez *${ctx.restaurantName}* ! Voici nos horaires d'accueil :\n${ctx.scheduleSummary}${infoExtra}${depExtra}${menuHint}\n\nPour réserver directement ici, indiquez-moi la *date*, l'*heure*, le *nombre de personnes* et *votre nom* (ex. « Table pour 4 demain à 20h00 au nom de Awa Koné »).`,
    };
  }

  if (wantsBookingOrSlots) {
    const missing: string[] = [];
    if (!date) missing.push(isEn ? "the date (e.g. tonight, tomorrow, 2026-12-30)" : "la date (ex. ce soir, demain, 30/12)");
    if (!partySize) missing.push(isEn ? "the number of guests (e.g. 4 guests)" : "le nombre de couverts (ex. 4 personnes)");
    if (!time) missing.push(isEn ? "your preferred time (e.g. 20:00)" : "l'heure souhaitée (ex. 20h00)");
    if (!explicitName) missing.push(isEn ? "your name" : "votre nom");

    return {
      action: "reply_only",
      replyText: isEn
        ? `I'd be happy to book your table at *${ctx.restaurantName}*! Could you share ${missing.join(", ")}?`
        : `Avec plaisir pour votre table chez *${ctx.restaurantName}* ! Pouvez-vous me préciser ${missing.join(", ")} ?`,
    };
  }

  return {
    action: "reply_only",
    replyText: isEn
      ? `Hello${ctx.guestName ? ` ${ctx.guestName}` : ""}! I'm the 24/7 booking assistant for *${ctx.restaurantName}*. Tell me when you'd like to dine and for how many guests (e.g. "Table for 4 tomorrow at 20:00 under Awa"), or ask me about our hours & info!`
      : `Bonjour${ctx.guestName ? ` ${ctx.guestName}` : ""} ! Je suis l'assistant de réservation 24h/24 de *${ctx.restaurantName}*. Indiquez-moi quand vous souhaitez venir et pour combien de personnes (ex. « Table pour 4 demain à 20h00 au nom de Awa »), ou posez-moi vos questions sur nos horaires !`,
  };
}

/**
 * Appelle Gemini Flash (si configuré via variables d'environnement serveur) pour extraire
 * une intention structurée JSON, avec repli déterministe garanti en cas d'erreur/timeout.
 */
export async function resolveConciergeIntentWithGeminiOrFallback(
  ctx: ConciergeContext,
  geminiConfig: GeminiConciergeConfig | null,
): Promise<ConciergeActionIntent> {
  if (!geminiConfig || !geminiConfig.apiKey.trim() || !geminiConfig.apiBaseUrl.trim()) {
    return evaluateDeterministicConciergeIntent(ctx);
  }

  const model = geminiConfig.model?.trim() || "gemini-2.5-flash";
  const baseUrl = geminiConfig.apiBaseUrl.trim().replace(/\/+$/, "");
  const endpoint = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
  const fetchFn = geminiConfig.fetchImpl ?? ((input, init) => fetch(input, init));

  const systemInstruction = [
    `You are the polite, concise WhatsApp hospitality & booking concierge for restaurant "${ctx.restaurantName}" (timezone: ${ctx.timezone}).`,
    `Today is ${ctx.todayLocalDate}; tomorrow is ${ctx.tomorrowLocalDate}.`,
    `Service hours: ${ctx.scheduleSummary}`,
    ctx.customInstructions ? `Restaurant FAQ & rules: ${ctx.customInstructions}` : "",
    ctx.depositPolicySummary ? `Deposit policy: ${ctx.depositPolicySummary}` : "",
    ctx.menuSummary
      ? `Live Digital Menu (FCFA prices & dietary tags, accurate right now):\n${ctx.menuSummary}${ctx.publicMenuUrl ? `\nFull menu URL: ${ctx.publicMenuUrl}` : ""}`
      : "",
    ctx.upcomingEventsSummary
      ? `Upcoming Special Events & Brunchs:\n${ctx.upcomingEventsSummary}`
      : "",
    ctx.guestName ? `Known guest name: ${ctx.guestName}` : "Guest name not yet known.",
    `Respond strictly in JSON matching ONE of these actions:`,
    `1) {"action":"check_availability","date":"YYYY-MM-DD","partySize":number,"preferredTime":"HH:MM"|null} when the guest asks for availability or wants to book on a date+partySize without all 4 fields (date, HH:MM time, partySize, guestName).`,
    `2) {"action":"create_reservation","date":"YYYY-MM-DD","time":"HH:MM","partySize":number,"guestName":"string","notes":"string"|null} ONLY when date, exact time (HH:MM), partySize, and guestName are all known and the guest wants to book.`,
    `3) {"action":"join_waitlist","date":"YYYY-MM-DD","partySize":number,"guestName":"string","preferredTime":"HH:MM"|null} when the guest explicitly asks to join the waitlist.`,
    `4) {"action":"reply_only","replyText":"string"} for greetings, FAQ answers, or asking missing booking details. Match the guest's language (French or English) and keep WhatsApp replies warm and under 500 characters. Never invent unavailable facts.`,
  ]
    .filter(Boolean)
    .join("\n");

  const contents = [
    ...ctx.recentHistory.slice(-6).map((m) => ({
      role: m.role === "guest" ? "user" : "model",
      parts: [{ text: m.text }],
    })),
    {
      role: "user",
      parts: [{ text: ctx.latestGuestMessage }],
    },
  ];

  try {
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "x-goog-api-key": geminiConfig.apiKey.trim(),
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents,
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 450,
          responseMimeType: "application/json",
        },
      }),
      signal: AbortSignal.timeout(geminiConfig.timeoutMs ?? 9_000),
    });

    if (!res.ok) {
      return evaluateDeterministicConciergeIntent(ctx);
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: unknown }> };
      }>;
    };
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof rawText !== "string" || !rawText.trim()) {
      return evaluateDeterministicConciergeIntent(ctx);
    }

    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    const action = parsed.action;

    if (
      action === "reply_only" &&
      typeof parsed.replyText === "string" &&
      parsed.replyText.trim().length > 0
    ) {
      return { action: "reply_only", replyText: parsed.replyText.trim().slice(0, 1500) };
    }

    if (
      action === "check_availability" &&
      typeof parsed.date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(parsed.date) &&
      typeof parsed.partySize === "number" &&
      parsed.partySize >= 1 &&
      parsed.partySize <= 50
    ) {
      return {
        action: "check_availability",
        date: parsed.date,
        partySize: Math.round(parsed.partySize),
        preferredTime: typeof parsed.preferredTime === "string" ? parsed.preferredTime : null,
      };
    }

    if (
      action === "create_reservation" &&
      typeof parsed.date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(parsed.date) &&
      typeof parsed.time === "string" &&
      /^\d{2}:\d{2}$/.test(parsed.time) &&
      typeof parsed.partySize === "number" &&
      parsed.partySize >= 1 &&
      parsed.partySize <= 50 &&
      typeof parsed.guestName === "string" &&
      parsed.guestName.trim().length >= 1
    ) {
      return {
        action: "create_reservation",
        date: parsed.date,
        time: parsed.time,
        partySize: Math.round(parsed.partySize),
        guestName: parsed.guestName.trim().slice(0, 120),
        notes: typeof parsed.notes === "string" ? parsed.notes.trim().slice(0, 300) : null,
      };
    }

    if (
      action === "join_waitlist" &&
      typeof parsed.date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(parsed.date) &&
      typeof parsed.partySize === "number" &&
      parsed.partySize >= 1 &&
      parsed.partySize <= 50
    ) {
      return {
        action: "join_waitlist",
        date: parsed.date,
        partySize: Math.round(parsed.partySize),
        guestName:
          typeof parsed.guestName === "string" && parsed.guestName.trim()
            ? parsed.guestName.trim().slice(0, 120)
            : ctx.guestName ?? "Client WhatsApp",
        preferredTime: typeof parsed.preferredTime === "string" ? parsed.preferredTime : null,
      };
    }

    return evaluateDeterministicConciergeIntent(ctx);
  } catch {
    return evaluateDeterministicConciergeIntent(ctx);
  }
}
