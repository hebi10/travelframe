import { useEffect } from "react";
import { AppState } from "react-native";

import { useAuth } from "@/lib/auth-context";
import { flushProjectCloudSync, prepareProjectCloudSync } from "@/lib/project-cloud-sync";
import { subscribeProjectCloudSync } from "@/lib/project-cloud-sync-queue";

export function ProjectCloudSyncBridge() {
  const { user, subscription, subscriptionStatus, isAuthLoading } = useAuth();

  useEffect(() => {
    if (!user || isAuthLoading || subscriptionStatus !== "verified") {
      return;
    }

    let mounted = true;
    let needsPreparation = true;
    let preparing = false;
    const flush = () => {
      if (!mounted || AppState.currentState !== "active") return;
      if (preparing) return;
      if (needsPreparation) {
        preparing = true;
        void prepareProjectCloudSync({ user, subscription })
          .then(() => { needsPreparation = false; })
          .catch(() => undefined)
          .finally(() => {
            preparing = false;
            if (mounted && AppState.currentState === "active") {
              void flushProjectCloudSync({ user, subscription }).catch(() => undefined);
            }
          });
        return;
      }
      void flushProjectCloudSync({ user, subscription }).catch(() => undefined);
    };

    const unsubscribe = subscribeProjectCloudSync(flush);
    const appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") flush();
    });
    const interval = setInterval(flush, 60_000);

    flush();

    return () => {
      mounted = false;
      unsubscribe();
      appStateSubscription.remove();
      clearInterval(interval);
    };
  }, [user, subscription, subscriptionStatus, isAuthLoading]);

  return null;
}
