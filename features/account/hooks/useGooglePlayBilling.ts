import {
  ErrorCode,
  fetchProducts as fetchStoreProducts,
  getAvailablePurchases,
  type ProductSubscription,
  type Purchase,
  useIAP
} from "expo-iap";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform } from "react-native";
import type { User } from "firebase/auth";
import { firebaseAuth } from "@/lib/firebase";

import {
  GOOGLE_PLAY_PRODUCT_IDS,
  GOOGLE_PLAY_SUBSCRIPTION_IDS,
  getGooglePlayStorePrice,
  getGooglePlaySubscriptionOfferToken,
  isGooglePlayProductId,
  verifyGooglePlayPurchase,
  type GooglePlayProductId
} from "@/lib/google-play-billing";

type PendingPurchase = {
  productId: GooglePlayProductId;
  uid: string;
  resolve: () => void;
  reject: (error: unknown) => void;
};

const purchaseTokenFrom = (purchase: Purchase) =>
  typeof purchase.purchaseToken === "string" && purchase.purchaseToken.length > 0
    ? purchase.purchaseToken
    : null;

const assertBillingAccount = (uid: string) => {
  if (firebaseAuth?.currentUser?.uid !== uid) {
    throw new Error("결제 중 계정이 변경되었습니다. 기존 계정에서 다시 시도해 주세요.");
  }
};

export function useGooglePlayBilling({
  user,
  refreshUser
}: {
  user: User | null;
  refreshUser: () => Promise<void>;
}) {
  const [isRestoring, setIsRestoring] = useState(false);
  const [billingMessage, setBillingMessage] = useState<string | null>(null);
  const [subscriptions, setSubscriptions] = useState<ProductSubscription[]>([]);
  const [productLoadError, setProductLoadError] = useState<string | null>(null);
  const [isLoadingProducts, setIsLoadingProducts] = useState(false);
  const productQueryVersionRef = useRef(0);
  const pendingPurchaseRef = useRef<PendingPurchase | null>(null);
  const billingOperationRef = useRef(false);
  const finishTransactionRef = useRef<
    ((args: { purchase: Purchase; isConsumable?: boolean }) => Promise<void>) | null
  >(null);

  const processVerifiedPurchase = useCallback(
    async (purchase: Purchase, expectedUid = user?.uid, restoring = false) => {
      if (!expectedUid || !isGooglePlayProductId(purchase.productId)) {
        return false;
      }

      assertBillingAccount(expectedUid);
      const purchaseToken = purchaseTokenFrom(purchase);
      if (!purchaseToken) {
        throw new Error("Google Play 구매 토큰을 확인할 수 없습니다.");
      }

      const verification = await verifyGooglePlayPurchase({
        productId: purchase.productId,
        purchaseToken
      });

      assertBillingAccount(expectedUid);
      if (restoring && verification.verified && verification.productId === purchase.productId &&
          !verification.active && (verification.status === "inactive" || verification.status === "expired")) {
        return false;
      }
      if (!verification.verified || !verification.active || verification.productId !== purchase.productId) {
        throw new Error(
          verification.status === "expired"
            ? "만료된 구매입니다."
            : "Google Play에서 아직 결제가 완료되지 않았습니다."
        );
      }

      await finishTransactionRef.current?.({
        purchase,
        isConsumable: false
      });
      assertBillingAccount(expectedUid);
      if (!restoring) await refreshUser();
      return true;
    },
    [refreshUser, user?.uid]
  );

  const {
    connected,
    requestPurchase,
    finishTransaction
  } = useIAP({
    onPurchaseSuccess: (purchase) => {
      void (async () => {
        const pending = pendingPurchaseRef.current;
        const matched = pending?.productId === purchase.productId ? pending : null;
        try {
          const verified = await processVerifiedPurchase(purchase, matched?.uid);
          if (matched && pendingPurchaseRef.current === matched) {
            if (!verified) throw new Error("구매를 확인하지 못했습니다.");
            pendingPurchaseRef.current = null;
            matched.resolve();
          }
        } catch (error) {
          if (matched && pendingPurchaseRef.current === matched) {
            pendingPurchaseRef.current = null;
            matched.reject(error);
          }
          setBillingMessage(
            error instanceof Error ? error.message : "구매를 검증하지 못했습니다."
          );
        }
      })();
    },
    onPurchaseError: (error) => {
      const pending = pendingPurchaseRef.current;
      if (pending) {
        pendingPurchaseRef.current = null;
        pending.reject(error);
      }

      if (error.code !== ErrorCode.UserCancelled) {
        setBillingMessage(error.message || "Google Play 결제를 완료하지 못했습니다.");
      }
    },
    onError: (error) => {
      setBillingMessage(error.message);
    }
  });

  useEffect(() => {
    finishTransactionRef.current = finishTransaction;
  }, [finishTransaction]);

  const reloadProducts = useCallback(async () => {
    if (!user || !connected || Platform.OS !== "android") return;
    const version = ++productQueryVersionRef.current;
    setIsLoadingProducts(true);
    setProductLoadError(null);
    // Use the promise API so expected store availability errors are handled here,
    // instead of useIAP's fetch wrapper also reporting them as console errors.
    const [recurring] = await Promise.allSettled([
      fetchStoreProducts({ skus: [...GOOGLE_PLAY_SUBSCRIPTION_IDS], type: "subs" })
    ]);
    if (version !== productQueryVersionRef.current) return;
    setSubscriptions(recurring.status === "fulfilled" ? (recurring.value ?? []) as ProductSubscription[] : []);
    if (recurring.status === "rejected" || !recurring.value?.length) {
      setProductLoadError("Google Play 상품 정보를 불러오지 못했습니다. 로그인과 무료 기능은 계속 사용할 수 있습니다. 잠시 후 다시 시도해주세요.");
    }
    setIsLoadingProducts(false);
  }, [connected, user]);

  useEffect(() => {
    const queryVersion = productQueryVersionRef;
    setSubscriptions([]);
    setProductLoadError(null);
    setBillingMessage(null);
    setIsLoadingProducts(false);
    void reloadProducts();
    return () => { queryVersion.current++; };
  }, [reloadProducts]);

  const subscriptionsById = useMemo(
    () =>
      new Map(
        subscriptions.map((subscription) => [
          subscription.id,
          subscription as ProductSubscription
        ])
      ),
    [subscriptions]
  );

  const purchaseProduct = useCallback(
    async (productId: GooglePlayProductId) => {
      if (Platform.OS !== "android") {
        throw new Error("Google Play 결제는 Android 앱에서만 사용할 수 있습니다.");
      }
      if (productId === "ad_remove") {
        throw new Error("광고 제거 상품의 신규 판매가 종료되었습니다. 기존 구매는 구매 복원으로 이용할 수 있습니다.");
      }
      if (!user) {
        throw new Error("로그인 후 결제할 수 있습니다.");
      }
      if (!connected) {
        throw new Error("Google Play 결제 서비스에 연결 중입니다. 잠시 후 다시 시도해 주세요.");
      }
      if (pendingPurchaseRef.current || billingOperationRef.current) {
        throw new Error("이미 진행 중인 결제 또는 구매 복원이 있습니다.");
      }

      assertBillingAccount(user.uid);
      billingOperationRef.current = true;
      try {
      const availablePurchases = await getAvailablePurchases({
        includeSuspendedAndroid: false
      });
      assertBillingAccount(user.uid);
      const subscriptionProductIds = new Set<string>(GOOGLE_PLAY_SUBSCRIPTION_IDS);
      const currentSubscriptionPurchase = availablePurchases.find(
        (purchase) =>
          purchase.productId !== productId &&
          subscriptionProductIds.has(purchase.productId) &&
          purchase.purchaseState === "purchased" &&
          Boolean(purchase.purchaseToken)
      ) ?? null;

      const subscription = subscriptionsById.get(productId);
      const offerToken = getGooglePlaySubscriptionOfferToken(subscription);
      if (!offerToken) {
        throw new Error("Google Play 구독 상품의 구매 옵션을 찾지 못했습니다.");
      }

      if (currentSubscriptionPurchase?.purchaseToken) {
        const confirmed = await new Promise<boolean>((resolve) => {
          Alert.alert(
            "구독 플랜 변경",
            "결제가 완료되면 새 플랜의 기능과 클라우드 백업 한도가 즉시 적용됩니다. 낮은 플랜으로 변경할 때도 동일합니다. 남은 결제 금액은 새 플랜의 이용 기간으로 환산되며 다음 결제일이 달라질 수 있습니다. 정확한 금액과 결제일은 다음 Google Play 화면에서 확인해 주세요.",
            [
              { text: "취소", style: "cancel", onPress: () => resolve(false) },
              { text: "변경 계속", onPress: () => resolve(true) }
            ],
            { cancelable: true, onDismiss: () => resolve(false) }
          );
        });
        if (!confirmed) {
          throw new Error("구독 변경을 취소했습니다.");
        }
        assertBillingAccount(user.uid);
        if (!isGooglePlayProductId(currentSubscriptionPurchase.productId)) {
          throw new Error("기존 구독 상품을 확인할 수 없습니다.");
        }
        const previous = await verifyGooglePlayPurchase({
          productId: currentSubscriptionPurchase.productId,
          purchaseToken: currentSubscriptionPurchase.purchaseToken
        });
        assertBillingAccount(user.uid);
        if (!previous.verified || !previous.active || previous.productId !== currentSubscriptionPurchase.productId) {
          throw new Error("기존 구독의 소유권과 이용 상태를 확인할 수 없습니다. 기존 계정에서 구매 복원 후 다시 시도해 주세요.");
        }
      }

      assertBillingAccount(user.uid);
      const request = {
        type: "subs" as const,
        request: {
          google: {
            skus: [productId],
            subscriptionOffers: [{ sku: productId, offerToken }],
            obfuscatedAccountId: user.uid,
            ...(currentSubscriptionPurchase?.purchaseToken
              ? {
                  purchaseToken: currentSubscriptionPurchase.purchaseToken,
                  subscriptionProductReplacementParams: {
                    oldProductId: currentSubscriptionPurchase.productId,
                    replacementMode: "with-time-proration" as const
                  }
                }
              : {})
          }
        }
      };

      setBillingMessage(null);
      await new Promise<void>((resolve, reject) => {
        const pending = { productId, uid: user.uid, resolve, reject };
        pendingPurchaseRef.current = pending;
        void requestPurchase(request).catch((error) => {
          if (pendingPurchaseRef.current === pending) {
            pendingPurchaseRef.current = null;
          }
          reject(error);
        });
      });
      } finally {
        billingOperationRef.current = false;
      }
    },
    [connected, requestPurchase, subscriptionsById, user]
  );

  const restorePurchases = useCallback(async () => {
    if (Platform.OS !== "android") {
      throw new Error("Google Play 구매 복원은 Android 앱에서만 사용할 수 있습니다.");
    }
    if (!user) {
      throw new Error("로그인 후 구매를 복원할 수 있습니다.");
    }
    if (!connected) {
      throw new Error("Google Play 결제 서비스에 연결 중입니다.");
    }

    if (pendingPurchaseRef.current || billingOperationRef.current) {
      throw new Error("이미 진행 중인 결제 또는 구매 복원이 있습니다.");
    }
    assertBillingAccount(user.uid);
    billingOperationRef.current = true;
    setIsRestoring(true);
    setBillingMessage(null);
    try {
      const purchases = await getAvailablePurchases({
        includeSuspendedAndroid: true
      });
      assertBillingAccount(user.uid);
      let restoredCount = 0;
      let inactiveCount = 0;
      let failedCount = 0;

      for (const purchase of purchases) {
        if (!isGooglePlayProductId(purchase.productId)) {
          continue;
        }

        assertBillingAccount(user.uid);
        try {
          if (await processVerifiedPurchase(purchase, user.uid, true)) {
            restoredCount += 1;
          } else {
            inactiveCount += 1;
          }
        } catch {
          // A failed verification is not evidence that the purchase expired.
          assertBillingAccount(user.uid);
          failedCount += 1;
        }
      }

      assertBillingAccount(user.uid);
      const refreshFailed = await refreshUser().then(() => false, () => true);
      assertBillingAccount(user.uid);
      return { restoredCount, inactiveCount, failedCount, refreshFailed };
    } finally {
      billingOperationRef.current = false;
      setIsRestoring(false);
    }
  }, [connected, processVerifiedPurchase, refreshUser, user]);

  const getStorePrice = useCallback(
    (productId: GooglePlayProductId) =>
      getGooglePlayStorePrice({
        productId,
        products: [],
        subscriptions
      }),
    [subscriptions]
  );

  return {
    connected,
    billingMessage,
    productLoadError,
    isLoadingProducts,
    reloadProducts,
    isRestoring,
    purchaseProduct,
    restorePurchases,
    getStorePrice,
    knownProductIds: GOOGLE_PLAY_PRODUCT_IDS
  };
}
