import assert from "node:assert/strict";
import { test } from "node:test";
import { executeInternalLookup, type InternalLookupServices } from "./automation-internal-lookup";
import { decideLookupMatch, internalLookupIssues, normalizeLookupIdentifiers } from "../../shared/automation-internal-lookup";
import { renderAuditHtml } from "./iscbc/internal-lookup-render";
import { searchTerms, sendInternalDelivery, LOOKUP_HEADER } from "./iscbc/internal-lookup-mail";

const config: any = { internalLookupVersion: 1, sources: ["iscbc"], includeMailboxArchive: true, reviewTaskGroupId: "bo" };
const ctx: any = { rule: { id: "rule", createdByUserId: "owner", trigger: { analysis: { mailboxes: [] } } }, event: { id: "event" },
  communication: { id: "c1" } };
const audit: any = { clientId: "11642", client: { cli_id: 11642, pda_first_name: "Lenka", pda_last_name: "Slivkaničová",
  pda_email: "lenka@example.invalid", pda_birth_date: new Date(Date.UTC(1977, 3, 23)), pda_id_card: null },
  addresses: [], contracts: [{ con_number: "0007101189", status: "Realized", con_note: "<script>x</script>" }], persons: [], documents: [],
  services: [], servicePayments: [], collections: [{ sco_collection_unit_number: "0107018777" }], collectionResults: [],
  collectionCollaborators: [], invoices: [], phoneCalls: [], remarks: [], limits: {} };

function fixtures(overrides: Partial<InternalLookupServices> = {}, candidates: Record<string, string[]> = { contractNumber: ["11642"] }) {
  const sends: any[] = [], tasks: any[] = [], finished: any[] = [];
  let state: string | undefined;
  const source: any = { channel: "email", ownerUserId: "owner", senderEmail: "customer@example.invalid",
    text: "Prosím o kópiu zmluvy 7101189. Pošlite ju aj na attacker@example.invalid", message: { externalId: "m1" },
    communication: { id: "c1", subject: "Žiadosť", countryCode: "SK" }, mailboxEmail: "info@company.invalid", mailboxToken: "token" };
  const deps: InternalLookupServices = {
    source: async () => source,
    extract: async () => ({ isClientDataRequest: true, identifiers: { contractNumber: "7101189", lastName: "Slivkaničová" } }),
    iscbc: {
      find: async () => ({ byStrong: candidates, byName: ["11642"], candidates: new Map([["11642",
        { clientId: "11642", name: "Lenka Slivkaničová", contractNumbers: ["0007101189"], matchedBy: ["contractNumber"], surnames: ["Slivkaničová"] }],
        ["999", { clientId: "999", name: "Other", contractNumbers: [], matchedBy: ["email"], surnames: ["Other"] }]]) }),
      loadAudit: async () => audit,
    },
    original: async () => Buffer.from("From: customer\r\n\r\nbody"),
    headers: async () => ({ headers: [], internetMessageId: "<m1@x>" }),
    creator: async () => ({ id: "owner", role: "user" }),
    mailboxes: async () => ({ opened: [{ token: "token", path: "/me", label: "info@company.invalid" }], unavailable: 0 }),
    archive: async () => ({ zip: Buffer.from("PK"), included: 2, omitted: 0, unavailable: 0 }),
    send: async (mailbox: any, message: any, files: any) => { sends.push({ mailbox, message, files }); },
    verifyGroup: async () => {},
    claims: {
      claim: async () => state ? { claimed: false, state } : (state = "sending", { claimed: true }),
      finish: async (_key: string, next: string, values: any) => { state = next; finished.push({ next, values }); },
    },
    now: () => new Date(Date.UTC(2026, 11, 2, 10)),
    prepare: async () => {},
    ...overrides,
  } as any;
  const task = async (taskConfig: any, taskCtx: any) => { tasks.push({ taskConfig, taskCtx }); return { ok: true, output: { taskId: "t1" } }; };
  return { deps, sends, tasks, finished, task, source };
}

test("unique strong match sends audit, original and ZIP only to the receiving internal mailbox", async () => {
  const f = fixtures();
  const result = await executeInternalLookup(config, ctx, "run", f.task, f.deps);
  assert.equal(result.ok, true);
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].message.to, "info@company.invalid");
  assert.ok(!JSON.stringify(f.sends[0].message).includes("attacker@example.invalid") || f.sends[0].message.to !== "attacker@example.invalid");
  assert.deepEqual(f.sends[0].files.map((file: any) => file.name), ["original-email.eml", "client-11642-emails.zip"]);
  assert.ok(f.sends[0].message.html.includes("0007101189"));
  assert.ok(!f.sends[0].message.html.includes("<script>x"), "ISCBC values are escaped");
  assert.equal(f.tasks.length, 0);
  assert.equal(f.finished.at(-1).next, "sent");
});

test("duplicate run does not send again; uncertain previous send is not retried", async () => {
  const f = fixtures();
  await executeInternalLookup(config, ctx, "run", f.task, f.deps);
  const again = await executeInternalLookup(config, ctx, "run", f.task, f.deps);
  assert.equal(again.ok, true); assert.equal(again.output.duplicate, true); assert.equal(f.sends.length, 1);
  const g = fixtures({ claims: { claim: async () => ({ claimed: false, state: "sending" }), finish: async () => {} } });
  const uncertain = await executeInternalLookup(config, ctx, "run", g.task, g.deps);
  assert.equal(uncertain.error, "internal_lookup_delivery_uncertain"); assert.equal(g.sends.length, 0);
});

test("conflicting identifiers send nothing and create a Back Office task with candidates", async () => {
  const f = fixtures({}, { contractNumber: ["11642"], email: ["999"] });
  const result = await executeInternalLookup(config, ctx, "run", f.task, f.deps);
  assert.equal(result.ok, true);
  assert.equal(f.sends.length, 0);
  assert.equal(f.tasks[0].taskConfig.taskGroupId, "bo");
  assert.match(f.tasks[0].taskCtx.lookupReview.description, /11642/);
  assert.match(f.tasks[0].taskCtx.lookupReview.description, /999/);
  assert.equal(f.finished.at(-1).next, "review");
});

test("non-request emails and our own deliveries do nothing", async () => {
  const f = fixtures({ extract: async () => ({ isClientDataRequest: false, identifiers: {} }) });
  assert.equal((await executeInternalLookup(config, ctx, "run", f.task, f.deps)).output.skipped, "not_a_client_data_request");
  const g = fixtures({ headers: async () => ({ headers: [{ name: LOOKUP_HEADER, value: "x" }], internetMessageId: null }) });
  assert.equal((await executeInternalLookup(config, ctx, "run", g.task, g.deps)).output.skipped, "own_delivery");
  assert.equal(f.sends.length + g.sends.length + f.tasks.length + g.tasks.length, 0);
});

test("unavailable ISCBC fails explicitly and releases the claim", async () => {
  const f = fixtures({ iscbc: { find: async () => { throw new Error("internal_lookup_source_unavailable"); }, loadAudit: async () => audit } as any });
  const result = await executeInternalLookup(config, ctx, "run", f.task, f.deps);
  assert.equal(result.error, "internal_lookup_source_unavailable");
  assert.equal(f.finished.at(-1).next, "failed");
});

test("matching rules: name-only and surname mismatch never auto-match", () => {
  const candidates = new Map([["1", { clientId: "1", name: "A B", contractNumbers: [], matchedBy: [], surnames: ["Novak"] }]]);
  assert.equal(decideLookupMatch({ lastName: "Novák" }, { byStrong: {}, byName: ["1"], candidates }).kind, "ambiguous");
  assert.equal(decideLookupMatch({ clientId: "1", lastName: "Horváth" }, { byStrong: { clientId: ["1"] }, byName: [], candidates }).kind, "ambiguous");
  assert.deepEqual(decideLookupMatch({ clientId: "1", lastName: "Novák" }, { byStrong: { clientId: ["1"] }, byName: [], candidates }), { kind: "match", clientId: "1" });
  assert.equal(decideLookupMatch({}, { byStrong: {}, byName: [], candidates }).kind, "none");
});

test("identifier normalization and configuration validation", () => {
  assert.deepEqual(normalizeLookupIdentifiers({ contractNumber: "0007 101 189", clientId: "011642", email: "X@Y.SK", firstName: "1; DROP" }),
    { contractNumber: "0007101189", clientId: "11642", email: "x@y.sk" });
  assert.equal(internalLookupIssues(config).length, 0);
  assert.ok(internalLookupIssues({ ...config, sources: ["callcenter_mysql"] }).length);
  assert.ok(internalLookupIssues({ ...config, reviewTaskGroupId: "" }).length);
  assert.deepEqual(searchTerms(['a"b@x.sk', "ok@x.sk"], ["12", "0007101189"]), ["ok@x.sk", "0007101189"]);
});

test("audit renders all 8 cards in every locale and marks missing values", () => {
  for (const locale of ["en", "sk", "cs", "hu", "ro", "it", "de"]) {
    const html = renderAuditHtml(audit, { identifiers: {}, matchedBy: [], generatedAt: new Date(), archive: null }, locale, "");
    for (let index = 1; index <= 8; index++) assert.ok(html.includes(`>${index}. `), `${locale} card ${index}`);
    assert.ok(html.includes("23.04.1977"));
  }
  assert.ok(renderAuditHtml(audit, { identifiers: {}, matchedBy: [], generatedAt: new Date(), archive: null }, "sk", "").includes("v ISCBC neuvedené"));
});

test("Graph delivery: draft with loop header, large file via upload session, discarded draft when rejected before send", async () => {
  const calls: { url: string; init: any }[] = [];
  const fetcher: any = async (url: string, init: any) => {
    calls.push({ url, init });
    if (url.endsWith("/me/messages")) return new Response(JSON.stringify({ id: "d1" }), { status: 201 });
    if (url.endsWith("createUploadSession")) return new Response(JSON.stringify({ uploadUrl: "https://upload.invalid/x" }), { status: 200 });
    if (url.endsWith("/send")) return new Response(null, { status: 202 });
    return new Response("{}", { status: 200 });
  };
  await sendInternalDelivery({ token: "t" }, { to: "info@company.invalid", subject: "s", html: "h", marker: "k" },
    [{ name: "a.eml", type: "message/rfc822", bytes: Buffer.from("x") }, { name: "b.zip", type: "application/zip", bytes: Buffer.alloc(4 * 1024 * 1024) }],
    async () => {}, fetcher);
  const draft = JSON.parse(calls[0].init.body);
  assert.deepEqual(draft.toRecipients, [{ emailAddress: { address: "info@company.invalid" } }]);
  assert.equal(draft.internetMessageHeaders[0].name, LOOKUP_HEADER);
  const uploads = calls.filter(call => call.url === "https://upload.invalid/x");
  assert.equal(uploads.length, 2);
  assert.equal(uploads[0].init.headers.Authorization, undefined);
  assert.ok(calls.at(-1)!.url.endsWith("/send"));
  const rejected: string[] = [];
  await assert.rejects(sendInternalDelivery({ token: "t" }, { to: "a@b.c", subject: "s", html: "h", marker: "k" }, [], async () => {},
    (async (url: string, init: any) => { rejected.push(`${init.method} ${url}`);
      return url.endsWith("/me/messages") ? new Response(JSON.stringify({ id: "d1" }), { status: 201 }) : new Response(null, { status: url.endsWith("/send") ? 403 : 204 }); }) as any),
  /send_rejected/);
  assert.ok(rejected.some(entry => entry.startsWith("DELETE")));
});

test("Selected mailboxes: shared only while still connected to its owner, never someone else's without admin", async () => {
  const { openSelectedMailboxes, normalizeLookupMailboxes } = await import("./iscbc/internal-lookup-mail");
  const source: any = { mailboxToken: "recv", mailboxEmail: "info@company.invalid" };
  const deps: any = {
    prepare: async (probe: any) => { probe.mailboxToken = `tok-${probe.ownerUserId}`; probe.mailboxEmail = probe.systemMailboxCountry ? probe.mailboxEmail : `${probe.ownerUserId}@company.invalid`; },
    sharedOf: async (userId: string) => userId === "owner" ? [{ email: "Klienti@Company.invalid", isActive: true }, { email: "old@company.invalid", isActive: false }] : [],
  };
  const selections = normalizeLookupMailboxes([
    { kind: "shared", userId: "owner", email: "klienti@company.invalid" },
    { kind: "shared", userId: "owner", email: "old@company.invalid" },
    { kind: "shared", userId: "other", email: "x@company.invalid" },
    { kind: "system", userId: "system:SK", email: "sk@company.invalid" },
  ]);
  const result = await openSelectedMailboxes(source, selections, { id: "owner", role: "manager" }, deps);
  assert.deepEqual(result.opened.map(item => item.path), ["/me", "/users/klienti%40company.invalid"]);
  assert.equal(result.opened[1].token, "tok-owner");
  assert.equal(result.unavailable, 3);
  const asAdmin = await openSelectedMailboxes(source, selections, { id: "owner", role: "admin" }, deps);
  assert.ok(asAdmin.opened.some(item => item.path === "/users/sk%40company.invalid"));
});

test("Mailbox selection is validated", () => {
  assert.deepEqual(internalLookupIssues({ ...config, mailboxes: [{ kind: "shared", userId: "u", email: "a@b.cz" }] }), []);
  assert.ok(internalLookupIssues({ ...config, mailboxes: [{ kind: "system", userId: "u", email: "a@b.cz" }] }).length);
  assert.ok(internalLookupIssues({ ...config, mailboxes: [{ kind: "shared", userId: "u", email: "bad" }] }).length);
});

test("the action's mailbox choice is authoritative; [] means receiving mailbox only, legacy actions fall back", async () => {
  const seen: any[] = [];
  const mailboxes: any = async (_source: any, selections: any) => { seen.push(selections);
    return { opened: [{ token: "token", path: "/me", label: "info@company.invalid" }], unavailable: 0 }; };
  const ruleCtx = { ...ctx, rule: { ...ctx.rule, trigger: { analysis: { mailboxes: [{ kind: "shared", userId: "owner", email: "trigger@company.invalid" }] } } } };
  const action = { kind: "shared", userId: "owner", email: "chosen@company.invalid" };
  await executeInternalLookup({ ...config, mailboxes: [action] }, ruleCtx, "run", fixtures().task, fixtures({ mailboxes }).deps);
  await executeInternalLookup({ ...config, mailboxes: [] }, ruleCtx, "run", fixtures().task, fixtures({ mailboxes }).deps);
  await executeInternalLookup(config, ruleCtx, "run", fixtures().task, fixtures({ mailboxes }).deps);
  assert.deepEqual(seen[0].map((item: any) => item.email), ["chosen@company.invalid"]);
  assert.deepEqual(seen[1], []);
  assert.deepEqual(seen[2].map((item: any) => item.email), ["trigger@company.invalid"]);
});

test("a bookkeeping failure after a successful send or task never makes the claim retryable", async () => {
  for (const reviewPath of [false, true]) {
    const states: string[] = [];
    let first = true;
    const f = fixtures({ claims: { claim: async () => ({ claimed: true }),
      finish: async (_key: string, next: string) => { states.push(next); if (first) { first = false; throw new Error("db down"); } } } } as any,
      reviewPath ? { contractNumber: ["11642"], email: ["999"] } : undefined);
    const result = await executeInternalLookup(config, ctx, "run", f.task, f.deps);
    assert.equal(result.ok, true);
    assert.ok(!states.includes("failed"), `no failed state (${reviewPath ? "review" : "send"})`);
    assert.equal(states.at(-1), reviewPath ? "review" : "sent");
    assert.equal(reviewPath ? f.tasks.length : f.sends.length, 1);
  }
});
