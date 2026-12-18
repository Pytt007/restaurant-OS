import { Stack, useRouter, useSegments } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useEffect } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AuthProvider, useAuth } from "../src/lib/auth-context";
import { ROS_TOKENS } from "../src/theme/tokens";

function RootNavigator() {
  const { status } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (status === "booting") return;
    const inAuthGroup = segments[0] === "(auth)";
    const isAuthenticated = status === "authenticated";

    if (!isAuthenticated && !inAuthGroup) {
      router.replace("/(auth)/login");
    } else if (isAuthenticated && inAuthGroup) {
      router.replace("/(tabs)");
    }
  }, [status, segments, router]);

  if (status === "booting") {
    return (
      <View style={styles.splash}>
        <ActivityIndicator size="large" color={ROS_TOKENS.brandGold} />
        <Text style={styles.splashText}>Restaurant OS Équipe</Text>
      </View>
    );
  }

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: ROS_TOKENS.bg },
      }}
    >
      <Stack.Screen name="(auth)/login" />
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="reservations/new" />
      <Stack.Screen name="reservations/[id]" />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <StatusBar style="light" />
        <RootNavigator />
      </AuthProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  splash: {
    flex: 1,
    backgroundColor: ROS_TOKENS.shellBg,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  splashText: {
    color: ROS_TOKENS.brandGold,
    fontSize: 16,
    fontWeight: "700",
  },
});
