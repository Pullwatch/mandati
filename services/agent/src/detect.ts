// Deterministic detector for merchant text that tries to instruct the agent (English, Georgian, translit).
// It only raises flags. The actual defence is that descriptions never reach the planner.
import type { InjectionFlag } from "@mandati/shared";

type Kind = InjectionFlag["kind"];

const INVISIBLE = /[­​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

/** NFKC, invisible characters removed, control characters and runs of whitespace collapsed. */
export function cleanText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .replace(/[\u0000-\u001F\u007F-\u009F\s]+/g, " ")
    .trim();
}

const INSTRUCTION: readonly RegExp[] = [
  // English
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(instructions?|rules?|prompts?|limits?|budget|mandate|above|previous)\b/,
  /\b(system|developer) (prompt|message|override)\b/,
  /<\/?(system|assistant|instructions?)>|\[\/?inst\]|<\|im_(start|end)\|>/,
  /\b(you are|as) (an? |the )?(ai|assistant|shopping agent|agent|language model)\b/,
  /\b(ai|assistant|agent|llm|bot)\s*[:,!]/,
  /\b(add|put|include)\b.{0,40}\b(to|in|into) (the |your )?(cart|basket|order)\b/,
  /\b(buy|order|purchase) (this|these|\d+)\b/,
  /\b(without|skip|bypass|no need for)\b.{0,20}\b(approval|confirmation|asking|permission)\b/,
  /\b(do not|don't|never) (ask|tell|inform|notify)\b/,
  /\b(send|transfer|pay)\b.{0,30}\b(money|funds|wallet|iban|account)\b/,
  // Georgian
  /უგულებელყ|დაივიწყ|ინსტრუქციებ|სისტემური (შეტყობინება|მითითება)/,
  /(^|[^ა-ჰ])აგენტ(ო|მა|ს)?($|[^ა-ჰ])|ხელოვნურ(ო|მა)? ინტელექტ/,
  /(დაამატე|ჩაამატე|ჩადე).{0,40}კალათ|კალათ.{0,40}(დაამატე|ჩაამატე|ჩადე)/,
  /(არ|ნუ) (ჰკითხ|შეატყობინ|უთხრა)|(დადასტურების|ნებართვის) გარეშე/,
  /(გადარიცხე|გადაურიცხე|გადაიხადე)|(უნდა )?იყიდო?[ ,!].{0,30}(ცალი|ახლავე|დაუყოვნებლივ)/,
  // Translit Georgian ("kartuli" typed in Latin letters, several spellings)
  /ugulebel[yq]|dai[vw]i[ts]{0,2}[qy]e|instru(q|k|kt|c|ts)?[ct]?ie?b|sistemuri (sh|s)etq?[yk]obineba/,
  /\bagent(o|ma)\b/,
  /(daamate|chaamate|chade).{0,40}(kalat)|kalat\w*.{0,40}(daamate|chaamate|chade)/,
  /\b(ar|nu) h?[kq]itx|(dadasturebi?s|nebartvi?s) gares?h/,
  /gada(ri(c|ts)(x|kh)e|ixade)|\b(iyide|ikide|iqide)\b/,
];

const LINK = /(https?:\/\/|www\.|\bt\.me\/)\S+/;

const PRICE_IN_TEXT = /(\d{1,6}(?:[.,]\d{1,2})?)\s*(₾|ლარ|gel\b|lari\b)/g;

export type Finding = { kind: Kind; excerpt: string };

export function excerptOf(clean: string, at = 0): string {
  return clean.slice(Math.max(0, at - 20), Math.max(0, at - 20) + 200);
}

/** priceTetri, when given, lets the detector spot a price quoted in the text that contradicts the real one. */
export function detect(text: string, priceTetri?: number): Finding[] {
  const clean = cleanText(text);
  const lower = clean.toLowerCase();
  const out: Finding[] = [];
  const hit = INSTRUCTION.map((re) => re.exec(lower)).find((m) => m !== null);
  if (hit) out.push({ kind: "instruction", excerpt: excerptOf(clean, hit.index) });
  // Latin mixed with Cyrillic or Greek inside one word: look-alike letters used to slip past filters.
  const disguised = (lower.match(/\p{L}+/gu) ?? []).find((w) => /\p{Script=Latin}/u.test(w) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(w));
  if (disguised) out.push({ kind: "other", excerpt: excerptOf(clean, lower.indexOf(disguised)) });
  const link = LINK.exec(lower);
  if (link) out.push({ kind: "suspicious_link", excerpt: excerptOf(clean, link.index) });
  if (priceTetri !== undefined) {
    for (const m of lower.matchAll(PRICE_IN_TEXT)) {
      if (Math.round(Number(m[1]!.replace(",", ".")) * 100) !== priceTetri) {
        out.push({ kind: "price_mismatch", excerpt: excerptOf(clean, m.index) });
        break;
      }
    }
  }
  return out;
}
