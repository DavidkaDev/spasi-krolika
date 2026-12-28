export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const rules = new Intl.PluralRules('ru');

/** plural(3, 'ряд', 'ряда', 'рядов') → «3 ряда» */
export function plural(n: number, one: string, few: string, many: string) {
  const form = rules.select(n);
  return `${n} ${form === 'one' ? one : form === 'few' ? few : many}`;
}

export const carrots = (n: number) => plural(n, 'морковка', 'морковки', 'морковок');
export const rows = (n: number) => plural(n, 'ряд', 'ряда', 'рядов');
