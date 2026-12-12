import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  APP_GUIDE_STEPS,
  type AppGuideStep,
  type AppGuideTabKey
} from "@/constants/app-guide-steps";
import {
  markAppGuideIntroSeen,
  shouldShowInitialAppGuide
} from "@/lib/guide-progress";

export function useAppGuide(tabKey: AppGuideTabKey, replaySignal = 0, autoShowFirstRun = true) {
  const steps = useMemo(() => APP_GUIDE_STEPS[tabKey] ?? [], [tabKey]);
  const skipInitialGuideCheck = steps.length <= 0 || tabKey !== "camera" || !autoShowFirstRun;
  const [visible, setVisible] = useState(false);
  const [checkingInitialGuide, setCheckingInitialGuide] = useState(!skipInitialGuideCheck);
  const [stepIndex, setStepIndex] = useState(0);

  useFocusEffect(
    useCallback(() => {
      if (skipInitialGuideCheck) {
        setCheckingInitialGuide(false);
        return;
      }

      let isActive = true;
      setCheckingInitialGuide(true);

      const loadGuide = async () => {
        const shouldShow = await shouldShowInitialAppGuide().catch(() => false);
        if (!isActive) {
          return;
        }

        if (shouldShow) {
          setStepIndex(0);
          setVisible(true);
        }
        setCheckingInitialGuide(false);
      };

      void loadGuide();

      return () => {
        isActive = false;
      };
    }, [skipInitialGuideCheck])
  );

  useEffect(() => {
    if (replaySignal <= 0 || steps.length <= 0) {
      return;
    }

    setStepIndex(0);
    setVisible(true);
  }, [replaySignal, steps.length]);

  const finish = useCallback(async () => {
    setVisible(false);
    await markAppGuideIntroSeen();
  }, []);

  const goBack = useCallback(() => {
    setStepIndex((current) => Math.max(0, current - 1));
  }, []);

  const goNext = useCallback(() => {
    setStepIndex((current) => {
      if (current >= steps.length - 1) {
        void finish();
        return current;
      }

      return current + 1;
    });
  }, [finish, steps.length]);

  const goToStep = useCallback(
    (nextIndex: number) => {
      if (steps.length <= 0) {
        setStepIndex(0);
        return;
      }

      setStepIndex(Math.max(0, Math.min(steps.length - 1, nextIndex)));
    },
    [steps.length]
  );

  return {
    visible,
    blocking: visible || checkingInitialGuide,
    step: steps[stepIndex] as AppGuideStep | undefined,
    stepIndex,
    totalSteps: steps.length,
    canGoBack: stepIndex > 0,
    goBack,
    goToStep,
    goNext,
    skip: finish
  };
}
