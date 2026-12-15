export function validateLine(line) {
  if (
    !line ||
    typeof line.sku !== 'string' ||
    !line.sku ||
    !Number.isInteger(line.quantity) ||
    line.quantity < 1
  ) {
    throw new TypeError('A line requires a SKU and positive integer quantity');
  }
  return line;
}
