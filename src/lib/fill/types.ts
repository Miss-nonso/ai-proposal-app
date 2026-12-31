/** Shapes shared by the fill run (server) and the Details step (browser). No runtime dependencies. */

export const FILL_FIELDS = [
  "company_name",
  "contact_name",
  "greeting_name",
  "client_needs",
  "project_scope",
  "goals",
  "recommended_services",
  "deliverables",
  "timeline_notes",
  "start_condition",
] as const;
export type FillField = (typeof FILL_FIELDS)[number];

export const FILL_FIELD_LABELS: Record<FillField, string> = {
  company_name: "Company name",
  contact_name: "Contact name",
  greeting_name: "Greeting name",
  client_needs: "Client needs",
  project_scope: "Project scope",
  goals: "Goals",
  recommended_services: "Recommended services",
  deliverables: "Deliverables",
  timeline_notes: "Timeline notes",
  start_condition: "Start condition",
};

// ---------------------------------------------------------------- stored shape

export type FillSource = { file_ref: string; file_name: string; attachment_id: string; quote: string; verified: boolean };
export type FillOption = FillSource & { value: string };

export type FillSuggestion =
  | { id: string; kind: "text"; field: FillField; origin: "ai"; options: FillOption[]; warnings: string[] }
  | { id: string; kind: "email"; field: "client_email"; origin: "code"; options: FillOption[]; warnings: string[] }
  | {
      id: string;
      kind: "amount";
      field: "line_items";
      origin: "code";
      cents: number;
      currency: "USD" | "OTHER";
      raw: string;
      billing: "monthly" | "one_off" | null;
      source: FillSource;
      warnings: string[];
    }
  | { id: string; kind: "date"; field: "dates"; origin: "code"; iso: string; raw: string; source: FillSource; warnings: string[] }
  | { id: string; kind: "missing"; field: FillField; origin: "ai" | "code"; question: string; warnings: string[] };

