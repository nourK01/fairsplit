/**
 * FairSplit, filmed live at fairsplit-eight.vercel.app on an invented dinner.
 *
 * Prepare:  node film/fixture.mjs        (creates "Ali's 30th", nobody joined)
 * Record:   cd <live-product-film kit> && ./film.sh "<abs path>/film/fairsplit-tour.mjs"
 *
 * What the viewer should come away with: everyone pays only for what they had,
 * the birthday guest pays nothing, shared items are split only after both
 * people agree, and nobody sees a total until the organizer finalizes.
 *
 * Things to know when judging what this film proves:
 * 1. "Switching phones": every guest really joins by tapping their name, which
 *    issues a real session cookie. Between scenes the tour saves and restores
 *    those cookies in one browser instead of using four devices. No identity is
 *    stubbed; the app's own sessions are reused.
 * 2. The demo dinner was created by film/fixture.mjs with invented people and a
 *    typical LBP receipt, through the same database functions the app uses.
 * 3. One presentation rule: the kit's caption card is moved above the app's
 *    bottom action bar so it doesn't cover the buttons being tapped.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const KIT = process.env.FILM_KIT ?? "/Users/macbookpro/Film-Demo/live-product-film";
const { film } = await import(`${KIT}/lib/film.mjs`);
const { chromiumPath } = await import(`${KIT}/lib/chromium.mjs`);

const demo = JSON.parse(readFileSync(fileURLToPath(new URL("./.demo.json", import.meta.url)), "utf8"));
const BASE = process.env.FAIRSPLIT_URL ?? "https://fairsplit-eight.vercel.app";
const GUEST = `/j/${demo.slug}`;

await film(
  {
    out: fileURLToPath(new URL("./raw/", import.meta.url)),
    base: BASE,
    exe: chromiumPath(),
    size: { width: 430, height: 932 },
    scale: 2,
    accentRgb: "37,99,235",
    caption: { accent: "#2563EB", background: "rgba(11,31,58,0.95)", ink: "#FFFFFF", muted: "#C9D4E5" },
  },
  async (s) => {
    const { page } = s;
    const context = page.context();

    // Presentation only: keep the caption card clear of the app's bottom bar.
    await context.addInitScript(() => {
      const style = document.createElement("style");
      style.textContent =
        "#__caption{left:12px!important;right:12px!important;bottom:96px!important;max-width:none!important}";
      const add = () => (document.head || document.documentElement).appendChild(style);
      if (document.documentElement) add();
      else document.addEventListener("DOMContentLoaded", add, { once: true });
    });

    // ---- "phones": each guest's real session, saved after they join
    const phones = {};
    const save = async (who) => (phones[who] = await context.cookies());
    const phone = async (who) => {
      await context.clearCookies();
      if (phones[who]) await context.addCookies(phones[who]);
    };
    const add = (item) => s.tap(s.page.getByRole("button", { name: `Add one ${item}`, exact: true }), 1000);
    const done = () => s.tap(s.role("button", "I'm done ✓"), 2000);

    // ================================================================ intro
    await s.go(GUEST);
    await s.say("FairSplit: split the birthday dinner fairly", "The organizer scanned the receipt and shared one link. Everyone taps their name.");
    await s.pause(2100);

    // ================================================================ 1. the birthday guest
    await s.tap(s.text("Ali Hassan"), 2600);
    await s.say("🎂 Ali is the birthday guest", "They still pick what they had, so the group knows what their dinner cost.");
    await s.pause(1300);
    await add("Mixed Grill");
    await add("Lemonade");
    await s.pause(700);
    await done();
    await s.say("Ali pays nothing", "Their share is split equally among everyone else.");
    await s.pause(2200);
    await s.hush();
    await save("ali");

    // ================================================================ 2. an invitee, only their own items
    await phone("maya");
    await s.go(GUEST);
    await s.say("Now Maya's phone", "An invitee. She taps her name…");
    await s.pause(1000);
    await s.tap(s.text("Maya Khoury"), 2600);
    await s.say("…and picks only what she had", "Prices show in LBP as printed, with dollars right next to them.");
    await s.pause(1100);
    await add("Mixed Grill");
    await add("Fattoush");
    await s.pause(800);
    await done();
    await s.say("No total yet, on purpose", "Totals appear only after the organizer checks shared items, the birthday share and the tip.");
    await s.pause(2500);
    await s.hush();
    await save("maya");

    // ================================================================ 3. sharing an item
    await phone("omar");
    await s.go(GUEST);
    await s.say("Now Omar's phone", "Omar shared the shisha with Lina.");
    await s.pause(1000);
    await s.tap(s.text("Omar Saleh"), 2600);
    await add("Lemonade");
    await add("Burger");
    const shisha = s.page.getByRole("listitem").filter({ hasText: "Shisha" });
    await s.tap(shisha.getByRole("button", { name: "Share with others…" }), 1800);
    await s.tap(s.page.getByRole("dialog").getByText("Lina Haddad", { exact: true }), 1400);
    await s.say("Split two ways", "FairSplit shows each person's part before anything is sent.");
    await s.pause(1700);
    await s.tap(s.role("button", "Send for confirmation"), 2600);
    await s.say("Waiting for Lina", "Nothing is charged to Lina until she says yes.");
    await s.pause(2000);
    await s.hush();
    await done();
    await save("omar");

    await phone("lina");
    await s.go(GUEST);
    await s.say("Now Lina's phone", "She taps her name.");
    await s.pause(800);
    await s.tap(s.text("Lina Haddad"), 2800);
    await s.say("A request is waiting", "Omar says they shared the shisha.");
    await s.pause(1300);
    await s.tap(s.text("1 request needs your answer"), 1800);
    await s.pause(800);
    await s.tap(s.role("button", "Yes, that's right"), 2600);
    await s.page.keyboard.press("Escape");
    await s.pause(800);
    await s.say("Shared and confirmed", "The shisha is now split between Omar and Lina.");
    await s.pause(1800);
    await add("Lemonade");
    await done();
    await s.hush();
    await save("lina");

    // ================================================================ 4. organizer finalizes
    await phone("organizer");
    await s.go(`/o/${demo.outingId}/login#k=${demo.adminKey}`, 3200);
    await s.say("The organizer's dashboard", "Everyone has picked their items. Every unit on the receipt is claimed.");
    await s.pause(2100);
    await s.tap(s.role("link", "Review & finalize"), 3000);
    await s.say("Check, then approve", "Receipt + tip + cake adds up exactly to everyone's bills, in dollars and LBP.");
    await s.pause(1400);
    await s.drift(260, 8);
    await s.pause(1700);
    await s.tap(s.role("button", "Finalize the bill"), 4000);
    await s.say("Finalized", "Now, and only now, everyone sees their final bill.");
    await s.pause(1800);
    await s.hush();

    // ================================================================ 5. the final bills
    await phone("maya");
    await s.go(GUEST);
    await s.say("Maya's final bill", "Her own food, her part of the tip, and her share of Ali's dinner and the cake.");
    await s.pause(1700);
    await s.tap(s.role("button", "See my final bill"), 2400);
    await s.drift(420, 10);
    await s.pause(1800);
    await s.page.keyboard.press("Escape");
    await s.hush();

    await phone("lina");
    await s.go(GUEST);
    await s.say("Lina's final bill", "Including half of the shisha she shared with Omar.");
    await s.pause(1400);
    await s.tap(s.role("button", "See my final bill"), 2400);
    await s.drift(520, 10);
    await s.pause(2100);
    await s.page.keyboard.press("Escape");

    await phone("ali");
    await s.go(GUEST);
    await s.say("And Ali pays nothing", "Everyone paid for what they had, plus a fair share of the birthday.");
    await s.pause(1800);
  },
);
