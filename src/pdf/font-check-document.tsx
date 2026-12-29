import "server-only";
import { Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { formatMoney } from "@/lib/money";
import { PDF_FONT_FAMILY } from "./fonts";

/**
 * Checkpoint 1.1 smoke test: proves the embedded font renders dollar amounts,
 * accented and combining-mark names, very long unbroken names, and a table
 * that breaks across pages with a repeated header.
 * Contains invented data only.
 */
const styles = StyleSheet.create({
  page: { fontFamily: PDF_FONT_FAMILY, fontSize: 10, padding: 48, color: "#18181b" },
  h1: { fontSize: 18, fontWeight: 700, marginBottom: 6 },
  h2: { fontSize: 12, fontWeight: 600, marginTop: 16, marginBottom: 6 },
  p: { marginBottom: 4, lineHeight: 1.4 },
  row: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: "#d4d4d8", paddingVertical: 4 },
  head: { flexDirection: "row", backgroundColor: "#f4f4f5", paddingVertical: 4, fontWeight: 600 },
  cellService: { flex: 3, paddingRight: 6 },
  cellQty: { flex: 1, textAlign: "right" },
  cellAmount: { flex: 1.5, textAlign: "right" },
  footer: { position: "absolute", bottom: 24, left: 48, right: 48, fontSize: 8, color: "#71717a", flexDirection: "row", justifyContent: "space-between" },
});

const NAMES = [
  "Adébáyọ̀ Ọlátúnjí",
  "Chiamaka Ụ̀gọ́chukwu Nwáńkwọ́",
  "José Ñúñez-Gonçalves",
  "Zoë Brontë-Øster",
  "François Lefèvre d’Artagnan",
];

const LONG_COMPANY =
  "Ẹ̀kọ́ Integrated Logistics, Warehousing & Cold-Chain Distribution Services Limited (West Africa Regional Holdings)";

export function FontCheckDocument({ generatedAt }: { generatedAt: string }) {
  const rows = Array.from({ length: 40 }, (_, i) => ({
    service: i === 3 ? `${LONG_COMPANY} — bespoke integration workstream` : `Service line ${i + 1}`,
    qty: (i % 5) + 1,
    cents: 125_000 * ((i % 7) + 1) + 99,
  }));
  const total = rows.reduce((sum, r) => sum + r.cents * r.qty, 0);

  return (
    <Document title="PDF font check" author="Proposals" creator="Proposals">
      <Page size="A4" style={styles.page} wrap>
        <Text style={styles.h1}>PDF font check</Text>
        <Text style={styles.p}>Generated {generatedAt}. Invented data for rendering checks only.</Text>

        <Text style={styles.h2}>Currency</Text>
        <Text style={styles.p}>
          {formatMoney({ cents: 1_250_000, currency: "USD" })} · {formatMoney({ cents: 99, currency: "USD" })} ·{" "}
          {formatMoney({ cents: 123_456_789, currency: "USD" })}
        </Text>

        <Text style={styles.h2}>Accented and combining-mark names</Text>
        {NAMES.map((n) => (
          <Text key={n} style={styles.p}>
            {n}
          </Text>
        ))}

        <Text style={styles.h2}>Very long company name</Text>
        <Text style={styles.p}>Attention: {LONG_COMPANY}</Text>

        <Text style={styles.h2}>Table breaking across pages</Text>
        <View style={styles.head} fixed>
          <Text style={styles.cellService}>Service</Text>
          <Text style={styles.cellQty}>Qty</Text>
          <Text style={styles.cellAmount}>Amount</Text>
        </View>
        {rows.map((r, i) => (
          <View key={i} style={styles.row} wrap={false}>
            <Text style={styles.cellService}>{r.service}</Text>
            <Text style={styles.cellQty}>{r.qty}</Text>
            <Text style={styles.cellAmount}>{formatMoney({ cents: r.cents * r.qty, currency: "USD" })}</Text>
          </View>
        ))}
        <View style={[styles.row, { fontWeight: 700 }]} wrap={false}>
          <Text style={styles.cellService}>Total (one-off)</Text>
          <Text style={styles.cellQty} />
          <Text style={styles.cellAmount}>{formatMoney({ cents: total, currency: "USD" })}</Text>
        </View>

        <View style={styles.footer} fixed>
          <Text>PDF font check</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}
