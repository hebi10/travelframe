import { Feather } from "@expo/vector-icons";
import { Image } from "expo-image";
import { useRef, useState } from "react";
import { Alert, Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "@/components/app-text";
import { bodyFrameDarkColors as dark, journalAccent } from "@/constants/app-theme";
import { useAppAppearance } from "@/lib/app-appearance";
import { getUserFacingErrorMessage } from "@/lib/user-facing-error";

export type JournalStart = {
  loading: boolean;
  prepare: (mode: "app_only" | "local_only") => Promise<string>;
  open: (projectId: string, importPhotos: boolean) => void;
};

export function JournalWelcome({ start, finish }: {
  start: JournalStart;
  finish: () => Promise<void>;
}) {
  const insets = useSafeAreaInsets();
  const { height, width, fontScale } = useWindowDimensions();
  const { fontSizeScale } = useAppAppearance();
  const [copyToAlbum, setCopyToAlbum] = useState(false);
  const [busy, setBusy] = useState(false);
  const starting = useRef(false);
  const disabled = busy || start.loading;
  const usableHeight = height - insets.top - insets.bottom;
  const scale = fontScale * fontSizeScale;
  const compact = usableHeight < 680 || scale >= 1.3 || width < 360;
  const scrollActions = usableHeight < 260 * Math.max(1, scale);
  const chooseStorage = () => Alert.alert(
    "사진을 어디에 저장할까요?",
    "앱에만 저장하면 갤러리에 표시되지 않아요. 앱을 삭제하면 앱 안의 사진도 사라져요.",
    [
      { text: "취소", style: "cancel" },
      { text: "앱 + 기기 앨범", onPress: () => setCopyToAlbum(true) },
      { text: "앱에만 저장", onPress: () => setCopyToAlbum(false) }
    ]
  );

  const begin = async (importPhotos: boolean) => {
    if (starting.current || start.loading) return;
    starting.current = true;
    setBusy(true);
    try {
      const id = await start.prepare(copyToAlbum ? "local_only" : "app_only");
      await finish();
      start.open(id, importPhotos);
    } catch (error) {
      Alert.alert("시작할 수 없어요", getUserFacingErrorMessage(error, "저장 공간을 확인하고 다시 시도해 주세요."));
    } finally {
      starting.current = false;
      setBusy(false);
    }
  };

  const actions = (
    <View style={styles.actions}>
      <Pressable accessibilityRole="button" accessibilityHint="사진 저장 위치 변경"
        disabled={disabled} onPress={chooseStorage} style={styles.storage}>
        <Feather name="shield" size={20} color={dark.text} />
        <Text style={[styles.label, { flex: 1 }]}>{copyToAlbum ? "앱 + 기기 앨범" : "앱에만 저장"}</Text>
        <Feather name="chevron-down" size={22} color={dark.text} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{ disabled, busy }} disabled={disabled}
        onPress={() => void begin(false)} style={[styles.button, styles.primary, disabled && styles.disabled]}>
        <Feather name="camera" size={24} color={dark.background} />
        <Text style={styles.primaryText}>{busy ? "준비 중…" : "첫 사진 찍기"}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void begin(true)}
        style={styles.button}>
        <Feather name="image" size={22} color={dark.text} />
        <Text style={styles.label}>예전 사진 불러오기</Text>
      </Pressable>
    </View>
  );

  return (
    <Modal visible statusBarTranslucent navigationBarTranslucent animationType="none"
      onRequestClose={() => { if (!starting.current) void finish(); }}>
      <View style={[styles.screen, {
        paddingTop: insets.top + 8, paddingBottom: Math.max(insets.bottom, 8),
        paddingHorizontal: Math.max(14, insets.left, insets.right)
      }]} testID="app-guide-welcome">
        <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
          <View style={styles.brand}>
            <Feather name="maximize" size={22} color={journalAccent} />
            <Text style={styles.label}>바디 프레임</Text>
          </View>
          <Text accessibilityRole="header" style={[styles.title, compact && styles.compact]}>
            {"같은 자세로 찍고\n변화를 한눈에"}
          </Text>
          <View style={[styles.example, { maxWidth: Math.max(220, Math.min(520, usableHeight * 0.6)) }]}
            accessible accessibilityLabel="같은 자세로 한 달 간격을 두고 찍은 사진 비교 예시">
            <Image source={require("@/assets/images/journal-example.jpg")} style={StyleSheet.absoluteFill}
              contentFit="contain" accessible={false} />
            <View style={styles.divider} />
            <Text style={[styles.badge, { left: 8, top: 8 }]}>11.29</Text>
            <View style={styles.second}><Text style={styles.badge}>12.30</Text></View>
            <Text style={[styles.badge, { bottom: 8, right: 8 }]}>예시</Text>
          </View>
          {scrollActions ? actions : null}
        </ScrollView>
        {!scrollActions ? actions : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: dark.background, alignItems: "center" },
  scroll: { width: "100%", maxWidth: 520, flex: 1 },
  content: { flexGrow: 1, justifyContent: "space-evenly", gap: 12, paddingVertical: 8 },
  brand: { flexDirection: "row", gap: 10, paddingHorizontal: 6, alignItems: "center" },
  title: { color: dark.text, fontSize: 32, fontWeight: "700", paddingHorizontal: 6 },
  compact: { fontSize: 25 },
  example: { width: "100%", alignSelf: "center", aspectRatio: 1328 / 1184, overflow: "hidden", borderRadius: 8 },
  divider: { position: "absolute", left: "50%", width: 1, top: 0, bottom: 0, backgroundColor: dark.background },
  badge: { position: "absolute", paddingHorizontal: 8, paddingVertical: 4, borderRadius: 5, color: dark.text,
    fontSize: 13, fontWeight: "600", backgroundColor: "rgba(0,0,0,0.74)" },
  second: { position: "absolute", top: 8, left: "50%", marginLeft: 8, width: "44%" },
  actions: { width: "100%", maxWidth: 520, gap: 6 },
  storage: { minHeight: 50, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10 },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", minHeight: 52,
    gap: 10, paddingHorizontal: 12, paddingVertical: 10 },
  primary: { backgroundColor: journalAccent, borderRadius: 10, minHeight: 58 },
  label: { color: dark.text, fontSize: 17, fontWeight: "600", flexShrink: 1 },
  primaryText: { color: dark.background, fontSize: 19, fontWeight: "700", flexShrink: 1 },
  disabled: { opacity: 0.65 }
});
