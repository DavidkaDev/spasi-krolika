/**
 * Реклама за награду. Рекламная сеть ещё не подключена, поэтому здесь своё окно:
 * оно приглашает рекламодателей написать Давиду (номер стоит в index.html).
 * Чтобы включить настоящую рекламу, замените тело showRewardedAd вызовом SDK сети.
 */
const SECONDS = 5;
/** В общем мире сервер ждёт 90 секунд; возвращаем кролика раньше, даже если игрок ушёл в чат. */
const LONGEST = 75;

/** true: реклама показана, награда положена. false: игрок закрыл её раньше. */
export function showRewardedAd(): Promise<boolean> {
  const $ = (id: string) => document.getElementById(id)!;
  const dialog = $('ad') as HTMLDialogElement;
  const back = $('ad-back');
  const close = $('ad-close');

  return new Promise((resolve) => {
    const startedAt = performance.now();
    let ready = false;
    const tick = () => {
      const passed = (performance.now() - startedAt) / 1000;
      if (passed >= LONGEST) return finish(true);
      const seconds = Math.max(0, Math.ceil(SECONDS - passed));
      $('ad-left').textContent = String(seconds);
      if (ready || seconds > 0) return;
      ready = true;
      $('ad-wait').hidden = close.hidden = true;
      back.hidden = false;
    };
    const finish = (watched: boolean) => {
      clearInterval(timer);
      back.removeEventListener('click', accept);
      close.removeEventListener('click', dismiss);
      dialog.removeEventListener('cancel', cancel);
      dialog.close();
      resolve(watched);
    };
    const accept = () => finish(true);
    const dismiss = () => finish(false);
    // Esc после отсчёта возвращает кролика: награда уже заработана.
    const cancel = (e: Event) => {
      e.preventDefault();
      finish(ready);
    };

    $('ad-wait').hidden = close.hidden = false;
    back.hidden = true;
    const timer = setInterval(tick, 200);
    back.addEventListener('click', accept);
    close.addEventListener('click', dismiss);
    dialog.addEventListener('cancel', cancel);
    tick();
    dialog.showModal();
  });
}
