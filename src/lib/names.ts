/**
 * Name handling. A name is a display label, never an identity: two people
 * may share a name and are then told apart by a nickname.
 */

const ARABIC_MARKS = /[ؐ-ًؚ-ٰٟۖ-ۭ]/g; // harakat, tanween, etc.
const TATWEEL = /ـ/g;

/**
 * Comparison key: case-folded, accents and Arabic diacritics removed, alef /
 * yaa / taa-marbuta variants unified, whitespace collapsed.
 *   "Rami Haddad" ≡ "rámi  HADDAD";  "أحمد" ≡ "احمد"
 */
export function nameKey(first: string, last = ""): string {
  return `${first} ${last}`
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // Latin combining accents
    .replace(ARABIC_MARKS, "")
    .replace(TATWEEL, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .toLocaleLowerCase("en")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanName(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export function displayName(first: string, last = "", nickname = ""): string {
  const base = cleanName(`${first} ${last}`);
  return nickname.trim() ? `${base} (${cleanName(nickname)})` : base;
}

/**
 * Split a pasted list ("Maya Khoury\nOmar\n- Lina Haddad, Karim") into
 * first/last names. The first word is the first name, the rest the last name.
 */
export function parseNameList(text: string): { first: string; last: string }[] {
  return text
    .split(/[\n,;]+/)
    .map((s) => cleanName(s.replace(/^[\s\-•*\d.)]+/, "")))
    .filter((s) => s.length > 0)
    .map((s) => {
      const [first, ...rest] = s.split(" ");
      return { first, last: rest.join(" ") };
    });
}

/**
 * Receipt item names as people say them: "SPANISH LATTE REGULA" (as scanned)
 * → "Spanish Latte Regula". Mixed-case and Arabic names are left alone.
 */
export function itemName(s: string): string {
  return s === s.toUpperCase() && /[A-Z]{3}/.test(s)
    ? s.toLowerCase().replace(/(^|[\s(/-])(\p{L})/gu, (_m, p: string, c: string) => p + c.toUpperCase())
    : s;
}

/** Best guess of an item's category from its name (scanned receipts have none). */
export function guessCategory(name: string): "food" | "drink" | "shisha" | "dessert" | "other" {
  const n = name.toLowerCase();
  // English words match whole words only ("tea" must not match "steak"); Arabic by substring.
  const has = (words: string, arabic: string) => new RegExp(`\\b(${words})\\b`).test(n) || new RegExp(arabic).test(n);
  if (has("shisha|argil+eh|arguil+eh|nargil[a-z]*|narguil[a-z]*|hookah", "أرجيلة|اركيلة|نرجيلة")) return "shisha";
  if (has("cakes?|desserts?|ice ?cream|gelato|tiramisu|cheesecake|brownies?|crepes?|waffles?|knefeh|kunafa|kanafeh|halaw[a-z]*|sweets?", "كيك|حلو|كنافة"))
    return "dessert";
  if (
    has(
      "coffee|latte|espresso|americano|cappuccino|mocha|macchiato|flat white|teas?|juices?|lemonade|limonada|water|soda|coke|cola|pepsi|7up|sprite|beers?|almaza|wine|arak|vodka|whisk(e)?y|gin|rum|cocktails?|mojito|smoothie|milkshake|shake|frappe|frappuccino|ayran|laban",
      "قهوة|شاي|عصير|ليموناضة|بيرة|عرق|مياه",
    )
  )
    return "drink";
  return "food";
}
