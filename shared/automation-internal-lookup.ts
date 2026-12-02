/**
 * THEN action "Internal systems lookup": a read-only client audit from an internal
 * source (ISCBC pilot), delivered ONLY to the internal mailbox that received the
 * triggering email. Never to the customer, never to an address from email content.
 */
export const INTERNAL_LOOKUP_SOURCES = ["iscbc", "callcenter_mysql"] as const;
export type InternalLookupSource = typeof INTERNAL_LOOKUP_SOURCES[number];
/** Sources that have a working, reviewed read-only connector. */
export const CONNECTED_INTERNAL_LOOKUP_SOURCES: readonly InternalLookupSource[] = ["iscbc"];

export type InternalLookupConfig = {
  internalLookupVersion: 1;
  sources: InternalLookupSource[];
  /** Search the rule's selected personal/shared mailboxes for the client's emails and attach them as a ZIP. */
  includeMailboxArchive: boolean;
  /** Back Office group that receives ambiguous / unmatched requests. Nothing is sent in that case. */
  reviewTaskGroupId: string;
  /** Extra mailboxes searched for the ZIP (the receiving mailbox is always searched). Selection never grants access. */
  mailboxes?: InternalLookupMailbox[];
};
export type InternalLookupMailbox = { kind: "personal" | "shared" | "system"; userId: string; email: string };
export const MAX_INTERNAL_LOOKUP_MAILBOXES = 30;
const EMAIL_PATTERN = /^[^\s@"]+@[^\s@"]+\.[^\s@"]+$/;
export const internalLookupMailboxKey = (item: InternalLookupMailbox) => `${item.kind}:${item.userId}:${item.email.toLowerCase()}`;

export const INTERNAL_LOOKUP_IDENTIFIER_KEYS = ["firstName", "lastName", "email", "contractNumber", "clientId", "collectionNumber"] as const;
export type InternalLookupIdentifiers = Partial<Record<typeof INTERNAL_LOOKUP_IDENTIFIER_KEYS[number], string>>;

export function defaultInternalLookupConfig(): Omit<InternalLookupConfig, "reviewTaskGroupId"> & { reviewTaskGroupId: string } {
  return { internalLookupVersion: 1, sources: ["iscbc"], includeMailboxArchive: true, reviewTaskGroupId: "", mailboxes: [] };
}

export function internalLookupIssues(value: any): string[] {
  if (!value || typeof value !== "object" || value.internalLookupVersion !== 1) return ["Unsupported internal lookup configuration"];
  const issues: string[] = [];
  if (!Array.isArray(value.sources) || !value.sources.length || value.sources.length > INTERNAL_LOOKUP_SOURCES.length ||
      new Set(value.sources).size !== value.sources.length ||
      value.sources.some((source: unknown) => !INTERNAL_LOOKUP_SOURCES.includes(source as InternalLookupSource)))
    issues.push("Choose at least one internal source");
  else if (value.sources.some((source: InternalLookupSource) => !CONNECTED_INTERNAL_LOOKUP_SOURCES.includes(source)))
    issues.push("A selected internal source is not connected yet");
  if (typeof value.includeMailboxArchive !== "boolean") issues.push("Mailbox archive option must be a boolean");
  if (typeof value.reviewTaskGroupId !== "string" || !value.reviewTaskGroupId.trim() || /[{}\r\n]/.test(value.reviewTaskGroupId))
    issues.push("Choose a Back Office group for ambiguous requests");
  if (value.mailboxes !== undefined && (!Array.isArray(value.mailboxes) || value.mailboxes.length > MAX_INTERNAL_LOOKUP_MAILBOXES ||
      value.mailboxes.some((item: any) => !item || typeof item !== "object" || !["personal", "shared", "system"].includes(item.kind) ||
        typeof item.userId !== "string" || !item.userId.trim() || item.userId.length > 80 ||
        (item.kind === "system") !== /^system:[A-Z]{2}$/.test(item.userId) ||
        typeof item.email !== "string" || item.email.length > 254 || !EMAIL_PATTERN.test(item.email) ||
        Object.keys(item).some(key => !["kind", "userId", "email"].includes(key))) ||
      new Set(value.mailboxes.map((item: InternalLookupMailbox) => internalLookupMailboxKey(item))).size !== value.mailboxes.length))
    issues.push("Invalid mailbox selection");
  const allowed = new Set(["internalLookupVersion", "sources", "includeMailboxArchive", "reviewTaskGroupId", "mailboxes"]);
  if (Object.keys(value).some(key => !allowed.has(key))) issues.push("Unsupported internal lookup field");
  return issues;
}

/** Normalizes AI-extracted identifiers; anything implausible is dropped rather than guessed. */
export function normalizeLookupIdentifiers(raw: any): InternalLookupIdentifiers {
  const text = (value: unknown, max: number) => typeof value === "string" || typeof value === "number"
    ? String(value).normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
  const result: InternalLookupIdentifiers = {};
  const first = text(raw?.firstName, 100), last = text(raw?.lastName, 100);
  if (first && /^[\p{L}][\p{L}' .-]*$/u.test(first)) result.firstName = first;
  if (last && /^[\p{L}][\p{L}' .-]*$/u.test(last)) result.lastName = last;
  const email = text(raw?.email, 254).toLowerCase();
  if (/^[^\s@<>()"',;]+@[^\s@<>()"',;]+\.[^\s@<>()"',;]+$/.test(email)) result.email = email;
  const digits = (value: unknown, min: number, max: number) => {
    const compact = text(value, 40).replace(/[\s./-]/g, "");
    return /^\d+$/.test(compact) && compact.length >= min && compact.length <= max ? compact : "";
  };
  const contract = digits(raw?.contractNumber, 4, 20); if (contract) result.contractNumber = contract;
  const client = digits(raw?.clientId, 1, 12); if (client) result.clientId = client.replace(/^0+(?=\d)/, "");
  const collection = digits(raw?.collectionNumber, 4, 20); if (collection) result.collectionNumber = collection;
  return result;
}

export type LookupCandidate = { clientId: string; name: string; contractNumbers: string[]; matchedBy: string[] };
export type LookupDecision =
  | { kind: "match"; clientId: string }
  | { kind: "ambiguous"; reason: "conflicting_identifiers" | "multiple_clients" | "name_only" | "name_mismatch"; candidates: LookupCandidate[] }
  | { kind: "none"; reason: "no_identifiers" | "not_found" };

const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/**
 * Strong identifiers (client ID, contract, collection, email) must all point to the
 * same single client. A name alone never auto-matches; a provided surname must agree.
 */
export function decideLookupMatch(identifiers: InternalLookupIdentifiers, found: {
  byStrong: Record<string, string[]>; byName: string[]; candidates: Map<string, LookupCandidate & { surnames: string[] }>;
}): LookupDecision {
  const strongKeys = Object.keys(found.byStrong);
  const hasName = !!identifiers.lastName;
  if (!strongKeys.length && !hasName) return { kind: "none", reason: "no_identifiers" };
  const list = (ids: Iterable<string>) => [...new Set(ids)].map(id => found.candidates.get(id)).filter(Boolean)
    .map(candidate => { const { surnames: _surnames, ...rest } = candidate!; return rest; });
  const strongHits = strongKeys.filter(key => found.byStrong[key].length);
  if (!strongHits.length) {
    if (!found.byName.length) return { kind: "none", reason: "not_found" };
    return { kind: "ambiguous", reason: "name_only", candidates: list(found.byName).slice(0, 20) };
  }
  const union = new Set(strongHits.flatMap(key => found.byStrong[key]));
  if (strongHits.some(key => found.byStrong[key].length > 1)) return { kind: "ambiguous", reason: "multiple_clients", candidates: list(union).slice(0, 20) };
  if (union.size !== 1) return { kind: "ambiguous", reason: "conflicting_identifiers", candidates: list(union).slice(0, 20) };
  const clientId = [...union][0];
  if (identifiers.lastName) {
    const candidate = found.candidates.get(clientId);
    const wanted = fold(identifiers.lastName);
    if (!candidate || !candidate.surnames.some(surname => fold(surname) === wanted))
      return { kind: "ambiguous", reason: "name_mismatch", candidates: list([clientId, ...found.byName]).slice(0, 20) };
  }
  return { kind: "match", clientId };
}
