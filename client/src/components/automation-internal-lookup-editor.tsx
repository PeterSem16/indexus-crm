import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DatabaseZap, Inbox, ShieldCheck, Users } from "lucide-react";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Checkbox } from "./ui/checkbox";
import { Badge } from "./ui/badge";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "./ui/select";
import { useI18n } from "../i18n";
import { getInternalLookupCopy } from "../i18n/automation-internal-lookup-copy";
import { internalLookupIssues, internalLookupMailboxKey, MAX_INTERNAL_LOOKUP_MAILBOXES, type InternalLookupMailbox } from "../../../shared/automation-internal-lookup";

type ListedMailbox = InternalLookupMailbox & { name: string; owner: string };

type Props = { config: any; onChange: (config: any) => void;
  taskGroups: { id: string; name: string; displayAlias?: string | null; isBackOffice?: boolean }[];
  onDraftValidityChange?: (invalid: boolean) => void };

export function AutomationInternalLookupEditor({ config, onChange, taskGroups, onDraftValidityChange }: Props) {
  const { locale } = useI18n();
  const copy = getInternalLookupCopy(locale);
  const invalid = internalLookupIssues(config).length > 0;
  useEffect(() => { onDraftValidityChange?.(invalid); }, [invalid, onDraftValidityChange]);
  useEffect(() => () => onDraftValidityChange?.(false), [onDraftValidityChange]);
  const sources: string[] = Array.isArray(config.sources) ? config.sources : [];
  const selected: InternalLookupMailbox[] = Array.isArray(config.mailboxes) ? config.mailboxes : [];
  const selectedKeys = new Set(selected.map(internalLookupMailboxKey));
  const [filter, setFilter] = useState("");
  // Admin-only listing; a 403 just means this user cannot add extra mailboxes.
  const mailboxQuery = useQuery<ListedMailbox[]>({ queryKey: ["/api/automation/internal-lookup/mailboxes"],
    enabled: config.includeMailboxArchive === true, retry: false });
  const listed = Array.isArray(mailboxQuery.data) ? mailboxQuery.data : [];
  const visible = useMemo(() => {
    const term = filter.trim().toLowerCase();
    return listed.filter(item => !term || `${item.email} ${item.name} ${item.owner}`.toLowerCase().includes(term));
  }, [listed, filter]);
  const toggle = (item: ListedMailbox, on: boolean) => {
    const entry: InternalLookupMailbox = { kind: item.kind, userId: item.userId, email: item.email };
    const rest = selected.filter(value => internalLookupMailboxKey(value) !== internalLookupMailboxKey(entry));
    // Always keep an explicit list: [] means "receiving mailbox only", never "fall back to the rule's mailboxes".
    onChange({ ...config, mailboxes: on ? [...rest, entry].slice(0, MAX_INTERNAL_LOOKUP_MAILBOXES) : rest });
  };
  const kindLabel = (kind: string) => kind === "shared" ? copy.kindShared : kind === "system" ? copy.kindSystem : copy.kindPersonal;
  return <div className="space-y-3 text-xs" data-testid="internal-lookup-editor">
    <p className="text-muted-foreground leading-relaxed">{copy.help}</p>
    <div className="space-y-1.5">
      <Label>{copy.sources}</Label>
      <label className="flex items-center gap-2">
        <Checkbox checked={sources.includes("iscbc")} data-testid="internal-lookup-source-iscbc"
          onCheckedChange={checked => onChange({ ...config, sources: checked === true ? ["iscbc"] : [] })} />
        <DatabaseZap className="h-3.5 w-3.5 text-cyan-700 dark:text-cyan-300" />
        <span>{copy.sourceIscbc}</span>
      </label>
      <label className="flex items-center gap-2 opacity-60" aria-disabled="true">
        <Checkbox checked={false} disabled data-testid="internal-lookup-source-callcenter" />
        <DatabaseZap className="h-3.5 w-3.5" />
        <span>{copy.sourceCallcenter}</span>
        <Badge variant="outline" className="text-[10px]">{copy.notConnected}</Badge>
      </label>
    </div>
    <div className="space-y-1">
      <label className="flex items-center gap-2">
        <Checkbox checked={config.includeMailboxArchive === true} data-testid="internal-lookup-archive"
          onCheckedChange={checked => onChange({ ...config, includeMailboxArchive: checked === true })} />
        <span>{copy.archive}</span>
      </label>
      <p className="pl-6 text-muted-foreground">{copy.archiveHelp}</p>
    </div>
    {config.includeMailboxArchive === true && <div className="space-y-1.5 pl-6" data-testid="internal-lookup-mailboxes">
      <div className="flex items-center justify-between gap-2">
        <Label className="flex items-center gap-1.5"><Inbox className="h-3.5 w-3.5" />{copy.mailboxes}</Label>
        {!!selected.length && <Badge variant="secondary" className="text-[10px]">{selected.length} {copy.selectedCount}</Badge>}
      </div>
      <p className="text-muted-foreground leading-relaxed">{copy.mailboxesHelp}</p>
      {mailboxQuery.isError ? <p className="text-muted-foreground" role="status">{copy.mailboxesAdminOnly}</p>
        : mailboxQuery.isLoading ? null
        : !listed.length ? <p className="text-muted-foreground">{copy.noMailboxes}</p>
        : <>
          {listed.length > 6 && <Input value={filter} onChange={event => setFilter(event.target.value)} placeholder={copy.searchMailboxes}
            className="h-8 text-xs" aria-label={copy.searchMailboxes} data-testid="internal-lookup-mailbox-search" />}
          <div className="max-h-56 space-y-0.5 overflow-y-auto rounded-md border bg-background p-1">
            {visible.map(item => {
              const key = internalLookupMailboxKey(item);
              return <label key={key} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-muted">
                <Checkbox checked={selectedKeys.has(key)} onCheckedChange={checked => toggle(item, checked === true)}
                  data-testid={`internal-lookup-mailbox-${item.kind}-${item.email}`} />
                {item.kind === "shared" ? <Users className="h-3.5 w-3.5 shrink-0 text-cyan-700 dark:text-cyan-300" />
                  : <Inbox className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                <span className="min-w-0 flex-1 truncate">{item.name !== item.email ? `${item.name} · ${item.email}` : item.email}
                  {item.owner && <span className="text-muted-foreground"> · {item.owner}</span>}</span>
                <Badge variant="outline" className="shrink-0 text-[10px]">{kindLabel(item.kind)}</Badge>
              </label>;
            })}
          </div>
        </>}
    </div>}
    <div className="space-y-1 md:max-w-sm"><Label>{copy.reviewGroup}</Label>
      <Select value={config.reviewTaskGroupId || "__empty__"} onValueChange={value => onChange({ ...config, reviewTaskGroupId: value })}>
        <SelectTrigger aria-label={copy.reviewGroup} data-testid="internal-lookup-review-group"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="__empty__" disabled>{copy.choose}</SelectItem>
          {taskGroups.filter(group => group.isBackOffice).map(group =>
            <SelectItem key={group.id} value={group.id}>{group.displayAlias || group.name}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
    <div className="flex items-start gap-2 rounded-md border bg-background p-2 text-muted-foreground">
      <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
      <span className="leading-relaxed">{copy.deliveryNote}</span>
    </div>
    {invalid && <p role="status" className="text-destructive">{copy.invalid}</p>}
  </div>;
}
