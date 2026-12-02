import { createRequire } from "node:module";
import { join } from "node:path";
import type { InternalLookupIdentifiers, LookupCandidate } from "../../../shared/automation-internal-lookup";

/**
 * Read-only ISCBC (MSSQL, database CBC) access for client audits.
 * - fixed, parameterized queries only; nothing is generated from AI or email text
 * - credentials only from the server environment (ISCBC_DB_*)
 * - connection/request timeouts and TOP row limits on every list
 * The `mssql` package is loaded at runtime from the application's node_modules
 * (present on CORPCRM01); it is intentionally not bundled.
 */
export type Row = Record<string, any>;
export type IscbcAudit = {
  clientId: string;
  client: Row | null;
  addresses: Row[];
  contracts: Row[];
  persons: Row[];
  documents: Row[];
  services: Row[];
  servicePayments: Row[];
  collections: Row[];
  collectionResults: Row[];
  collectionCollaborators: Row[];
  invoices: Row[];
  phoneCalls: Row[];
  remarks: Row[];
  limits: Record<string, boolean>;
};
export type FoundCandidates = {
  byStrong: Record<string, string[]>; byName: string[];
  candidates: Map<string, LookupCandidate & { surnames: string[] }>;
};
export interface InternalAuditSource {
  find(identifiers: InternalLookupIdentifiers, senderEmail?: string | null): Promise<FoundCandidates>;
  loadAudit(clientId: string): Promise<IscbcAudit>;
}

const LIMIT = { candidates: 25, list: 200, results: 300, phone: 300 };

export function iscbcConfigured(env = process.env) {
  return !!(env.ISCBC_DB_HOST && env.ISCBC_DB_USER && env.ISCBC_DB_PASSWORD);
}

let poolPromise: Promise<any> | null = null;
function loadDriver() {
  try { return createRequire(join(process.cwd(), "package.json"))("mssql"); }
  catch { throw new Error("internal_lookup_source_unavailable"); }
}
async function pool() {
  if (!iscbcConfigured()) throw new Error("internal_lookup_source_unavailable");
  if (!poolPromise) {
    const sql = loadDriver();
    const instanceName = process.env.ISCBC_DB_INSTANCE?.trim();
    poolPromise = new sql.ConnectionPool({
      server: process.env.ISCBC_DB_HOST, database: process.env.ISCBC_DB_NAME || "CBC",
      user: process.env.ISCBC_DB_USER, password: process.env.ISCBC_DB_PASSWORD,
      ...(instanceName ? {} : { port: Number(process.env.ISCBC_DB_PORT || 1433) }),
      options: { encrypt: false, trustServerCertificate: true, readOnlyIntent: true, ...(instanceName ? { instanceName } : {}) },
      connectionTimeout: 10000, requestTimeout: 20000, pool: { max: 3, min: 0, idleTimeoutMillis: 30000 },
    }).connect().catch((error: unknown) => { poolPromise = null; throw error; });
  }
  return poolPromise;
}
async function query(text: string, params: Record<string, string | number> = {}): Promise<Row[]> {
  let connection;
  try { connection = await pool(); } catch { throw new Error("internal_lookup_source_unavailable"); }
  const request = connection.request();
  for (const [name, value] of Object.entries(params)) request.input(name, value);
  try { return (await request.query(text)).recordset || []; }
  catch { throw new Error("internal_lookup_source_failed"); }
}

const NAME = `LTRIM(RTRIM(CONCAT(pd.pda_first_name, ' ', pd.pda_last_name)))`;

async function candidateRows(cliIds: string[]): Promise<Row[]> {
  const ids = cliIds.filter(id => /^\d{1,12}$/.test(id)).slice(0, LIMIT.candidates);
  if (!ids.length) return [];
  // Identifiers are validated digits; bound as parameters to keep the statement fixed.
  const params = Object.fromEntries(ids.map((id, index) => [`c${index}`, Number(id)]));
  const list = ids.map((_, index) => `@c${index}`).join(",");
  const [rows, contracts] = await Promise.all([
    query(`SELECT c.cli_id, ${NAME} AS name, pd.pda_last_name, pd.pda_maiden_name
      FROM Clients c LEFT JOIN PersonalData pd ON pd.per_id=c.per_id AND pd.pda_valid=1
      WHERE (c.cli_deleted=0 OR c.cli_deleted IS NULL) AND c.cli_id IN (${list})`, params),
    query(`SELECT TOP 200 con.cli_id, con.con_number FROM Contracts con WHERE con.cli_id IN (${list})`, params),
  ]);
  return rows.map(row => ({ ...row, contracts: contracts.filter(item => String(item.cli_id) === String(row.cli_id))
    .map(item => String(item.con_number)).join(",") }));
}

export const iscbcSource: InternalAuditSource = {
  async find(identifiers, senderEmail) {
    const byStrong: Record<string, string[]> = {};
    const ids = (rows: Row[]) => [...new Set(rows.map(row => String(row.cli_id)))];
    const live = `(c.cli_deleted=0 OR c.cli_deleted IS NULL)`;
    if (identifiers.clientId) byStrong.clientId = ids(await query(
      `SELECT TOP ${LIMIT.candidates} c.cli_id FROM Clients c WHERE ${live} AND c.cli_id=@id`, { id: Number(identifiers.clientId) }));
    if (identifiers.contractNumber) {
      const raw = identifiers.contractNumber, padded = raw.padStart(10, "0");
      byStrong.contractNumber = ids(await query(`SELECT TOP ${LIMIT.candidates} con.cli_id FROM Contracts con
        JOIN Clients c ON c.cli_id=con.cli_id WHERE ${live} AND con.con_number IN (@raw, @padded)`, { raw, padded }));
    }
    if (identifiers.collectionNumber) {
      const raw = identifiers.collectionNumber, padded = raw.padStart(10, "0");
      byStrong.collectionNumber = ids(await query(`SELECT DISTINCT TOP ${LIMIT.candidates} con.cli_id FROM ServiceCollections sco
        JOIN ContractServices cse ON cse.sco_id=sco.sco_id JOIN Contracts con ON con.con_id=cse.con_id
        JOIN Clients c ON c.cli_id=con.cli_id WHERE ${live} AND sco.sco_collection_unit_number IN (@raw, @padded)`, { raw, padded }));
    }
    const emailQuery = (email: string) => query(`SELECT DISTINCT TOP ${LIMIT.candidates} c.cli_id FROM Clients c
      JOIN PersonalData pd ON pd.per_id=c.per_id AND pd.pda_valid=1
      WHERE ${live} AND @e IN (LOWER(pd.pda_email), LOWER(pd.pda_email2), LOWER(pd.pda_email3), LOWER(pd.pda_email4), LOWER(pd.pda_email5))`,
    { e: email.toLowerCase() });
    if (identifiers.email) byStrong.email = ids(await emailQuery(identifiers.email));
    const sender = senderEmail?.trim().toLowerCase();
    if (sender && sender !== identifiers.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender)) {
      const hits = ids(await emailQuery(sender));
      // An unknown sender (e.g. a relative's address) is not evidence against the request.
      if (hits.length) byStrong.senderEmail = hits;
    }
    let byName: string[] = [];
    if (identifiers.lastName) byName = ids(await query(`SELECT DISTINCT TOP ${LIMIT.candidates} c.cli_id FROM Clients c
      JOIN PersonalData pd ON pd.per_id=c.per_id AND pd.pda_valid=1
      WHERE ${live} AND (pd.pda_last_name=@last OR pd.pda_maiden_name=@last) ${identifiers.firstName ? "AND pd.pda_first_name=@first" : ""}`,
    { last: identifiers.lastName, ...(identifiers.firstName ? { first: identifiers.firstName } : {}) }));
    const all = new Set([...Object.values(byStrong).flat(), ...byName]);
    const candidates = new Map<string, LookupCandidate & { surnames: string[] }>();
    for (const row of await candidateRows([...all])) {
      const id = String(row.cli_id);
      candidates.set(id, { clientId: id, name: String(row.name || ""),
        contractNumbers: String(row.contracts || "").split(",").filter(Boolean).slice(0, 10),
        matchedBy: [...Object.entries(byStrong).filter(([, list]) => list.includes(id)).map(([key]) => key),
          ...(byName.includes(id) ? ["name"] : [])],
        surnames: [row.pda_last_name, row.pda_maiden_name].filter((value): value is string => typeof value === "string" && !!value.trim()) });
    }
    return { byStrong, byName, candidates };
  },

  async loadAudit(clientId) {
    if (!/^\d{1,12}$/.test(clientId)) throw new Error("internal_lookup_invalid_client");
    const cli = Number(clientId);
    const limits: Record<string, boolean> = {};
    const capped = (key: string, rows: Row[], max: number) => { if (rows.length >= max) limits[key] = true; return rows; };
    const [client] = await query(`SELECT c.cli_id, c.cli_inserted, c.cli_note, c.cli_mailinglist, c.cli_rating,
        c.cli_agree_marketing_news, c.cli_agree_sales_news,
        pd.pda_title_prefix, pd.pda_first_name, pd.pda_middle_name, pd.pda_last_name, pd.pda_maiden_name, pd.pda_title_suffix,
        pd.pda_birth_date, pd.pda_id_number, pd.pda_id_card, pd.pda_sex, pd.pda_email, pd.pda_email2, pd.pda_email3,
        pd.pda_mobile, pd.pda_mobile2, pd.pda_phone_number, pd.pda_other_contact, pd.pda_bank_name, pd.pda_account_number,
        pd.pda_account_bank_code, pd.pda_IBAN, pd.pda_SWIFT, pd.pda_health_insurance_company, pd.pda_health_insurance_code
      FROM Clients c LEFT JOIN PersonalData pd ON pd.per_id=c.per_id AND pd.pda_valid=1
      WHERE c.cli_id=@cli AND (c.cli_deleted=0 OR c.cli_deleted IS NULL)`, { cli });
    if (!client) throw new Error("internal_lookup_client_missing");
    const addresses = await query(`SELECT TOP 20 mt.mat_default_name AS type, a.add_name, a.add_street_and_number, a.add_city,
        a.add_zip, a.add_area, a.add_country
      FROM Clients c JOIN MailAddresses a ON a.per_id=c.per_id AND a.add_valid=1
      LEFT JOIN MailAddressTypes mt ON mt.mat_id=a.mat_id WHERE c.cli_id=@cli ORDER BY a.mat_id`, { cli });
    const contracts = capped("contracts", await query(`SELECT TOP 20 con.con_id, con.con_number, cs.csa_default_name AS status,
        ds.dst_default_name AS document_status, ct.cte_name AS template, mpi.mpi_name AS product_instance, h.hos_name AS hospital,
        con.con_expected_collection_date, con.con_contacted, con.con_filled, con.con_generated, con.con_sent, con.con_confirmed,
        con.con_returned, con.con_validated, con.con_realized, con.con_cancelled, con.con_terminated,
        con.CON_TerminationRequested AS termination_requested, con.CON_TERMINATION_RECEIVED AS termination_received,
        con.CON_TERMINATION_RECEIVED_REASON AS termination_reason, con.CON_NoticePeriod AS notice_period,
        con.CON_SettlementDate AS settlement_date, con.con_gift_card, con.con_collection_kit_number,
        con.con_collection_kit_sent, con.con_invoices_by_email, con.con_invoices_by_letter, con.con_invoicing_postponed,
        con.con_saving_bank, con.con_note, ${NAME.replace(/pd\./g, "rpd.")} AS representative
      FROM Contracts con LEFT JOIN ContractStatuses cs ON cs.csa_id=con.csa_id
      LEFT JOIN DocumentStatuses ds ON ds.dst_id=con.dst_id LEFT JOIN ContractTemplates ct ON ct.cte_id=con.cte_id
      LEFT JOIN MarketProductInstances mpi ON mpi.mpi_id=ct.mpi_id LEFT JOIN Hospitals h ON h.hos_id=con.hos_id
      LEFT JOIN Representants r ON r.rer_id=con.rer_id LEFT JOIN PersonalData rpd ON rpd.per_id=r.per_id AND rpd.pda_valid=1
      WHERE con.cli_id=@cli ORDER BY con.con_id`, { cli }), 20);
    const contractFilter = `con_id IN (SELECT con_id FROM Contracts WHERE cli_id=@cli)`;
    const persons = capped("persons", await query(`SELECT TOP ${LIMIT.list} con.con_number, rt.pcr_default_name AS relation,
        pd.pda_title_prefix, pd.pda_first_name, pd.pda_last_name, pd.pda_title_suffix, pd.pda_sex, pd.pda_birth_date,
        pd.pda_phone_number, pd.pda_mobile, pd.pda_email, cp.cop_note
      FROM ContractsPersons cp JOIN Contracts con ON con.con_id=cp.con_id
      LEFT JOIN PersonsContractsRelationTypes rt ON rt.pcr_id=cp.pcr_id
      LEFT JOIN PersonalData pd ON pd.per_id=cp.per_id AND pd.pda_valid=1
      WHERE cp.${contractFilter} ORDER BY rt.pcr_order`, { cli }), LIMIT.list);
    const documents = capped("documents", await query(`SELECT TOP ${LIMIT.list} * FROM (
        SELECT con.con_number, d.cdo_name AS name, ds.dst_default_name AS status, dt.dte_name AS template,
          dty.dty_default_name AS type, d.cdo_inserted AS created, d.cdo_note AS note
        FROM ContractDocuments d JOIN Contracts con ON con.con_id=d.con_id
        LEFT JOIN DocumentStatuses ds ON ds.dst_id=d.dst_id LEFT JOIN DocumentTemplates dt ON dt.dte_id=d.dte_id
        LEFT JOIN DocumentTypes dty ON dty.dty_id=dt.dty_id WHERE d.${contractFilter}
        UNION ALL
        SELECT con.con_number, e.edo_name, ds.dst_default_name, NULL, NULL, e.edo_inserted, e.edo_note
        FROM ExternalDocuments e JOIN Contracts con ON con.con_id=e.con_id
        LEFT JOIN DocumentStatuses ds ON ds.dst_id=e.dst_id WHERE e.${contractFilter}) docs ORDER BY created`, { cli }), LIMIT.list);
    const services = capped("services", await query(`SELECT TOP ${LIMIT.list} con.con_number, cse.cse_id, s.ser_name AS service,
        si.sin_name AS service_instance, pl.pri_name AS price_list, cse.cse_original_price, cse.cse_actual_price,
        cse.cse_active, cse.cse_invoicing_finished, cse.cse_collection_kit_sent, cse.cse_note
      FROM ContractServices cse JOIN Contracts con ON con.con_id=cse.con_id
      LEFT JOIN ServiceInstances si ON si.sin_id=cse.sin_id LEFT JOIN Services s ON s.ser_id=si.ser_id
      LEFT JOIN PriceLists pl ON pl.pri_id=cse.pri_id WHERE cse.${contractFilter} ORDER BY cse.cse_id`, { cli }), LIMIT.list);
    const servicePayments = capped("servicePayments", await query(`SELECT TOP ${LIMIT.list} con.con_number, si.sin_name AS service_instance,
        plp.plp_name AS name, pty.pty_name AS payment_type, pty.pty_installments_count AS installments,
        csp.csp_original_price, csp.csp_actual_price
      FROM ContractServicePayments csp JOIN ContractServices cse ON cse.cse_id=csp.cse_id
      JOIN Contracts con ON con.con_id=cse.con_id LEFT JOIN ServiceInstances si ON si.sin_id=cse.sin_id
      LEFT JOIN PriceListPayments plp ON plp.plp_id=csp.plp_id LEFT JOIN PaymentTypes pty ON pty.pty_id=plp.pty_id
      WHERE cse.${contractFilter}`, { cli }), LIMIT.list);
    const collectionFilter = `sco_id IN (SELECT cse.sco_id FROM ContractServices cse JOIN Contracts con ON con.con_id=cse.con_id WHERE con.cli_id=@cli)`;
    const collections = capped("collections", await query(`SELECT TOP 20 sco.sco_id, sco.sco_collection_unit_number,
        cst.csu_default_name AS status, h.hos_name AS hospital, mp.mpr_name AS market_product, sco.sco_collection_made,
        sco.sco_client_first_name, sco.sco_client_last_name, sco.sco_client_mobile, sco.sco_client_birth_date,
        sco.sco_child_first_name, sco.sco_child_last_name, sco.sco_child_sex, sco.sco_state_detail,
        sco.sco_inserted, sco.sco_paired, sco.sco_evaluated, sco.sco_lab_evaluation, sco.sco_stored, sco.sco_transferred,
        sco.sco_released, sco.sco_waiting_for_dispose, sco.sco_disposed, sco.sco_responsible_coordinator,
        sco.sco_doctors_note, sco.sco_laboratory_note, sco.sco_note
      FROM ServiceCollections sco LEFT JOIN CollectionStatuses cst ON cst.csu_id=sco.csu_id
      LEFT JOIN Hospitals h ON h.hos_id=sco.hos_id LEFT JOIN MarketProducts mp ON mp.mpr_id=sco.mpr_id
      WHERE sco.${collectionFilter}`, { cli }), 20);
    const collectionResults = capped("collectionResults", await query(`SELECT TOP ${LIMIT.results} sco.sco_collection_unit_number,
        t.cet_name AS name, t.cet_datatype AS type, COALESCE(r.cev_value_text_update, r.cev_value_text) AS value_text,
        COALESCE(r.cev_value_number_update, r.cev_value_number) AS value_number
      FROM CollectionEvaluationResults r JOIN ServiceCollections sco ON sco.sco_id=r.sco_id
      LEFT JOIN CollectionEvaluationTemplates t ON t.cet_id=r.cet_id WHERE r.${collectionFilter} ORDER BY t.cet_order`, { cli }), LIMIT.results);
    const collectionCollaborators = capped("collectionCollaborators", await query(`SELECT TOP 50 sco.sco_collection_unit_number,
        cc.agt_id, ${NAME} AS name
      FROM CollectionCollaborators cc JOIN ServiceCollections sco ON sco.sco_id=cc.sco_id
      LEFT JOIN Collaborators d ON d.doc_id=cc.doc_id LEFT JOIN PersonalData pd ON pd.per_id=d.per_id AND pd.pda_valid=1
      WHERE cc.${collectionFilter}`, { cli }), 50);
    if (collectionCollaborators.length) {
      // Reference names are read generically: the agreement-type name column is not part of the fixed schema map.
      const types = await query(`SELECT TOP 100 * FROM CollaborationAgreementTypes`);
      const nameKey = types[0] && Object.keys(types[0]).find(key => /_default_name$|_name$/i.test(key));
      const byId = new Map(types.map(row => [String(row.agt_id), nameKey ? row[nameKey] : null]));
      for (const row of collectionCollaborators) { row.role = byId.get(String(row.agt_id)) ?? null; delete row.agt_id; }
    }
    const invoices = capped("invoices", await query(`SELECT TOP ${LIMIT.list} i.inv_id, i.inv_invoice_number, it.ity_default_name AS type,
        ist.ist_default_name AS invoice_status, ds.dst_default_name AS document_status, i.cur_code_account AS currency,
        i.inv_date_of_delivery, i.inv_date_of_issue, i.inv_dispatch_date, i.inv_date_of_payment,
        i.inv_amount_cur_account_with_vat AS amount, i.inv_paid_cur_account AS paid, i.inv_fully_paid, i.inv_variable_symbol,
        (SELECT TOP 1 iit.iit_label FROM InvoiceItems iit WHERE iit.inv_id=i.inv_id ORDER BY iit.iit_position) AS invoiced_service
      FROM Invoices i JOIN ContractServices cse ON cse.cse_id=i.cse_id
      LEFT JOIN InvoiceTypes it ON it.ity_id=i.ity_id LEFT JOIN InvoiceStatuses ist ON ist.ist_id=i.ist_id
      LEFT JOIN DocumentStatuses ds ON ds.dst_id=i.dst_id WHERE cse.${contractFilter} ORDER BY i.inv_date_of_issue`, { cli }), LIMIT.list);
    const phoneCalls = capped("phoneCalls", await query(`SELECT TOP ${LIMIT.phone} p.pho_call_date, p.pho_caller, p.pho_number,
        p.pho_note, r.phr_default_name AS result
      FROM PhoneCommunications p LEFT JOIN PhoneCallResults r ON r.phr_id=p.phr_id
      WHERE (p.pho_deleted=0 OR p.pho_deleted IS NULL) AND (p.cli_id=@cli OR p.${contractFilter}) ORDER BY p.pho_call_date`, { cli }), LIMIT.phone);
    const remarks = capped("remarks", await query(`SELECT TOP ${LIMIT.phone} rem.rem_date, rem.rem_login, rem.rem_note
      FROM Remarks rem WHERE (rem.rem_deleted=0 OR rem.rem_deleted IS NULL) AND (rem.cli_id=@cli OR rem.${contractFilter})
      ORDER BY rem.rem_date`, { cli }), LIMIT.phone);
    return { clientId, client, addresses, contracts, persons, documents, services, servicePayments, collections,
      collectionResults, collectionCollaborators, invoices, phoneCalls, remarks, limits };
  },
};
