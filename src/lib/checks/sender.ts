/**
 * Who sent the bill: a supplier's own address, a lookalike of one, an unknown address, or no
 * email at all.
 */
import type { IntakeResult, Vendor } from "@/lib/domain/types";
import { getVendors } from "@/lib/seed";
import { lookupVendor } from "@/lib/seed/queries";
import { safeDomainForDetail } from "./format";
import { findLookalikeTechnique, isSameOrSubdomain, type LookalikeMatch } from "./lookalike";

export interface SenderVerdict {
  kind: "exact" | "lookalike" | "unknown" | "none";
  domain: string | null;
  /** Vendor whose domain matched exactly, or that the lookalike imitates. */
  vendorId: string | null;
  lookalikeOf: string | null;
  /** Plain-English explanation. */
  detail: string;
}

function describeLookalike(shownDomain: string, vendor: Vendor, vendorDomain: string, match: LookalikeMatch): string {
  const real = `${vendorDomain}, ${vendor.name}'s real address`;
  switch (match.technique) {
    case "other-alphabet":
      return `${shownDomain} is made to look like ${real}, using letters from another alphabet. It is not their address.`;
    case "swapped-letters":
      return match.swap
        ? `${shownDomain} is made to look like ${real}: "${match.swap.fake}" stands in for "${match.swap.real}". It is not their address.`
        : `${shownDomain} is made to look like ${real}, with look-alike letters swapped in. It is not their address.`;
    case "hyphen":
      return `${shownDomain} is made to look like ${real}, with a hyphen added or removed. It is not their address.`;
    case "other-ending":
      return `${shownDomain} uses ${vendor.name}'s name with a different ending. Their real address is ${vendorDomain}.`;
    case "typo":
      return match.oneLetterDifference
        ? `${shownDomain} looks like ${real}, but ${match.oneLetterDifference}. It is not their address.`
        : `${shownDomain} is ${match.distance === 1 ? "one letter" : "two letters"} off from ${real}. It is not their address.`;
    case "name-as-subdomain":
      return `${shownDomain} puts ${vendor.name}'s name in front of someone else's address. Their real address is ${vendorDomain}.`;
    case "extra-letters":
      return `${shownDomain} adds extra letters to ${vendor.name}'s name. Their real address is ${vendorDomain}.`;
  }
}

function findOwnerOfSubdomain(domain: string, vendors: Vendor[]): Vendor | null {
  return vendors.find((vendor) => vendor.emailDomains.some((own) => isSameOrSubdomain(domain, own))) ?? null;
}

/**
 * Exact match (via lookupVendor) or a subdomain of a supplier's domain -> 'exact'. Otherwise the
 * domain is compared with every supplier domain on file: other alphabets / punycode, swapped
 * look-alike letters (rn/m, vv/w, cl/d, 0/o, 1/l, I/l), hyphens, another ending, typos (edit
 * distance <= 2), the name used as a subdomain or with extra letters -> 'lookalike'.
 */
export function checkSender(intake: Pick<IntakeResult, "sender">): SenderVerdict {
  const sender = intake.sender;
  if (!sender) {
    return {
      kind: "none",
      domain: null,
      vendorId: null,
      lookalikeOf: null,
      detail: "This bill didn't come by email, so there's no sender address to check.",
    };
  }

  const domain = sender.domain.toLowerCase();
  if (!domain.includes(".")) {
    return {
      kind: "unknown",
      domain: domain || null,
      vendorId: null,
      lookalikeOf: null,
      detail: "We couldn't read the address this bill came from.",
    };
  }
  const shownDomain = safeDomainForDetail(domain);

  const exact = lookupVendor({ emailDomain: domain });
  const vendors = getVendors();
  // A subdomain (billing.harbormech.example) belongs to whoever owns the domain.
  const owner = exact?.vendor ?? findOwnerOfSubdomain(domain, vendors);
  if (owner) {
    return {
      kind: "exact",
      domain,
      vendorId: owner.id,
      lookalikeOf: null,
      detail: `Sent from ${shownDomain}, the address ${owner.name} always uses.`,
    };
  }

  let closest: { vendor: Vendor; vendorDomain: string; match: LookalikeMatch } | null = null;
  for (const vendor of vendors) {
    for (const vendorDomain of vendor.emailDomains) {
      const match = findLookalikeTechnique(domain, vendorDomain);
      if (match && (!closest || match.distance < closest.match.distance)) closest = { vendor, vendorDomain, match };
    }
  }
  if (closest) {
    return {
      kind: "lookalike",
      domain,
      vendorId: closest.vendor.id,
      lookalikeOf: closest.vendorDomain,
      detail: describeLookalike(shownDomain, closest.vendor, closest.vendorDomain, closest.match),
    };
  }

  return {
    kind: "unknown",
    domain,
    vendorId: null,
    lookalikeOf: null,
    detail: `Sent from ${shownDomain}. None of our suppliers use that address.`,
  };
}
