export function validAntigravityLoginCode(code: unknown): code is string {
  return typeof code === 'string' && code.length > 0 && code.length <= 2048 && /^[\x21-\x7e]+$/.test(code);
}
