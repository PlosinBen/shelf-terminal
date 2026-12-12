export function firstNonEmptyLine(content: string): string {
  return content.split('\n').map(line => line.trim()).find(Boolean) ?? '';
}
