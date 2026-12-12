import { Modal, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "@/components/app-text";
import { useAppAppearance } from "@/lib/app-appearance";
import { usePlayUpdate } from "@/lib/play-updates/usePlayUpdate";

export function PlayUpdateDialog({ ready }: { ready: boolean }) {
  const update = usePlayUpdate(ready);
  const { palette, fontSizeScale, emphasisWeight } = useAppAppearance();
  const { width, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  if (!update.copy) return null;

  const stackActions = width < 360 || fontSizeScale * fontScale >= 1.3;
  return (
    <Modal visible={update.visible} transparent animationType="fade" onRequestClose={update.dismiss}>
      <View style={[styles.backdrop, { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }]}>
        <Pressable style={StyleSheet.absoluteFill} importantForAccessibility="no" onPress={update.dismiss} />
        <View style={[styles.panel, { backgroundColor: palette.surface, borderColor: palette.line }]} accessibilityViewIsModal>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.copy} showsVerticalScrollIndicator={false}>
            <Text accessibilityRole="header" style={{ fontWeight: emphasisWeight, color: palette.text, fontSize: 20 }}>
              {update.copy.title}
            </Text>
            <Text style={{ fontSize: 14, color: palette.muted }}>{update.copy.message}</Text>
          </ScrollView>
          <View style={[styles.actions, stackActions && styles.stacked]}>
            <Pressable
              accessibilityRole="button"
              onPress={update.dismiss}
              style={[styles.button, !stackActions && styles.action, { borderColor: palette.line }]}
            >
              <Text style={[styles.buttonLabel, { color: palette.text, fontWeight: emphasisWeight }]}>나중에</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: update.working, busy: update.working }}
              disabled={update.working}
              onPress={() => { void update.confirm(); }}
              style={[styles.button, !stackActions && styles.action, { borderColor: palette.text, backgroundColor: palette.text, opacity: update.working ? 0.5 : 1 }]}
            >
              <Text style={[styles.buttonLabel, { color: palette.inverse, fontWeight: emphasisWeight }]}>{update.copy.confirm}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "center", paddingHorizontal: 20, backgroundColor: "rgba(0,0,0,0.5)" },
  panel: { alignSelf: "center", width: "100%", maxWidth: 340, maxHeight: "88%", borderWidth: 1, borderRadius: 14, padding: 18, gap: 18 },
  scroll: { flexShrink: 1, flexGrow: 0 },
  copy: { gap: 8 },
  actions: { flexDirection: "row", gap: 8 },
  stacked: { flexDirection: "column" },
  action: { flex: 1 },
  button: { minHeight: 48, paddingHorizontal: 8, paddingVertical: 10, borderWidth: 1, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  buttonLabel: { textAlign: "center", flexShrink: 1, fontSize: 14 },
});
