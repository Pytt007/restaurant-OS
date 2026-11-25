"use client";

import { apiRequest } from "@/lib/api-client";
import type {
  NotificationEventTypeDto,
  NotificationOutboxStateDto,
  NotificationsOverviewData,
  ProcessNotificationsBody,
  ProcessNotificationsResponseData,
  ScheduleReminderBody,
  ScheduleReminderResponseData,
} from "@ros/contracts";

/**
 * Client HTTP dédié Lot 10 (Notifications, Outbox & Rappels uniques — architecture Phase P1).
 * Centralise 100 % des appels REST hors pages et composants UI.
 */

export async function fetchNotificationsOverview(
  restaurantId: string,
  params?: {
    state?: "all" | NotificationOutboxStateDto;
    eventType?: "all" | NotificationEventTypeDto;
    limit?: number;
  },
): Promise<NotificationsOverviewData> {
  const search = new URLSearchParams();
  if (params?.state && params.state !== "all") search.set("state", params.state);
  if (params?.eventType && params.eventType !== "all") search.set("eventType", params.eventType);
  if (params?.limit) search.set("limit", String(params.limit));
  const qs = search.toString();
  return apiRequest<NotificationsOverviewData>(
    `/api/v1/restaurants/${restaurantId}/notifications${qs ? `?${qs}` : ""}`,
  );
}

export async function processNotificationsOutbox(
  restaurantId: string,
  body: Partial<ProcessNotificationsBody> = {},
): Promise<ProcessNotificationsResponseData> {
  return apiRequest<ProcessNotificationsResponseData>(
    `/api/v1/restaurants/${restaurantId}/notifications/process`,
    {
      method: "POST",
      body,
    },
  );
}

export async function scheduleReservationReminder(
  restaurantId: string,
  reservationId: string,
  body: Partial<ScheduleReminderBody> = {},
): Promise<ScheduleReminderResponseData> {
  return apiRequest<ScheduleReminderResponseData>(
    `/api/v1/restaurants/${restaurantId}/notifications/reminders/${reservationId}/schedule`,
    {
      method: "POST",
      body,
    },
  );
}
