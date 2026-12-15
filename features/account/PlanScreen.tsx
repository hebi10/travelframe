import { router, useLocalSearchParams } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";

import { AppText as Text } from "@/components/app-text";
import { ScreenShell } from "@/components/screen-shell";
import { SectionBlock } from "@/components/section-block";
import { paymentPlans, type PaymentPlanId } from "@/features/account/account-screen.constants";
import { bodyFrameDesign, bodyFrameTypography } from "@/constants/app-theme";
import { useAppAppearance } from "@/lib/app-appearance";
import { useAuth } from "@/lib/auth-context";
import { GIB, getPlanTier, PLAN_ENTITLEMENTS, type PlanTier } from "@/lib/plan-entitlements";

const planTierFor = {
  creator: "pro",
  plus: "plus",
  expert: "expert"
} as const satisfies Record<PaymentPlanId, PlanTier>;

const entryMessages: Record<string, string> = {
  camera: "현재 사진 기록 한도보다 더 많이 촬영하려면 Pro 이상 플랜을 확인하세요.",
  records: "프로젝트를 추가하거나 더 많은 사진을 기록하려면 유료 플랜의 혜택을 비교하세요.",
  project: "프로젝트별 사진을 최대 365장까지 기록할 수 있는 플랜을 확인하세요.",
  video: "워터마크 없는 영상과 고급 출력 옵션은 Pro 이상에서 지원합니다.",
  backup: "보관할 프로젝트 수와 사진·영상의 전체 용량을 기준으로 플랜을 선택하세요.",
  settings: "현재 플랜의 혜택과 Google Play 구독 관리 기능을 확인하세요."
};

export default function PlanScreen() {
  const { palette, fontSizeScale } = useAppAppearance();
  const { width, fontScale } = useWindowDimensions();
  const stackLimits = width / (fontScale * fontSizeScale) < 340;
  const { source, plan } = useLocalSearchParams<{ source?: string; plan?: string }>();
  const contextMessage = typeof source === "string" && Object.hasOwn(entryMessages, source)
    ? entryMessages[source]
    : undefined;
  const suggestedPlan = typeof plan === "string" && ["pro", "plus", "expert"].includes(plan)
    ? plan
    : null;
  const { isLoggedIn, isAuthLoading, subscription, subscriptionStatus } = useAuth();
  const isUnverified = isAuthLoading || (isLoggedIn && subscriptionStatus !== "verified");
  const currentTier = isUnverified ? null : getPlanTier({ isLoggedIn, subscription });
  const currentLabel = isUnverified
    ? subscriptionStatus === "failed" ? "구독 확인 불가" : "구독 확인 중"
    : PLAN_ENTITLEMENTS[currentTier ?? "guest"].label;

  return (
    <ScreenShell
      title="플랜"
      description={contextMessage ?? "기록을 더 오래 보관하고 변화 영상을 더 자유롭게 만드세요."}
      safeTop
    >
      <SectionBlock title="내 멤버십">
        <View style={[styles.panel, { borderColor: palette.line, backgroundColor: palette.surface }]}>
          <Text style={[styles.status, { color: palette.text }]}>{currentLabel}</Text>
          <Text style={[styles.description, { color: palette.muted }]}>
            {isUnverified
              ? subscriptionStatus === "failed"
                ? "계정 및 구매 복원에서 구독을 다시 확인해 주세요."
                : "Google Play 구독 상태를 확인하고 있습니다."
              : currentTier === "guest"
                ? "로그인하지 않아도 요금제 혜택을 미리 살펴볼 수 있습니다."
                : "계정에서 현재 구독을 관리하거나 구매를 복원할 수 있습니다."}
          </Text>
        </View>
      </SectionBlock>

      <SectionBlock title="Pro · Plus · Expert 비교">
        <Text style={[styles.description, { color: palette.muted }]}>
          백업할 프로젝트 수와 계정 전체 공유 용량이 다릅니다. 플랜을 누르면 구독 안내가 열립니다.
        </Text>
        {!stackLimits ? (
          <View style={styles.columns} accessible={false} importantForAccessibility="no-hide-descendants">
            {["플랜", "백업 수", "공유 용량", "월 요금"].map((heading) => (
              <Text key={heading} style={[styles.column, styles.caption, { color: palette.muted }]}>
                {heading}
              </Text>
            ))}
            <View style={styles.arrow} />
          </View>
        ) : null}
        {paymentPlans.map((plan) => {
          const tier = planTierFor[plan.id];
          const entitlement = PLAN_ENTITLEMENTS[tier];
          const projects = entitlement.maxCloudBackupProjects;
          const capacity = entitlement.backupStorageBytes / GIB;
          const active = currentTier === tier;
          const note = active ? "이용 중" : suggestedPlan === tier ? "추천" : null;
          const action = isLoggedIn ? "구독 안내 보기" : "로그인 후 구독하기";
          return (
            <Pressable
              key={plan.id}
              accessibilityRole="button"
              accessibilityLabel={`${plan.title} ${note ?? ""}, 백업 프로젝트 ${projects}개, 공유 용량 ${capacity}GB, 월 ${plan.price}`}
              accessibilityHint={active ? undefined : action}
              accessibilityState={{ disabled: active }}
              disabled={active}
              onPress={() =>
                router.push({
                  pathname: "/account",
                  params: {
                    purchasePlan: plan.id,
                    checkoutId: String(Date.now()),
                    returnSource: contextMessage && typeof source === "string" ? source : "plans"
                  }
                })
              }
              style={({ pressed }) => [
                styles.planRow,
                { borderColor: palette.line, backgroundColor: active || pressed ? palette.surfaceStrong : palette.surface }
              ]}
            >
              {stackLimits ? (
                <View style={styles.column}>
                  <View style={styles.planHeading}>
                    <Text style={[styles.planTitle, { color: palette.text }]}>
                      {plan.title}{note ? " · " + note : ""}
                    </Text>
                    <Text style={[styles.price, { color: palette.text }]}>월 {plan.price}</Text>
                  </View>
                  <Text style={[styles.description, { color: palette.muted }]}>
                    백업 {projects}개 · 공유 용량 {capacity}GB
                  </Text>
                </View>
              ) : (
                <>
                  <View style={styles.column}>
                    <Text style={[styles.price, { color: palette.text }]}>{plan.title}</Text>
                    {note ? <Text style={[styles.caption, { color: palette.muted }]}>{note}</Text> : null}
                  </View>
                  <Text style={[styles.column, styles.description, { color: palette.text }]}>{projects}개</Text>
                  <Text style={[styles.column, styles.description, { color: palette.text }]}>{capacity}GB</Text>
                  <Text style={[styles.column, styles.price, { color: palette.text }]}>{plan.price}</Text>
                </>
              )}
              <Feather name={active ? "check" : "chevron-right"} size={18} color={palette.muted} />
            </Pressable>
          );
        })}
        <Text style={[styles.caption, { color: palette.muted }]}>
          참고 가격입니다. 실제 청구 금액은 Google Play 확인 화면에 표시됩니다.
        </Text>
      </SectionBlock>

      <SectionBlock title="유료 플랜 공통 혜택">
        <Text style={[styles.description, { color: palette.text }]}>
          프로젝트 무제한 · 프로젝트당 사진 365장{"\n"}
          720p·1080p 영상 출력 · 광고 및 워터마크 제거
        </Text>
        <Text style={[styles.description, { color: palette.muted }]}>
          선택한 프로젝트의 사진·영상·몸무게·체지방률과 촬영 설정을 백업할 수 있습니다.
          Health Connect에서 가져온 수치는 이 기기에만 보관됩니다.
        </Text>
      </SectionBlock>

      <SectionBlock title="무료 플랜">
        <Text style={[styles.description, { color: palette.text }]}>
          프로젝트 1개 · 사진 100장 · 워터마크가 있는 720p 영상
        </Text>
        <Text style={[styles.description, { color: palette.muted }]}>
          비로그인 시 주 {PLAN_ENTITLEMENTS.guest.weeklyVideoExportLimit}회 출력할 수 있습니다.
          무료 계정으로 로그인하면 출력 횟수 제한이 없어지고 광고가 표시됩니다.
        </Text>
      </SectionBlock>

      <SectionBlock title="구독 안내">
        <Text style={[styles.description, { color: palette.muted }]}>
          유료 상품은 Google Play 월 구독이며 취소 전까지 자동 갱신됩니다.
          플랜 변경·구매 복원은 계정에서 관리할 수 있습니다.
          구독이 끝나더라도 기기에 저장된 기존 기록은 자동 삭제되지 않습니다.
          클라우드 백업은 선택한 프로젝트에만 적용되며, 프로젝트당 사진 최대 365장과 계정 전체 저장 용량 한도가 함께 적용됩니다.
          새 백업 중지는 기존 원격 데이터를 삭제하지 않지만, 백업 슬롯 교체와 전체 클라우드 영구 삭제는 별도 확인이 필요한 작업입니다.
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="계정 및 구매 복원 관리"
          onPress={() => router.push("/account")}
          style={[styles.secondaryAction, { borderColor: palette.line }]}
        >
          <Text style={[styles.actionText, { color: palette.text }]}>계정 및 구매 복원</Text>
        </Pressable>
      </SectionBlock>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  panel: {
    borderWidth: bodyFrameDesign.borderWidth,
    padding: bodyFrameDesign.horizontalPadding,
    gap: 10
  },
  status: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "700"
  },
  planHeading: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8
  },
  planTitle: {
    fontSize: bodyFrameTypography.sectionTitle,
    fontWeight: "700"
  },
  price: {
    fontSize: bodyFrameTypography.rowTitle,
    fontWeight: "700"
  },
  description: {
    fontSize: bodyFrameTypography.body,
    lineHeight: 21
  },
  caption: {
    fontSize: bodyFrameTypography.caption,
    lineHeight: 18
  },
  columns: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    gap: 4
  },
  planRow: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    borderWidth: bodyFrameDesign.borderWidth,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 4
  },
  arrow: { width: 18 },
  column: { flex: 1, minWidth: 0 },
  secondaryAction: {
    minHeight: bodyFrameDesign.primaryButtonHeight,
    borderWidth: bodyFrameDesign.borderWidth,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center"
  },
  actionText: {
    fontSize: bodyFrameTypography.button,
    fontWeight: "700",
    textAlign: "center"
  }
});
