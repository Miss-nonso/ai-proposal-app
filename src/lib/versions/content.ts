/**
 * What a submitted version freezes besides the PDF: the client email, the
 * price warnings the approver must acknowledge, and the totals shown in the
 * approval queue. Pure functions, computed by code from saved fields only.
 */
import { formatMoney } from "@/lib/money";
import { BILLING_LABELS, computeTotals } from "@/lib/intake/totals";
import type { Billing, Intake, LineItem } from "@/lib/intake/types";
import { bpsText } from "@/lib/pdf/pricing";
import type { RateCard } from "@/lib/settings/schema";

const usd = (cents: number) => formatMoney({ cents, currency: "USD" });

export type ClientEmail = { recipientEmail: string; recipientName: string; subject: string; body: string };

/** The greeting name: the one set in the intake, else the contact's first name. */
export function greetingName(intake: Pick<Intake, "greeting_name" | "contact_name">): string {
  return intake.greeting_name.trim() || intake.contact_name.trim().split(/\s+/)[0] || "there";
}

/**
 * The client email, following assets/client-email-template.md. The approved PDF is
 * attached, and (from Stage 3) a private link to view it online is printed too, so
 * the approver approves the exact URL.
 */
export function buildClientEmail(x: {
  intake: Pick<Intake, "greeting_name" | "contact_name" | "company_name" | "client_email">;
  reference: string;
  salespersonName: string;
  companyName: string;
  /** The last version the mail server accepted for this client, when this one corrects it. */
  replaces?: { number: number; sentOn: string } | null;
  /** The private link and the date it works until (formatted for the client). */
  link?: { url: string; until: string } | null;
}): ClientEmail {
  const name = greetingName(x.intake);
  const online = x.link ? `You can also view it online here until ${x.link.until}: ${x.link.url}` : null;
  const sign = [x.salespersonName.trim(), x.companyName.trim()].filter(Boolean).join("\n\n");
  if (x.replaces) {
    const body = [
      `Hi ${name},`,
      `Please find attached a corrected proposal (reference ${x.reference}). It replaces the proposal we sent on ${x.replaces.sentOn} (reference ${x.reference}, version ${x.replaces.number}); please use this one instead.`,
      ...(online ? [online] : []),
      "It outlines the project scope, timeline, pricing details, and recommended approach.",
      "If you have any questions or would like to make adjustments, feel free to reach out. We are happy to iterate with you.",
      `Best regards,\n\n${sign}`,
    ].join("\n\n");
    return {
      recipientEmail: x.intake.client_email.trim(),
      recipientName: name,
      subject: `Corrected proposal for ${x.intake.company_name.trim()} (replaces ${x.reference} version ${x.replaces.number})`,
      body,
    };
  }
  const body = [
    `Hi ${name},`,
    "Thanks again for taking the time to speak with us. Based on our conversation, we have put together a customized proposal for your review.",
    `The proposal is attached to this email as a PDF (reference ${x.reference}).`,
    ...(online ? [online] : []),
    "This document outlines the project scope, timeline, pricing details, and recommended approach.",
    "If you have any questions or would like to make adjustments, feel free to reach out. We are happy to iterate with you.",
    "Looking forward to hearing your thoughts.",
    `Best regards,\n\n${sign}`,
  ].join("\n\n");
  return {
    recipientEmail: x.intake.client_email.trim(),
    recipientName: name,
    subject: `Proposal for ${x.intake.company_name.trim()}`,
    body,
  };
}

export type PriceWarning = { kind: "below_rate_card" | "discount_limit"; message: string };

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const singular = (u: string) => norm(u).replace(/s$/, "");

/** Prices below the rate card minimum, and discounts above the limit. */
export function priceWarnings(intake: Pick<Intake, "pricing_type">, lines: LineItem[], rateCard: RateCard): PriceWarning[] {
  const out: PriceWarning[] = [];
  const priced = lines.filter((l) => l.description.trim() && l.quantity_centi !== null && l.unit_price_cents !== null);

  for (const line of priced) {
    if (line.kind !== "item") continue;
    const desc = ` ${norm(line.description)} `;
    for (const rc of rateCard.items) {
      const service = norm(rc.service);
      if (!service || !desc.includes(` ${service} `)) continue;
      if (rc.unit.trim() && line.unit.trim() && singular(rc.unit) !== singular(line.unit)) continue;
      if (line.unit_price_cents! < rc.min_unit_price_cents) {
        const per = rc.unit.trim() ? ` per ${rc.unit.trim()}` : "";
        out.push({
          kind: "below_rate_card",
          // The minimum itself isn't printed: salespeople see this message too.
          message: `“${line.description.trim()}” is priced at ${usd(line.unit_price_cents!)}${line.unit.trim() ? ` per ${line.unit.trim()}` : ""}, below the rate card minimum${per} for ${rc.service.trim()}.`,
        });
      }
      break;
    }
  }

  for (const t of computeTotals(priced, intake.pricing_type)) {
    if (t.discountCents <= 0 || t.subtotalCents <= 0) continue;
    // discount / subtotal > limit, compared in integers.
    if (BigInt(t.discountCents) * 10_000n > BigInt(t.subtotalCents) * BigInt(rateCard.max_discount_bps)) {
      const bps = Number((BigInt(t.discountCents) * 10_000n) / BigInt(t.subtotalCents));
      out.push({
        kind: "discount_limit",
        message: `The discount on ${BILLING_LABELS[t.billing].toLowerCase()} items is ${usd(t.discountCents)} (${bpsText(bps)} of ${usd(t.subtotalCents)}), above the allowed discount limit.`,
      });
    }
  }
  return out;
}

export type VersionTotal = { billing: Billing; label: string; total_cents: number; total_max_cents: number | null };

/** Totals per billing type, kept apart (one-off and monthly are never added together). */
export function versionTotals(intake: Pick<Intake, "pricing_type">, lines: LineItem[]): VersionTotal[] {
  const priced = lines.filter((l) => l.description.trim() && l.quantity_centi !== null && l.unit_price_cents !== null);
  return computeTotals(priced, intake.pricing_type).map((t) => ({
    billing: t.billing,
    label: t.billing === "monthly" ? "per month" : BILLING_LABELS[t.billing].toLowerCase(),
    total_cents: t.totalCents,
    total_max_cents: t.totalMaxCents !== null && t.totalMaxCents !== t.totalCents ? t.totalMaxCents : null,
  }));
}

export function totalsText(totals: VersionTotal[]): string[] {
  return totals.map((t) => `${usd(t.total_cents)}${t.total_max_cents !== null ? ` – ${usd(t.total_max_cents)}` : ""} ${t.label}`);
}
