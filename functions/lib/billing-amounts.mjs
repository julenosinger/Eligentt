import { ethers } from 'ethers';

// Old clients send JSON numbers, including e.g. 1e-8. Never round excess
// digits to an adjacent atomic unit. Large values require decimal strings.
export function units(value, decimals) {
  let text = value;
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    text = String(value);
    if (text.includes('e-')) {
      const [digits, scale] = text.split('e-');
      if (+scale > decimals) throw new RangeError('Amount too small');
      text = '0.' + '0'.repeat(+scale-1) + digits.replace('.', '');
    }
  }
  if (typeof text !== 'string' || !/^\d+(\.\d+)?$/.test(text) ||
      (text.split('.')[1] || '').length > decimals) throw new RangeError('Invalid amount');
  const raw = ethers.parseUnits(text, decimals);
  if (raw > ethers.MaxUint256 || (typeof value === 'number' && raw > BigInt(Number.MAX_SAFE_INTEGER)))
    throw new RangeError('Amount out of range');
  return raw;
}

export function decimal(raw, decimals) {
  if (raw > ethers.MaxUint256) throw new RangeError('Total out of range');
  const exact = ethers.formatUnits(raw, decimals);
  const n = Number(exact);
  return raw <= BigInt(Number.MAX_SAFE_INTEGER) && !String(n).includes('e') &&
    ethers.parseUnits(String(n), decimals) === raw ? n : exact;
}

export function digest(fields) {
  return ethers.id(JSON.stringify(fields));
}
