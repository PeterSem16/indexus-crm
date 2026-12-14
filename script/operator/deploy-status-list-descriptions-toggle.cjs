#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const http = require("node:http");

const EXPECTED_HEAD = "3a1406b7d5c05f29fc5107a7a34a1032c0079ae8";
const EXPECTED_HASHES = {
  "client/src/pages/campaign-detail.tsx": "e2a9d7c761a98b2166d3221d150b98139847c913ea8dd5678cb8cfd7fc04fc64",
  "client/src/pages/agent-workspace.tsx": "ab54e6a6b64cce9221e7a912f1fb3090b73244f64384d22e31bdf1293468f310",
  "client/src/components/mobile-agent-workspace.tsx": "ef3d251bae36c69d64931b279e049eb22eeef669f18d766117d578f0cb3ced28",
  "client/src/components/status-list-agent-preview.tsx": "2265b696c97efc9055fb2850ec2904d4050d1db0df00b4a876b855d874c95367",
  "client/src/components/campaign-status-list-builder.tsx": "ee37dd2212139320caef7b8bd7d98468b8a6440ee6767c558959bee8037ca857",
  "client/src/i18n/translations.ts": "467ae59d577308308f18d53a67db240b633373c149f1b7361522f3b9276eba1a",
};
const EXPECTED_AFTER_HASHES = {
  "client/src/pages/campaign-detail.tsx": "1b83857f1f5c7e70990ba99f8d8fbb6bd043934bec591f9c36b6caeea264158f",
  "client/src/pages/agent-workspace.tsx": "6241312bbfd103cf871e5e23fd53a120a958f5d467f8e6ab46b85abfa80b817b",
  "client/src/components/mobile-agent-workspace.tsx": "7a083a941df0cc0d55efcacf512c188a6b9689cf79010db8b1e62a3aa58064ce",
  "client/src/components/status-list-agent-preview.tsx": "2631e480760fccef9412331b1bb57dd08f32500e49c9a7d169cbe1c981c9996d",
  "client/src/components/campaign-status-list-builder.tsx": "06a9a10f58c2b0b48f01daa8e79f883a439c650a169fdce773fe9b0a425f7d60",
  "client/src/i18n/translations.ts": "4520085adb8b97e8f6334f2cadf7de998ba9862ba1b215e82485c5dd7176a5e9",
};
const EXPECTED_RUNTIME_HASHES = {
  "dist/public/index.html": "1f7937df2823a62ed6e0c3274bcfae625a57260b3b2908b3a41eacde5424af0b",
  "dist/index.cjs": "126bcd8106834c5da7bcb59678792ac9ca77904c4a7b9fbbb95590e21d85280e",
};

function sha256(bufOrStr) {
  return crypto.createHash("sha256").update(bufOrStr).digest("hex");
}

function fileSha256(filePath) {
  return sha256(fs.readFileSync(filePath));
}

function replaceExact(src, oldStr, newStr, label, countExpected = 1) {
  const parts = src.split(oldStr);
  const count = parts.length - 1;
  if (count !== countExpected) {
    throw new Error(`Patch anchor mismatch [${label}]: expected ${countExpected}, found ${count}`);
  }
  return parts.join(newStr);
}

function patchTranslations(src) {
  const insertions = [
    [
      "      keepContactOpenAfterDispositionOff: string;",
      `      showStatusListDescriptionsTitle: string;
      showStatusListDescriptionsDesc: string;
      showStatusListDescriptionsOn: string;
      showStatusListDescriptionsOff: string;`,
    ],
    [
      "        keepContactOpenAfterDispositionOff: 'Disabled — task closes automatically after disposition',",
      `        showStatusListDescriptionsTitle: 'Show Agent Instructions in Status List',
        showStatusListDescriptionsDesc: 'Controls whether the description (Agent Instructions) of steps and questions is displayed to agents in the Nexus Pulse Status List.',
        showStatusListDescriptionsOn: 'Enabled — instructions are visible in Status List',
        showStatusListDescriptionsOff: 'Disabled — instructions are hidden in Status List',`,
    ],
    [
      "        keepContactOpenAfterDispositionOff: 'Vypnuté — task sa uzavrie automaticky po dispozícii',",
      `        showStatusListDescriptionsTitle: 'Zobrazovať inštrukcie pre agenta v Status Liste',
        showStatusListDescriptionsDesc: 'Určuje, či sa agentom v Nexus Pulse Status Liste zobrazuje popis (Agent Instructions) pri krokoch a otázkach.',
        showStatusListDescriptionsOn: 'Zapnuté — inštrukcie sa zobrazujú v Status Liste',
        showStatusListDescriptionsOff: 'Vypnuté — inštrukcie sú v Status Liste skryté',`,
    ],
    [
      "        keepContactOpenAfterDispositionOff: 'Vypnuto — task se uzavře automaticky po dispozici',",
      `        showStatusListDescriptionsTitle: 'Zobrazovat instrukce pro agenta ve Status Listu',
        showStatusListDescriptionsDesc: 'Určuje, zda se agentům v Nexus Pulse Status Listu zobrazuje popis (Agent Instructions) u kroků a otázek.',
        showStatusListDescriptionsOn: 'Zapnuto — instrukce se zobrazují ve Status Listu',
        showStatusListDescriptionsOff: 'Vypnuto — instrukce jsou ve Status Listu skryté',`,
    ],
    [
      "        keepContactOpenAfterDispositionOff: 'Letiltva — a feladat automatikusan bezárul a diszpozíció után',",
      `        showStatusListDescriptionsTitle: 'Ügynöki utasítások megjelenítése a Status Listben',
        showStatusListDescriptionsDesc: 'Meghatározza, hogy a lépések és kérdések leírása (Agent Instructions) megjelenjen-e az ügynököknek a Nexus Pulse Status Listben.',
        showStatusListDescriptionsOn: 'Bekapcsolva — az utasítások láthatók a Status Listben',
        showStatusListDescriptionsOff: 'Kikapcsolva — az utasítások rejtettek a Status Listben',`,
    ],
    [
      "        keepContactOpenAfterDispositionOff: 'Dezactivat — task-ul se închide automat după dispoziție',",
      `        showStatusListDescriptionsTitle: 'Afișare instrucțiuni pentru agent în Status List',
        showStatusListDescriptionsDesc: 'Controlează dacă descrierea (Agent Instructions) pașilor și întrebărilor este afișată agenților în Nexus Pulse Status List.',
        showStatusListDescriptionsOn: 'Activat — instrucțiunile sunt vizibile în Status List',
        showStatusListDescriptionsOff: 'Dezactivat — instrucțiunile sunt ascunse în Status List',`,
    ],
    [
      "        keepContactOpenAfterDispositionOff: 'Disabilitato — il task si chiude automaticamente dopo la disposizione',",
      `        showStatusListDescriptionsTitle: 'Mostra istruzioni per agente nello Status List',
        showStatusListDescriptionsDesc: 'Controlla se la descrizione (Agent Instructions) di passaggi e domande viene mostrata agli agenti nello Status List di Nexus Pulse.',
        showStatusListDescriptionsOn: 'Abilitato — le istruzioni sono visibili nello Status List',
        showStatusListDescriptionsOff: 'Disabilitato — le istruzioni sono nascoste nello Status List',`,
    ],
    [
      "        keepContactOpenAfterDispositionOff: 'Deaktiviert — Aufgabe schließt automatisch nach Disposition',",
      `        showStatusListDescriptionsTitle: 'Agenten-Anweisungen in der Status List anzeigen',
        showStatusListDescriptionsDesc: 'Legt fest, ob die Beschreibung (Agent Instructions) von Schritten und Fragen den Agenten in der Nexus Pulse Status List angezeigt wird.',
        showStatusListDescriptionsOn: 'Aktiviert — Anweisungen sind in der Status List sichtbar',
        showStatusListDescriptionsOff: 'Deaktiviert — Anweisungen sind in der Status List ausgeblendet',`,
    ],
  ];
  let out = src;
  insertions.forEach(([anchor, addition], i) => {
    out = replaceExact(out, anchor, `${anchor}\n${addition}`, `translations#${i + 1}`);
  });
  return out;
}

function patchCampaignDetail(src) {
  const anchor = `                            <Label className="text-sm">
                              {(() => {
                                try {
                                  const s = campaign.settings ? JSON.parse(campaign.settings) : {};
                                  return s.keepContactOpenAfterDisposition === true
                                    ? t.campaigns.detail.keepContactOpenAfterDispositionOn
                                    : t.campaigns.detail.keepContactOpenAfterDispositionOff;
                                } catch { return t.campaigns.detail.keepContactOpenAfterDispositionOff; }
                              })()}
                            </Label>
                          </div>
                        </CardContent>
                      </Card>`;
  const addition = `
                      <Card className="border-sky-200/80 bg-sky-50/20 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md dark:border-sky-900/60 dark:bg-sky-950/10">
                        <CardHeader className="border-b border-sky-200/60 dark:border-sky-900/40">
                          <CardTitle>{t.campaigns.detail.showStatusListDescriptionsTitle}</CardTitle>
                          <CardDescription>{t.campaigns.detail.showStatusListDescriptionsDesc}</CardDescription>
                        </CardHeader>
                        <CardContent>
                          <div className="flex items-center gap-3">
                            <Switch
                              checked={(() => {
                                try {
                                  const s = campaign.settings ? JSON.parse(campaign.settings) : {};
                                  return s.showStatusListDescriptions !== false;
                                } catch { return true; }
                              })()}
                              onCheckedChange={(v) => {
                                let existing: any = {};
                                try { if (campaign.settings) existing = JSON.parse(campaign.settings); } catch {}
                                const merged = { ...existing, showStatusListDescriptions: v };
                                apiRequest("PATCH", \`/api/campaigns/\${campaign.id}\`, { settings: JSON.stringify(merged) })
                                  .then(() => {
                                    toast({ title: t.campaigns.detail.settingsSaved });
                                    queryClient.invalidateQueries({ queryKey: ["/api/campaigns", campaign.id] });
                                  })
                                  .catch(() => toast({ title: t.campaigns.detail.error, variant: "destructive" }));
                              }}
                              data-testid="switch-show-status-list-descriptions"
                            />
                            <Label className="text-sm">
                              {(() => {
                                try {
                                  const s = campaign.settings ? JSON.parse(campaign.settings) : {};
                                  return s.showStatusListDescriptions !== false
                                    ? t.campaigns.detail.showStatusListDescriptionsOn
                                    : t.campaigns.detail.showStatusListDescriptionsOff;
                                } catch { return t.campaigns.detail.showStatusListDescriptionsOn; }
                              })()}
                            </Label>
                          </div>
                        </CardContent>
                      </Card>`;
  return replaceExact(src, anchor, anchor + addition, "campaign-detail.card");
}

function patchStatusListAgentPreview(src) {
  let out = src;
  out = replaceExact(
    out,
    `export function StatusListAgentQuestionChoices({
  itemId, questions, questionSelectionMode, answers, yesLabel, noLabel, onAnswer, renderAction,
  locale = "en", answerMetadata = {}, questionNotes = {}, pendingQuestionIds = new Set<string>(), onSaveQuestionNote, scopeKey = "",
}: {
  itemId: string;
  questions: AgentStatusQuestion[];
  questionSelectionMode?: string | null;
  answers: Record<string, any>;
  yesLabel: string;
  noLabel: string;
  locale?: string;
  answerMetadata?: Record<string, { answeredAt?: string | null; answeredByName?: string | null; actorKind?: string | null }>;
  questionNotes?: Record<string, { note?: string | null; updatedAt?: string | null; updatedByName?: string | null }>;
  pendingQuestionIds?: Set<string>;
  onSaveQuestionNote?: (questionId: string, note: string | null) => Promise<void> | void;
  scopeKey?: string;
  onAnswer: (question: AgentStatusQuestion, value: string | boolean, exclusiveQuestions: AgentStatusQuestion[], groupMode?: string) => void;`,
    `export function StatusListAgentQuestionChoices({
  itemId, questions, questionSelectionMode, answers, yesLabel, noLabel, onAnswer, renderAction,
  locale = "en", answerMetadata = {}, questionNotes = {}, pendingQuestionIds = new Set<string>(), onSaveQuestionNote, scopeKey = "",
  showDescriptions = true,
}: {
  itemId: string;
  questions: AgentStatusQuestion[];
  questionSelectionMode?: string | null;
  answers: Record<string, any>;
  yesLabel: string;
  noLabel: string;
  locale?: string;
  answerMetadata?: Record<string, { answeredAt?: string | null; answeredByName?: string | null; actorKind?: string | null }>;
  questionNotes?: Record<string, { note?: string | null; updatedAt?: string | null; updatedByName?: string | null }>;
  pendingQuestionIds?: Set<string>;
  onSaveQuestionNote?: (questionId: string, note: string | null) => Promise<void> | void;
  scopeKey?: string;
  showDescriptions?: boolean;
  onAnswer: (question: AgentStatusQuestion, value: string | boolean, exclusiveQuestions: AgentStatusQuestion[], groupMode?: string) => void;`,
    "preview.choices.sig",
  );
  out = replaceExact(
    out,
    `{question.description && <p className="mt-1 text-[10px] text-muted-foreground">{question.description}</p>}`,
    `{showDescriptions && question.description && <p className="mt-1 text-[10px] text-muted-foreground">{question.description}</p>}`,
    "preview.choices.desc",
    3,
  );
  out = replaceExact(
    out,
    `export function readStatusListMode(settings?: string | null): "batch" | "immediate" {
  try {
    return JSON.parse(settings || "{}").statusListMode === "batch" ? "batch" : "immediate";
  } catch {
    return "immediate";
  }
}`,
    `export function readStatusListMode(settings?: string | null): "batch" | "immediate" {
  try {
    return JSON.parse(settings || "{}").statusListMode === "batch" ? "batch" : "immediate";
  } catch {
    return "immediate";
  }
}
export function readStatusListShowDescriptions(settings?: string | null): boolean {
  try {
    return JSON.parse(settings || "{}").showStatusListDescriptions !== false;
  } catch {
    return true;
  }
}`,
    "preview.helper",
  );
  out = replaceExact(
    out,
    `export function StatusListAgentPreview({ items, locale, statusListMode = "immediate" }: { items: PreviewItem[]; locale: string; statusListMode?: "batch" | "immediate" }) {`,
    `export function StatusListAgentPreview({ items, locale, statusListMode = "immediate", showDescriptions = true }: { items: PreviewItem[]; locale: string; statusListMode?: "batch" | "immediate"; showDescriptions?: boolean }) {`,
    "preview.sig",
  );
  out = replaceExact(
    out,
    `<StatusListAgentItemHeading label={item.label} icon={item.icon} selected={selected} required={item.confirmationType!=="info" && item.required} description={item.description} />
              <StatusListAgentQuestionChoices itemId={item.id} questions={item.questions || []} questionSelectionMode={item.questionSelectionMode}
                answers={answers} yesLabel={tr("yes", locale)} noLabel={tr("no", locale)}`,
    `<StatusListAgentItemHeading label={item.label} icon={item.icon} selected={selected} required={item.confirmationType!=="info" && item.required} description={showDescriptions ? item.description : null} />
              <StatusListAgentQuestionChoices itemId={item.id} questions={item.questions || []} questionSelectionMode={item.questionSelectionMode}
                answers={answers} yesLabel={tr("yes", locale)} noLabel={tr("no", locale)} showDescriptions={showDescriptions}`,
    "preview.item",
  );
  out = replaceExact(
    out,
    `{child.description && <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">{child.description}</p>}`,
    `{showDescriptions && child.description && <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">{child.description}</p>}`,
    "preview.child",
  );
  return out;
}

function patchStatusListBuilder(src) {
  let out = src;
  out = replaceExact(
    out,
    `import { StatusListAgentPreview, readStatusListMode } from "./status-list-agent-preview";`,
    `import { StatusListAgentPreview, readStatusListMode, readStatusListShowDescriptions } from "./status-list-agent-preview";`,
    "builder.import",
  );
  out = replaceExact(
    out,
    `  const campaign = campaignQuery.data;
  const statusListMode = readStatusListMode(campaign?.settings);
  return <StatusListAgentPreview items={items} locale={locale} statusListMode={statusListMode}/>;`,
    `  const campaign = campaignQuery.data;
  const statusListMode = readStatusListMode(campaign?.settings);
  const showDescriptions = readStatusListShowDescriptions(campaign?.settings);
  return <StatusListAgentPreview items={items} locale={locale} statusListMode={statusListMode} showDescriptions={showDescriptions}/>;`,
    "builder.render",
  );
  return out;
}

function patchAgentWorkspace(src) {
  let out = src;
  out = replaceExact(
    out,
    `import { StatusListAgentActionRow, StatusListAgentItemFrame, StatusListAgentItemHeading, StatusListAgentQuestionChoices, StatusListBatchBanner, StatusListBatchSaveButton, StatusListPhasePipeline, StatusListQuickOptionsPanel } from "@/components/status-list-agent-preview";`,
    `import { readStatusListShowDescriptions, StatusListAgentActionRow, StatusListAgentItemFrame, StatusListAgentItemHeading, StatusListAgentQuestionChoices, StatusListBatchBanner, StatusListBatchSaveButton, StatusListPhasePipeline, StatusListQuickOptionsPanel } from "@/components/status-list-agent-preview";`,
    "workspace.import",
  );
  out = replaceExact(
    out,
    `  const statusListMode = useMemo(() => {
    try { return campaign?.settings ? (JSON.parse(campaign.settings).statusListMode || "immediate") : "immediate"; } catch { return "immediate"; }
  }, [campaign?.settings]);`,
    `  const statusListMode = useMemo(() => {
    try { return campaign?.settings ? (JSON.parse(campaign.settings).statusListMode || "immediate") : "immediate"; } catch { return "immediate"; }
  }, [campaign?.settings]);
  const showStatusListDescriptions = useMemo(
    () => readStatusListShowDescriptions(campaign?.settings),
    [campaign?.settings],
  );`,
    "workspace.desktopMemo",
  );
  out = replaceExact(
    out,
    `                        {item.description && <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{item.description}</p>}`,
    `                        {showStatusListDescriptions && item.description && <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{item.description}</p>}`,
    "workspace.itemDesc",
  );
  out = replaceExact(
    out,
    `                      <StatusListAgentQuestionChoices
                        itemId={String(item.id)}
                        questions={item.questions || []}
                        questionSelectionMode={item.questionSelectionMode}
                        answers={slQuestionAnswers}
                        locale={locale}`,
    `                      <StatusListAgentQuestionChoices
                        itemId={String(item.id)}
                        questions={item.questions || []}
                        questionSelectionMode={item.questionSelectionMode}
                        answers={slQuestionAnswers}
                        locale={locale}
                        showDescriptions={showStatusListDescriptions}`,
    "workspace.questionChoices",
  );
  out = replaceExact(
    out,
    `                            {child.description && <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">{child.description}</p>}`,
    `                            {showStatusListDescriptions && child.description && <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">{child.description}</p>}`,
    "workspace.childDesc",
  );
  out = replaceExact(
    out,
    `  const mobileStatusListMode = useMemo(() => {
    try { return selectedCampaign?.settings ? (JSON.parse(selectedCampaign.settings).statusListMode || "immediate") : "immediate"; } catch { return "immediate"; }
  }, [selectedCampaign?.settings]);`,
    `  const mobileStatusListMode = useMemo(() => {
    try { return selectedCampaign?.settings ? (JSON.parse(selectedCampaign.settings).statusListMode || "immediate") : "immediate"; } catch { return "immediate"; }
  }, [selectedCampaign?.settings]);
  const mobileShowStatusListDescriptions = useMemo(
    () => readStatusListShowDescriptions(selectedCampaign?.settings),
    [selectedCampaign?.settings],
  );`,
    "workspace.mobileMemo",
  );
  out = replaceExact(
    out,
    `              statusListMode={mobileStatusListMode}
              batchSlSelections={`,
    `              statusListMode={mobileStatusListMode}
              showStatusListDescriptions={mobileShowStatusListDescriptions}
              batchSlSelections={`,
    "workspace.mobileProp",
  );
  return out;
}

function patchMobileAgentWorkspace(src) {
  let out = src;
  out = replaceExact(
    out,
    `  dbSlChecked: Set<string>;
  onSlToggle: (itemId: string, checked: boolean, checkedSiblingIds?: string[]) => void;
  statusListMode?: string;
  batchSlSelections?: Set<string>;`,
    `  dbSlChecked: Set<string>;
  onSlToggle: (itemId: string, checked: boolean, checkedSiblingIds?: string[]) => void;
  statusListMode?: string;
  showStatusListDescriptions?: boolean;
  batchSlSelections?: Set<string>;`,
    "mobile.propsType",
  );
  out = replaceExact(
    out,
    `function StatusListPanel({ items, checked, onToggle, np, statusListMode, batchSlSelections,`,
    `function StatusListPanel({ items, checked, onToggle, np, statusListMode, showDescriptions = true, batchSlSelections,`,
    "mobile.panelSig",
  );
  out = replaceExact(
    out,
    `  np: any;
  statusListMode?: string;
  batchSlSelections?: Set<string>;`,
    `  np: any;
  statusListMode?: string;
  showDescriptions?: boolean;
  batchSlSelections?: Set<string>;`,
    "mobile.panelType",
  );
  out = replaceExact(
    out,
    `                    {item.description && <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{item.description}</p>}`,
    `                    {showDescriptions && item.description && <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">{item.description}</p>}`,
    "mobile.itemDesc",
  );
  out = replaceExact(
    out,
    `                            {child.description && <p className="text-[11px] text-muted-foreground/70 mt-0.5">{child.description}</p>}`,
    `                            {showDescriptions && child.description && <p className="text-[11px] text-muted-foreground/70 mt-0.5">{child.description}</p>}`,
    "mobile.childDesc",
  );
  out = replaceExact(
    out,
    `                            {q.description && <p className="text-[11px] text-muted-foreground/70 mb-2">{q.description}</p>}`,
    `                            {showDescriptions && q.description && <p className="text-[11px] text-muted-foreground/70 mb-2">{q.description}</p>}`,
    "mobile.qYesNoDesc",
  );
  out = replaceExact(
    out,
    `                            {q.description && <p className="text-[11px] text-muted-foreground/70 mt-0.5">{q.description}</p>}`,
    `                            {showDescriptions && q.description && <p className="text-[11px] text-muted-foreground/70 mt-0.5">{q.description}</p>}`,
    "mobile.qCheckDesc",
  );
  out = replaceExact(
    out,
    `    statusListMode, batchSlSelections, onBatchSave,`,
    `    statusListMode, showStatusListDescriptions = true, batchSlSelections, onBatchSave,`,
    "mobile.destructure",
  );
  out = replaceExact(
    out,
    `<StatusListPanel items={dbStatusList} checked={dbSlChecked} onToggle={onSlToggle} np={np} statusListMode={statusListMode} batchSlSelections={batchSlSelections}`,
    `<StatusListPanel items={dbStatusList} checked={dbSlChecked} onToggle={onSlToggle} np={np} statusListMode={statusListMode} showDescriptions={showStatusListDescriptions} batchSlSelections={batchSlSelections}`,
    "mobile.panelCalls",
    3,
  );
  return out;
}

const PATCHERS = {
  "client/src/pages/campaign-detail.tsx": patchCampaignDetail,
  "client/src/pages/agent-workspace.tsx": patchAgentWorkspace,
  "client/src/components/mobile-agent-workspace.tsx": patchMobileAgentWorkspace,
  "client/src/components/status-list-agent-preview.tsx": patchStatusListAgentPreview,
  "client/src/components/campaign-status-list-builder.tsx": patchStatusListBuilder,
  "client/src/i18n/translations.ts": patchTranslations,
};

function applyPatchToFile(relPath, content) {
  const fn = PATCHERS[relPath];
  if (!fn) throw new Error(`No patcher for ${relPath}`);
  return fn(content);
}

function linkNodeModulesShallow(liveNodeModules, stageNodeModules) {
  fs.mkdirSync(stageNodeModules, { recursive: true, mode: 0o700 });
  for (const entry of fs.readdirSync(liveNodeModules)) {
    if (entry === ".vite" || entry === ".cache") continue;
    const src = path.join(liveNodeModules, entry);
    const dst = path.join(stageNodeModules, entry);
    if (entry.startsWith("@") && fs.statSync(src).isDirectory()) {
      fs.mkdirSync(dst, { recursive: true, mode: 0o700 });
      for (const scoped of fs.readdirSync(src)) {
        fs.symlinkSync(path.join(src, scoped), path.join(dst, scoped));
      }
    } else {
      fs.symlinkSync(src, dst);
    }
  }
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true, mode: 0o700 });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDir(s, d);
    else if (ent.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(s), d);
    else fs.copyFileSync(s, d);
  }
}

function checkLocalHealth(expectedHtmlHash) {
  return new Promise((resolve, reject) => {
    const req = http.get("http://127.0.0.1:5000/", { timeout: 10000 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const body = Buffer.concat(chunks);
        const h = sha256(body);
        if (res.statusCode !== 200) return reject(new Error(`Health check HTTP ${res.statusCode}`));
        if (h !== expectedHtmlHash) return reject(new Error(`Served HTML hash ${h} !== expected ${expectedHtmlHash}`));
        resolve({ statusCode: res.statusCode, htmlSha256: h });
      });
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("Health check timeout")); });
  });
}

function rollbackFromBackup(rootDir, backupDir) {
  const backupFilesDir = path.join(backupDir, "backup");
  if (!fs.existsSync(backupFilesDir)) throw new Error(`Backup dir not found: ${backupFilesDir}`);
  for (const rel of [...Object.keys(EXPECTED_HASHES), "dist/public/index.html"]) {
    const src = path.join(backupFilesDir, rel);
    const dst = path.join(rootDir, rel);
    if (!fs.existsSync(src)) throw new Error(`Missing backup file: ${src}`);
    const tmp = `${dst}.rollback-${process.pid}`;
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dst);
  }
  return { ok: true, rolledBack: true, backupDir };
}

async function runDeploy({ rootDir = "/var/www/indexus-crm", dryRun = false, skipPinCheck = false, completeBuild = false } = {}) {
  const result = {
    ok: false,
    deployed: false,
    dryRun,
    completeBuild,
    phase: "init",
    startedAt: new Date().toISOString(),
  };

  try {
    result.phase = "preflight_git_and_hashes";
    if (!skipPinCheck) {
      const head = cp.execFileSync("git", ["-c", `safe.directory=${rootDir}`, "rev-parse", "HEAD"], {
        cwd: rootDir,
        encoding: "utf8",
      }).trim();
      if (head !== EXPECTED_HEAD) throw new Error(`HEAD mismatch: got ${head}, expected ${EXPECTED_HEAD}`);
      const targetHashes = completeBuild ? EXPECTED_AFTER_HASHES : EXPECTED_HASHES;
      for (const [rel, want] of Object.entries(targetHashes)) {
        const got = fileSha256(path.join(rootDir, rel));
        if (got !== want) throw new Error(`Source hash mismatch for ${rel}: got ${got}, expected ${want}`);
      }
      for (const [rel, want] of Object.entries(EXPECTED_RUNTIME_HASHES)) {
        const got = fileSha256(path.join(rootDir, rel));
        if (got !== want) throw new Error(`Runtime hash mismatch for ${rel}: got ${got}, expected ${want}`);
      }
    }

    result.phase = "compute_patches";
    const patched = {};
    if (!completeBuild) {
      for (const rel of Object.keys(EXPECTED_HASHES)) {
        const orig = fs.readFileSync(path.join(rootDir, rel), "utf8");
        const next = applyPatchToFile(rel, orig);
        if (next === orig) throw new Error(`Patch produced no change for ${rel}`);
        patched[rel] = { beforeSha256: sha256(orig), afterSha256: sha256(next), content: next };
      }
    }

    result.phase = "prepare_private_stage";
    const dataRoot = path.join(rootDir, "data", "operator-backups");
    fs.mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
    const runDir = path.join(dataRoot, `status-list-descriptions-${Date.now()}`);
    const backupDir = path.join(runDir, "backup");
    const stageDir = path.join(runDir, "stage");
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(stageDir, { recursive: true, mode: 0o700 });
    result.backupRoot = runDir;

    for (const rel of [...Object.keys(EXPECTED_HASHES), "dist/public/index.html"]) {
      const src = path.join(rootDir, rel);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(backupDir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
      fs.copyFileSync(src, dst);
    }

    for (const item of ["shared", "attached_assets"]) {
      const s = path.join(rootDir, item);
      if (fs.existsSync(s)) fs.symlinkSync(s, path.join(stageDir, item));
    }
    // Copy config files (NEVER symlink vite.config.ts, because import.meta.dirname would resolve to live root!)
    for (const cfg of ["package.json", "tsconfig.json", "vite.config.ts", "postcss.config.js", "tailwind.config.ts"]) {
      const s = path.join(rootDir, cfg);
      if (fs.existsSync(s)) fs.copyFileSync(s, path.join(stageDir, cfg));
    }
    linkNodeModulesShallow(path.join(rootDir, "node_modules"), path.join(stageDir, "node_modules"));
    copyDir(path.join(rootDir, "client"), path.join(stageDir, "client"));
    for (const [rel, info] of Object.entries(patched)) {
      fs.writeFileSync(path.join(stageDir, rel), info.content, "utf8");
    }

    result.phase = "private_vite_build";
    const viteBin = path.join(rootDir, "node_modules", ".bin", "vite");
    const outDir = path.join(stageDir, "dist", "public");
    cp.execFileSync(viteBin, ["build", "--outDir", outDir], {
      cwd: stageDir,
      stdio: "inherit",
      env: {
        PATH: process.env.PATH,
        HOME: stageDir,
        TMPDIR: stageDir,
        NODE_ENV: "production",
        NODE_OPTIONS: "--max-old-space-size=4096",
      },
    });

    const newHtmlPath = path.join(outDir, "index.html");
    const newAssetsDir = path.join(outDir, "assets");
    if (!fs.existsSync(newHtmlPath) || !fs.existsSync(newAssetsDir)) {
      throw new Error("Vite build did not produce index.html or assets/");
    }
    const newHtmlHash = fileSha256(newHtmlPath);
    result.newHtmlSha256 = newHtmlHash;
    if (!skipPinCheck && newHtmlHash === EXPECTED_RUNTIME_HASHES["dist/public/index.html"]) {
      throw new Error("Built index.html matches old live index.html — refusing no-op promotion");
    }

    if (dryRun) {
      fs.rmSync(stageDir, { recursive: true, force: true });
      result.ok = true;
      result.phase = "dry_run_complete";
      result.patchedFiles = Object.fromEntries(
        Object.entries(patched).map(([k, v]) => [k, { beforeSha256: v.beforeSha256, afterSha256: v.afterSha256 }]),
      );
      return result;
    }

    result.phase = "promote_assets_and_sources";
    const liveAssetsDir = path.join(rootDir, "dist", "public", "assets");
    fs.mkdirSync(liveAssetsDir, { recursive: true });
    const liveHtmlStat = fs.statSync(path.join(rootDir, "dist", "public", "index.html"));
    const preserveOwner = (targetPath, refStat) => {
      if (typeof process.getuid === "function" && process.getuid() === 0) {
        fs.chownSync(targetPath, refStat.uid, refStat.gid);
      }
    };
    let copiedAssets = 0;
    for (const file of fs.readdirSync(newAssetsDir)) {
      const src = path.join(newAssetsDir, file);
      const dst = path.join(liveAssetsDir, file);
      if (!fs.existsSync(dst)) {
        fs.copyFileSync(src, dst);
        fs.chmodSync(dst, 0o664);
        preserveOwner(dst, liveHtmlStat);
        copiedAssets++;
      }
    }
    result.copiedAssets = copiedAssets;
    if (!skipPinCheck && copiedAssets === 0) {
      throw new Error("No new hashed assets copied — refusing promotion");
    }

    try {
      for (const [rel, info] of Object.entries(patched)) {
        const dst = path.join(rootDir, rel);
        const st = fs.statSync(dst);
        const mode = st.mode & 0o777;
        const tmp = `${dst}.promote-${process.pid}`;
        fs.writeFileSync(tmp, info.content, { mode });
        preserveOwner(tmp, st);
        fs.renameSync(tmp, dst);
      }

      const liveHtml = path.join(rootDir, "dist", "public", "index.html");
      const tmpHtml = `${liveHtml}.promote-${process.pid}`;
      fs.copyFileSync(newHtmlPath, tmpHtml);
      fs.chmodSync(tmpHtml, liveHtmlStat.mode & 0o777);
      preserveOwner(tmpHtml, liveHtmlStat);
      fs.renameSync(tmpHtml, liveHtml);

      result.phase = "verify_post_deploy";
      if (!skipPinCheck) {
        const backendAfter = fileSha256(path.join(rootDir, "dist", "index.cjs"));
        if (backendAfter !== EXPECTED_RUNTIME_HASHES["dist/index.cjs"]) {
          throw new Error("Backend dist/index.cjs changed unexpectedly");
        }
        result.health = await checkLocalHealth(newHtmlHash);
      }
    } catch (promoteErr) {
      rollbackFromBackup(rootDir, runDir);
      result.rolledBack = true;
      throw promoteErr;
    }

    fs.rmSync(stageDir, { recursive: true, force: true });
    result.ok = true;
    result.deployed = true;
    result.phase = "frontend_only_deployed_and_verified";
    result.finishedAt = new Date().toISOString();
    result.patchedFiles = Object.fromEntries(
      Object.entries(patched).map(([k, v]) => [k, { beforeSha256: v.beforeSha256, afterSha256: v.afterSha256 }]),
    );
    fs.writeFileSync(path.join(runDir, "result.json"), JSON.stringify(result, null, 2), { mode: 0o600 });
    return result;
  } catch (err) {
    result.error = err.message || String(err);
    result.finishedAt = new Date().toISOString();
    return result;
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === "--rollback" && args[1]) {
    const out = rollbackFromBackup(args[2] || "/var/www/indexus-crm", args[1]);
    console.log("INDEXUS_STATUS_LIST_DESCRIPTIONS_ROLLBACK", JSON.stringify(out, null, 2));
    process.exit(0);
  }
  const dryRun = args.includes("--dry-run");
  const skipPinCheck = args.includes("--skip-pin-check");
  const completeBuild = args.includes("--complete-build");
  const rootIdx = args.indexOf("--root");
  const rootDir = rootIdx !== -1 && args[rootIdx + 1] ? args[rootIdx + 1] : "/var/www/indexus-crm";
  runDeploy({ rootDir, dryRun, skipPinCheck, completeBuild }).then((res) => {
    console.log("INDEXUS_STATUS_LIST_DESCRIPTIONS_DEPLOY", JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  });
}

module.exports = {
  EXPECTED_HEAD,
  EXPECTED_HASHES,
  EXPECTED_RUNTIME_HASHES,
  applyPatchToFile,
  runDeploy,
  rollbackFromBackup,
};
