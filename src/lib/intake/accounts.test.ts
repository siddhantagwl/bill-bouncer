import { describe, expect, it } from "vitest";
import { fingerprintAccount, isValidAbaRouting } from "@/lib/domain/fingerprint";
import { dedupeAccountCandidates, findAccountCandidates } from "./accounts";

/** A routing number that passes the ABA checksum. Starting with 5 keeps it off every real bank. */
function fakeRouting(first8: string): string {
  const d = first8.split("").map(Number);
  const partial = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5]);
  return `${first8}${(10 - (partial % 10)) % 10}`;
}

const ROUTING = fakeRouting("51234567");
const OTHER_ROUTING = fakeRouting("59876543");
const BAD_ROUTING = `${ROUTING.slice(0, 8)}${(Number(ROUTING[8]) + 1) % 10}`;
const visible = { foundIn: "pdf", hidden: false } as const;

describe("fake routing numbers used in these tests", () => {
  it("pass the checksum (and the tampered one doesn't)", () => {
    expect(isValidAbaRouting(ROUTING)).toBe(true);
    expect(isValidAbaRouting(OTHER_ROUTING)).toBe(true);
    expect(isValidAbaRouting(BAD_ROUTING)).toBe(false);
  });
});

describe("findAccountCandidates", () => {
  it.each([
    `Routing: ${ROUTING}\nAccount: 000412349921`,
    `ABA ${ROUTING} / Acct 000412349921`,
    `Account number: 000412349921, routing number: ${ROUTING}`,
    `Please wire to routing ${ROUTING}, account 0004 1234 9921.`,
    `Routing / Account: ${ROUTING} / 000412349921`,
    `ACH details: ${ROUTING} 000412349921`,
    `Remit to: First Example Bank | ${ROUTING} | 000412349921`,
  ])("pairs a routing and an account number: %s", (text) => {
    expect(findAccountCandidates(text, visible)).toEqual([
      {
        routingNumber: ROUTING,
        accountNumber: "000412349921",
        abaValid: true,
        fingerprint: fingerprintAccount(ROUTING, "000412349921"),
        last4: "9921",
        foundIn: "pdf",
        hidden: false,
      },
    ]);
  });

  it("keeps a routing number with a bad checksum when it's labeled as one, and says so", () => {
    const [candidate] = findAccountCandidates(`Routing: ${BAD_ROUTING} Account: 000412349921`, visible);
    expect(candidate).toMatchObject({ routingNumber: BAD_ROUTING, abaValid: false, last4: "9921" });
  });

  it("finds a lone account number when bank words are near", () => {
    expect(findAccountCandidates("We've changed banks. Please send payment to our new account 4400123499", visible)).toMatchObject([
      { routingNumber: null, accountNumber: "4400123499", abaValid: null, fingerprint: null, last4: "3499" },
    ]);
    expect(findAccountCandidates("Bank account: 77001234", visible)).toHaveLength(1);
  });

  it("leaves out customer numbers, phone numbers, dates, ZIP codes, PO boxes and money", () => {
    const text = [
      "Customer account: 100234",
      "Account: 552211",
      "Questions about your account? Call 555-0142 or (206) 555-0156.",
      "Account statement date 2026-12-14",
      "Remit to: PO Box 123456, Portland OR 97201-1234",
      "Account balance $12345678.00",
      "Invoice INV-HM-20931, account manager Teresa",
    ].join("\n");
    expect(findAccountCandidates(text, visible)).toEqual([]);
  });

  it("needs a cue word: a bare number is not bank details", () => {
    expect(findAccountCandidates(`Order ${ROUTING} 000412349921`, visible)).toEqual([]);
  });

  it("marks where the details were found", () => {
    const [candidate] = findAccountCandidates(`routing ${ROUTING} account 000412349921`, { foundIn: "email", hidden: true });
    expect(candidate).toMatchObject({ foundIn: "email", hidden: true });
  });

  it("pairs each account with the closest routing number", () => {
    const text = `Old details: routing ${ROUTING} account 000040074471.\nNew details: routing ${OTHER_ROUTING} account 000412349921.`;
    expect(findAccountCandidates(text, visible).map((c) => [c.routingNumber, c.last4])).toEqual([
      [ROUTING, "4471"],
      [OTHER_ROUTING, "9921"],
    ]);
  });
});

describe("dedupeAccountCandidates", () => {
  it("keeps one copy per place, and drops a lone number that also appears paired", () => {
    const paired = findAccountCandidates(`routing ${ROUTING} account 000412349921`, visible)[0];
    const lone = findAccountCandidates("bank account 000412349921", visible)[0];
    const hiddenCopy = { ...paired, hidden: true };
    expect(dedupeAccountCandidates([paired, paired, lone, hiddenCopy])).toEqual([paired, hiddenCopy]);
  });
});
