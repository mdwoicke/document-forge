/**
 * A day as "Wednesday, 20 January 2027". Put together here because the comma after the weekday depends on the Node
 * version (22.6 leaves it out), and the pack's PDF splits the text on it.
 */
export function longDay(d: Date): string {
  const part = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
  return `${part({ weekday: 'long' })}, ${part({ day: 'numeric', month: 'long', year: 'numeric' })}`;
}
