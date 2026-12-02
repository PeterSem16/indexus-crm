import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, pool } from "../db";
import { storage } from "../storage";
import { taskGroups } from "../../shared/schema";
import { decideLookupMatch, internalLookupIssues, type InternalLookupConfig, type LookupCandidate } from "../../shared/automation-internal-lookup";
import { loadAnalysisSource, mailboxRequest, prepareSourceMailbox, type AnalysisSource } from "./automation-analysis-source";
import { originalEmailBytes } from "./automation-forward-source";
import { forwardedMessageContent } from "./automation-forward-content";
import { iscbcSource, type InternalAuditSource } from "./iscbc/iscbc-source";
import { extractLookupRequest } from "./iscbc/internal-lookup-extract";
import { renderAuditHtml, renderReviewDescription } from "./iscbc/internal-lookup-render";
import { LOOKUP_HEADER, LOOKUP_SUBJECT_MARK, buildMailboxArchive, normalizeLookupMailboxes, openSelectedMailboxes, searchTerms, sendInternalDelivery,
  DeliveryUncertain, type DeliveryFile } from "./iscbc/internal-lookup-mail";
import { getInternalLookupCopy } from "../../client/src/i18n/automation-internal-lookup-copy";

type ActionResult = { ok: boolean; output?: any; error?: string };
type TaskDelivery = (config: any, ctx: any, runId: string) => Promise<ActionResult>;

export const INTERNAL_LOOKUP_SCHEMA = `
CREATE TABLE IF NOT EXISTS automation_internal_lookups (
 dedupe_key text PRIMARY KEY, state text NOT NULL, rule_id varchar NOT NULL, event_id varchar NOT NULL,
 outcome text, task_id varchar, client_ref text, error text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);`;
let schemaReady: Promise<unknown> | undefined;
const ensure = () => schemaReady ||= pool.query(INTERNAL_LOOKUP_SCHEMA).catch(error => { schemaReady = undefined; throw error; });

/** Claim store: one delivery per rule+event. A stuck "sending" claim is never retried automatically. */
export type ClaimStore = {
  claim(key: string, ruleId: string, eventId: string, state: "sending" | "reviewing"): Promise<{ claimed: boolean; state?: string; taskId?: string | null }>;
  finish(key: string, state: "sent" | "review" | "failed", values?: { taskId?: string; clientRef?: string; error?: string }): Promise<void>;
};
const claims: ClaimStore = {
  async claim(key, ruleId, eventId, state) {
    await ensure();
    const { rows } = await pool.query(`INSERT INTO automation_internal_lookups(dedupe_key,state,rule_id,event_id) VALUES($1,$2,$3,$4)
      ON CONFLICT(dedupe_key) DO UPDATE SET state=EXCLUDED.state, updated_at=now(), error=NULL
      WHERE automation_internal_lookups.state='failed' RETURNING dedupe_key`, [key, state, ruleId, eventId]);
    if (rows.length) return { claimed: true };
    const existing = await pool.query("SELECT state, task_id FROM automation_internal_lookups WHERE dedupe_key=$1", [key]);
    return { claimed: false, state: existing.rows[0]?.state, taskId: existing.rows[0]?.task_id };
  },
  async finish(key, state, values = {}) {
    await pool.query(`UPDATE automation_internal_lookups SET state=$2, task_id=COALESCE($3,task_id), client_ref=COALESCE($4,client_ref),
      error=$5, updated_at=now() WHERE dedupe_key=$1`, [key, state, values.taskId ?? null, values.clientRef ?? null, values.error ?? null]);
  },
};

export type InternalLookupServices = {
  source: typeof loadAnalysisSource; extract: typeof extractLookupRequest; iscbc: InternalAuditSource;
  original: typeof originalEmailBytes;
  headers: (source: AnalysisSource) => Promise<{ headers: { name: string; value: string }[]; internetMessageId: string | null }>;
  creator: (id: string) => Promise<{ id: string; role: string } | null>;
  mailboxes: typeof openSelectedMailboxes; archive: typeof buildMailboxArchive; send: typeof sendInternalDelivery;
  verifyGroup: (id: string) => Promise<void>; claims: ClaimStore; now: () => Date; prepare: typeof prepareSourceMailbox;
};
const services: InternalLookupServices = {
  source: loadAnalysisSource, extract: extractLookupRequest, iscbc: iscbcSource, original: originalEmailBytes,
  headers: async source => {
    const message = await mailboxRequest(source, "?$select=internetMessageHeaders,internetMessageId");
    return { headers: Array.isArray(message.internetMessageHeaders) ? message.internetMessageHeaders : [],
      internetMessageId: typeof message.internetMessageId === "string" ? message.internetMessageId : null };
  },
  creator: async id => { const user = await storage.getUser(id); return user?.isActive ? { id: user.id, role: user.role } : null; },
  mailboxes: openSelectedMailboxes, archive: buildMailboxArchive, send: sendInternalDelivery,
  verifyGroup: async id => {
    const [group] = await db.select({ id: taskGroups.id }).from(taskGroups).where(and(eq(taskGroups.id, id), eq(taskGroups.isBackOffice, true)));
    if (!group) throw new Error("internal_lookup_back_office_unavailable");
  },
  claims, now: () => new Date(), prepare: prepareSourceMailbox,
};

const LOCALES: Record<string, string> = { SK: "sk", CZ: "cs", HU: "hu", RO: "ro", IT: "it", DE: "de" };
export const internalLookupKey = (ctx: any) => createHash("sha256")
  .update(JSON.stringify(["internal-lookup-v1", ctx.rule.id, ctx.event.id])).digest("hex");

export async function executeInternalLookup(config: InternalLookupConfig, ctx: any, runId: string, taskDelivery: TaskDelivery,
  dependencies: InternalLookupServices = services): Promise<ActionResult> {
  const key = internalLookupKey(ctx);
  let claimed = false;
  // Once an email was sent or a review task created, the claim must never become retryable again.
  let completed: { state: "sent" | "review"; values: { taskId?: string; clientRef?: string }; output: any } | null = null;
  try {
    if (internalLookupIssues(config).length) throw new Error("internal_lookup_invalid_configuration");
    const source = await dependencies.source(ctx.rule, ctx.event);
    if (!source || source.channel !== "email" || !source.message?.externalId || source.communication.id !== ctx.communication?.id)
      throw new Error("internal_lookup_source_not_eligible");
    const subject = String(source.communication.subject || "");
    if (subject.includes(LOOKUP_SUBJECT_MARK)) return { ok: true, output: { skipped: "own_delivery" } };
    await dependencies.prepare(source);
    const receivingMailbox = source.mailboxEmail?.trim().toLowerCase();
    if (!receivingMailbox || !source.mailboxToken) throw new Error("internal_lookup_mailbox_unavailable");
    // Our own delivery must never trigger another lookup (loop protection).
    const { headers, internetMessageId } = await dependencies.headers(source);
    if (headers.some(header => String(header?.name).toLowerCase() === LOOKUP_HEADER.toLowerCase()))
      return { ok: true, output: { skipped: "own_delivery" } };

    const existing = await dependencies.claims.claim(key, ctx.rule.id, ctx.event.id, "sending");
    if (!existing.claimed) {
      if (existing.state === "sent" || existing.state === "review")
        return { ok: true, output: { duplicate: true, outcome: existing.state, taskId: existing.taskId || undefined } };
      throw new Error("internal_lookup_delivery_uncertain");
    }
    claimed = true;

    const extraction = await dependencies.extract(source.text, subject);
    if (!extraction.isClientDataRequest) {
      await dependencies.claims.finish(key, "failed", { error: "not_a_client_data_request" });
      claimed = false;
      return { ok: true, output: { skipped: "not_a_client_data_request" } };
    }
    const identifiers = extraction.identifiers;
    const found = await dependencies.iscbc.find(identifiers, source.senderEmail);
    const decision = decideLookupMatch(identifiers, found);
    const country = source.communication.countryCode || null;
    const locale = (country && LOCALES[country]) || "sk";
    const envelope = { senderEmail: source.senderEmail, subject };

    if (decision.kind !== "match") {
      await dependencies.verifyGroup(config.reviewTaskGroupId);
      const candidates: LookupCandidate[] = decision.kind === "ambiguous" ? decision.candidates : [];
      const reason = decision.kind === "ambiguous" ? "ambiguous" : decision.reason;
      const copy = getInternalLookupCopy(locale);
      const marker = `[INDEXUS-LOOKUP:${key}]`;
      const description = renderReviewDescription(locale, reason, identifiers, candidates, envelope, marker).replace(/\{\{/g, "{\u200b{");
      const result = await taskDelivery({ taskActionVersion: 2, taskGroupId: config.reviewTaskGroupId, ...(country ? { country } : {}),
        title: "{{lookupReview.title}}", description: "{{lookupReview.description}}", taskText: "{{lookupReview.description}}",
        priority: "medium", createdByUserId: ctx.rule.createdByUserId },
        { ...ctx, lookupReview: { title: copy.reviewTitle, description } }, runId);
      if (!result.ok || !result.output?.taskId) throw new Error("internal_lookup_review_failed");
      completed = { state: "review", values: { taskId: String(result.output.taskId) }, output: { routedToBackOffice: true,
        reason: decision.reason, candidateCount: candidates.length, taskId: result.output.taskId } };
      await dependencies.claims.finish(key, "review", completed.values);
      claimed = false;
      return { ok: true, output: completed.output };
    }

    const audit = await dependencies.iscbc.loadAudit(decision.clientId);
    const matchedBy = found.candidates.get(decision.clientId)?.matchedBy || [];
    const original = await dependencies.original(source);
    let archive: { included: number; omitted: number; unavailable: number } | null = null;
    const files: DeliveryFile[] = [{ name: "original-email.eml", type: "message/rfc822", bytes: original }];
    if (config.includeMailboxArchive) {
      const creator = await dependencies.creator(ctx.rule.createdByUserId);
      if (!creator) throw new Error("internal_lookup_rule_owner_inactive");
      // The action's own choice is authoritative (an empty list = receiving mailbox only).
      // Only actions saved before the picker existed fall back to the rule's analysis mailbox filter.
      const selections = normalizeLookupMailboxes(Array.isArray(config.mailboxes) ? config.mailboxes
        : (ctx.rule.trigger as any)?.analysis?.mailboxes);
      const { opened, unavailable } = await dependencies.mailboxes(source, selections, creator);
      const client = audit.client || {};
      const emails = [client.pda_email, client.pda_email2, client.pda_email3].filter((value): value is string => typeof value === "string");
      const numbers = [...audit.contracts.map(row => String(row.con_number || "").trim()),
        ...audit.collections.map(row => String(row.sco_collection_unit_number || "").trim())];
      const built = await dependencies.archive(opened, searchTerms(emails, numbers), internetMessageId);
      archive = { included: built.included, omitted: built.omitted, unavailable: unavailable + built.unavailable };
      if (built.zip) files.push({ name: `client-${decision.clientId}-emails.zip`, type: "application/zip", bytes: built.zip });
    }
    const content = forwardedMessageContent(source.text, "email");
    const html = renderAuditHtml(audit, { ...envelope, receivedAt: source.communication.receivedAt ? String(source.communication.receivedAt) : null,
      identifiers, matchedBy, generatedAt: dependencies.now(), archive }, locale, content.html);
    const name = [audit.client?.pda_first_name, audit.client?.pda_last_name].filter(Boolean).join(" ");
    const copy = getInternalLookupCopy(locale);
    await dependencies.send({ token: source.mailboxToken }, {
      to: receivingMailbox, marker: key,
      subject: `${LOOKUP_SUBJECT_MARK} ${copy.auditTitle}: ${decision.clientId}${name ? ` ${name}` : ""}`.slice(0, 250),
      html }, files, async () => {});
    completed = { state: "sent", values: { clientRef: decision.clientId }, output: { delivered: true, clientId: decision.clientId,
      matchedBy, deliveredTo: "receiving_mailbox", attachmentCount: files.length, archive } };
    await dependencies.claims.finish(key, "sent", completed.values);
    claimed = false;
    return { ok: true, output: completed.output };
  } catch (error) {
    if (completed) {
      // The irreversible step already happened: retry bookkeeping once; otherwise the claim stays "sending" (never retried).
      await dependencies.claims.finish(key, completed.state, completed.values).catch(() => undefined);
      return { ok: true, output: { ...completed.output, bookkeepingWarning: true } };
    }
    const code = error instanceof Error && /^internal_lookup_[a-z_]+$/.test(error.message) ? error.message : "internal_lookup_failed";
    // An uncertain send stays claimed as "sending" so that no duplicate email is produced by a retry.
    if (claimed && !(error instanceof DeliveryUncertain))
      await dependencies.claims.finish(key, "failed", { error: code }).catch(() => undefined);
    return { ok: false, error: code };
  }
}
