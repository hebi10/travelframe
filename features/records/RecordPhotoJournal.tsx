import { Feather } from "@expo/vector-icons";
import { useMemo, useState } from "react";
import { FlatList, Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "@/components/app-text";
import { BodyFrameSheetHandle, BodyFrameSheetHeader } from "@/components/body-frame-sheet";
import { Image } from "@/components/private-media-image";
import {
  bodyFrameDesign,
  bodyFrameSheetDesign,
  bodyFrameTypography,
  colors,
  journalAccent
} from "@/constants/app-theme";
import { useAppAppearance } from "@/lib/app-appearance";
import { getComparisonDateLabel } from "@/lib/comparison-date-label";
import { quickJournalProject } from "@/lib/quick-journal";
import { getRecordPhotoJournal } from "@/lib/record-photo-journal";
import type { BodyProject } from "@/types/body-project";
import type { PhotoItem } from "@/types/photo";

type PickerProps = {
  projects: BodyProject[];
  activeProject: BodyProject;
  disabled: boolean;
  onSelect: (project: BodyProject) => void;
  onOpen: () => void;
};

export function RecordProjectPicker({ projects, activeProject, disabled, onSelect, onOpen }: PickerProps) {
  const { palette } = useAppAppearance();
  const insets = useSafeAreaInsets();
  const [visible, setVisible] = useState(false);
  const close = () => setVisible(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`내 프로젝트, ${activeProject.name}, 프로젝트 선택`}
        accessibilityState={{ expanded: visible, disabled }}
        disabled={disabled}
        onPress={() => setVisible(true)}
        style={({ pressed }) => [styles.picker, pressed && styles.pressed]}
      >
        <View style={[styles.pickerLabel, { backgroundColor: palette.surface, borderColor: palette.controlBorder }]}>
          <Text numberOfLines={1} style={[styles.projectName, { color: palette.text }]}>{activeProject.name}</Text>
          <Feather name="chevron-down" size={16} color={palette.text} accessible={false} />
        </View>
      </Pressable>
      <Modal transparent visible={visible} onRequestClose={close}>
        <View style={styles.backdrop}>
          <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
          <View
            accessibilityViewIsModal
            style={[styles.sheet, { backgroundColor: palette.surfaceElevated, paddingBottom: Math.max(insets.bottom, 16) }]}
          >
            <BodyFrameSheetHandle />
            <BodyFrameSheetHeader title="내 프로젝트" onClose={close} closeLabel="프로젝트 선택 닫기" />
            <ScrollView style={styles.projectOptions}>
              {projects.map(project => {
                const selected = project.id === activeProject.id;
                return (
                  <Pressable
                    key={project.id}
                    accessibilityRole="radio"
                    accessibilityLabel={project.name}
                    accessibilityState={{ checked: selected, disabled }}
                    disabled={disabled}
                    onPress={() => {
                      close();
                      if (!selected) onSelect(project);
                    }}
                    style={({ pressed }) => [
                      styles.option,
                      { backgroundColor: selected ? palette.surfaceStrong : palette.surfaceElevated },
                      pressed && styles.pressed
                    ]}
                  >
                    <Text style={[styles.actionLabel, { color: palette.text }]}>{project.name}</Text>
                    {selected ? <Feather name="check" size={20} color={palette.text} accessible={false} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${activeProject.name} 프로젝트 상세 보기`}
              disabled={disabled}
              onPress={() => { close(); onOpen(); }}
              style={({ pressed }) => [styles.action, pressed && styles.pressed]}
            >
              <Text style={[styles.actionLabel, { color: palette.text }]}>현재 프로젝트 상세 보기</Text>
              <Feather name="chevron-right" size={20} color={palette.text} accessible={false} />
            </Pressable>
          </View>
        </View>
      </Modal>
    </>
  );
}

export type JournalAction = "capture" | "import" | "compare" | "detail" | { photoId: string };

type JournalProps = {
  project: BodyProject | null;
  photos: PhotoItem[];
  width: number;
  viewportHeight: number;
  fontScale: number;
  disabled: boolean;
  onAction: (action: JournalAction) => void;
};

function JournalPhoto({ photo }: { photo: PhotoItem }) {
  return (
    <Image
      source={{ uri: photo.previewUri || photo.uri }}
      recyclingKey={photo.id}
      style={StyleSheet.absoluteFill}
      contentFit="contain"
      cachePolicy="memory-disk"
      accessible={false}
    />
  );
}

export function RecordPhotoJournal({
  project, photos, width, viewportHeight, fontScale, disabled, onAction
}: JournalProps) {
  const { palette, effectiveThemeMode } = useAppAppearance();
  const { first, latest, ordered, title, count } = useMemo(
    () => getRecordPhotoJournal(photos, project?.id),
    [photos, project?.id]
  );
  const captureLabel = count === 0 ? "첫 사진 찍기" : count === 1 ? "같은 자세로 찍기" : "사진 기록하기";
  const cellWidth = Math.floor(width / 3);
  const thumbSize = Math.min(124, Math.floor(cellWidth * 0.82));
  // Leave room for the heading, actions and timeline above the management list.
  const timelineHeight = latest ? thumbSize + 24 + 20 * fontScale : 0;
  const previewHeight = Math.round(Math.min(
    width * (latest ? 0.8 : 1.2),
    Math.max(latest ? 150 : 200, viewportHeight - 204 - 44 * fontScale - timelineHeight)
  ));

  const capture = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={captureLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => onAction("capture")}
      style={({ pressed }) => [styles.capture, (pressed || disabled) && styles.pressed]}
    >
      <Feather name="camera" size={25} color={colors.text} accessible={false} />
      <Text style={styles.captureLabel}>{captureLabel}</Text>
    </Pressable>
  );
  const addPhoto = (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => onAction("import")}
      style={({ pressed }) => [styles.action, pressed && styles.pressed]}
    >
      <Feather name="image" size={21} color={palette.text} accessible={false} />
      <Text style={[styles.actionLabel, { color: palette.text }]}>
        {count === 0 ? "이전 사진 불러오기" : "이전 사진 추가"}
      </Text>
    </Pressable>
  );

  const preview = (photo: PhotoItem, position: string) => {
    const date = getComparisonDateLabel(photo.createdAt);
    return (
      <Pressable
        key={photo.id}
        accessibilityRole="button"
        accessibilityLabel={`${position} 사진 ${date || "날짜 미상"} 보기`}
        disabled={disabled}
        onPress={() => onAction({ photoId: photo.id })}
        style={({ pressed }) => [styles.frame, { backgroundColor: palette.surfaceStrong }, pressed && styles.pressed]}
      >
        <JournalPhoto photo={photo} />
        {date ? <Text style={styles.dateBadge}>{date}</Text> : null}
      </Pressable>
    );
  };

  return (
    <View style={styles.journal}>
      <View style={styles.summary} accessibilityLiveRegion="polite">
        <Text
          accessibilityRole="header"
          style={[styles.title, fontScale >= 1.3 && styles.compactTitle, { color: palette.text }]}
        >
          {title}
        </Text>
        {count > 0 ? <Text style={[styles.count, { color: palette.muted }]}>사진 {count}장</Text> : null}
      </View>
      {first ? (
        <>
          <View style={[styles.photos, { height: previewHeight }]}>
            {preview(first, "첫")}
            {latest ? preview(latest, "마지막") : null}
          </View>
          {latest ? (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="첫 사진과 마지막 사진 비교하기"
                disabled={disabled}
                onPress={() => onAction("compare")}
                style={({ pressed }) => [styles.action, styles.compare, pressed && styles.pressed]}
              >
                <Text style={[styles.actionLabel, { color: palette.text }]}>비교하기</Text>
                <Feather name="chevron-right" size={21} color={palette.text} accessible={false} />
              </Pressable>
              <FlatList
                horizontal
                key={`${project?.id}-${cellWidth}`}
                data={ordered}
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.timeline}
                initialNumToRender={4}
                initialScrollIndex={Math.max(0, ordered.length - 3)}
                getItemLayout={(_, index) => ({ length: cellWidth, offset: cellWidth * index, index })}
                keyExtractor={photo => photo.id}
                renderItem={({ item, index }) => {
                  const date = getComparisonDateLabel(item.createdAt);
                  const isLast = latest.id === item.id;
                  return (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${index + 1}번째 기록 ${date || "날짜 미상"}${isLast ? ", 마지막 사진" : ""} 보기`}
                      disabled={disabled}
                      onPress={() => onAction({ photoId: item.id })}
                      style={({ pressed }) => [styles.thumbnail, { width: cellWidth }, pressed && styles.pressed]}
                    >
                      <View style={[styles.thumbFrame, { width: thumbSize, backgroundColor: palette.surfaceStrong }]}>
                        <JournalPhoto photo={item} />
                      </View>
                      <Text style={[styles.thumbDate, { color: palette.text }]}>{date || `#${item.sequence}`}</Text>
                      <View style={[styles.marker, isLast && {
                        backgroundColor: effectiveThemeMode === "dark" ? journalAccent : palette.text
                      }]} />
                    </Pressable>
                  );
                }}
              />
            </>
          ) : addPhoto}
          {capture}
        </>
      ) : (
        <>
          {project ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${project.name} 프로젝트 열기`}
              disabled={disabled}
              onPress={() => onAction("detail")}
              style={({ pressed }) => [styles.action, styles.compare, pressed && styles.pressed]}
            >
              <Text style={[styles.actionLabel, { color: palette.text }]}>프로젝트 상세 보기</Text>
              <Feather name="chevron-right" size={21} color={palette.text} accessible={false} />
            </Pressable>
          ) : (
            <Text style={[styles.info, { color: palette.muted }]}>
              ‘{quickJournalProject.name}’ 프로젝트를 만들고 사진을 앱에만 저장해요.
            </Text>
          )}
          {capture}
          {addPhoto}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  picker: { minHeight: 48, maxWidth: "70%", justifyContent: "center" },
  pickerLabel: {
    minHeight: 36, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10,
    paddingVertical: 6, borderWidth: 1, borderRadius: bodyFrameDesign.buttonRadius
  },
  projectName: { flexShrink: 1, fontSize: bodyFrameTypography.body, fontWeight: "600" },
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: bodyFrameSheetDesign.backdropColor },
  sheet: {
    width: "100%", maxWidth: bodyFrameDesign.contentMaxWidth, maxHeight: bodyFrameSheetDesign.maxHeight,
    paddingHorizontal: bodyFrameDesign.horizontalPadding, paddingTop: 10, alignSelf: "center",
    borderTopLeftRadius: bodyFrameDesign.bottomSheetRadius, borderTopRightRadius: bodyFrameDesign.bottomSheetRadius
  },
  projectOptions: { flexShrink: 1, marginVertical: 8 },
  option: {
    flexDirection: "row", minHeight: 52, alignItems: "center", justifyContent: "space-between",
    padding: 12, gap: 8, borderRadius: bodyFrameDesign.buttonRadius
  },
  journal: { marginBottom: bodyFrameDesign.sectionGap },
  summary: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 14, rowGap: 4, marginBottom: 12 },
  title: { fontSize: bodyFrameTypography.projectTitle, fontWeight: "700", flexShrink: 1 },
  compactTitle: { fontSize: bodyFrameTypography.sectionTitle },
  count: { fontSize: 16, fontWeight: "500" },
  info: { fontSize: bodyFrameTypography.body, marginBottom: 10 },
  photos: { flexDirection: "row", gap: 1, borderRadius: bodyFrameDesign.cardRadius, overflow: "hidden" },
  frame: { flex: 1, alignItems: "flex-start", padding: 10 },
  dateBadge: {
    color: colors.inverse, backgroundColor: "rgba(0,0,0,0.72)", fontWeight: "600",
    fontSize: bodyFrameTypography.body, fontVariant: ["tabular-nums"], borderRadius: 4,
    paddingHorizontal: 7, paddingVertical: 3
  },
  action: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10,
    minHeight: bodyFrameDesign.primaryButtonHeight, paddingVertical: 8
  },
  actionLabel: { flexShrink: 1, fontSize: 16, fontWeight: "600" },
  compare: { justifyContent: "space-between", paddingHorizontal: 8 },
  timeline: { flexGrow: 1, justifyContent: "center", paddingTop: 4 },
  thumbnail: { alignItems: "center", gap: 4, minHeight: 48 },
  thumbFrame: { aspectRatio: 0.94, borderRadius: 5, overflow: "hidden" },
  thumbDate: { fontSize: bodyFrameTypography.body, fontWeight: "500", fontVariant: ["tabular-nums"] },
  marker: { width: "70%", height: 3, borderRadius: 2 },
  capture: {
    minHeight: 56, marginTop: 12, padding: 12, flexDirection: "row", alignItems: "center",
    justifyContent: "center", gap: 10, borderRadius: bodyFrameDesign.buttonRadius, backgroundColor: journalAccent
  },
  captureLabel: {
    flexShrink: 1, textAlign: "center", fontWeight: "700", fontSize: 20, color: colors.text
  },
  pressed: { opacity: 0.72 }
});
