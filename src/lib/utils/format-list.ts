export const quotedList = (items: readonly string[]): string =>
  items.map(item => `'${item}'`).join(', ');

// Quotes the first `max` items and counts the rest, so a long list cannot flood a message.
export function formatList(items: string[], max: number): string {
  const shown = quotedList(items.slice(0, max));
  return items.length > max ? `${shown} and ${items.length - max} more` : shown;
}
