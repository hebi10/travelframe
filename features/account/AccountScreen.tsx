import { AppText as Text, AppTextInput as TextInput } from "@/components/app-text";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  View
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenShell } from "@/components/screen-shell";
import { BodyFrameSheetHandle } from "@/components/body-frame-sheet";
import { CloudBackupProjectSlotsSection } from "@/features/account/CloudBackupProjectSlotsSection";
import { SectionBlock } from "@/components/section-block";
import {
  DELETE_ACCOUNT_REQUEST_URL,
  GOOGLE_PLAY_SUBSCRIPTIONS_URL,
  PRIVACY_POLICY_URL,
  TERMS_OF_SERVICE_URL
} from "@/constants/legal-links";
import { useAuth } from "@/lib/auth-context";
import {
  isPremiumSubscription,
  type SubscriptionProductId
} from "@/lib/subscription";
import { getSubscriptionProductsFromSubscription } from "@/lib/subscription-products";
import { getPlanEntitlements } from "@/lib/plan-entitlements";
import { getPlanReturnPath } from "@/lib/plan-navigation";
import {
  getEffectiveStorageMode
} from "@/lib/storage-mode";
import { useAppAppearance } from "@/lib/app-appearance";
import {
  GOOGLE_SIGN_IN_MESSAGES,
  getGoogleSignInErrorMessage,
  isGoogleSignInConfigured,
  signInWithGoogleAuthSession
} from "@/lib/google-auth";
import { ProjectCloudStatusCards } from "@/features/settings/ProjectCloudStatusCards";
import { getProjectCloudBackupStatuses, type ProjectCloudBackupStatus } from "@/lib/project-cloud-backup-status";
import { enqueueProjectCloudSync } from "@/lib/project-cloud-sync-queue";
import { flushProjectCloudSync } from "@/lib/project-cloud-sync";
import { restoreCloudBackupToLocal } from "@/lib/cloud-backup";
import { formatImageBackupSize } from "@/lib/image-backup-utils";
import { getUserFacingErrorMessage } from "@/lib/user-facing-error";
import { InfoRow, StatusBadge } from "@/features/account/account-screen.components";
import {
  paymentPlans,
  signedInBenefits,
  type AuthMode,
  type PaymentPlan
} from "@/features/account/account-screen.constants";
import {
  formatDateTime,
  getAuthErrorMessage
} from "@/features/account/account-screen.helpers";
import { createAccountThemedStyles, styles } from "@/features/account/account-screen.styles";
import { useAccountBackupOverview } from "@/features/account/hooks/useAccountBackup";
import { useAccountStats } from "@/features/account/hooks/useAccountStats";
import { useBackupDownloads } from "@/features/account/hooks/useBackupDownloads";
import { useInitialSectionScroll } from "@/features/account/hooks/useInitialSectionScroll";
import { useGooglePlayBilling } from "@/features/account/hooks/useGooglePlayBilling";
import {
  getBodyProjectProgressSummary,
  selectActiveBodyProject
} from "@/lib/body-frame-camera-project";
import { getBodyProjects } from "@/lib/body-project-library";
import { getLastActiveProjectId } from "@/lib/body-project-preferences";
import { getPhotos } from "@/lib/photo-library";

export default function AccountScreen() {
  const { purchasePlan, checkoutId, returnSource, initialSection } = useLocalSearchParams<{
    initialSection?: string;
    purchasePlan?: string;
    checkoutId?: string;
    returnSource?: string;
  }>();
  const { scrollRef, anchor } = useInitialSectionScroll(initialSection);
  const handledCheckoutRef = useRef<string | null>(null);
  const insets = useSafeAreaInsets();
  const { palette, fontFamily } = useAppAppearance();
  const themed = useMemo(
    () => createAccountThemedStyles(palette, fontFamily),
    [palette, fontFamily]
  );
  const modalSafeStyle = useMemo(
    () => ({
      paddingTop: Math.max(insets.top + 14, 24),
      paddingBottom: Math.max(insets.bottom + 14, 24)
    }),
    [insets.bottom, insets.top]
  );
  const {
    user,
    subscription,
    cachedSubscription,
    subscriptionStatus,
    isLoggedIn,
    hasFullAccess,
    isAuthLoading,
    isFirebaseReady,
    signIn,
    signInWithGoogleIdToken,
    signUp,
    logOut,
    sendVerificationEmail,
    resetPassword,
    refreshUser
  } = useAuth();
  const [mode, setMode] = useState<AuthMode>("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleSubmitting, setIsGoogleSubmitting] = useState(false);
  const [isBackupRestoreSubmitting, setIsBackupRestoreSubmitting] = useState(false);
  const { offerDownload, downloadDialog } = useBackupDownloads(user, setIsBackupRestoreSubmitting);
  const [restoreFeedback, setRestoreFeedback] = useState<{ message: string; retry: boolean } | null>(null);
  const [selectedPaymentPlan, setSelectedPaymentPlan] = useState<PaymentPlan | null>(null);

  useEffect(() => {
    if (!isLoggedIn || isAuthLoading || typeof checkoutId !== "string" ||
        typeof purchasePlan !== "string" || handledCheckoutRef.current === checkoutId) {
      return;
    }
    const requestedPlan = paymentPlans.find((candidate) => candidate.id === purchasePlan);
    if (!requestedPlan) return;
    handledCheckoutRef.current = checkoutId;
    setSelectedPaymentPlan(requestedPlan);
  }, [checkoutId, isAuthLoading, isLoggedIn, purchasePlan]);
  const [showDeleteRequestInfo, setShowDeleteRequestInfo] = useState(false);
  const {
    connected: billingConnected,
    billingMessage,
    productLoadError,
    isLoadingProducts,
    reloadProducts,
    isRestoring: isPurchaseRestoring,
    purchaseProduct,
    restorePurchases,
    getStorePrice
  } = useGooglePlayBilling({
    user,
    refreshUser
  });

  const googleAndroidClientId = process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID;
  const isGoogleReady = isGoogleSignInConfigured({
    androidClientId: googleAndroidClientId
  });
  const isSubscriptionCheckFailed = subscriptionStatus === "failed";
  const displaySubscription = isSubscriptionCheckFailed ? cachedSubscription : subscription;
  const planEntitlements = useMemo(
    () => getPlanEntitlements({ isLoggedIn, subscription }),
    [isLoggedIn, subscription]
  );
  const {
    storageMode,
    isSubscriptionProductsLoading,
    subscriptionProducts
  } = useAccountStats({ user });
  const backupOverview = useAccountBackupOverview(user);
  const [currentProjectSummary, setCurrentProjectSummary] = useState<{
    name: string;
    photoCount: number;
    targetPhotoCount: number;
  } | null>(null);

  useFocusEffect(
    useCallback(() => {
      let isActive = true;

      const loadCurrentProject = async () => {
        const [projects, photos, lastActiveProjectId] = await Promise.all([
          getBodyProjects(),
          getPhotos(),
          getLastActiveProjectId()
        ]);
        const selectedProject = selectActiveBodyProject(projects, lastActiveProjectId);

        if (!isActive) {
          return;
        }

        if (!selectedProject) {
          setCurrentProjectSummary(null);
          return;
        }

        const summary = getBodyProjectProgressSummary(photos, selectedProject);
        setCurrentProjectSummary({
          name: selectedProject.name,
          photoCount: summary.photoCount,
          targetPhotoCount: summary.targetPhotoCount
        });
      };

      void loadCurrentProject().catch(() => {
        if (isActive) {
          setCurrentProjectSummary(null);
        }
      });

      return () => {
        isActive = false;
      };
    }, [])
  );
  const derivedSubscriptionProducts = useMemo(
    () => getSubscriptionProductsFromSubscription(subscription),
    [subscription]
  );
  const effectiveSubscriptionProducts = useMemo(
    () => ({
      adRemove: subscriptionProducts.adRemove ?? derivedSubscriptionProducts.adRemove,
      creatorMonthly:
        subscriptionProducts.creatorMonthly ?? derivedSubscriptionProducts.creatorMonthly,
      plusMonthly:
        subscriptionProducts.plusMonthly ?? derivedSubscriptionProducts.plusMonthly,
      expertMonthly: subscriptionProducts.expertMonthly ?? derivedSubscriptionProducts.expertMonthly
    }),
    [derivedSubscriptionProducts, subscriptionProducts]
  );
  const effectiveStorageMode = getEffectiveStorageMode(
    storageMode,
    planEntitlements.canBackupToCloud
  );
  const subscriptionDisplayName = isSubscriptionCheckFailed
    ? isPremiumSubscription(cachedSubscription)
      ? `확인 불가 (최근 캐시: ${cachedSubscription.productName})`
      : "확인 불가"
    : subscription.status === "active"
      ? subscription.productName
      : "무료 플랜";

  const providerText = useMemo(() => {
    if (!user) {
      return "없음";
    }

    const providers = user.providerData.map((provider) => provider.providerId);
    if (providers.includes("google.com")) {
      return "Google";
    }

    return "이메일";
  }, [user]);

  const accountEmail = user?.email ?? email;

  const openDeleteRequestPage = () => {
    setShowDeleteRequestInfo(false);
    void Linking.openURL(DELETE_ACCOUNT_REQUEST_URL);
  };

  const runAuthAction = async (action: () => Promise<void>, successMessage: string) => {
    if (isSubmitting) {
      return;
    }

    try {
      setIsSubmitting(true);
      setMessage(null);
      await action();
      setMessage(successMessage);
    } catch (error) {
      setMessage(getAuthErrorMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePrimaryAuth = () => {
    if (mode === "recover") {
      runAuthAction(
        () => resetPassword(email),
        "입력한 이메일로 비밀번호 재설정 메일을 보냈습니다."
      );
      return;
    }

    if (!email.trim() || password.length < 6) {
      setMessage("이메일과 6자리 이상 비밀번호를 입력해 주세요.");
      return;
    }

    if (mode === "signUp") {
      runAuthAction(async () => {
        await signUp(email, password);
        setPassword("");
      }, "회원가입을 완료했습니다. 이메일 인증 메일을 확인해 주세요.");
      return;
    }

    runAuthAction(async () => {
      await signIn(email, password);
      setPassword("");
    }, "로그인했습니다.");
  };

  const handleGoogleSignIn = () => {
    if (isGoogleSubmitting) {
      return;
    }

    if (!isGoogleReady) {
      setMessage("이 버전에서는 Google 로그인을 사용할 수 없습니다. 이메일로 로그인하거나 앱 업데이트를 확인해 주세요.");
      return;
    }

    const runGoogleLogin = async () => {
      setIsGoogleSubmitting(true);
      setMessage(null);
      const result = await signInWithGoogleAuthSession({
        androidClientId: googleAndroidClientId,
        signInWithGoogleIdToken
      });
      setMessage(
        result === "success"
          ? GOOGLE_SIGN_IN_MESSAGES.success
          : GOOGLE_SIGN_IN_MESSAGES.cancelled
      );
    };

    runGoogleLogin().catch((error) => {
      setMessage(getGoogleSignInErrorMessage(error, getAuthErrorMessage));
    }).finally(() => {
      setIsGoogleSubmitting(false);
    });
  };

  const [projectStatuses, setProjectStatuses] = useState<ProjectCloudBackupStatus[]>([]);
  const [projectStatusError, setProjectStatusError] = useState<string | null>(null);
  const [projectStatusBusy, setProjectStatusBusy] = useState(false);
  const projectRefresh = useRef(0);
  const refreshProjectStatuses = useCallback(async () => {
    const request = ++projectRefresh.current;
    if (!user) return;
    setProjectStatusBusy(true);
    setProjectStatusError(null);
    try {
      const statuses = await getProjectCloudBackupStatuses({ user });
      if (projectRefresh.current === request) setProjectStatuses(statuses);
    } catch (error) {
      if (projectRefresh.current === request) {
        setProjectStatusError(getUserFacingErrorMessage(error, "프로젝트 백업 현황을 확인하지 못했습니다."));
      }
    } finally {
      if (projectRefresh.current === request) setProjectStatusBusy(false);
    }
  }, [user]);
  useFocusEffect(useCallback(() => {
    void refreshProjectStatuses();
    return () => {
      projectRefresh.current++;
      setProjectStatuses([]);
    };
  }, [refreshProjectStatuses]));

  const retryProjectBackup = async (projectId: string) => {
    if (!user || !planEntitlements.canBackupToCloud) return;
    try {
      await enqueueProjectCloudSync({ projectId, kind: "initial" });
      await flushProjectCloudSync({ user, subscription });
      await refreshProjectStatuses();
    } catch (error) {
      setMessage(getUserFacingErrorMessage(error, "프로젝트 동기화를 요청하지 못했습니다."));
    }
  };

  const restoreBackupData = async (projectId?: string) => {
    if (isBackupRestoreSubmitting) {
      return;
    }

    if (!user) {
      setMessage("로그인 후 백업 데이터를 불러올 수 있습니다.");
      return;
    }

    try {
      setIsBackupRestoreSubmitting(true);
      setMessage(null);
      const summary = await restoreCloudBackupToLocal({ user, ...(projectId ? { projectIds: [projectId] } : {}) });
      void refreshProjectStatuses();
      await offerDownload(summary, projectId);
    } catch (error) {
      setMessage(getUserFacingErrorMessage(error, "클라우드 백업을 불러오지 못했습니다."));
    } finally {
      setIsBackupRestoreSubmitting(false);
    }
  };

  const confirmCloudRestore = () => {
    Alert.alert(
      "백업 데이터 불러오기",
      "기존 기록을 유지하면서 없는 항목과 수치 기록을 불러옵니다. 사진과 영상은 목록에 추가한 뒤 따로 내려받을 수 있습니다.",
      [
        { text: "취소", style: "cancel" },
        {
          text: "불러오기",
          onPress: () => {
            void restoreBackupData();
          }
        }
      ]
    );
  };

  const getPaymentProductId = (
    plan: PaymentPlan
  ): Exclude<SubscriptionProductId, "free" | "ad_remove"> =>
    plan.id === "expert"
      ? "expert_monthly"
      : plan.id === "plus"
        ? "plus_monthly"
        : "creator_monthly";

  const getPaymentActionLabel = (plan: PaymentPlan) =>
    getPaymentPlanStatus(plan).active
      ? "사용 중"
      : !billingConnected || isLoadingProducts
        ? "Google Play 연결 중..."
        : !getStorePrice(getPaymentProductId(plan))
          ? "상품 가격 확인 필요"
          : "구독하기";

  const runPaymentPurchase = async (plan: PaymentPlan) => {
    if (isSubmitting) return;

    try {
      setIsSubmitting(true);
      setMessage(null);
      await purchaseProduct(getPaymentProductId(plan));
      setMessage(
        `${plan.title} 구독이 활성화되었습니다. 아래 클라우드 프로젝트 백업에서 백업할 프로젝트를 선택할 수 있습니다.`
      );
      setSelectedPaymentPlan(null);
      if (typeof checkoutId === "string" && purchasePlan === plan.id) {
        router.replace(getPlanReturnPath(returnSource));
      }
    } catch (error) {
      setMessage(getUserFacingErrorMessage(error, "결제를 완료하지 못했습니다."));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePaymentPurchase = () => {
    if (isSubmitting || !selectedPaymentPlan || !billingConnected || isLoadingProducts ||
        productLoadError || isSubscriptionCheckFailed ||
        !getStorePrice(getPaymentProductId(selectedPaymentPlan))) {
      return;
    }

    void runPaymentPurchase(selectedPaymentPlan);
  };

  const handleRestorePurchases = async () => {
    if (isPurchaseRestoring || isSubmitting) {
      return;
    }

    try {
      setMessage(null);
      setRestoreFeedback(null);
      const { restoredCount, inactiveCount, failedCount, refreshFailed } = await restorePurchases();
      const retry = failedCount > 0 || refreshFailed;
      const details = [
        restoredCount ? `구매 ${restoredCount}건을 복원했습니다.` : "",
        inactiveCount ? `만료·비활성 구매 ${inactiveCount}건은 제외했습니다.` : "",
        failedCount ? `구매 ${failedCount}건을 확인하지 못했습니다.` : "",
        refreshFailed ? "계정 상태를 새로 불러오지 못했습니다." : "",
        retry ? "구매한 계정과 인터넷 연결을 확인한 뒤 다시 시도해 주세요." : ""
      ].filter(Boolean);
      setRestoreFeedback({
        message: details.join(" ") || "복원할 활성 Google Play 구매를 찾지 못했습니다.",
        retry
      });
    } catch {
      setRestoreFeedback({
        message: "구매 목록을 확인하지 못했습니다. 로그인한 계정과 Google Play 연결을 확인해 주세요.",
        retry: true
      });
    }
  };

  const getPaymentPlanStatus = (plan: PaymentPlan) => {
    if (isSubscriptionProductsLoading) {
      return {
        active: false,
        label: "확인 중..."
      };
    }

    if (plan.id === "expert") {
      const active = Boolean(effectiveSubscriptionProducts.expertMonthly);
      return {
        active,
        label: active ? "구독 중" : "미구독"
      };
    }

    if (plan.id === "plus") {
      const active = Boolean(effectiveSubscriptionProducts.plusMonthly);
      return {
        active,
        label: active ? "구독 중" : "미구독"
      };
    }

    const active = Boolean(effectiveSubscriptionProducts.creatorMonthly);
    return {
      active,
      label: active ? "구독 중" : "미구독"
    };
  };

  const canSubmitSelectedPlan = Boolean(
    selectedPaymentPlan &&
    billingConnected &&
    !isLoadingProducts &&
    !productLoadError &&
    !isSubscriptionCheckFailed &&
    subscriptionStatus === "verified" &&
    getStorePrice(getPaymentProductId(selectedPaymentPlan)) &&
    !getPaymentPlanStatus(selectedPaymentPlan).active
  );

  return (
    <>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
      <ScreenShell
        scrollRef={scrollRef}
        eyebrow="계정"
        title={isLoggedIn ? "내 계정과 플랜" : isFirebaseReady ? "로그인하고 기록을 보호하세요." : "기기에서 계속 사용하기"}
        description={
          !isFirebaseReady ? "Google Play에서 앱 업데이트를 확인한 뒤 로그인하고 기록을 보호하세요." : isLoggedIn
            ? "계정, 현재 기록, 백업 상태와 Google Play 플랜을 관리합니다."
            : initialSection === "billing" ? "Google Play 구매·복원을 관리하려면 구매할 때 연결한 계정으로 로그인해 주세요."
            : initialSection === "backup" ? "클라우드 백업을 관리하려면 기록을 연결한 계정으로 로그인해 주세요."
            : "로그인하면 Google Play 구매·복원과 계정 기능을 사용할 수 있습니다. 무료 플랜은 프로젝트 1개, 프로젝트당 사진 최대 100장과 변화 영상 만들기를 지원합니다."
        }
        safeTop
      >
      {typeof checkoutId === "string" ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="플랜 비교로 돌아가기"
          onPress={() => router.replace("/plans")}
          style={[styles.secondaryButton, themed.secondaryButton]}
        >
          <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
            플랜 비교로 돌아가기
          </Text>
        </Pressable>
      ) : null}
      {!isFirebaseReady ? (
        <SectionBlock title="연결 필요">
          <View style={[styles.noticePanel, themed.panel]}>
            <Text selectable={false} style={[styles.noticeTitle, themed.text]}>
              로그인 기능을 사용할 수 없습니다.
            </Text>
            <Text selectable={false} style={[styles.noticeText, themed.mutedText]}>
              이 버전에서는 구매와 클라우드 백업을 사용할 수 없습니다. 촬영과 기기 기록은 계속 사용할 수 있습니다.
            </Text>
            <Pressable accessibilityRole="button" style={[styles.secondaryButton, themed.secondaryButton]}
              onPress={() => router.replace("/camera")}>
              <Text style={[styles.secondaryButtonText, themed.text]}>로그인 없이 촬영하기</Text>
            </Pressable>
          </View>
        </SectionBlock>
      ) : null}

      {isFirebaseReady && !isLoggedIn ? (
        <SectionBlock title="로그인">
          <View style={styles.segment}>
            {[
              { label: "로그인", value: "signIn" },
              { label: "회원가입", value: "signUp" },
              { label: "찾기", value: "recover" }
            ].map((item) => {
              const isActive = mode === item.value;

              return (
                <Pressable accessibilityRole="button"
                  key={item.value}
                  accessibilityLabel={`${item.label} 선택`}
                  accessibilityState={{ selected: isActive }}
                  style={[
                    styles.segmentButton,
                    themed.secondaryButton,
                    isActive && styles.segmentButtonActive,
                    isActive && themed.activeFill
                  ]}
                  onPress={() => {
                    setMode(item.value as AuthMode);
                    setMessage(null);
                  }}
                >
                  <Text
                    selectable={false}
                    numberOfLines={2}
                    style={[
                      styles.segmentText,
                      themed.text,
                      isActive && styles.segmentTextActive,
                      isActive && themed.inverseText
                    ]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.form}>
            <TextInput
              value={email}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              placeholder="이메일"
              accessibilityLabel="로그인 이메일"
              placeholderTextColor={palette.faint}
              style={[styles.input, themed.input]}
              onChangeText={setEmail}
            />
            {mode !== "recover" ? (
              <TextInput
                value={password}
                secureTextEntry
                placeholder="비밀번호 6자리 이상"
                accessibilityLabel="계정 비밀번호"
                placeholderTextColor={palette.faint}
                style={[styles.input, themed.input]}
                onChangeText={setPassword}
              />
            ) : (
              <Text selectable={false} style={[styles.helpText, themed.mutedText]}>
                바디 프레임의 아이디는 이메일입니다. 보안상 가입 여부는 직접 표시하지 않고,
                입력한 이메일로 비밀번호 재설정 메일을 보냅니다.
              </Text>
            )}
            <Pressable accessibilityRole="button"
              disabled={isSubmitting || isAuthLoading}
              accessibilityState={{ disabled: isSubmitting || isAuthLoading }}
              style={[
                styles.primaryButton,
                themed.primaryFill,
                (isSubmitting || isAuthLoading) && styles.disabledButton
              ]}
              onPress={handlePrimaryAuth}
            >
              <Text selectable={false} style={[styles.primaryButtonText, themed.primaryContrastText]}>
                {mode === "signIn"
                  ? "이메일로 로그인"
                  : mode === "signUp"
                    ? "인증 메일 받고 가입"
                    : "재설정 메일 보내기"}
              </Text>
            </Pressable>
            <Pressable accessibilityRole="button"
              disabled={isSubmitting || isAuthLoading || isGoogleSubmitting}
              accessibilityState={{ disabled: isSubmitting || isAuthLoading || isGoogleSubmitting }}
              style={[
                styles.secondaryButton,
                themed.secondaryButton,
                (isSubmitting || isAuthLoading || isGoogleSubmitting) && styles.disabledButton
              ]}
              onPress={handleGoogleSignIn}
            >
              <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                {isGoogleSubmitting ? "Google 로그인 중" : "Google로 계속하기"}
              </Text>
            </Pressable>
          </View>
        </SectionBlock>
      ) : null}

      {isFirebaseReady && isLoggedIn ? (
        <>
          <SectionBlock title="내 정보">
            <View style={[styles.profilePanel, themed.panel]}>
              <View style={styles.profileHeader}>
                <View style={styles.avatar}>
                  <Text selectable={false} style={styles.avatarText}>
                    {(user?.displayName ?? user?.email ?? "계정").slice(0, 1).toUpperCase()}
                  </Text>
                </View>
                <View style={styles.profileCopy}>
                  <Text selectable={false} style={[styles.profileName, themed.text]}>
                    {user?.displayName || "이름 없음"}
                  </Text>
                  <Text selectable={false} style={[styles.profileEmail, themed.mutedText]}>
                    {accountEmail}
                  </Text>
                </View>
              </View>
              <View style={styles.statusRow}>
                <StatusBadge label={hasFullAccess ? "인증 완료" : "인증 대기"} active={hasFullAccess} />
                <StatusBadge label={providerText} active />
              </View>
              {!hasFullAccess ? (
                <View style={styles.verifyPanel}>
                  <Text selectable={false} style={[styles.helpText, themed.mutedText]}>
                    이메일 인증과 유료 구독이 완료되면 워터마크 제거와 클라우드 백업을 사용할 수 있습니다.
                  </Text>
                  <View style={styles.inlineActions}>
                    <Pressable accessibilityRole="button"
                      disabled={isSubmitting}
                      style={[styles.secondaryButton, themed.secondaryButton]}
                      onPress={() =>
                        runAuthAction(
                          sendVerificationEmail,
                          "인증 메일을 다시 보냈습니다. 메일함을 확인해 주세요."
                        )
                      }
                    >
                      <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                        인증 메일 재발송
                      </Text>
                    </Pressable>
                    <Pressable accessibilityRole="button"
                      disabled={isSubmitting}
                      style={[styles.secondaryButton, themed.secondaryButton]}
                      onPress={() =>
                        runAuthAction(refreshUser, "인증 상태를 새로 확인했습니다.")
                      }
                    >
                      <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                        상태 새로고침
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}
              <View style={styles.form}>
                <Pressable accessibilityRole="button"
                  disabled={isSubmitting}
                  style={[styles.secondaryButton, themed.secondaryButton, isSubmitting && styles.disabledButton]}
                  onPress={() => Alert.alert("로그아웃할까요?",
                    "기기 기록은 보존됩니다. 다시 보려면 지금 연결된 계정으로 로그인해야 합니다.", [
                      { text: "취소", style: "cancel" },
                      { text: "로그아웃", onPress: () => { void runAuthAction(logOut, "로그아웃했습니다."); } }
                    ])}
                >
                  <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                    로그아웃
                  </Text>
                </Pressable>
                <Pressable accessibilityRole="button"
                  style={[styles.secondaryButton, themed.secondaryButton]}
                  onPress={() => Linking.openURL(PRIVACY_POLICY_URL)}
                >
                  <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                    개인정보처리방침
                  </Text>
                </Pressable>
                <Pressable accessibilityRole="button"
                  style={[styles.secondaryButton, themed.secondaryButton]}
                  onPress={() => Linking.openURL(TERMS_OF_SERVICE_URL)}
                >
                  <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                    이용약관
                  </Text>
                </Pressable>
                <Pressable accessibilityRole="button"
                  style={[styles.secondaryButton, themed.secondaryButton]}
                  onPress={() => setShowDeleteRequestInfo(true)}
                >
                  <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                    계정 및 데이터 삭제 요청
                  </Text>
                </Pressable>
              </View>
            </View>
          </SectionBlock>

          <SectionBlock title="현재 상태">
            <View style={styles.infoList}>
              <InfoRow
                label="현재 플랜"
                value={planEntitlements.label}
              />
              <InfoRow
                label="구독 상태"
                value={subscriptionDisplayName}
              />
              <InfoRow
                label="현재 프로젝트"
                value={currentProjectSummary?.name ?? "프로젝트 없음"}
              />
              <InfoRow
                label="현재 기록"
                value={
                  currentProjectSummary
                    ? `${currentProjectSummary.photoCount} / ${currentProjectSummary.targetPhotoCount}장`
                    : "기록 없음"
                }
              />
              <InfoRow
                label="클라우드 백업"
                value={
                  effectiveStorageMode === "local_only"
                    ? "꺼짐"
                    : planEntitlements.canBackupToCloud
                      ? "켜짐"
                      : "플랜 확인 필요"
                }
              />
              <InfoRow
                label="다음 갱신일"
                value={
                  displaySubscription.expiresAt
                    ? formatDateTime(displaySubscription.expiresAt)
                    : "없음"
                }
              />
            </View>
          </SectionBlock>

          <SectionBlock title="클라우드 백업">
            <View style={[styles.backupSummaryPanel, themed.panel]}>
              <View style={styles.infoList}>
                <InfoRow
                label="백업 권한"
                value={
                  isSubscriptionCheckFailed
                    ? "확인 불가"
                    : planEntitlements.canBackupToCloud
                      ? "사용 가능"
                      : isLoggedIn
                        ? "구독 후 사용 가능"
                        : "로그인 필요"
                  }
                />
                <InfoRow
                  label="백업 데이터"
                  value={`사진 ${backupOverview.photoCount}장 / 영상 ${backupOverview.videoCount}개`}
                />
                <InfoRow
                  label="현재 백업 이미지 용량"
                  value={formatImageBackupSize(backupOverview.imageBackupBytes)}
                />
                <InfoRow
                  label="마지막 백업"
                  value={backupOverview.backedUpAt ? formatDateTime(backupOverview.backedUpAt) : "기록 없음"}
                />
                <InfoRow
                  label="삭제 방식"
                  value="설정에서 직접 요청"
                />
              </View>
              <Text selectable={false} style={[styles.helpText, themed.mutedText]}>
                아래 백업 슬롯에서 프로젝트별로 백업을 시작하거나 중지할 수 있습니다. 구독 기간이 끝나면 새 백업은 중단됩니다. 기존 백업 데이터 삭제는 설정에서 직접 요청할 수 있습니다.
              </Text>
              <Pressable accessibilityRole="button"
                disabled={isBackupRestoreSubmitting || !isLoggedIn}
                style={[
                  styles.secondaryButton,
                  themed.secondaryButton,
                  (isBackupRestoreSubmitting || !isLoggedIn) && styles.disabledButton
                ]}
                onPress={confirmCloudRestore}
              >
                <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                  백업 데이터 불러오기
                </Text>
              </Pressable>
              <Text style={[styles.helpText, themed.mutedText]}>
                목록 복원 후 아래에서 백업 파일을 앱 보관함에 저장하세요. 기기 앨범에는 추가되지 않습니다.
              </Text>
              <Pressable accessibilityRole="button" disabled={isBackupRestoreSubmitting}
                onPress={() => void offerDownload()}
                style={[styles.secondaryButton, themed.secondaryButton, isBackupRestoreSubmitting && styles.disabledButton]}>
                <Text style={[styles.secondaryButtonText, themed.text]}>백업 파일 내려받기</Text>
              </Pressable>
            </View>
          </SectionBlock>

          <View onLayout={anchor("backup")}>
          <CloudBackupProjectSlotsSection
            user={user}
            maxSlots={planEntitlements.maxCloudBackupProjects}
            maxPhotosPerProject={planEntitlements.maxCloudPhotosPerProject}
            backupStorageBytes={planEntitlements.backupStorageBytes}
            onBackupChanged={refreshProjectStatuses}
          />
          </View>
          {user ? (
            <ProjectCloudStatusCards
              statuses={projectStatuses}
              loading={projectStatusBusy}
              error={projectStatusError}
              disabled={isBackupRestoreSubmitting}
              colors={palette}
              formatBytes={formatImageBackupSize}
              onRefresh={() => void refreshProjectStatuses()}
              onRetry={(projectId) => void retryProjectBackup(projectId)}
              onRestore={(projectId) => Alert.alert(
                "프로젝트를 복원할까요?",
                "이 프로젝트에 없는 백업 항목과 수치 기록을 불러옵니다. 사진과 영상은 목록 복원 후 따로 내려받을 수 있습니다.",
                [
                  { text: "취소", style: "cancel" },
                  { text: "복원", onPress: () => void restoreBackupData(projectId) }
                ]
              )}
            />
          ) : null}

          <View onLayout={anchor("billing")}>
          <SectionBlock title="플랜 및 결제">
            <View style={[styles.planCard, themed.panelStrong]}>
              <View style={styles.planHeader}>
                <View style={styles.planCopy}>
                  <Text selectable={false} style={[styles.planTitle, themed.text]}>
                    로그인 혜택
                  </Text>
                  <Text selectable={false} style={[styles.planPrice, themed.text]}>
                    무료
                  </Text>
                </View>
                <StatusBadge label={isLoggedIn ? "사용 중" : "로그인 필요"} active={isLoggedIn} />
              </View>
              <View style={styles.benefitList}>
                {signedInBenefits.map((benefit) => (
                  <Text key={benefit} selectable style={[styles.benefitText, themed.mutedText]}>
                    {benefit}
                  </Text>
                ))}
              </View>
            </View>

            {isLoggedIn && (productLoadError || billingMessage) ? (
              <Text selectable={false} style={[styles.helpText, themed.mutedText]}>
                {productLoadError || billingMessage}
              </Text>
            ) : null}
            {isLoggedIn && productLoadError ? (
              <Pressable
                accessibilityRole="button"
                disabled={isLoadingProducts || !billingConnected}
                style={[styles.secondaryButton, themed.secondaryButton, (isLoadingProducts || !billingConnected) && styles.disabledButton]}
                onPress={() => void reloadProducts()}
              >
                <Text style={[styles.secondaryButtonText, themed.text]}>상품 다시 불러오기</Text>
              </Pressable>
            ) : null}
            <View style={styles.paymentGrid}>
              {paymentPlans.map((plan) => (
                <Pressable accessibilityRole="button"
                  key={plan.id}
                  accessibilityLabel={`${plan.title} 플랜 자세히 보기`}
                  style={[styles.paymentPlan, themed.panel]}
                  onPress={() => setSelectedPaymentPlan(plan)}
                >
                  <View style={styles.planHeader}>
                    <View style={styles.planCopy}>
                      <Text selectable={false} style={[styles.planTitle, themed.text]}>
                        {plan.title}
                      </Text>
                      <Text selectable={false} style={[styles.planPrice, themed.text]}>
                        {getStorePrice(getPaymentProductId(plan)) ?? "Google Play 가격 확인 중"}
                      </Text>
                      <Text selectable={false} style={[styles.helpText, themed.mutedText]}>
                        월 구독 · 취소 전까지 자동 갱신
                      </Text>
                    </View>
                    <StatusBadge
                      label={getPaymentPlanStatus(plan).label}
                      active={getPaymentPlanStatus(plan).active}
                    />
                  </View>
                  <Text selectable={false} style={[styles.benefitText, themed.mutedText]}>
                    {plan.summary}
                  </Text>
                  <View style={[styles.paymentOpenButton, themed.primaryFill]}>
                    <Text selectable={false} style={[styles.primaryButtonText, themed.primaryContrastText]}>
                      안내 보기
                    </Text>
                  </View>
                </Pressable>
              ))}
            </View>
            {restoreFeedback ? (
              <Text accessibilityLiveRegion="polite" style={[styles.helpText, themed.text]}>
                {restoreFeedback.message}
              </Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              disabled={!billingConnected || isPurchaseRestoring || isSubmitting}
              style={[
                styles.secondaryButton,
                themed.secondaryButton,
                (!billingConnected || isPurchaseRestoring || isSubmitting) &&
                  styles.disabledButton
              ]}
              onPress={() => void handleRestorePurchases()}
            >
              <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                {isPurchaseRestoring ? "구매 복원 중..." : restoreFeedback?.retry ? "구매 복원 다시 시도" : "구매 복원"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="link"
              style={[styles.secondaryButton, themed.secondaryButton]}
              onPress={() => void Linking.openURL(GOOGLE_PLAY_SUBSCRIPTIONS_URL)}
            >
              <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                Google Play 구독 관리
              </Text>
            </Pressable>
            <Text selectable={false} style={[styles.helpText, themed.mutedText]}>
              같은 Google Play 계정의 기존 광고 제거 구매와 활성 구독을 다시 확인합니다.
              월 구독의 변경·취소는 Google Play 정기 결제 화면에서 관리할 수 있습니다.
            </Text>
          </SectionBlock>
          </View>

        </>
      ) : null}

      {message ? (
        <View style={[styles.messagePanel, themed.panel]} accessibilityLiveRegion="polite">
          {isSubmitting ? <ActivityIndicator color={palette.text} /> : null}
          <Text selectable={false} style={[styles.messageText, themed.text]}>
            {message}
          </Text>
        </View>
      ) : null}
      </ScreenShell>
      </KeyboardAvoidingView>
      {downloadDialog}

      <Modal
        animationType="fade"
        transparent
        visible={showDeleteRequestInfo}
        onRequestClose={() => setShowDeleteRequestInfo(false)}
      >
        <View style={[styles.paymentModalBackdrop, modalSafeStyle]}>
          <View style={[styles.paymentModalPanel, themed.panelStrong]} accessibilityViewIsModal>
            <BodyFrameSheetHandle />
            <View style={styles.modalHeader}>
              <View style={styles.planCopy}>
                <Text selectable={false} style={[styles.planTitle, themed.text]}>
                  계정 및 데이터 삭제 요청
                </Text>
                <Text selectable={false} style={[styles.benefitText, themed.mutedText]}>
                  관련 안내 페이지로 이동하시겠습니까?
                </Text>
              </View>
              <Pressable accessibilityRole="button"
                accessibilityLabel="모달 닫기"
                 style={[styles.modalCloseButton, themed.secondaryButton]}
                onPress={() => setShowDeleteRequestInfo(false)}
              >
                <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                  닫기
                </Text>
              </Pressable>
            </View>

            <ScrollView
              style={styles.paymentModalScroll}
              contentContainerStyle={styles.paymentModalBody}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              <Text selectable={false} style={[styles.helpText, themed.mutedText]}>
                백업 데이터는 설정 화면의 클라우드 백업에서 백업 데이터 삭제를 누르면 계정에서 제거됩니다.
              </Text>
              <Text selectable={false} style={[styles.helpText, themed.mutedText]}>
                계정 삭제 요청과 추가 데이터 삭제 안내는 별도 안내 페이지에서 확인하실 수 있습니다.
              </Text>
            </ScrollView>

            <Pressable accessibilityRole="button"
              style={[styles.primaryButton, themed.primaryFill]}
              onPress={openDeleteRequestPage}
            >
              <Text selectable={false} style={[styles.primaryButtonText, themed.primaryContrastText]}>
                안내 페이지로 이동
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal
        animationType="fade"
        transparent
        visible={Boolean(selectedPaymentPlan)}
        onRequestClose={() => setSelectedPaymentPlan(null)}
      >
        <View style={[styles.paymentModalBackdrop, modalSafeStyle]}>
          <View style={[styles.paymentModalPanel, themed.panelStrong]} accessibilityViewIsModal>
            <BodyFrameSheetHandle />
            <View style={styles.modalHeader}>
              <View style={styles.planCopy}>
                <Text selectable={false} style={[styles.planTitle, themed.text]}>
                  {selectedPaymentPlan?.title}
                </Text>
                <Text selectable={false} style={[styles.planPrice, themed.text]}>
                  {selectedPaymentPlan
                    ? getStorePrice(getPaymentProductId(selectedPaymentPlan)) ?? "Google Play 가격 확인 중"
                    : ""}
                </Text>
                <Text selectable={false} style={[styles.benefitText, themed.mutedText]}>
                  {selectedPaymentPlan?.billing}
                </Text>
              </View>
              <Pressable accessibilityRole="button"
                accessibilityLabel="모달 닫기"
                 style={[styles.modalCloseButton, themed.secondaryButton]}
                onPress={() => setSelectedPaymentPlan(null)}
              >
                <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                  닫기
                </Text>
              </Pressable>
            </View>

            <ScrollView
              style={styles.paymentModalScroll}
              contentContainerStyle={styles.paymentModalBody}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              nestedScrollEnabled
            >
            <Text selectable={false} style={[styles.helpText, themed.mutedText]}>
              {selectedPaymentPlan?.summary}
            </Text>
            <Text selectable={false} style={[styles.helpText, themed.mutedText]}>
              {selectedPaymentPlan?.purchaseNotice}
            </Text>

            <View style={styles.benefitList}>
              {selectedPaymentPlan?.benefits.map((benefit) => (
                <Text key={benefit} selectable={false} style={[styles.benefitText, themed.text]}>
                  {benefit}
                </Text>
              ))}
            </View>



            <Pressable
              accessibilityRole="link"
              style={[styles.secondaryButton, themed.secondaryButton]}
              onPress={() => void Linking.openURL(GOOGLE_PLAY_SUBSCRIPTIONS_URL)}
            >
              <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                Google Play에서 구독 관리
              </Text>
            </Pressable>
            <Text selectable={false} style={[styles.helpText, themed.mutedText]}>
              구독을 취소하면 다음 갱신 결제가 중단됩니다. 일반적으로 이미 결제한 기간이 끝날 때까지
              혜택을 이용할 수 있으며, 환불 여부는 Google Play 정책과 적용 법령에 따라 달라질 수 있습니다.
            </Text>

            <View style={styles.form}>
              <Pressable
                accessibilityRole="link"
                style={[styles.secondaryButton, themed.secondaryButton]}
                onPress={() => void Linking.openURL(TERMS_OF_SERVICE_URL)}
              >
                <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                  이용약관
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="link"
                style={[styles.secondaryButton, themed.secondaryButton]}
                onPress={() => void Linking.openURL(PRIVACY_POLICY_URL)}
              >
                <Text selectable={false} style={[styles.secondaryButtonText, themed.text]}>
                  개인정보처리방침
                </Text>
              </Pressable>
            </View>
            </ScrollView>
            <View style={styles.paymentModalAction}>
            <Pressable accessibilityRole="button"
              disabled={isSubmitting || !canSubmitSelectedPlan}
              accessibilityState={{ disabled: isSubmitting || !canSubmitSelectedPlan }}
              style={[
                styles.primaryButton,
                themed.primaryFill,
                (isSubmitting || !canSubmitSelectedPlan) && styles.disabledButton
              ]}
              onPress={handlePaymentPurchase}
            >
              <Text selectable={false} style={[styles.primaryButtonText, themed.primaryContrastText]}>
                {selectedPaymentPlan ? getPaymentActionLabel(selectedPaymentPlan) : "결제하기"}
              </Text>
            </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}
