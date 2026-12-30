import { Feather } from "@expo/vector-icons";
import { router } from "expo-router";
import { Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "@/components/app-text";
import { Image } from "@/components/private-media-image";
import { bodyFrameDarkColors as dark, journalAccent } from "@/constants/app-theme";
import { getComparisonDateLabel } from "@/lib/comparison-date-label";
import type { PhotoItem } from "@/types/photo";

export function FirstRecord({ photo, onClose }: { photo: PhotoItem; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const date = getComparisonDateLabel(photo.createdAt);
  const photoHeight = Math.max(232, Math.min(610, (height - insets.top - insets.bottom) * 0.54));
  return (
    <Modal visible statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View style={[styles.screen, { paddingTop: insets.top, paddingBottom: Math.max(8, insets.bottom),
        paddingHorizontal: Math.max(14, insets.left, insets.right) }]}>
        <View style={styles.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="촬영으로 돌아가기" style={styles.back} onPress={onClose}>
            <Feather name="arrow-left" size={24} color={dark.text} />
          </Pressable>
          <Text accessibilityRole="header" style={styles.label}>첫 기록</Text>
        </View>
        <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
          <View style={styles.status} accessibilityLiveRegion="polite">
            <Feather name="check-circle" color={journalAccent} size={26} />
            <Text style={styles.title}>첫 사진을 저장했어요</Text>
          </View>
          <View style={[styles.photo, { height: photoHeight, maxWidth: photoHeight * 0.8 }]}>
            <Image source={{ uri: photo.previewUri ?? photo.uri }} contentFit="contain" style={StyleSheet.absoluteFill}
              accessibilityLabel="저장한 첫 사진" />
            {!!date && <Text style={styles.date}>{date}</Text>}
          </View>
          <Text style={styles.hint}>다음엔 이 사진에 맞춰 찍어 보세요</Text>
          <Pressable accessibilityRole="button" style={styles.action} onPress={() => {
            onClose();
            router.push({ pathname: "/photo/[id]", params: { id: photo.id, measurement: "1" } });
          }}>
            <Feather name="plus" size={20} color={dark.text} />
            <Text style={styles.label}>수치 추가</Text>
          </Pressable>
        </ScrollView>
        <Pressable accessibilityRole="button" style={[styles.action, styles.primary]} onPress={() => {
          onClose();
          router.navigate("/studio");
        }}>
          <Text style={styles.primaryText}>기록 보기</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: dark.background, alignItems: "center" },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "center",
    width: "100%", minHeight: 52, paddingHorizontal: 52 },
  back: { position: "absolute", left: 0, width: 48, height: 48, justifyContent: "center", alignItems: "center" },
  label: { color: dark.text, fontSize: 17, fontWeight: "600", flexShrink: 1 },
  scroll: { width: "100%", maxWidth: 520 },
  content: { flexGrow: 1, gap: 14, alignItems: "center", justifyContent: "space-evenly", paddingVertical: 10 },
  status: { flexDirection: "row", gap: 10, alignItems: "center", justifyContent: "center" },
  title: { color: dark.text, fontSize: 21, fontWeight: "700", flexShrink: 1 },
  photo: { width: "100%", overflow: "hidden", borderRadius: 8 },
  date: { position: "absolute", top: 10, left: 10, color: dark.text, backgroundColor: "rgba(0,0,0,0.72)",
    paddingVertical: 4, paddingHorizontal: 8, borderRadius: 6, fontWeight: "600", fontSize: 14 },
  hint: { color: dark.text, fontSize: 16, fontWeight: "500", textAlign: "center" },
  action: { flexDirection: "row", gap: 6, minHeight: 48, justifyContent: "center", alignItems: "center",
    paddingVertical: 10, paddingHorizontal: 12 },
  primary: { width: "100%", maxWidth: 520, borderRadius: 10, backgroundColor: journalAccent, minHeight: 56 },
  primaryText: { fontSize: 19, fontWeight: "700", color: dark.background, flexShrink: 1 }
});
