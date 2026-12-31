import { Alert, Platform } from "react-native";

export interface ConfirmActionOptions {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
}

/**
 * Dialogue de confirmation compatible iOS, Android ET Web (`react-native-web`),
 * évitant le no-op silencieux de `Alert.alert` multi-boutons sur navigateur.
 */
export function confirmAction(options: ConfirmActionOptions): void {
  if (Platform.OS === "web") {
    const g = globalThis as { confirm?: (msg: string) => boolean };
    const accepted =
      typeof g.confirm === "function"
        ? g.confirm(`${options.title}\n\n${options.message}`)
        : true;
    if (accepted) {
      options.onConfirm();
    }
    return;
  }

  Alert.alert(options.title, options.message, [
    { text: options.cancelLabel, style: "cancel" },
    {
      text: options.confirmLabel,
      style: options.destructive ? "destructive" : "default",
      onPress: options.onConfirm,
    },
  ]);
}
