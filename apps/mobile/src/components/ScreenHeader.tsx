import React, { useEffect, useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../lib/auth-context";
import { useMobilePreferences } from "../theme/preferences-context";
import { ROS_FONTS, ROS_RADIUS, ROS_SPACING } from "../theme/tokens";

export function ScreenHeader({
  title,
  subtitle,
  logoUri,
  rightSlot,
}: {
  title: string;
  subtitle?: string;
  logoUri?: string | null;
  rightSlot?: React.ReactNode;
}) {
  const { tokens } = useMobilePreferences();
  const { getAuthenticatedImageHeaders } = useAuth();
  const [logoFailed, setLogoFailed] = useState(false);

  useEffect(() => {
    setLogoFailed(false);
  }, [logoUri]);

  const showLogo = Boolean(logoUri && !logoFailed);
  const authHeaders = getAuthenticatedImageHeaders(logoUri);

  return (
    <View style={[styles.container, { backgroundColor: tokens.shellBg }]}>
      {showLogo ? (
        <Image
          source={
            authHeaders
              ? { uri: logoUri!, headers: authHeaders }
              : { uri: logoUri! }
          }
          onError={() => setLogoFailed(true)}
          accessibilityLabel={title}
          style={[
            styles.logo,
            {
              borderColor: tokens.shellBorder,
              backgroundColor: tokens.shellSurface,
            },
          ]}
          resizeMode="cover"
        />
      ) : null}
      <View style={styles.left}>
        <Text
          accessibilityRole="header"
          style={[styles.title, { color: tokens.shellText }]}
          numberOfLines={1}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text style={[styles.subtitle, { color: tokens.shellMuted }]} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {rightSlot ? <View style={styles.right}>{rightSlot}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: ROS_SPACING.lg,
    paddingTop: ROS_SPACING.md,
    paddingBottom: ROS_SPACING.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: ROS_SPACING.md,
  },
  logo: {
    width: 40,
    height: 40,
    borderRadius: ROS_RADIUS.sm,
    borderWidth: 1,
  },
  left: {
    flex: 1,
  },
  title: {
    fontFamily: ROS_FONTS.extrabold,
    fontSize: 20,
  },
  subtitle: {
    fontFamily: ROS_FONTS.medium,
    fontSize: 13,
    marginTop: 2,
  },
  right: {
    alignItems: "flex-end",
  },
});
