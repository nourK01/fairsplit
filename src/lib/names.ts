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
