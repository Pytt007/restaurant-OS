import React from "react";
import {
  Pressable,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";

export interface AppPressableProps extends Omit<PressableProps, "style"> {
  style?:
    | StyleProp<ViewStyle>
    | ((state: { pressed: boolean }) => StyleProp<ViewStyle>);
}

const DEFAULT_RIPPLE = { color: "rgba(255, 134, 4, 0.14)" } as const;

/**
 * Bouton tactile unifié DJI' :
 * - Retour visuel immédiat à l'appui (`opacity: 0.75`) sur iOS, Android et Web
 * - Onde tactile Material discrète sur Android (`android_ripple`)
 * - Zone de tolérance tactile (`hitSlop={6}`) pour garantir un confort >= 44x44 dp en salle
 */
export function AppPressable({
  style,
  hitSlop = 6,
  android_ripple = DEFAULT_RIPPLE,
  disabled,
  ...rest
}: AppPressableProps) {
  return (
    <Pressable
      hitSlop={hitSlop}
      {...(!disabled && android_ripple ? { android_ripple } : {})}
      disabled={disabled}
      style={(state) => [
        typeof style === "function" ? style(state) : style,
        state.pressed && !disabled ? { opacity: 0.75 } : null,
      ]}
      {...rest}
    />
  );
}
