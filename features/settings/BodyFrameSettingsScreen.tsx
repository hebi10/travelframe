import { DEFAULT_BODY_FRAME_VIDEO_OPTIONS, getBodyFrameOutputQuality } from "@/lib/body-frame-video";
import { openPlans } from "@/lib/plan-navigation";
import { AppText as Text } from "@/components/app-text";
import { Feather } from "@expo/vector-icons";
import Constants from "expo-constants";
import { router } from "expo-router";
import { type ReactNode, useMemo,
  useState } from "react";
import {
  Alert,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppGuideOverlay } from "@/components/app-guide-overlay";
import { BodyFrameSheetHandle, BodyFrameSheetHeader } from "@/components/body-frame-sheet";
import { bodyFrameAccent, bodyFrameDesign, bodyFrameSheetDesign, bodyFrameTypography, getBodyFrameControlColors } from "@/constants/app-theme";
import { PRIVACY_POLICY_URL, TERMS_OF_SERVICE_URL } from "@/constants/legal-links";
import {
  saveAppSettings,
  type AppSettings
} from "@/lib/app-settings";
import { useAppAppearance } from "@/lib/app-appearance";
import { APP_FONT_OPTIONS, getFontOptionLabel } from "@/lib/app-fonts";
import { useAuth } from "@/lib/auth-context";
import { getPlanEntitlements } from "@/lib/plan-entitlements";
import {
  getStorageModeLabel,
  STORAGE_MODE_OPTIONS
} from "@/lib/storage-mode";
import {
  cameraRatioOptions,
  fontSizeLabel,
  fontSizeOptions,
  themeLabel,
  themeOptions
} from "@/features/settings/settings-screen.model";

type InlineSettingKey =
  | "referencePhotoVisible"
  | "overlayOpacity"
  | "cameraRatio"
  | "storageMode"
  | "themeMode"
  | "fontStyle"
  | "fontSize";

const overlayOpacityOptions = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8] as const;

const settingRowIcons: Record<string, keyof typeof Feather.glyphMap> = {
  "기준 사진 표시": "image",
  "기준 사진 투명도": "eye",
  "촬영 비율": "crop",
  "촬영 세부 설정": "sliders",
  "저장 방식": "save",
  "프로젝트 클라우드 백업": "cloud",
  "저장·백업 세부 설정": "archive",
  "기본 사진 간격": "clock",
  "기본 화질": "film",
  "화면 모드": "moon",
  "폰트 스타일": "type",
  "글자 크기": "align-left",
  "사용 가이드": "help-circle",
  "내 계정": "user",
  "로그인": "user",
  "플랜 및 Google Play 결제": "credit-card",
  "바디 프레임": "info",
  "개인정보처리방침": "shield",
  "이용약관": "file-text"
};


function SettingsSectionBlock({ title, children }: { title: string; children: ReactNode }) {
  const { palette } = useAppAppearance();

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeading}>
        <View style={styles.sectionAccent} />
        <Text accessibilityRole="header" style={[styles.sectionTitle, { color: palette.text }]}>
          {title}
        </Text>
      </View>
      <View style={[styles.sectionCard, { borderColor: palette.line, backgroundColor: palette.line }]}>
        {children}
      </View>
    </View>
  );
}

function BodyFrameSettingRow({
  label,
  detail,
  showDetail = false,
  mark = "›",
  action = false,
  onPress
}: {
  label: string;
  detail?: string;
  showDetail?: boolean;
  mark?: string;
  action?: boolean;
  onPress?: () => void;
}) {
  const { palette, fontSizeScale } = useAppAppearance();
  const { width, fontScale: systemFontScale } = useWindowDimensions();
  const wrapValue = width <= 360 || fontSizeScale * systemFontScale >= 1.3;
  const iconName = settingRowIcons[label];

  return (
    <Pressable
      disabled={!onPress}
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={onPress ? (mark === "›" ? label : `${label}, ${mark}`) : undefined}
      accessibilityHint={onPress ? detail : undefined}
      onPress={onPress}
      style={({ pressed }) => [
        styles.settingRow,
        wrapValue && styles.settingRowLargeText,
        {
          backgroundColor: palette.surface,
          opacity: pressed && onPress ? 0.82 : 1
        }
      ]}
    >
      {iconName ? (
        <View style={styles.settingRowIcon} pointerEvents="none" accessibilityElementsHidden>
          <Feather name={iconName} size={18} color={palette.muted} />
        </View>
      ) : null}
      <View style={styles.settingRowCopy}>
        <Text style={[styles.settingRowLabel, { color: palette.muted }]}>
          {label}
        </Text>
        {showDetail && detail ? (
          <Text style={[styles.settingRowDetail, { color: palette.muted }]}>
            {detail}
          </Text>
        ) : null}
      </View>
      <View style={[styles.settingRowValue, wrapValue && styles.settingRowValueLargeText]}>
        {mark !== "›" ? (
          <Text
            style={[
              styles.settingRowMark,
              action && styles.settingRowAction,
              { color: action ? palette.muted : palette.text }
            ]}
          >
            {mark}
          </Text>
        ) : null}
        {onPress ? (
          <Feather name="chevron-right" size={bodyFrameDesign.iconSize} color={palette.muted} />
        ) : null}
      </View>
    </Pressable>
  );
}

function SettingOptionRow({
  label,
  detail,
  active,
  disabled = false,
  onPress
}: {
  label: string;
  detail: string;
  active: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const { palette } = useAppAppearance();
  const { selected: selectedColor } = getBodyFrameControlColors(palette);

  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected: active, disabled }}
            disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.optionRow,
        {
          borderColor: active ? selectedColor : palette.line,
          backgroundColor: palette.background,
          opacity: disabled ? 0.45 : pressed ? 0.82 : 1
        }
      ]}
    >
      <View style={styles.optionCopy}>
        <Text style={[styles.optionLabel, { color: palette.text }]}>{label}</Text>
        <Text style={[styles.optionDetail, { color: palette.muted }]}>{detail}</Text>
      </View>
      <Text style={[styles.optionMark, { color: active ? selectedColor : palette.faint }]}>
        {active ? "●" : "○"}
      </Text>
    </Pressable>
  );
}

export default function BodyFrameSettingsScreen() {
  const insets = useSafeAreaInsets();
  const { settings, palette } = useAppAppearance();
  const { isLoggedIn, subscription, user } = useAuth();
  const planEntitlements = getPlanEntitlements({ isLoggedIn, subscription });
  const outputQuality = getBodyFrameOutputQuality(planEntitlements.canUseAdvancedOutput);
  const version = Constants.expoConfig?.version ?? "1.0.0";
  const [guideReplaySignal, setGuideReplaySignal] = useState(0);
  const [activeSetting, setActiveSetting] = useState<InlineSettingKey | null>(null);
  const [saving, setSaving] = useState(false);
  const modalSafeStyle = useMemo(
    () => ({
      paddingTop: Math.max(insets.top + 14, 24),
      paddingBottom: Math.max(insets.bottom + 14, 24)
    }),
    [insets.bottom, insets.top]
  );

  const modalTitle = useMemo(() => {
    if (activeSetting === "referencePhotoVisible") return "기준 사진 표시";
    if (activeSetting === "overlayOpacity") return "기준 사진 투명도";
    if (activeSetting === "cameraRatio") return "촬영 비율";
    if (activeSetting === "storageMode") return "저장 방식";
    if (activeSetting === "themeMode") return "화면 모드";
    if (activeSetting === "fontStyle") return "폰트 스타일";
    if (activeSetting === "fontSize") return "글자 크기";
    return "";
  }, [activeSetting]);

  const updateSetting = async (updates: Partial<AppSettings>) => {
    if (saving) return;

    setSaving(true);
    try {
      await saveAppSettings({
        ...settings,
        ...updates
      });
      setActiveSetting(null);
    } catch {
      Alert.alert("설정 저장 실패", "설정을 저장하지 못했습니다. 다시 선택해 주세요.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: palette.background }]}>
      <ScrollView
        style={{ marginTop: insets.top }}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: Math.max(insets.top + 12, 20) - insets.top,
            paddingBottom: insets.bottom + 36
          }
        ]}
      >
        <View style={styles.header}>
          <Text accessibilityRole="header" style={[styles.pageTitle, { color: palette.text }]}>설정</Text>
        </View>

        <SettingsSectionBlock title="촬영 설정">
          <BodyFrameSettingRow
            label="기준 사진 표시"
            detail="촬영할 때 이전 기록을 기준 사진으로 겹쳐 표시"
            mark={settings.referencePhotoVisible ? "켜짐" : "꺼짐"}
            onPress={() => setActiveSetting("referencePhotoVisible")}
          />
          <BodyFrameSettingRow
            label="촬영 비율"
            detail="몸의 변화를 기록할 기본 카메라 비율"
            mark={settings.cameraRatio}
            onPress={() => setActiveSetting("cameraRatio")}
          />
        </SettingsSectionBlock>

        <SettingsSectionBlock title="영상 설정">
          <BodyFrameSettingRow
            label="기본 사진 간격"
            showDetail
            detail="만들 영상의 사진 간격을 조절합니다."
            mark={`${DEFAULT_BODY_FRAME_VIDEO_OPTIONS.interval}초`}
            onPress={() => router.push({ pathname: "/video-create", params: { initialOption: "interval" } })}
          />
          <BodyFrameSettingRow
            label="기본 화질"
            showDetail
            detail={planEntitlements.canUseAdvancedOutput
              ? "이 영상에 720p 또는 1080p를 선택합니다."
              : "1080p는 Pro 이상에서 선택할 수 있습니다."}
            mark={`${outputQuality}p`}
            onPress={() => router.push({ pathname: "/video-create", params: { initialOption: "quality" } })}
          />
        </SettingsSectionBlock>

        <SettingsSectionBlock title="데이터 관리">
          <BodyFrameSettingRow
            label="프로젝트 클라우드 백업"
            showDetail={!planEntitlements.canBackupToCloud}
            detail={planEntitlements.canBackupToCloud
              ? "백업 중지·재개와 원본 복원"
              : "Pro 이상에서 프로젝트별로 선택"}
            mark={isLoggedIn ? "관리" : "플랜 보기"}
            action
            onPress={() => isLoggedIn
              ? router.push({ pathname: "/account", params: { initialSection: "backup" } })
              : openPlans("backup", "Pro")}
          />
        </SettingsSectionBlock>

        <SettingsSectionBlock title="계정 및 이용">
          <BodyFrameSettingRow
            label={isLoggedIn ? "내 계정" : "로그인"}
            showDetail
            detail={isLoggedIn ? user?.email ?? "로그인된 계정" : "Google 또는 이메일로 로그인"}
            mark={planEntitlements.label}
            onPress={() => router.push("/account")}
          />
          <BodyFrameSettingRow
            label="플랜 및 Google Play 결제"
            showDetail
            detail={isLoggedIn ? "구독 관리와 구매 복원" : "로그인 후 구독 관리와 구매 복원"}
            mark={planEntitlements.label}
            onPress={() => router.push({ pathname: "/account", params: { initialSection: "billing" } })}
          />
        </SettingsSectionBlock>

        <SettingsSectionBlock title="고객 지원">
          <BodyFrameSettingRow
            label="사용 가이드"
            detail="바디 프레임의 핵심 사용 방법을 다시 확인합니다."
            mark="다시 보기"
            action
            onPress={() => setGuideReplaySignal((value) => value + 1)}
          />
        </SettingsSectionBlock>

        <SettingsSectionBlock title="촬영·저장 세부 설정">
          <BodyFrameSettingRow
            label="기준 사진 투명도"
            detail="촬영 화면에 겹쳐 보이는 기준 사진의 투명도"
            mark={`${Math.round(settings.overlayOpacity * 100)}%`}
            onPress={() => setActiveSetting("overlayOpacity")}
          />
          <BodyFrameSettingRow
            label="촬영 세부 설정"
            detail="가이드, 줌과 카메라 옵션"
            mark="열기"
            action
            onPress={() => router.push({ pathname: "/advanced-settings", params: { initialSection: "camera" } })}
          />
          <BodyFrameSettingRow
            label="저장 방식"
            showDetail
            detail="저장 위치를 지정하지 않은 프로젝트에만 적용"
            mark={getStorageModeLabel(settings.storageMode)}
            onPress={() => setActiveSetting("storageMode")}
          />
          <BodyFrameSettingRow
            label="저장·백업 세부 설정"
            detail="사진 화질, 저장 범위, 백업 대상과 복원"
            mark="열기"
            action
            onPress={() => router.push({ pathname: "/advanced-settings", params: { initialSection: "backup" } })}
          />
        </SettingsSectionBlock>

        <SettingsSectionBlock title="화면">
          <BodyFrameSettingRow
            label="화면 모드"
            detail="다크를 기본으로 라이트/시스템 모드도 지원합니다."
            mark={themeLabel[settings.themeMode]}
            onPress={() => setActiveSetting("themeMode")}
          />
          <BodyFrameSettingRow
            label="폰트 스타일"
            detail="앱 전체에서 사용할 글꼴"
            mark={getFontOptionLabel(settings.fontStyle)}
            onPress={() => setActiveSetting("fontStyle")}
          />
          <BodyFrameSettingRow
            label="글자 크기"
            detail="앱 전체에서 사용할 기본 글자 크기"
            mark={fontSizeLabel[settings.fontSize]}
            onPress={() => setActiveSetting("fontSize")}
          />
        </SettingsSectionBlock>

        <SettingsSectionBlock title="정보 및 개인정보">
          <BodyFrameSettingRow
            label="바디 프레임"
            detail="현재 설치된 앱 버전"
            mark={`v${version}`}
          />
          <BodyFrameSettingRow
            label="개인정보처리방침"
            detail="권한 사용과 데이터 처리 안내"
            mark="열기"
            action
            onPress={() => void Linking.openURL(PRIVACY_POLICY_URL)}
          />
          <BodyFrameSettingRow
            label="이용약관"
            detail="서비스 이용과 Google Play 결제·구독 조건"
            mark="열기"
            action
            onPress={() => void Linking.openURL(TERMS_OF_SERVICE_URL)}
          />
        </SettingsSectionBlock>
      </ScrollView>

      <Modal
        transparent
        animationType="slide"
        visible={Boolean(activeSetting)}
        onRequestClose={() => setActiveSetting(null)}
      >
        <View style={[styles.modalBackdrop, modalSafeStyle]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="설정 닫기"
            style={StyleSheet.absoluteFill}
            onPress={() => setActiveSetting(null)}
          />
          <View
            style={[
              styles.modalPanel,
              {
                borderColor: palette.line,
                backgroundColor: palette.surfaceElevated
              }
            ]}
            accessibilityViewIsModal
          >
            <BodyFrameSheetHandle />
            <BodyFrameSheetHeader
              title={modalTitle}
              onClose={() => setActiveSetting(null)}
              closeLabel="설정 닫기"
            />
            <ScrollView
              style={styles.optionScroll}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              nestedScrollEnabled
              contentContainerStyle={styles.optionList}
            >
              {activeSetting === "referencePhotoVisible" ? (
                <>
                  <SettingOptionRow
                    label="켜짐"
                    detail="기준 사진이 있으면 촬영 화면에 자동으로 표시합니다."
                    active={settings.referencePhotoVisible}
                    onPress={() => void updateSetting({ referencePhotoVisible: true })}
                  />
                  <SettingOptionRow
                    label="꺼짐"
                    detail="기준 사진을 숨기고 일반 카메라 화면으로 촬영합니다."
                    active={!settings.referencePhotoVisible}
                    onPress={() => void updateSetting({ referencePhotoVisible: false })}
                  />
                </>
              ) : null}

              {activeSetting === "overlayOpacity"
                ? overlayOpacityOptions.map((opacity) => (
                    <SettingOptionRow
                      key={opacity}
                      label={`${Math.round(opacity * 100)}%`}
                      detail="기준 사진이 촬영 화면에 보이는 투명도"
                      active={settings.overlayOpacity === opacity}
                      onPress={() => void updateSetting({ overlayOpacity: opacity })}
                    />
                  ))
                : null}

              {activeSetting === "cameraRatio"
                ? cameraRatioOptions.map((ratio) => (
                    <SettingOptionRow
                      key={ratio}
                      label={ratio}
                      detail="카메라 촬영 사진의 기본 저장 비율"
                      active={settings.cameraRatio === ratio}
                      onPress={() => void updateSetting({ cameraRatio: ratio })}
                    />
                  ))
                : null}

              {activeSetting === "storageMode"
                ? STORAGE_MODE_OPTIONS.map((option) => {
                    const disabled =
                      option.requiresBackupPlan && !planEntitlements.canBackupToCloud;
                    return (
                      <SettingOptionRow
                        key={option.value}
                        label={option.label}
                        detail={
                          disabled
                            ? `${option.detail} Pro 이상에서 사용할 수 있습니다.`
                            : option.detail
                        }
                        active={settings.storageMode === option.value}
                        disabled={disabled}
                        onPress={() =>
                          void updateSetting({
                            storageMode: option.value,
                            cloudBackupEnabled: option.value !== "local_only"
                          })
                        }
                      />
                    );
                  })
                : null}

              {activeSetting === "themeMode"
                ? themeOptions.map((theme) => (
                    <SettingOptionRow
                      key={theme.value}
                      label={theme.label}
                      detail={theme.detail}
                      active={settings.themeMode === theme.value}
                      onPress={() => void updateSetting({ themeMode: theme.value })}
                    />
                  ))
                : null}

              {activeSetting === "fontStyle"
                ? APP_FONT_OPTIONS.map((font) => (
                    <SettingOptionRow
                      key={font.value}
                      label={font.label}
                      detail={font.detail}
                      active={settings.fontStyle === font.value}
                      onPress={() => void updateSetting({ fontStyle: font.value })}
                    />
                  ))
                : null}

              {activeSetting === "fontSize"
                ? fontSizeOptions.map((fontSize) => (
                    <SettingOptionRow
                      key={fontSize.value}
                      label={fontSize.label}
                      detail={fontSize.detail}
                      active={settings.fontSize === fontSize.value}
                      onPress={() => void updateSetting({ fontSize: fontSize.value })}
                    />
                  ))
                : null}
            </ScrollView>

            {saving ? (
              <Text accessibilityLiveRegion="polite" style={[styles.savingText, { color: palette.muted }]}>
                설정을 저장하는 중입니다.
              </Text>
            ) : null}
          </View>
        </View>
      </Modal>

      <AppGuideOverlay tabKey="camera" replaySignal={guideReplaySignal} autoShowFirstRun={false} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  content: {
    width: "100%",
    maxWidth: bodyFrameDesign.listMaxWidth + bodyFrameDesign.horizontalPadding * 2,
    alignSelf: "center",
    paddingHorizontal: bodyFrameDesign.horizontalPadding,
    gap: 10
  },
  header: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 40
  },
  section: {
    gap: 6
  },
  sectionHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  sectionAccent: {
    width: 3,
    height: 15,
    borderRadius: 2,
    backgroundColor: bodyFrameAccent
  },
  sectionTitle: {
    fontSize: bodyFrameTypography.caption,
    fontWeight: "700"
  },
  sectionCard: {
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.cardRadius,
    overflow: "hidden",
    gap: StyleSheet.hairlineWidth
  },
  settingRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6
  },
  settingRowLargeText: {
    flexWrap: "wrap",
    alignItems: "flex-start",
    paddingVertical: 10
  },
  settingRowIcon: {
    width: 24,
    minHeight: 24,
    alignItems: "center",
    justifyContent: "center"
  },
  settingRowCopy: {
    flex: 1,
    minWidth: 0,
    gap: 3
  },
  settingRowValue: {
    maxWidth: "46%",
    flexDirection: "row",
    alignItems: "center",
    gap: 6
  },
  settingRowValueLargeText: {
    width: "100%",
    maxWidth: "100%",
    justifyContent: "flex-end",
    paddingTop: 4
  },
  settingRowLabel: {
    fontSize: bodyFrameTypography.rowTitle,
    fontWeight: "500"
  },
  settingRowDetail: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 18
  },
  settingRowMark: {
    flexShrink: 1,
    fontSize: bodyFrameTypography.body,
    fontWeight: "600",
    textAlign: "right"
  },
  settingRowAction: {
    fontWeight: "500"
  },
  pageTitle: {
    fontSize: bodyFrameTypography.pageTitle,
    fontWeight: "700",
    textAlign: "center"
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: bodyFrameSheetDesign.backdropColor
  },
  modalPanel: {
    width: "100%",
    maxWidth: bodyFrameDesign.contentMaxWidth,
    alignSelf: "center",
    maxHeight: bodyFrameSheetDesign.maxHeight,
    paddingHorizontal: bodyFrameDesign.horizontalPadding,
    paddingTop: 10,
    paddingBottom: 8,
    borderWidth: bodyFrameDesign.borderWidth,
    borderTopLeftRadius: bodyFrameDesign.bottomSheetRadius,
    borderTopRightRadius: bodyFrameDesign.bottomSheetRadius,
    gap: 12
  },
  modalHeader: {
    minHeight: bodyFrameDesign.minTouchSize,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginBottom: 12
  },
  modalTitle: {
    flex: 1,
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "600"
  },
  modalCloseButton: {
    minHeight: bodyFrameDesign.minTouchSize,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderWidth: bodyFrameDesign.borderWidth
  },
  modalCloseText: {
    fontSize: bodyFrameTypography.button,
    fontWeight: "600"
  },
  optionScroll: {
    flexShrink: 1,
    minHeight: 0
  },
  optionList: {
    gap: 8,
    paddingBottom: 12
  },
  optionRow: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: bodyFrameDesign.borderWidth,
    borderRadius: bodyFrameDesign.buttonRadius
  },
  optionCopy: {
    flex: 1,
    gap: 3
  },
  optionLabel: {
    fontSize: bodyFrameTypography.rowTitle,
    fontWeight: "600"
  },
  optionDetail: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 17
  },
  optionMark: {
    width: 22,
    fontSize: 16,
    textAlign: "center"
  },
  savingText: {
    paddingVertical: 8,
    fontSize: bodyFrameTypography.caption,
    textAlign: "center"
  }
});
