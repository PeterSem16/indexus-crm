import type { IscbcAudit, Row } from "./iscbc-source";
import { getInternalLookupCopy, type InternalLookupCopy } from "../../../client/src/i18n/automation-internal-lookup-copy";
import type { InternalLookupIdentifiers, LookupCandidate } from "../../../shared/automation-internal-lookup";

const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, char =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
const pad = (value: number) => String(value).padStart(2, "0");

/** ISCBC stores local wall-clock datetimes; the driver exposes them as UTC fields, so read UTC parts. */
export function formatIscbcValue(value: unknown, copy: InternalLookupCopy, key = ""): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const date = `${pad(value.getUTCDate())}.${pad(value.getUTCMonth() + 1)}.${value.getUTCFullYear()}`;
    return value.getUTCHours() || value.getUTCMinutes() ? `${date} ${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}` : date;
  }
  if (typeof value === "boolean") return value ? copy.yes : copy.no;
  if (typeof value === "number") {
    if (/price|amount|paid/.test(key)) return value.toLocaleString("sk-SK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return Number.isInteger(value) ? String(value) : String(Math.round(value * 10000) / 10000);
  }
  const text = String(value).trim();
  return text ? text : null;
}

const label = (copy: InternalLookupCopy, key: string) => (copy.fields as Record<string, string>)[key] || key;
const missing = (copy: InternalLookupCopy) => `<span style="color:#9a3412;font-style:italic">${escape(copy.missing)}</span>`;
const cell = (copy: InternalLookupCopy, value: unknown, key: string, multiline = false) => {
  const text = formatIscbcValue(value, copy, key);
  if (text === null) return missing(copy);
  const safe = escape(text);
  return multiline ? safe.replace(/\r?\n/g, "<br>") : safe;
};
const MULTILINE = /note|reason/;

function keyValue(copy: InternalLookupCopy, row: Row, keys: string[]) {
  return `<table role="presentation" style="width:100%;border-collapse:collapse;font-size:13px">${keys.map(key =>
    `<tr><td style="padding:4px 8px;color:#475569;width:38%;vertical-align:top;border-bottom:1px solid #eef2f7">${escape(label(copy, key))}</td>` +
    `<td style="padding:4px 8px;color:#0f172a;vertical-align:top;border-bottom:1px solid #eef2f7">${cell(copy, row[key], key, MULTILINE.test(key))}</td></tr>`).join("")}</table>`;
}
function table(copy: InternalLookupCopy, rows: Row[], keys: string[], limited?: boolean) {
  if (!rows.length) return `<p style="margin:6px 0;color:#64748b;font-size:13px">${escape(copy.noRows)}</p>`;
  const head = keys.map(key => `<th style="text-align:left;padding:5px 6px;background:#f1f5f9;color:#334155;font-weight:600;border-bottom:1px solid #cbd5e1">${escape(label(copy, key))}</th>`).join("");
  const body = rows.map((row, index) => `<tr style="background:${index % 2 ? "#f8fafc" : "#ffffff"}">${keys.map(key => {
    const text = formatIscbcValue(row[key], copy, key);
    return `<td style="padding:4px 6px;vertical-align:top;border-bottom:1px solid #eef2f7;color:#0f172a">${text === null ? `<span style="color:#cbd5e1">—</span>`
      : MULTILINE.test(key) ? escape(text).replace(/\r?\n/g, "<br>") : escape(text)}</td>`;
  }).join("")}</tr>`).join("");
  return `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:12px">${`<thead><tr>${head}</tr></thead>`}<tbody>${body}</tbody></table></div>` +
    (limited ? `<p style="margin:6px 0;color:#9a3412;font-size:12px">${escape(copy.limited)}</p>` : "");
}
function card(number: number, title: string, content: string) {
  return `<div style="margin:0 0 16px;border:1px solid #dbe3ee;border-radius:10px;overflow:hidden;background:#ffffff">
<div style="padding:9px 14px;background:#0f3d66;color:#ffffff;font-size:14px;font-weight:600">${number}. ${escape(title)}</div>
<div style="padding:10px 14px">${content}</div></div>`;
}
const sub = (title: string) => `<h4 style="margin:12px 0 6px;font-size:13px;color:#0f3d66">${escape(title)}</h4>`;

const CLIENT_KEYS = ["cli_id", "pda_title_prefix", "pda_first_name", "pda_middle_name", "pda_last_name", "pda_maiden_name", "pda_title_suffix",
  "pda_birth_date", "pda_id_number", "pda_id_card", "pda_phone_number", "pda_mobile", "pda_mobile2", "pda_other_contact", "pda_email", "pda_email2",
  "pda_email3", "cli_mailinglist", "cli_agree_marketing_news", "cli_agree_sales_news", "cli_rating", "cli_inserted", "cli_note",
  "pda_bank_name", "pda_account_number", "pda_account_bank_code", "pda_IBAN", "pda_SWIFT", "pda_health_insurance_company", "pda_health_insurance_code"];
const CONTRACT_KEYS = ["con_number", "status", "document_status", "template", "product_instance", "hospital", "representative",
  "con_expected_collection_date", "con_contacted", "con_filled", "con_generated", "con_sent", "con_confirmed", "con_returned", "con_validated",
  "con_realized", "con_cancelled", "con_terminated", "termination_requested", "termination_received", "termination_reason", "notice_period",
  "settlement_date", "con_gift_card", "con_collection_kit_number", "con_collection_kit_sent", "con_invoices_by_email", "con_invoices_by_letter",
  "con_invoicing_postponed", "con_saving_bank", "con_note"];
const COLLECTION_KEYS = ["sco_collection_unit_number", "status", "market_product", "hospital", "sco_collection_made", "sco_client_first_name",
  "sco_client_last_name", "sco_client_mobile", "sco_client_birth_date", "sco_child_first_name", "sco_child_last_name", "sco_child_sex",
  "sco_inserted", "sco_paired", "sco_evaluated", "sco_lab_evaluation", "sco_stored", "sco_transferred", "sco_released",
  "sco_waiting_for_dispose", "sco_disposed", "sco_state_detail", "sco_responsible_coordinator", "sco_doctors_note", "sco_laboratory_note", "sco_note"];

export type AuditEnvelope = { senderEmail?: string | null; subject?: string | null; receivedAt?: string | null;
  identifiers: InternalLookupIdentifiers; matchedBy: string[]; generatedAt: Date; archive: { included: number; omitted: number; unavailable: number } | null };

export function renderAuditHtml(audit: IscbcAudit, envelope: AuditEnvelope, locale: string, originalHtml: string) {
  const copy = getInternalLookupCopy(locale);
  const client = audit.client || {};
  const name = [client.pda_title_prefix, client.pda_first_name, client.pda_last_name, client.pda_title_suffix].filter(Boolean).join(" ");
  const cards = [
    card(1, copy.cardContract, audit.contracts.length ? audit.contracts.map(row => keyValue(copy, row, CONTRACT_KEYS)).join("<hr style=\"border:0;border-top:1px dashed #cbd5e1\">")
      : table(copy, [], [])),
    card(2, copy.cardPersons, table(copy, audit.persons, ["con_number", "relation", "pda_title_prefix", "pda_first_name", "pda_last_name",
      "pda_title_suffix", "pda_birth_date", "pda_phone_number", "pda_mobile", "pda_email", "cop_note"], audit.limits.persons)),
    card(3, copy.cardDocuments, table(copy, audit.documents, ["con_number", "name", "status", "template", "type", "created", "note"], audit.limits.documents)),
    card(4, copy.cardServices, table(copy, audit.services, ["con_number", "service", "service_instance", "price_list", "cse_original_price",
      "cse_actual_price", "cse_active", "cse_invoicing_finished", "cse_collection_kit_sent", "cse_note"], audit.limits.services) +
      sub(copy.subPayments) + table(copy, audit.servicePayments, ["con_number", "service_instance", "name", "payment_type", "installments",
      "csp_original_price", "csp_actual_price"], audit.limits.servicePayments)),
    card(5, copy.cardCollection, (audit.collections.length ? audit.collections.map(row => keyValue(copy, row, COLLECTION_KEYS)).join("") : table(copy, [], [])) +
      sub(copy.subCollaborators) + table(copy, audit.collectionCollaborators, ["sco_collection_unit_number", "role", "name"], audit.limits.collectionCollaborators) +
      sub(copy.subResults) + table(copy, audit.collectionResults.map(row => ({ ...row, value: row.value_text ?? row.value_number })),
        ["sco_collection_unit_number", "name", "value", "type"], audit.limits.collectionResults)),
    card(6, copy.cardInvoices, table(copy, audit.invoices, ["inv_invoice_number", "type", "invoice_status", "document_status", "currency",
      "inv_date_of_delivery", "inv_date_of_issue", "inv_dispatch_date", "inv_date_of_payment", "amount", "paid", "inv_fully_paid",
      "inv_variable_symbol", "invoiced_service"], audit.limits.invoices)),
    card(7, copy.cardPhone, table(copy, audit.phoneCalls, ["pho_call_date", "pho_caller", "pho_number", "pho_note", "result"], audit.limits.phoneCalls) +
      sub(copy.subRemarks) + table(copy, audit.remarks, ["rem_date", "rem_login", "rem_note"], audit.limits.remarks)),
    card(8, copy.cardClient, keyValue(copy, client, CLIENT_KEYS) + sub(copy.subAddresses) +
      table(copy, audit.addresses, ["type", "add_name", "add_street_and_number", "add_city", "add_zip", "add_area", "add_country"])),
  ].join("\n");
  const identifiers = Object.entries(envelope.identifiers).map(([key, value]) =>
    `<span style="display:inline-block;margin:2px 6px 2px 0;padding:2px 8px;border-radius:999px;background:#e0f2fe;color:#075985">${escape(label(copy, key))}: ${escape(value)}</span>`).join("");
  const matched = envelope.matchedBy.map(key => escape(label(copy, key))).join(", ");
  const archive = !envelope.archive ? "" : [
    envelope.archive.included ? copy.archiveAttached.replace("{count}", String(envelope.archive.included)) : copy.archiveEmpty,
    envelope.archive.omitted ? copy.archivePartial.replace("{count}", String(envelope.archive.omitted)) : "",
    envelope.archive.unavailable ? copy.archiveUnavailable : "",
  ].filter(Boolean).map(line => `<p style="margin:4px 0;font-size:13px;color:#334155">${escape(line)}</p>`).join("");
  return `<div style="font-family:Segoe UI,Arial,sans-serif;background:#f4f7fb;padding:16px;color:#0f172a">
<div style="max-width:980px;margin:0 auto">
<div style="background:#ffffff;border:1px solid #dbe3ee;border-left:5px solid #0f3d66;border-radius:10px;padding:14px 16px;margin-bottom:16px">
<div style="font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:.04em">${escape(copy.auditTitle)} · ${escape(copy.source)}: ISCBC</div>
<div style="font-size:26px;font-weight:700;margin:4px 0">${escape(audit.clientId)} <span style="font-size:18px;font-weight:600;color:#334155">${escape(name)}</span></div>
<div style="font-size:12px;color:#9a3412;margin-bottom:8px">${escape(copy.internalOnly)}</div>
<table role="presentation" style="font-size:13px;border-collapse:collapse">
<tr><td style="padding:2px 10px 2px 0;color:#64748b">${escape(copy.from)}</td><td>${escape(envelope.senderEmail || "")}</td></tr>
<tr><td style="padding:2px 10px 2px 0;color:#64748b">${escape(copy.subject)}</td><td>${escape(envelope.subject || "")}</td></tr>
<tr><td style="padding:2px 10px 2px 0;color:#64748b">${escape(copy.received)}</td><td>${escape(envelope.receivedAt || "")}</td></tr>
<tr><td style="padding:2px 10px 2px 0;color:#64748b">${escape(copy.matchedBy)}</td><td>${matched}</td></tr>
<tr><td style="padding:2px 10px 2px 0;color:#64748b">${escape(copy.generatedAt)}</td><td>${escape(envelope.generatedAt.toLocaleString("sk-SK", { timeZone: "Europe/Bratislava" }))}</td></tr>
</table>
<div style="margin-top:8px;font-size:12px">${escape(copy.identifiers)}: ${identifiers}</div>
${archive}
</div>
${cards}
<div style="background:#ffffff;border:1px solid #dbe3ee;border-radius:10px;padding:12px 16px">
<div style="font-size:14px;font-weight:600;color:#0f3d66;margin-bottom:8px">${escape(copy.originalEmail)}</div>
<div style="font-size:13px">${originalHtml}</div></div>
</div></div>`;
}

export function renderReviewDescription(locale: string, reason: "not_found" | "no_identifiers" | "ambiguous",
  identifiers: InternalLookupIdentifiers, candidates: LookupCandidate[], envelope: { senderEmail?: string | null; subject?: string | null }, marker: string) {
  const copy = getInternalLookupCopy(locale);
  const intro = reason === "not_found" ? copy.reviewNotFound : reason === "no_identifiers" ? copy.reviewNoIdentifiers : copy.reviewAmbiguous;
  const ids = Object.entries(identifiers).map(([key, value]) => `• ${label(copy, key)}: ${value}`).join("\n");
  const list = candidates.map(candidate => `• ${label(copy, "clientId")} ${candidate.clientId} · ${candidate.name}` +
    (candidate.contractNumbers.length ? ` · ${label(copy, "contractNumber")} ${candidate.contractNumbers.join(", ")}` : "") +
    (candidate.matchedBy.length ? ` · ${copy.matchedBy}: ${candidate.matchedBy.map(key => label(copy, key)).join(", ")}` : "")).join("\n");
  return [intro, `${copy.from}: ${envelope.senderEmail || ""}\n${copy.subject}: ${envelope.subject || ""}`,
    ids ? `${copy.identifiers}:\n${ids}` : "", list ? `${copy.candidates}:\n${list}` : "", `${copy.reference}: ${marker}`]
    .filter(Boolean).join("\n\n");
}
