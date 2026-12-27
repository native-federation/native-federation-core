export const quotedList = (items: readonly string[]): string =>
  items.map(item => `'${item}'`).join(', ');

export function formatList(items: string[], max: number): string {
  const shown = quotedList(items.slice(0, max));
  return items.length > max ? `${shown} and ${items.length - max} more` : shown;
}
