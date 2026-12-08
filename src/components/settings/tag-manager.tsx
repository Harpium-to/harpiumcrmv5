'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { AlertTriangle, BotOff, Loader2, Plus, Tag as TagIcon, X } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import {
  deleteTag,
  TagDeleteError,
  tagUsage,
  type TagUsage,
} from '@/lib/tags/usage';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { useTranslations } from 'next-intl';
import type { Tag } from '@/types';

const PRESET_COLORS = [
  { name: 'red', value: '#ef4444' },
  { name: 'orange', value: '#f97316' },
  { name: 'amber', value: '#f59e0b' },
  { name: 'emerald', value: '#10b981' },
  { name: 'cyan', value: '#06b6d4' },
  { name: 'blue', value: '#3b82f6' },
  { name: 'violet', value: '#8b5cf6' },
  { name: 'pink', value: '#ec4899' },
];

/**
 * Tags card — colour-coded contact labels. Creation is an inline row
 * (name + colour swatch + Add); deletion goes through a confirmation
 * dialog since it detaches the tag from every contact.
 *
 * Lists every tag of the CRM in front, whoever created it: the niche
 * model's tags are created in the owner's name, and a teammate's or the
 * agency's in theirs. Only admins create and delete (tags RLS).
 */
export function TagManager() {
  const t = useTranslations('Settings.tagsAndFields');
  const supabase = createClient();
  const { user, accountId, canEditSettings, loading: authLoading } = useAuth();

  const [loading, setLoading] = useState(true);
  const [tags, setTags] = useState<Tag[]>([]);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [tagToDelete, setTagToDelete] = useState<Tag | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // What deleting the open tag touches; null while it loads.
  const [usage, setUsage] = useState<TagUsage | null>(null);
  const [usageFailed, setUsageFailed] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  // The tag whose "IA nunca responde" is being saved.
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [selectedColor, setSelectedColor] = useState(PRESET_COLORS[3].value);

  useEffect(() => {
    if (authLoading) return;
    if (!accountId) {
      setLoading(false);
      return;
    }
    fetchTags(accountId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, accountId]);

  async function fetchTags(acctId: string) {
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from('tags')
        .select('*')
        .eq('account_id', acctId)
        .order('created_at', { ascending: true });

      if (error) throw error;
      setTags(data || []);
    } catch (err) {
      console.error('Failed to fetch tags:', err);
      toast.error(t('failedToLoadTags'));
    } finally {
      setLoading(false);
    }
  }

  async function handleCreate() {
    if (!newTagName.trim()) {
      toast.error(t('nameRequired'));
      return;
    }

    try {
      setSaving(true);
      if (!user || !accountId) {
        toast.error(t('notAuthenticated'));
        return;
      }

      // account_id is mandatory on every account-scoped insert (NOT
      // NULL + RLS, no DB default).
      const { error } = await supabase.from('tags').insert({
        user_id: user.id,
        account_id: accountId,
        name: newTagName.trim(),
        color: selectedColor,
      });

      if (error) throw error;

      toast.success(t('tagCreated'));
      setNewTagName('');
      setSelectedColor(PRESET_COLORS[3].value);
      await fetchTags(accountId);
    } catch (err) {
      console.error('Create error:', err);
      toast.error(t('failedToCreateTag'));
    } finally {
      setSaving(false);
    }
  }

  async function toggleAiNever(tag: Tag, on: boolean) {
    if (!accountId) return;
    setTogglingId(tag.id);
    // Optimistic: the switch flips now, and back if the save fails.
    setTags((prev) => prev.map((x) => (x.id === tag.id ? { ...x, ai_never_reply: on } : x)));
    try {
      const { error } = await supabase
        .from('tags')
        .update({ ai_never_reply: on })
        .eq('id', tag.id)
        .eq('account_id', accountId);
      if (error) throw error;
      toast.success(t(on ? 'aiNeverOn' : 'aiNeverOff', { name: tag.name }));
    } catch (err) {
      console.error('Tag ai_never_reply error:', err);
      setTags((prev) => prev.map((x) => (x.id === tag.id ? { ...x, ai_never_reply: !on } : x)));
      toast.error(t('aiNeverFailed'));
    } finally {
      setTogglingId(null);
    }
  }

  // Before migration 097 the column is not there: no section.
  const aiNeverAvailable = tags.some((tag) => typeof tag.ai_never_reply === 'boolean');

  function confirmDelete(tag: Tag) {
    setTagToDelete(tag);
    setUsage(null);
    setUsageFailed(false);
    setDeleteDialogOpen(true);
    if (!accountId) return;
    tagUsage(supabase, accountId, tag.id)
      .then((u) => setUsage(u))
      .catch((err) => {
        console.error('Tag usage error:', err);
        setUsageFailed(true);
      });
  }

  async function handleDelete() {
    if (!tagToDelete || !usage || !accountId) return;

    try {
      setDeleting(true);
      await deleteTag(supabase, accountId, tagToDelete.id, usage);

      toast.success(t('tagDeleted'));
      setTags((prev) => prev.filter((t) => t.id !== tagToDelete.id));
      setDeleteDialogOpen(false);
      setTagToDelete(null);
    } catch (err) {
      console.error('Delete error:', err);
      const reason = err instanceof TagDeleteError ? err.reason : 'failed';
      toast.error(
        reason === 'not-deleted'
          ? t('notDeleted')
          : reason === 'agent-only-tag'
            ? t('agentOnlyError')
            : t('failedToDeleteTag')
      );
    } finally {
      setDeleting(false);
    }
  }

  const blockingAgents = usage?.agents.filter((a) => a.onlyTag) ?? [];
  const otherAgents = usage?.agents.filter((a) => !a.onlyTag) ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-foreground flex items-center gap-2">
          <TagIcon className="text-primary size-4" />
          {t('tagsTitle')}
        </CardTitle>
        <CardDescription className="text-muted-foreground">
          {t('tagsDesc')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="text-primary size-6 animate-spin" />
          </div>
        ) : (
          <>
            {tags.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {tags.map((tag) => (
                  <span
                    key={tag.id}
                    className="group inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium transition-colors"
                    style={{
                      backgroundColor: `${tag.color}20`,
                      color: tag.color,
                      border: `1px solid ${tag.color}40`,
                    }}
                  >
                    <span
                      className="size-2 rounded-full"
                      style={{ backgroundColor: tag.color }}
                    />
                    {tag.name}
                    {tag.ai_never_reply ? (
                      <BotOff className="size-3.5" aria-label={t('aiNeverTitle')}>
                        <title>{t('aiNeverTitle')}</title>
                      </BotOff>
                    ) : null}
                    {canEditSettings ? (
                      <button
                        type="button"
                        onClick={() => confirmDelete(tag)}
                        aria-label={t('deleteAria', { name: tag.name })}
                        className="ml-0.5 rounded-full p-0.5 opacity-60 transition-opacity hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/10"
                      >
                        <X className="size-3" />
                      </button>
                    ) : null}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-muted-foreground text-sm">{t('noTags')}</p>
            )}

            {/* "IA nunca responde" (097): who is not a customer. */}
            {aiNeverAvailable ? (
              <div className="border-border space-y-3 rounded-lg border p-3">
                <div className="space-y-1">
                  <p className="text-foreground flex items-center gap-1.5 text-sm font-medium">
                    <BotOff className="text-muted-foreground size-4" />
                    {t('aiNeverTitle')}
                  </p>
                  <p className="text-muted-foreground text-xs">{t('aiNeverDesc')}</p>
                </div>
                <ul className="divide-border divide-y">
                  {tags.map((tag) => (
                    <li key={tag.id} className="flex items-center justify-between gap-3 py-1.5">
                      <span className="flex min-w-0 items-center gap-2 text-sm">
                        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} />
                        <span className="text-foreground truncate">{tag.name}</span>
                      </span>
                      <Switch
                        checked={tag.ai_never_reply === true}
                        disabled={!canEditSettings || togglingId === tag.id}
                        onCheckedChange={(v) => void toggleAiNever(tag, v)}
                        aria-label={t('aiNeverAria', { name: tag.name })}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* Inline create row */}
            {canEditSettings ? (
              <div className="flex flex-wrap items-center gap-2.5">
                <Input
                  placeholder={t('placeholder')}
                  value={newTagName}
                  onChange={(e) => setNewTagName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleCreate();
                  }}
                  disabled={saving}
                  maxLength={40}
                  className="min-w-[180px] flex-1"
                />
                <div className="flex gap-1.5">
                  {PRESET_COLORS.map((color) => (
                    <button
                      key={color.value}
                      type="button"
                      onClick={() => setSelectedColor(color.value)}
                      aria-label={t('useColor', {
                        color: t(
                          `colors.${color.name}` as Parameters<typeof t>[0]
                        ),
                      })}
                      aria-pressed={selectedColor === color.value}
                      className={cn(
                        'size-6 rounded-md transition-transform hover:scale-110',
                        selectedColor === color.value &&
                          'outline-primary outline outline-2 outline-offset-2'
                      )}
                      style={{ backgroundColor: color.value }}
                      title={t(
                        `colors.${color.name}` as Parameters<typeof t>[0]
                      )}
                    />
                  ))}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleCreate}
                  disabled={saving || !newTagName.trim()}
                >
                  {saving ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Plus className="size-4" />
                  )}
                  {t('addTag')}
                </Button>
              </div>
            ) : (
              <p className="text-muted-foreground text-xs">
                {t('adminOnlyHint')}
              </p>
            )}
          </>
        )}
      </CardContent>

      {/* Delete confirmation */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('deleteTag')}</DialogTitle>
            <DialogDescription>
              {tagToDelete
                ? t('deleteConfirm', { name: tagToDelete.name })
                : null}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            {usageFailed ? (
              <p className="text-destructive">{t('usageFailed')}</p>
            ) : !usage ? (
              <p className="text-muted-foreground flex items-center gap-2">
                <Loader2 className="size-4 animate-spin" />
                {t('usageLoading')}
              </p>
            ) : (
              <>
                <p className="text-foreground">
                  {t('usageContacts', { count: usage.contacts })}
                </p>
                {blockingAgents.length > 0 ? (
                  <div className="border-destructive/40 bg-destructive/5 rounded-md border p-3">
                    <p className="text-foreground flex items-start gap-2">
                      <AlertTriangle className="text-destructive mt-0.5 size-4 shrink-0" />
                      {t('usageAgentOnly')}
                    </p>
                    <ul className="text-foreground mt-1.5 list-disc pl-10">
                      {blockingAgents.map((a) => (
                        <li key={a.id}>{a.name}</li>
                      ))}
                    </ul>
                    <Link
                      href="/agents"
                      className="text-primary mt-2 inline-block pl-6 text-sm font-medium hover:underline"
                    >
                      {t('openAgents')}
                    </Link>
                  </div>
                ) : null}
                {otherAgents.length > 0 ? (
                  <div>
                    <p className="text-muted-foreground">{t('usageAgents')}</p>
                    <ul className="text-foreground mt-1 list-disc pl-5">
                      {otherAgents.map((a) => (
                        <li key={a.id}>{a.name}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {usage.automations.length > 0 ? (
                  <div>
                    <p className="text-muted-foreground">
                      {t('usageAutomations')}
                    </p>
                    <ul className="mt-1 list-disc pl-5">
                      {usage.automations.map((a) => (
                        <li key={a.id}>
                          <Link
                            href={`/automations/${a.id}`}
                            className="text-primary hover:underline"
                          >
                            {a.name}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setDeleteDialogOpen(false)}
              disabled={deleting}
            >
              {t('cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={handleDelete}
              disabled={deleting || !usage || blockingAgents.length > 0}
            >
              {deleting ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t('deleting')}
                </>
              ) : (
                t('deleteTag')
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
