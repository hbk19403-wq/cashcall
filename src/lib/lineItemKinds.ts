// Tells ingredient lines apart from fees on a vendor invoice.
// Fees (fuel surcharge, delivery, deposits, split-case charges) are real costs, but they are not
// ingredients, so they must not appear in ingredient price-spike alerts.

const FEE_WORDS = [
  /\bsur\s?charges?\b/i, /\bfuel\b/i, /\bfreight\b/i, /\bdelivery\b/i, /\bdrop\s+(fee|charge)\b/i,
  /\bsplit[\s-]?case\b/i, /\b(service|handling|convenience|restocking|late|minimum order)\s+(fee|charge)s?\b/i,
  /\bdeposits?\b/i, /\bcore\s+charge\b/i, /\bbottle\s+(deposit|return)\b/i, /\bpallet\s+(fee|charge)\b/i,
  /\b(sales\s+)?tax\b/i, /\bcrv\b/i, /\benvironmental\s+fee\b/i, /\bcredit\s+card\s+fee\b/i,
];

export function isFeeLine(line: { name?: string | null; is_fee?: boolean | null; category?: string | null }): boolean {
  if (line.is_fee === true) return true;
  if (/^(fee|fees|surcharge|freight|tax|deposit)s?$/i.test((line.category ?? "").trim())) return true;
  const name = line.name ?? "";
  return FEE_WORDS.some(re => re.test(name));
}
