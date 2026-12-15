import { useCallback, useRef } from "react";
import { useFocusEffect } from "expo-router";
import type { LayoutChangeEvent, ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

export function useInitialSectionScroll(section: string | undefined) {
  const { top } = useSafeAreaInsets();
  const scrollRef = useRef<ScrollView>(null);
  const offsets = useRef(new Map<string, number>());
  const moved = useRef(false);
  const frame = useRef<number | null>(null);
  const moveOnce = useCallback(() => {
    if (!section || moved.current || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const offset = offsets.current.get(section);
      if (offset === undefined || !scrollRef.current) return;
      scrollRef.current.scrollTo({ y: Math.max(0, offset - top - 12), animated: false });
      moved.current = true;
    });
  }, [section, top]);

  useFocusEffect(useCallback(() => {
    moved.current = false;
    moveOnce();
    return () => {
      moved.current = true;
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [moveOnce]));

  const anchor = (name: string) => ({ nativeEvent }: LayoutChangeEvent) => {
    offsets.current.set(name, nativeEvent.layout.y);
    if (name === section) moveOnce();
  };
  return { scrollRef, anchor };
}
