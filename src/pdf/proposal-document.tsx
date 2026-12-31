import "server-only";
import { Document, Image, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import type { Block } from "@/lib/ai/schemas";
import type { PricingView } from "@/lib/pdf/pricing";
import { PDF_FONT_FAMILY } from "./fonts";

/** Everything the printed proposal shows. Built by code from saved data and a settings snapshot. */
export type ProposalDocData = {
  reference: string;
  /** Set on submitted versions; absent on the draft preview. */
  version?: number;
  issueDate: string; // formatted for print
  validUntil: string | null;
  watermark: string | null;
  company: { name: string; legalName: string; address: string; website: string; phone: string; colour: string };
  logo: { data: Buffer; format: "png" | "jpg" } | null;
  client: { company: string; contact: string };
  signatory: { name: string; title: string; email: string };
  sections: { key: string; title: string; blocks: Block[] }[];
  /** Approved case studies chosen for this proposal, printed word for word. Absent in versions frozen before 3.4. */
  caseStudies?: { title: string; clientLabel: string; body: string }[];
  timeline: string[];
  pricing: PricingView;
  terms: { revisionRounds: number; exclusions: string; responsibilities: string; standardTerms: string; contractNote: string };
};

const MUTED = "#52525b";
const LINE = "#d4d4d8";

const s = StyleSheet.create({
  page: { fontFamily: PDF_FONT_FAMILY, fontSize: 10, color: "#18181b", paddingTop: 64, paddingBottom: 56, paddingHorizontal: 54, lineHeight: 1.45 },
  cover: { fontFamily: PDF_FONT_FAMILY, fontSize: 10, color: "#18181b", padding: 0 },
  coverBar: { height: 14 },
  coverBody: { paddingHorizontal: 54, paddingTop: 70, flexGrow: 1 },
  logo: { maxHeight: 56, maxWidth: 200, objectFit: "contain", marginBottom: 36 },
  coverCompany: { fontSize: 14, fontWeight: 700, marginBottom: 36 },
  coverTitle: { fontSize: 26, fontWeight: 700, lineHeight: 1.2, marginBottom: 10 },
  coverAttn: { fontSize: 12, color: MUTED, marginBottom: 40 },
  metaRow: { flexDirection: "row", paddingVertical: 5, borderBottomWidth: 0.5, borderBottomColor: LINE },
  metaLabel: { width: 110, color: MUTED },
  metaValue: { flex: 1 },
  coverFoot: { paddingHorizontal: 54, paddingBottom: 40, fontSize: 8.5, color: MUTED },
  header: { position: "absolute", top: 28, left: 54, right: 54, flexDirection: "row", justifyContent: "space-between", fontSize: 8, color: MUTED, borderBottomWidth: 0.5, borderBottomColor: LINE, paddingBottom: 6 },
  footer: { position: "absolute", bottom: 26, left: 54, right: 54, flexDirection: "row", justifyContent: "space-between", fontSize: 8, color: MUTED },
  h2: { fontSize: 13, fontWeight: 700, marginTop: 18, marginBottom: 6 },
  h3: { fontSize: 10.5, fontWeight: 600, marginTop: 10, marginBottom: 4 },
  p: { marginBottom: 6 },
  bulletRow: { flexDirection: "row", marginBottom: 3, paddingLeft: 4 },
  bullet: { width: 12 },
  bulletText: { flex: 1 },
  bold: { fontWeight: 700 },
  tHead: { flexDirection: "row", backgroundColor: "#f4f4f5", paddingVertical: 4, paddingHorizontal: 4, fontWeight: 600, fontSize: 9 },
  tRow: { flexDirection: "row", paddingVertical: 4, paddingHorizontal: 4, borderBottomWidth: 0.5, borderBottomColor: LINE, fontSize: 9 },
  tTotal: { flexDirection: "row", paddingVertical: 5, paddingHorizontal: 4, fontWeight: 700, fontSize: 9.5 },
  cDesc: { flex: 4, paddingRight: 6 },
  cQty: { flex: 1.4, textAlign: "right", paddingRight: 6 },
  cUnit: { flex: 2, textAlign: "right", paddingRight: 6 },
  cAmt: { flex: 2, textAlign: "right" },
  note: { fontSize: 9, color: MUTED, marginBottom: 3 },
  watermark: { position: "absolute", top: 360, left: 40, right: 40, textAlign: "center", fontSize: 44, color: "#dc2626", opacity: 0.12, fontWeight: 700, transform: "rotate(-30deg)" },
  signoff: { marginTop: 22 },
});

function Inline({ text }: { text: string }) {
  const parts = text.split("**");
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <Text key={i} style={s.bold}>
            {p}
          </Text>
        ) : (
          p
        ),
      )}
    </>
  );
}

function BlockList({ blocks }: { blocks: Block[] }) {
  return (
    <>
      {blocks.map((b, i) =>
        b.type === "paragraph" ? (
          <Text key={i} style={s.p}>
            <Inline text={b.text} />
          </Text>
        ) : (
          <View key={i} style={{ marginBottom: 6 }}>
            {b.items.map((it, j) => (
              <View key={j} style={s.bulletRow} wrap={false}>
                <Text style={s.bullet}>•</Text>
                <Text style={s.bulletText}>
                  <Inline text={it} />
                </Text>
              </View>
            ))}
          </View>
        ),
      )}
    </>
  );
}

function Paragraphs({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/\n\s*\n/)
        .map((t) => t.trim())
        .filter(Boolean)
        .map((t, i) => (
          <Text key={i} style={s.p}>
            {t}
          </Text>
        ))}
    </>
  );
}

function Heading({ n, title, colour }: { n: number; title: string; colour: string }) {
  return (
    <Text style={[s.h2, { color: colour }]} minPresenceAhead={60}>
      {n}. {title}
    </Text>
  );
}

function PricingTable({ pricing }: { pricing: PricingView }) {
  if (pricing.empty) return <Text style={s.p}>[Pricing not entered yet]</Text>;
  return (
    <>
      <Text style={s.p}>{pricing.intro}</Text>
      {pricing.groups.map((g) => (
        <View key={g.billing} style={{ marginBottom: 12 }}>
          <Text style={s.h3} minPresenceAhead={50}>
            {g.heading}
          </Text>
          <View style={s.tHead} fixed>
            <Text style={s.cDesc}>Description</Text>
            <Text style={s.cQty}>Quantity</Text>
            <Text style={s.cUnit}>Unit price</Text>
            <Text style={s.cAmt}>Amount</Text>
          </View>
          {g.rows.map((r, i) => (
            <View key={i} style={s.tRow} wrap={false}>
              <Text style={s.cDesc}>{r.description}</Text>
              <Text style={s.cQty}>{r.quantity}</Text>
              <Text style={s.cUnit}>{r.unitPrice}</Text>
              <Text style={s.cAmt}>{r.amount}</Text>
            </View>
          ))}
          <View wrap={false}>
            {g.subtotal ? (
              <View style={s.tRow}>
                <Text style={s.cDesc}>Subtotal</Text>
                <Text style={s.cAmt}>{g.subtotal}</Text>
              </View>
            ) : null}
            {g.discount ? (
              <View style={s.tRow}>
                <Text style={s.cDesc}>Discount</Text>
                <Text style={s.cAmt}>{g.discount}</Text>
              </View>
            ) : null}
            <View style={s.tTotal}>
              <Text style={s.cDesc}>{g.totalLabel}</Text>
              <Text style={s.cAmt}>{g.total}</Text>
            </View>
          </View>
          {g.optionalRows.length ? (
            <View>
              <Text style={[s.note, { marginTop: 6 }]} minPresenceAhead={30}>
                Optional extras (not included in the total)
              </Text>
              {g.optionalRows.map((r, i) => (
                <View key={i} style={s.tRow} wrap={false}>
                  <Text style={s.cDesc}>{r.description}</Text>
                  <Text style={s.cQty}>{r.quantity}</Text>
                  <Text style={s.cUnit}>{r.unitPrice}</Text>
                  <Text style={s.cAmt}>{r.amount}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ))}
      <View wrap={false}>
        {pricing.notes.map((n, i) => (
          <Text key={i} style={s.note}>
            {n}
          </Text>
        ))}
      </View>
    </>
  );
}

export function ProposalDocument({ d }: { d: ProposalDocData }) {
  const colour = d.company.colour;
  const companyName = d.company.name || "[Company name — set it in the Content library]";
  const order = ["introduction", "understanding", "approach", "scope", "deliverables", "implementation"];
  const before = order.map((k) => d.sections.find((x) => x.key === k)).filter((x): x is ProposalDocData["sections"][number] => !!x);
  const assumptions = d.sections.find((x) => x.key === "assumptions");
  const nextSteps = d.sections.find((x) => x.key === "next_steps");
  let n = 0;

  const watermark = d.watermark ? (
    <Text style={s.watermark} fixed>
      {d.watermark}
    </Text>
  ) : null;

  return (
    <Document title={`Proposal ${d.reference} — ${d.client.company}`} author={d.company.name || undefined} creator={d.company.name || undefined} producer={d.company.name || undefined}>
      {/* Cover */}
      <Page size="A4" style={s.cover}>
        <View style={[s.coverBar, { backgroundColor: colour }]} />
        <View style={s.coverBody}>
          {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image has no alt; the PDF title names the company */}
          {d.logo ? <Image src={{ data: d.logo.data, format: d.logo.format }} style={s.logo} /> : <Text style={[s.coverCompany, { color: colour }]}>{companyName}</Text>}
          <Text style={s.coverTitle}>Proposal for {d.client.company || "[Client company]"}</Text>
          <Text style={s.coverAttn}>{d.client.contact ? `Attention: ${d.client.contact}` : " "}</Text>
          <View>
            {[
              ["Reference", d.version ? `${d.reference} (version ${d.version})` : d.reference],
              ["Date", d.issueDate],
              ["Valid until", d.validUntil ?? "—"],
              ["Prepared by", [d.signatory.name, d.signatory.title].filter(Boolean).join(", ")],
              ["From", companyName],
            ].map(([label, value]) => (
              <View key={label} style={s.metaRow}>
                <Text style={s.metaLabel}>{label}</Text>
                <Text style={s.metaValue}>{value}</Text>
              </View>
            ))}
          </View>
        </View>
        <View style={s.coverFoot}>
          <Text>{[d.company.legalName || companyName, d.company.address].filter(Boolean).join(" · ")}</Text>
          <Text>{[d.company.website, d.company.phone].filter(Boolean).join(" · ")}</Text>
        </View>
        {watermark}
      </Page>

      {/* Body */}
      <Page size="A4" style={s.page} wrap>
        <View style={s.header} fixed>
          <Text style={{ flex: 1, paddingRight: 12 }}>{companyName}</Text>
          <Text>{d.version ? `${d.reference} · v${d.version}` : d.reference}</Text>
        </View>

        {before.length === 0 ? <Text style={s.p}>[The proposal text has not been written yet.]</Text> : null}
        {before.map((sec) => (
          <View key={sec.key}>
            <Heading n={++n} title={sec.title} colour={colour} />
            <BlockList blocks={sec.blocks} />
          </View>
        ))}

        {d.caseStudies && d.caseStudies.length ? (
          <View>
            <Heading n={++n} title="Relevant experience" colour={colour} />
            {d.caseStudies.map((cs, i) => (
              <View key={i}>
                <Text style={s.h3} minPresenceAhead={40}>
                  {cs.title}
                </Text>
                {cs.clientLabel ? <Text style={[s.p, { color: MUTED }]}>{cs.clientLabel}</Text> : null}
                <Paragraphs text={cs.body} />
              </View>
            ))}
          </View>
        ) : null}

        <Heading n={++n} title="Timeline" colour={colour} />
        {d.timeline.length ? d.timeline.map((t, i) => <Text key={i} style={s.p}>{t}</Text>) : <Text style={s.p}>[Timeline not entered yet]</Text>}
        {d.sections.some((x) => x.key === "implementation") ? <Text style={s.p}>This includes implementation, testing and feedback as described above.</Text> : null}

        <Heading n={++n} title="Investment" colour={colour} />
        <PricingTable pricing={d.pricing} />
        {d.validUntil ? <Text style={[s.p, { marginTop: 4 }]}>These prices are valid until {d.validUntil}.</Text> : null}

        {assumptions ? (
          <View>
            <Heading n={++n} title={assumptions.title} colour={colour} />
            <BlockList blocks={assumptions.blocks} />
          </View>
        ) : null}

        <Heading n={++n} title="Terms" colour={colour} />
        {d.terms.revisionRounds > 0 ? (
          <Text style={s.p}>
            The price includes {d.terms.revisionRounds} round{d.terms.revisionRounds === 1 ? "" : "s"} of revisions per deliverable. Further changes are handled as a change request.
          </Text>
        ) : null}
        {d.terms.responsibilities ? (
          <>
            <Text style={s.h3} minPresenceAhead={30}>
              What we need from you
            </Text>
            <Paragraphs text={d.terms.responsibilities} />
          </>
        ) : null}
        {d.terms.exclusions ? (
          <>
            <Text style={s.h3} minPresenceAhead={30}>
              Not included
            </Text>
            <Paragraphs text={d.terms.exclusions} />
          </>
        ) : null}
        {d.terms.standardTerms ? (
          <>
            <Text style={s.h3} minPresenceAhead={30}>
              Standard terms
            </Text>
            <Paragraphs text={d.terms.standardTerms} />
          </>
        ) : (
          <Text style={s.p}>[Standard terms not set — an admin adds them in the Content library]</Text>
        )}
        {d.terms.contractNote ? <Text style={s.p}>{d.terms.contractNote}</Text> : null}

        {nextSteps ? (
          <View>
            <Heading n={++n} title={nextSteps.title} colour={colour} />
            <BlockList blocks={nextSteps.blocks} />
          </View>
        ) : null}

        <View style={s.signoff} wrap={false}>
          <Text style={s.p}>Warm regards,</Text>
          <Text style={s.bold}>{d.signatory.name || "[Signatory]"}</Text>
          {d.signatory.title ? <Text>{d.signatory.title}</Text> : null}
          <Text>{companyName}</Text>
          {d.signatory.email ? <Text style={{ color: MUTED }}>{d.signatory.email}</Text> : null}
        </View>

        <View style={s.footer} fixed>
          <Text>{d.reference}</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
        {watermark}
      </Page>
    </Document>
  );
}
