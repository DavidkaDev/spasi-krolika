/**
 * Реклама за награду. Сейчас здесь заглушка: рекламная сеть ещё не подключена.
 * Чтобы включить настоящую рекламу, замените тело showRewardedAd вызовом SDK сети.
 */
const SECONDS = 5;

/** true: ролик досмотрен, награда положена. false: игрок закрыл рекламу раньше. */
export function showRewardedAd(): Promise<boolean> {
  const dialog = document.getElementById('ad') as HTMLDialogElement;
  const left = document.getElementById('ad-left')!;
  const close = document.getElementById('ad-close')!;

  return new Promise((resolve) => {
    const endsAt = performance.now() + SECONDS * 1000;
    const tick = () => {
      const seconds = Math.ceil((endsAt - performance.now()) / 1000);
      left.textContent = String(Math.max(0, seconds));
      if (seconds <= 0) finish(true);
    };
    const finish = (watched: boolean) => {
      clearInterval(timer);
      close.removeEventListener('click', dismiss);
      dialog.removeEventListener('cancel', dismiss);
      dialog.close();
      resolve(watched);
    };
    const dismiss = () => finish(false);

    const timer = setInterval(tick, 200);
    close.addEventListener('click', dismiss);
    dialog.addEventListener('cancel', dismiss);
    tick();
    dialog.showModal();
  });
}
