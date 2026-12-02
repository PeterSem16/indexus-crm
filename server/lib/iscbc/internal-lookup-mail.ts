import { randomUUID } from "node:crypto";
import { open, readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EmlZipWriter, safeEmlName } from "../omni-eml-zip";
import { prepareSourceMailbox, type AnalysisSource } from "../automation-analysis-source";
import type { AnalysisMailboxSelection } from "../../../shared/automation-analysis";

const GRAPH = "https://graph.microsoft.com/v1.0";
export const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;
const MAX_ARCHIVE_MESSAGES = 60;
const MAX_MESSAGE_BYTES = 15 * 1024 * 1024;
export const LOOKUP_HEADER = "X-INDEXUS-Internal-Lookup";
export const LOOKUP_SUBJECT_MARK = "[INDEXUS ISCBC]";

/** Graph path of the exact mailbox (kept local so this module does not depend on newer source helpers). */
export function lookupMailboxPath(source: AnalysisSource) {
  const kind = (source as { mailboxKind?: string }).mailboxKind;
  if (source.systemMailboxCountry || kind === "shared") {
    if (!source.mailboxEmail) throw new Error("internal_lookup_mailbox_unavailable");
    return `/users/${encodeURIComponent(source.mailboxEmail)}`;
  }
  return "/me";
}

export type OpenedMailbox = { token: string; path: string; label: string };
type Fetcher = typeof fetch;

/** Opens each explicitly selected mailbox with the same ownership/connection policy as the analysis source. */
export async function openSelectedMailboxes(source: AnalysisSource, selections: AnalysisMailboxSelection[] | undefined,
  ruleCreator: { id: string; role: string }) {
  const opened: OpenedMailbox[] = [];
  let unavailable = 0;
  // The receiving mailbox is always searched; additional mailboxes only when explicitly selected.
  if (source.mailboxToken) opened.push({ token: source.mailboxToken, path: lookupMailboxPath(source), label: source.mailboxEmail || "" });
  const admin = ["admin", "superadmin", "owner"].includes(ruleCreator.role);
  for (const selection of selections || []) {
    if (selection.kind === "system") continue; // system mailboxes are only used as the receiving source itself
    const email = selection.kind === "shared" ? selection.email.trim().toLowerCase() : undefined;
    if (opened.some(item => email ? item.label.toLowerCase() === email : false)) continue;
    // Selecting a mailbox is never a permission grant: same rule as the analysis source.
    if (selection.userId !== ruleCreator.id && !admin) { unavailable++; continue; }
    const probe: AnalysisSource = { channel: "email", ownerUserId: selection.userId, text: "", communication: {} as any,
      message: { externalId: "lookup" } as any, ...(email ? { mailboxEmail: email, mailboxKind: "shared" as const } : {}) };
    try {
      await prepareSourceMailbox(probe);
      // Never substitute another mailbox for an explicitly selected shared one.
      if (email && probe.mailboxEmail?.trim().toLowerCase() !== email) { unavailable++; continue; }
      const path = lookupMailboxPath(probe);
      if (opened.some(item => item.path === path && item.label.toLowerCase() === (probe.mailboxEmail || "").toLowerCase())) continue;
      opened.push({ token: probe.mailboxToken!, path, label: probe.mailboxEmail || "" });
    } catch { unavailable++; }
  }
  return { opened, unavailable };
}

const kqlValue = (value: string) => value.replace(/["\\]/g, "");
/** Exact terms only (client emails and contract/collection numbers); never free text from the email. */
export function searchTerms(emails: string[], numbers: string[]) {
  return [...new Set([...emails.map(email => email.trim().toLowerCase()).filter(email => /^[^\s@"]+@[^\s@"]+\.[^\s@"]+$/.test(email)),
    ...numbers.filter(number => /^\d{4,20}$/.test(number))])].slice(0, 8).map(kqlValue);
}

export async function buildMailboxArchive(mailboxes: OpenedMailbox[], terms: string[], excludeInternetMessageId: string | null,
  fetcher: Fetcher = fetch) {
  const seen = new Set<string>(excludeInternetMessageId ? [excludeInternetMessageId] : []);
  const found: { mailbox: OpenedMailbox; id: string; subject: string; received: string }[] = [];
  let unavailable = 0;
  for (const mailbox of mailboxes) for (const term of terms) {
    const url = `${GRAPH}${mailbox.path}/messages?$search=${encodeURIComponent(`"${term}"`)}&$top=25&$select=id,subject,receivedDateTime,internetMessageId,internetMessageHeaders`;
    try {
      const response = await fetcher(url, { headers: { Authorization: `Bearer ${mailbox.token}` }, signal: AbortSignal.timeout(20000) });
      if (!response.ok) { unavailable++; continue; }
      const data: any = await response.json();
      for (const message of Array.isArray(data.value) ? data.value : []) {
        const key = String(message.internetMessageId || message.id);
        if (seen.has(key)) continue;
        // Never archive our own audit deliveries.
        if (String(message.subject || "").includes(LOOKUP_SUBJECT_MARK) ||
            (message.internetMessageHeaders || []).some((header: any) => String(header?.name).toLowerCase() === LOOKUP_HEADER.toLowerCase())) continue;
        seen.add(key);
        found.push({ mailbox, id: String(message.id), subject: String(message.subject || "email"), received: String(message.receivedDateTime || "") });
      }
    } catch { unavailable++; }
  }
  found.sort((a, b) => b.received.localeCompare(a.received));
  const selected = found.slice(0, MAX_ARCHIVE_MESSAGES);
  let omitted = found.length - selected.length, included = 0, total = 0;
  if (!selected.length) return { zip: null as Buffer | null, included, omitted, unavailable };
  const path = join(tmpdir(), `indexus-lookup-${randomUUID()}.zip`);
  const handle = await open(path, "wx", 0o600);
  try {
    const writer = new EmlZipWriter(handle);
    const names = new Set<string>();
    for (const item of selected) {
      try {
        const response = await fetcher(`${GRAPH}${item.mailbox.path}/messages/${encodeURIComponent(item.id)}/$value`,
          { headers: { Authorization: `Bearer ${item.mailbox.token}` }, signal: AbortSignal.timeout(30000) });
        if (!response.ok) { omitted++; continue; }
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!bytes.length || bytes.length > MAX_MESSAGE_BYTES || total + bytes.length > MAX_ARCHIVE_BYTES) { omitted++; continue; }
        const date = item.received.slice(0, 10) || "undated";
        let name = `${date} ${safeEmlName(item.subject)}`.slice(0, 110);
        for (let index = 2; names.has(name.toLowerCase()); index++) name = `${date} ${safeEmlName(item.subject)} (${index})`.slice(0, 120);
        names.add(name.toLowerCase());
        await writer.add(`${name}.eml`, bytes);
        total += bytes.length; included++;
      } catch { omitted++; }
    }
    if (!included) return { zip: null, included, omitted, unavailable };
    await writer.finish();
    await handle.close();
    return { zip: await readFile(path), included, omitted, unavailable };
  } finally {
    await handle.close().catch(() => {});
    await unlink(path).catch(() => {});
  }
}

export type DeliveryFile = { name: string; type: string; bytes: Buffer };
export class DeliveryUncertain extends Error { constructor() { super("internal_lookup_delivery_uncertain"); } }

/**
 * Draft → attachments (upload session for large files) → send, from the receiving mailbox's own
 * connection to that one internal address. `beforeSend` runs right before the irreversible step.
 */
export async function sendInternalDelivery(mailbox: { token: string }, message: { to: string; subject: string; html: string; marker: string },
  files: DeliveryFile[], beforeSend: () => Promise<void>, fetcher: Fetcher = fetch) {
  const auth = { Authorization: `Bearer ${mailbox.token}` };
  const json = { ...auth, "Content-Type": "application/json" };
  const draftResponse = await fetcher(`${GRAPH}/me/messages`, { method: "POST", headers: json, signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ subject: message.subject, body: { contentType: "HTML", content: message.html },
      toRecipients: [{ emailAddress: { address: message.to } }],
      internetMessageHeaders: [{ name: LOOKUP_HEADER, value: message.marker }] }) });
  if (!draftResponse.ok) throw new Error("internal_lookup_send_rejected");
  const draftId = String(((await draftResponse.json()) as any).id || "");
  if (!draftId) throw new Error("internal_lookup_send_rejected");
  const base = `${GRAPH}/me/messages/${encodeURIComponent(draftId)}`;
  const discard = () => fetcher(base, { method: "DELETE", headers: auth, signal: AbortSignal.timeout(15000) }).catch(() => undefined);
  try {
    for (const file of files) {
      if (file.bytes.length < 3 * 1024 * 1024) {
        const response = await fetcher(`${base}/attachments`, { method: "POST", headers: json, signal: AbortSignal.timeout(60000),
          body: JSON.stringify({ "@odata.type": "#microsoft.graph.fileAttachment", name: file.name, contentType: file.type,
            contentBytes: file.bytes.toString("base64") }) });
        if (!response.ok) throw new Error("internal_lookup_send_rejected");
        continue;
      }
      const session = await fetcher(`${base}/attachments/createUploadSession`, { method: "POST", headers: json, signal: AbortSignal.timeout(20000),
        body: JSON.stringify({ AttachmentItem: { attachmentType: "file", name: file.name, size: file.bytes.length, contentType: file.type } }) });
      if (!session.ok) throw new Error("internal_lookup_send_rejected");
      const uploadUrl = String(((await session.json()) as any).uploadUrl || "");
      if (!uploadUrl.startsWith("https://")) throw new Error("internal_lookup_send_rejected");
      const chunk = 10 * 327680; // multiple of 320 KiB as Graph requires
      for (let start = 0; start < file.bytes.length; start += chunk) {
        const end = Math.min(start + chunk, file.bytes.length);
        // The upload URL is pre-authorized; sending the bearer token there is rejected by Graph.
        const response = await fetcher(uploadUrl, { method: "PUT", signal: AbortSignal.timeout(60000), headers: {
          "Content-Type": "application/octet-stream", "Content-Length": String(end - start),
          "Content-Range": `bytes ${start}-${end - 1}/${file.bytes.length}` }, body: file.bytes.subarray(start, end) });
        if (!response.ok) throw new Error("internal_lookup_send_rejected");
      }
    }
    await beforeSend();
  } catch (error) { await discard(); throw error; }
  let response: Response;
  try { response = await fetcher(`${base}/send`, { method: "POST", headers: auth, signal: AbortSignal.timeout(30000) }); }
  catch { throw new DeliveryUncertain(); }
  if (response.status >= 500) throw new DeliveryUncertain();
  if (!response.ok) { await discard(); throw new Error("internal_lookup_send_rejected"); }
}
