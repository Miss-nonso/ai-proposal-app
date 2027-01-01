import { daysBetween, formatIsoDate, isValidIsoDate } from "./dates";
import { emailDomain, isValidEmail, suggestEmailCorrection } from "./email";
import { BILLING_LABELS, computeTotals, isLineTotalTooLarge } from "./totals";
import { PAYMENT_TERM_OPTIONS, type Intake, type LineItem } from "./types";

/**
 * blocking — must be fixed before the proposal can be submitted for approval.
 * confirm  — allowed only after the salesperson explicitly confirms it.
 * warning  — shown for attention; does not block.
 */
export type Severity = "blocking" | "confirm" | "warning";

export type Issue = {
  id: string;
  severity: Severity;
  /** Form field or section the issue points to (used for "jump to"). */
  field: string;
  message: string;
  /** For email confirmations: the value being confirmed. */
  confirmValue?: string;
  suggestion?: string;
};

export type AttachmentSummary = {
  id: string;
  file_name: string;
  status: "pending" | "read" | "partial" | "visual_only" | "not_read";
  status_reason: string | null;
  is_internal: boolean;
  sensitive_terms: string[];
};

export type DuplicateSummary = { reference: string; owner_name: string; status: string };

export type ValidationContext = {
  /** Today's date in the business timezone (YYYY-MM-DD). */
  today: string;
  salespersonEmail: string;
  internalDomains: Set<string>;
  duplicates: DuplicateSummary[];
  attachments: AttachmentSummary[];
};

const REQUIRED_TEXT: { field: keyof Intake; label: string }[] = [
  { field: "company_name", label: "Company name" },
  { field: "contact_name", label: "Contact name" },
  { field: "client_needs", label: "Summary of the client’s needs" },
  { field: "project_scope", label: "Project scope" },
  { field: "goals", label: "Goals and objectives" },
  { field: "recommended_services", label: "Recommended services (what we do)" },
  { field: "deliverables", label: "Deliverables (what they receive)" },
];

function lineLabel(i: number, item: LineItem) {
  const name = item.description.trim();
  return name ? `Line ${i + 1} (“${name.slice(0, 40)}”)` : `Line ${i + 1}`;
}

export function validateIntake(intake: Intake, items: LineItem[], ctx: ValidationContext): Issue[] {
  const issues: Issue[] = [];
  const add = (issue: Issue) => issues.push(issue);

  // ---------------------------------------------------------------- required text
  for (const { field, label } of REQUIRED_TEXT) {
    if (String(intake[field] ?? "").trim() === "") {
      add({ id: `required.${field}`, severity: "blocking", field, message: `${label} is missing.` });
    }
  }
  if (intake.greeting_name.trim() === "" && intake.contact_name.trim() !== "") {
    add({
      id: "greeting.default",
      severity: "warning",
      field: "greeting_name",
      message: `No greeting name: the email will start “Hi ${intake.contact_name.trim().split(/\s+/)[0]},”. Set one if that reads oddly.`,
    });
  }
  const scope = intake.project_scope.trim();
  if (scope !== "" && scope.length < 40) {
    add({
      id: "scope.short",
      severity: "warning",
      field: "project_scope",
      message: "The project scope is very short. The draft will ask specific questions instead of inventing scope.",
    });
  }

  // ---------------------------------------------------------------- client email
  const email = intake.client_email.trim();
  if (email === "") {
    add({ id: "email.missing", severity: "blocking", field: "client_email", message: "Client email is missing." });
  } else if (!isValidEmail(email)) {
    add({ id: "email.invalid", severity: "blocking", field: "client_email", message: "Client email is not a valid address." });
  } else {
    const confirmed = intake.client_email_confirmed.trim().toLowerCase() === email.toLowerCase();
    const suggestion = suggestEmailCorrection(email);
    const domain = emailDomain(email);
    const reasons: string[] = [];
    if (suggestion) reasons.push(`it may be a typo — did you mean ${suggestion}?`);
    if (email.toLowerCase() === ctx.salespersonEmail.toLowerCase()) reasons.push("it is your own email address");
    else if (ctx.internalDomains.has(domain)) reasons.push(`it is an internal address (@${domain})`);
    if (reasons.length > 0 && !confirmed) {
      add({
        id: "email.confirm",
        severity: "confirm",
        field: "client_email",
        message: `Check the client email (${reasons.join("; ")}). Confirm it is correct before submitting.`,
        confirmValue: email,
        suggestion: suggestion ?? undefined,
      });
    }
  }

  // ---------------------------------------------------------------- call date
  if (intake.call_date === "") {
    add({ id: "call_date.missing", severity: "blocking", field: "call_date", message: "Date of the call is missing." });
  } else if (!isValidIsoDate(intake.call_date)) {
    add({ id: "call_date.invalid", severity: "blocking", field: "call_date", message: "Date of the call is not a valid date." });
  } else {
    const age = daysBetween(intake.call_date, ctx.today);
    if (age < 0) {
      add({
        id: "call_date.future",
        severity: "blocking",
        field: "call_date",
        message: `The call date (${formatIsoDate(intake.call_date)}) is in the future. Correct it.`,
      });
    } else if (age > 90) {
      add({
        id: "call_date.old",
        severity: "warning",
        field: "call_date",
        message: `The call was ${age} days ago. Check the details are still current.`,
      });
    }
  }

  // ---------------------------------------------------------------- pricing
  if (!intake.pricing_type) {
    add({ id: "pricing.type", severity: "blocking", field: "pricing_type", message: "Choose how the price is stated: fixed quote, estimate or price range." });
  }
  const isRange = intake.pricing_type === "range";
  const requiredItems = items.filter((it) => it.kind === "item" && !it.is_optional);
  if (requiredItems.length === 0) {
    add({ id: "pricing.no_items", severity: "blocking", field: "line_items", message: "No priced items. Add at least one line with a price." });
  }

  items.forEach((it, i) => {
    const label = lineLabel(i, it);
    const touched = it.description.trim() !== "" || it.unit_price_cents !== null;
    if (!touched) {
      add({ id: `line.${i}.empty`, severity: "blocking", field: `line_items.${i}`, message: `${label} is empty. Fill it in or remove it.` });
      return;
    }
    if (it.description.trim() === "") {
      add({ id: `line.${i}.description`, severity: "blocking", field: `line_items.${i}`, message: `${label} has no description. Add one, or remove the line.` });
    }
    if (it.quantity_centi === null) {
      add({ id: `line.${i}.quantity`, severity: "blocking", field: `line_items.${i}`, message: `${label} has no quantity. Enter how many, or remove the line.` });
    }
    if (it.unit_price_cents === null) {
      add({ id: `line.${i}.price`, severity: "blocking", field: `line_items.${i}`, message: `${label} has no price. Enter the price, or remove the line.` });
    } else if (it.unit_price_cents === 0) {
      add({
        id: `line.${i}.zero`,
        severity: "blocking",
        field: `line_items.${i}`,
        message: `${label} has a price of $0. Enter the real price, or remove the line.`,
      });
    }
    if (
      it.quantity_centi !== null &&
      ((it.unit_price_cents !== null && isLineTotalTooLarge(it.quantity_centi, it.unit_price_cents)) ||
        (it.unit_price_max_cents !== null && isLineTotalTooLarge(it.quantity_centi, it.unit_price_max_cents)))
    ) {
      add({ id: `line.${i}.too_large`, severity: "blocking", field: `line_items.${i}`, message: `${label}: the line total is over $1,000,000,000. Check the quantity and price.` });
    }
    if (it.kind === "discount" && it.is_optional) {
      add({ id: `line.${i}.optional_discount`, severity: "blocking", field: `line_items.${i}`, message: `${label}: a discount can’t be optional.` });
    }
    if (isRange && it.kind === "item") {
      if (it.unit_price_max_cents === null) {
        add({ id: `line.${i}.range_max`, severity: "blocking", field: `line_items.${i}`, message: `${label} needs a high amount for the price range. Enter it, or change the line to a fixed price.` });
      } else if (it.unit_price_cents !== null && it.unit_price_max_cents < it.unit_price_cents) {
        add({ id: `line.${i}.range_order`, severity: "blocking", field: `line_items.${i}`, message: `${label}: the high amount is lower than the low amount. Swap or correct them.` });
      } else if (it.unit_price_cents !== null && it.unit_price_max_cents === it.unit_price_cents) {
        add({ id: `line.${i}.range_equal`, severity: "warning", field: `line_items.${i}`, message: `${label}: low and high amounts are the same. Use a fixed price instead, or correct one of them.` });
      }
    }
  });

  const totals = computeTotals(items, intake.pricing_type);
  for (const t of totals) {
    if (t.discountCents > 0 && t.itemCount === 0) {
      add({
        id: `discount.orphan.${t.billing}`,
        severity: "blocking",
        field: "line_items",
        message: `There is a ${BILLING_LABELS[t.billing].toLowerCase()} discount but no ${BILLING_LABELS[t.billing].toLowerCase()} items to apply it to. Add those items, or remove the discount.`,
      });
    } else if (t.discountExceedsSubtotal) {
      add({
        id: `discount.exceeds.${t.billing}`,
        severity: "blocking",
        field: "line_items",
        message: `The ${BILLING_LABELS[t.billing].toLowerCase()} discount is larger than the ${BILLING_LABELS[t.billing].toLowerCase()} subtotal. Lower the discount.`,
      });
    }
  }
  const billingTypes = new Set(totals.filter((t) => t.itemCount > 0).map((t) => t.billing));
  if (billingTypes.size > 1) {
    add({
      id: "pricing.mixed_billing",
      severity: "warning",
      field: "line_items",
      message: `This proposal mixes ${[...billingTypes].map((b) => BILLING_LABELS[b].toLowerCase()).join(" and ")} amounts. They are shown as separate totals and never added together.`,
    });
  }

  if (!intake.tax_treatment) {
    add({ id: "tax.missing", severity: "blocking", field: "tax_treatment", message: "Tax is not stated. Choose whether prices exclude tax, include tax, or tax doesn’t apply." });
  }
  if (!intake.deposit_mode) {
    add({ id: "deposit.missing", severity: "blocking", field: "deposit_mode", message: "Deposit is not stated. Choose “No deposit” or enter a deposit percentage." });
  } else if (intake.deposit_mode === "percent" && intake.deposit_bps === null) {
    add({ id: "deposit.value", severity: "blocking", field: "deposit_bps", message: "Enter the deposit percentage." });
  }
  if (!intake.payment_terms) {
    add({ id: "payment_terms.missing", severity: "blocking", field: "payment_terms", message: "Payment terms are not stated. Choose one of the approved options." });
  } else if (!PAYMENT_TERM_OPTIONS.some((o) => o.key === intake.payment_terms)) {
    add({ id: "payment_terms.unknown", severity: "blocking", field: "payment_terms", message: "Payment terms must be one of the approved options." });
  } else {
    if (intake.payment_terms === "deposit_balance_on_delivery" && intake.deposit_mode === "none") {
      add({
        id: "payment_terms.deposit_conflict",
        severity: "blocking",
        field: "payment_terms",
        message: "Payment terms say “deposit upfront” but the deposit is set to “No deposit”.",
      });
    }
    if (intake.payment_terms === "monthly_in_advance" && !billingTypes.has("monthly")) {
      add({ id: "payment_terms.monthly_conflict", severity: "warning", field: "payment_terms", message: "Payment terms are monthly, but there are no monthly items. Change the payment terms, or add a monthly item." });
    }
    if (intake.payment_terms === "milestones" && !billingTypes.has("milestone")) {
      add({ id: "payment_terms.milestone_conflict", severity: "warning", field: "payment_terms", message: "Payment terms are by milestone, but no items are billed per milestone. Change the payment terms, or set the items’ billing to “per milestone”." });
    }
  }
  if (intake.validity_days === null) {
    add({ id: "validity.missing", severity: "blocking", field: "validity_days", message: "Price validity (days) is missing." });
  } else if (intake.validity_days < 7) {
    add({ id: "validity.short", severity: "warning", field: "validity_days", message: `Prices are valid for only ${intake.validity_days} days; approval and sending must happen quickly.` });
  }

  // ---------------------------------------------------------------- timeline
  if (!intake.timeline_mode) {
    add({ id: "timeline.missing", severity: "blocking", field: "timeline_mode", message: "Timeline is missing. Choose a duration, fixed dates, or a start condition." });
  } else if (intake.timeline_mode === "duration" || intake.timeline_mode === "conditional") {
    if (intake.duration_value === null || !intake.duration_unit) {
      add({ id: "timeline.duration", severity: "blocking", field: "duration_value", message: "Enter how long the work takes (number of weeks or months)." });
    }
    if (intake.timeline_mode === "conditional" && intake.start_condition.trim() === "") {
      add({
        id: "timeline.condition",
        severity: "blocking",
        field: "start_condition",
        message: "Describe what the start depends on (e.g. deposit received, system access granted).",
      });
    }
  } else if (intake.timeline_mode === "dates") {
    if (intake.start_date === "" || !isValidIsoDate(intake.start_date)) {
      add({ id: "timeline.start", severity: "blocking", field: "start_date", message: "Enter a valid start date." });
    } else if (daysBetween(ctx.today, intake.start_date) < 0) {
      add({
        id: "timeline.start_past",
        severity: "blocking",
        field: "start_date",
        message: `The start date (${formatIsoDate(intake.start_date)}) is in the past. Correct it.`,
      });
    }
    if (intake.end_date === "" || !isValidIsoDate(intake.end_date)) {
      add({ id: "timeline.end", severity: "blocking", field: "end_date", message: "Enter a valid end date." });
    } else if (isValidIsoDate(intake.start_date) && daysBetween(intake.start_date, intake.end_date) <= 0) {
      add({ id: "timeline.end_order", severity: "blocking", field: "end_date", message: "The end date must be after the start date." });
    }
  }

  // ---------------------------------------------------------------- attachments
  for (const a of ctx.attachments) {
    if (a.status === "pending") {
      add({ id: `att.${a.id}.pending`, severity: "blocking", field: "attachments", message: `${a.file_name} is still being checked. Wait a moment, then refresh the page.` });
    } else if (a.status === "not_read") {
      add({
        id: `att.${a.id}.not_read`,
        severity: "warning",
        field: "attachments",
        message: `${a.file_name} was NOT read: ${a.status_reason ?? "unknown reason"}. Nothing from it will be used.`,
      });
    } else if (a.status === "partial") {
      add({ id: `att.${a.id}.partial`, severity: "warning", field: "attachments", message: `${a.file_name} was only partly read: ${a.status_reason ?? ""}` });
    } else if (a.status === "visual_only") {
      add({
        id: `att.${a.id}.visual`,
        severity: "warning",
        field: "attachments",
        message: `${a.file_name} has no readable text (probably a scan), so nothing from it is used. Copy the key points into “Paste text” on the Files step.`,
      });
    }
    if (a.sensitive_terms.length > 0 && !a.is_internal) {
      add({
        id: `att.${a.id}.sensitive`,
        severity: "warning",
        field: "attachments",
        message: `${a.file_name} mentions ${a.sensitive_terms.slice(0, 3).map((t) => `“${t}”`).join(", ")}. If it holds margins or cost rates, mark it “internal only” so it is never sent to the AI.`,
      });
    }
  }

  // ---------------------------------------------------------------- duplicates
  if (ctx.duplicates.length > 0) {
    const list = ctx.duplicates.map((d) => `${d.reference} (${d.owner_name}, ${d.status.replace(/_/g, " ")})`).join(", ");
    add({
      id: "duplicate.company",
      severity: "warning",
      field: "company_name",
      message: `This company already has an open proposal: ${list}. Check you are not duplicating work.`,
    });
  }

  return issues;
}

export function summarize(issues: Issue[]) {
  return {
    blocking: issues.filter((i) => i.severity === "blocking").length,
    confirm: issues.filter((i) => i.severity === "confirm").length,
    warning: issues.filter((i) => i.severity === "warning").length,
  };
}
