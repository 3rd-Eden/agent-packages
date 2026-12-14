/** npm masks token and URL credentials before it displays text. */
declare module '@npmcli/redact' {
  export function redactLog(text: string): string;
}
