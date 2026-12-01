// Rows that appear because you just opened something fade in; rows on first load, or that come
// and go with the sessions themselves, appear at once. Reduced motion turns it off.
import { useEffect, useRef } from "react";
import { Animated, Easing, Platform } from "react-native";
import { useReduceMotion } from "../marks";

const FADE_MS = 160;
/** A row mounted this soon after a fold or unfold counts as revealed by it. */
const WINDOW_MS = 250;
let lastToggleAt = -Infinity;

/** Call when the user opens or folds a row, project or group. */
export function markToggle(): void {
  lastToggleAt = Date.now();
}

/** Opacity for a row: an animated fade when it was just revealed, else 1. */
export function useReveal(): Animated.Value | 1 {
  const reduceMotion = useReduceMotion();
  const revealed = useRef(Date.now() - lastToggleAt < WINDOW_MS).current;
  const opacity = useRef(revealed ? new Animated.Value(0) : null).current;
  useEffect(() => {
    if (!opacity) return;
    if (reduceMotion) {
      opacity.setValue(1);
      return;
    }
    const fade = Animated.timing(opacity, { toValue: 1, duration: FADE_MS, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== "web" });
    fade.start();
    return () => fade.stop();
  }, [opacity, reduceMotion]);
  return opacity ?? 1;
}
