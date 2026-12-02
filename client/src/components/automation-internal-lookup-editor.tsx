import { useEffect } from "react";
import { DatabaseZap, ShieldCheck } from "lucide-react";
import { Label } from "./ui/label";
import { Checkbox } from "./ui/checkbox";
import { Badge } from "./ui/badge";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "./ui/select";
import { useI18n } from "../i18n";
import { getInternalLookupCopy } from "../i18n/automation-internal-lookup-copy";
import { internalLookupIssues } from "../../../shared/automation-internal-lookup";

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
