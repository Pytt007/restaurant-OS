import { Ionicons } from "@expo/vector-icons";
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useAuth } from "../lib/auth-context";
import { getRestaurantStatusMeta } from "../lib/reservation-helpers";
import { useMobilePreferences } from "../theme/preferences-context";
import { ROS_FONTS, ROS_RADIUS, ROS_SPACING } from "../theme/tokens";

/**
 * Affiche un bandeau d'information métier lorsque l'établissement actif n'est pas en statut `active`
 * (`draft`, `suspended`, `closed`) ou lorsqu'un transfert de propriété attend une action.
 */
export function RestaurantStatusBanner() {
  const { activeRestaurant } = useAuth();
  const { tokens, locale } = useMobilePreferences();
  const isEn = locale === "en";

  if (!activeRestaurant) return null;

  const statusMeta = getRestaurantStatusMeta(activeRestaurant.status, tokens, locale);
  const showStatusWarning = Boolean(statusMeta.bannerMessage);
  const showTransferNotice = Boolean(activeRestaurant.hasPendingOwnershipTransfer);

  if (!showStatusWarning && !showTransferNotice) {
    return null;
  }

  return (
    <View style={styles.stack}>
      {showStatusWarning ? (
        <View
          accessibilityLiveRegion="polite"
          style={[
            styles.banner,
            {
              backgroundColor: statusMeta.bgColor,
              borderColor: statusMeta.borderColor,
            },
          ]}
        >
          <Ionicons name="alert-circle-outline" size={18} color={statusMeta.color} />
          <Text style={[styles.text, { color: statusMeta.color }]}>
            {statusMeta.bannerMessage}
          </Text>
        </View>
      ) : null}

      {showTransferNotice ? (
        <View
          accessibilityLiveRegion="polite"
          style={[
            styles.banner,
            {
              backgroundColor: tokens.infoBg,
              borderColor: tokens.infoBorder,
            },
          ]}
        >
          <Ionicons name="swap-horizontal-outline" size={18} color={tokens.info} />
          <Text style={[styles.text, { color: tokens.info }]}>
            {isEn
              ? "Pending ownership transfer awaiting your acceptance on the web dashboard."
              : "Un transfert de propriété vous est destiné — validez-le depuis le dashboard Web."}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    gap: ROS_SPACING.xs,
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: ROS_SPACING.sm,
    borderWidth: 1,
    borderRadius: ROS_RADIUS.md,
    paddingVertical: 9,
    paddingHorizontal: ROS_SPACING.md,
  },
  text: {
    flex: 1,
    fontFamily: ROS_FONTS.bold,
    fontSize: 12,
    lineHeight: 17,
  },
});
