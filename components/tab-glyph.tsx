import { Feather } from "@expo/vector-icons";
import { StyleSheet, View } from "react-native";

import { bodyFrameDesign } from "@/constants/app-theme";

type TabGlyphProps = {
  kind: "camera" | "studio" | "video" | "plans" | "settings";
  focused: boolean;
  color: string;
};

const iconNames = {
  camera: "camera",
  studio: "image",
  video: "film",
  plans: "credit-card",
  settings: "settings"
} as const;

export function TabGlyph({ kind, focused, color }: TabGlyphProps) {
  return (
    <View style={styles.glyph}>
      <Feather name={iconNames[kind]} size={bodyFrameDesign.iconSize} color={color} />
      {focused ? <View style={[styles.activeIndicator, { backgroundColor: color }]} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  glyph: {
    width: 30,
    height: 28,
    alignItems: "center",
    justifyContent: "center"
  },
  activeIndicator: {
    position: "absolute",
    bottom: -2,
    width: 12,
    height: 2
  }
});
