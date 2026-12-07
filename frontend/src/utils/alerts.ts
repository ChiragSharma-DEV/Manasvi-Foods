export function playNotificationChime(kind: 'ready' | 'new_order' = 'ready'): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = kind === 'ready' ? [523.25, 659.25, 783.99] : [440, 587.33];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.11;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.26);
    });
  } catch {
    // Ignore audio context restrictions if user hasn't interacted yet
  }
}

export function triggerDeviceVibration(): void {
  try {
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate([180, 90, 180]);
    }
  } catch {
    // ignore
  }
}

export function notifyBrowserOrderReady(tokenNo: number, canteenName: string): void {
  playNotificationChime('ready');
  triggerDeviceVibration();
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(`${canteenName}: Token #${tokenNo} is READY!`, {
        body: 'Please collect your order from the counter.',
      });
    }
  } catch {
    // ignore
  }
}
