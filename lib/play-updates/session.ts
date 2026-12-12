export type PlayUpdateState = 'none' | 'available' | 'store' | 'downloading' | 'ready';
type Offer = 'available' | 'store';
type Retry = 'retryUpdate' | 'retryInstall';
export type PlayUpdatePrompt = Offer | 'ready' | Retry;
export type PlayUpdateAction = 'update' | 'store' | 'install';
type Confirmation = { readonly action: PlayUpdateAction };

export function isCameraUpdateReady(camera: {
  path: string;
  permission: boolean;
  focused: boolean;
  ready: boolean;
  authLoading: boolean;
  modalOpen: boolean;
  guideBlocking: boolean;
  capturing: boolean;
  saving: boolean;
  countdown: number | null;
  adjusting: boolean;
}) {
  return camera.path === '/camera' && camera.permission && camera.focused && camera.ready &&
    !camera.authLoading && !camera.modalOpen && !camera.guideBlocking && !camera.capturing && !camera.saving &&
    camera.countdown === null && !camera.adjusting;
}

export function createPlayUpdateSession() {
  let shownOffer = false;
  let dismissedReady = false;
  let retry: Retry | null = null;
  let current: PlayUpdatePrompt | null = null;
  let pending: Confirmation | null = null;

  return {
    update(state: PlayUpdateState, safe: boolean): PlayUpdatePrompt | null {
      const wasShowingOffer = current === 'available' || current === 'store';
      current = null;
      if (state === 'downloading') retry = null;
      if (!safe) {
        pending = null;
        return null;
      }
      if (state === 'ready' && !dismissedReady) {
        current = retry === 'retryInstall' ? retry : 'ready';
      } else if (retry === 'retryUpdate' && state !== 'downloading' && state !== 'ready') {
        current = retry;
      } else if ((state === 'available' || state === 'store') && (!shownOffer || wasShowingOffer)) {
        shownOffer = true;
        current = state;
      }
      return current;
    },
    dismiss() {
      if (current === 'ready' || current === 'retryInstall') dismissedReady = true;
      retry = null;
      current = null;
      pending = null;
    },
    beginConfirmation(safe: boolean): Confirmation | null {
      if (!safe || current === null || pending !== null) return null;
      const installing = current === 'ready' || current === 'retryInstall';
      pending = { action: installing ? 'install' : current === 'store' ? 'store' : 'update' };
      return pending;
    },
    cancelConfirmation() {
      pending = null;
    },
    finishConfirmation(attempt: Confirmation, safe: boolean): PlayUpdateAction | null {
      if (pending !== attempt) return null;
      pending = null;
      current = null;
      if (!safe) return null;
      retry = null;
      return attempt.action;
    },
    fail(action: PlayUpdateAction) {
      retry = action === 'install' ? 'retryInstall' : 'retryUpdate';
    },
    installationStarted() {
      dismissedReady = true;
      retry = null;
    },
  };
}
