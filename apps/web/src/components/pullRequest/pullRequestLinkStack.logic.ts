const MAX_STACK_LAYERS = 12;

/** PR numbers typed bottom to top, as `41, 42 #43`; null when the text is not a list of them. */
export function parseStackNumbers(text: string): ReadonlyArray<number> | null {
  const tokens = text.split(/[\s,]+/u).filter((token) => token !== "");
  const numbers: Array<number> = [];
  for (const token of tokens) {
    const match = /^#?(\d{1,9})$/u.exec(token);
    if (match === null) return null;
    const number = Number(match[1]);
    if (number < 1 || numbers.includes(number)) return null;
    numbers.push(number);
  }
  return numbers.length >= 2 && numbers.length <= MAX_STACK_LAYERS ? numbers : null;
}
