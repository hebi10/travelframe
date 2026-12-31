type CameraExposureController = {
  setExposureBias: (exposure: number) => Promise<void>;
};

const isCameraOperationCanceled = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  return /CameraControl\$OperationCanceledException\b/.test(message);
};

/** Owns exposure promises independently of VisionCamera's unhandled exposure prop updater. */
export function createCameraExposureSession(
  onError: (error: unknown, currentExposure: number | undefined) => void,
  onApplied?: () => void
) {
  let controller: CameraExposureController | undefined;
  let desiredExposure: number | undefined;
  let appliedExposure: number | undefined;
  let pendingExposure: number | undefined;
  let generation = 0;

  const applyExposure = () => {
    if (!controller || desiredExposure === undefined ||
        pendingExposure === desiredExposure || appliedExposure === desiredExposure) {
      return;
    }

    const requestController = controller;
    const requestGeneration = ++generation;
    const requestExposure = desiredExposure;
    // A newer request can supersede a pending change back to the last applied value.
    appliedExposure = undefined;
    pendingExposure = requestExposure;
    const isCurrent = () => requestGeneration === generation && requestController === controller;
    const handleSuccess = () => {
      if (!isCurrent()) return;
      pendingExposure = undefined;
      appliedExposure = requestExposure;
      onApplied?.();
    };
    const handleError = (error: unknown) => {
      // CameraX replaces in-flight exposure operations when exposure or the session changes.
      if (!isCurrent()) {
        if (!isCameraOperationCanceled(error)) onError(error, undefined);
        return;
      }
      pendingExposure = undefined;
      onError(error, requestExposure);
    };

    try {
      void requestController.setExposureBias(requestExposure).then(handleSuccess, handleError);
    } catch (error) {
      handleError(error);
    }
  };

  return {
    start(nextController: CameraExposureController) {
      if (controller === nextController) {
        return;
      }
      generation += 1;
      controller = nextController;
      appliedExposure = undefined;
      pendingExposure = undefined;
      applyExposure();
    },
    stop() {
      generation += 1;
      controller = undefined;
      appliedExposure = undefined;
      pendingExposure = undefined;
    },
    setExposureBias(exposure: number) {
      desiredExposure = exposure;
      applyExposure();
    }
  };
}
