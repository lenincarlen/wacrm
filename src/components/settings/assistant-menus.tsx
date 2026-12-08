"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Loader2, Plus, Star, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Pill, selectClass } from "@/components/registros/shared";
import { useAuth } from "@/hooks/use-auth";
import { createClient } from "@/lib/supabase/client";
import { buildMenuItems, menuKeyFromName } from "@/lib/assistant/menus";
import { numberedMenuText } from "@/lib/assistant/menu-render";
import {
  MENU_ACTIONS,
  MENU_RATE_SOURCES,
  type AssistantMenu,
  type AssistantMenuOption,
  type MenuAction,
  type MenuRateSource,
} from "@/lib/assistant/types";
import { cn } from "@/lib/utils";

interface MenuDraft {
  name: string;
  intro: string;
  footer: string;
  button_label: string;
  rate_source: MenuRateSource | "";
}

interface OptionDraft {
  label: string;
  description: string;
  action: MenuAction;
  target_menu_id: string;
  reply_text: string;
  topic: string;
}

const EMPTY_OPTION: OptionDraft = {
  label: "",
  description: "",
  action: "ai",
  target_menu_id: "",
  reply_text: "",
  topic: "",
};

function menuDraft(m: AssistantMenu): MenuDraft {
  return {
    name: m.name,
    intro: m.intro,
    footer: m.footer ?? "",
    button_label: m.button_label,
    rate_source: m.rate_source ?? "",
  };
}

function optionDraft(o: AssistantMenuOption): OptionDraft {
  return {
    label: o.label,
    description: o.description ?? "",
    action: o.action,
    target_menu_id: o.target_menu_id ?? "",
    reply_text: o.reply_text ?? "",
    topic: o.topic ?? "",
  };
}

type OptionError = "label" | "description" | "target" | "reply";

/** Same rules as the CHECKs of migration 065. */
function parseOption(d: OptionDraft): { ok: true; row: Record<string, unknown> } | { ok: false; error: OptionError } {
  const label = d.label.trim();
  if (!label || label.length > 72) return { ok: false, error: "label" };
  const description = d.description.trim();
  if (description.length > 72) return { ok: false, error: "description" };
  if (d.action === "submenu" && !d.target_menu_id) return { ok: false, error: "target" };
  const reply = d.reply_text.trim();
  if (d.action === "text" && !reply) return { ok: false, error: "reply" };
  return {
    ok: true,
    row: {
      label,
      description: description || null,
      action: d.action,
      target_menu_id: d.action === "submenu" ? d.target_menu_id : null,
      reply_text: reply || null,
      topic: d.topic.trim() || null,
    },
  };
}

/**
 * Fixed menus the system sends (never the AI): the main menu and its
 * submenus, with options that can be switched off temporarily.
 */
export function AssistantMenusEditor({ reloadKey }: { reloadKey: number }) {
  const t = useTranslations("Settings.assistant.menus");
  const { accountId, canEditSettings } = useAuth();
  const [menus, setMenus] = useState<AssistantMenu[] | null>(null);
  const [options, setOptions] = useState<AssistantMenuOption[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<MenuDraft | null>(null);
  const [optionDrafts, setOptionDrafts] = useState<Record<string, OptionDraft>>({});
  const [newOption, setNewOption] = useState<OptionDraft>(EMPTY_OPTION);
  const [newMenu, setNewMenu] = useState({ name: "", intro: "" });
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!accountId) return;
    const db = createClient();
    const [m, o] = await Promise.all([
      db.from("assistant_menus").select("*").eq("account_id", accountId).order("name"),
      db.from("assistant_menu_options").select("*").eq("account_id", accountId).order("position"),
    ]);
    if (m.error || o.error) toast.error(t("errors.load"));
    const list = ((m.data as AssistantMenu[]) ?? []).sort(
      (a, b) => Number(b.is_main) - Number(a.is_main) || a.name.localeCompare(b.name, "es"),
    );
    const opts = (o.data as AssistantMenuOption[]) ?? [];
    setMenus(list);
    setOptions(opts);
    setOptionDrafts(Object.fromEntries(opts.map((x) => [x.id, optionDraft(x)])));
    setSelectedId((current) =>
      current && list.some((x) => x.id === current) ? current : (list[0]?.id ?? null),
    );
  }, [accountId, t]);

  useEffect(() => {
    // Async fetch; state is set after the await.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, reloadKey]);

  const selected = menus?.find((m) => m.id === selectedId) ?? null;

  useEffect(() => {
    // Reset the menu form when another menu is selected or reloaded.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDraft(selected ? menuDraft(selected) : null);
    setNewOption(EMPTY_OPTION);
  }, [selected]);

  const menuOptions = useMemo(
    () =>
      options
        .filter((o) => o.menu_id === selectedId)
        .sort((a, b) => a.position - b.position),
    [options, selectedId],
  );

  const preview = useMemo(() => {
    if (!selected || !draft) return "";
    const items = buildMenuItems(selected, menuOptions, [], "");
    return numberedMenuText({ intro: draft.intro || "…", footer: draft.footer }, items);
  }, [selected, draft, menuOptions]);

  async function run(id: string, action: () => PromiseLike<{ error: unknown }>, ok?: string) {
    setBusy(id);
    const { error } = await action();
    setBusy(null);
    if (error) {
      toast.error(t("errors.save"));
      return false;
    }
    if (ok) toast.success(ok);
    void load();
    return true;
  }

  async function saveMenu() {
    if (!selected || !draft) return;
    if (!draft.name.trim() || !draft.intro.trim()) return toast.error(t("errors.intro"));
    const label = draft.button_label.trim();
    if (!label || label.length > 20) return toast.error(t("errors.button"));
    await run(
      "menu",
      () =>
        createClient()
          .from("assistant_menus")
          .update({
            name: draft.name.trim(),
            intro: draft.intro.trim(),
            footer: draft.footer.trim() || null,
            button_label: label,
            rate_source: draft.rate_source || null,
          })
          .eq("id", selected.id),
      t("saved"),
    );
  }

  async function makeMain(menu: AssistantMenu) {
    if (!accountId) return;
    const db = createClient();
    setBusy("main");
    // One main menu per account (partial unique index): clear first.
    const cleared = await db
      .from("assistant_menus")
      .update({ is_main: false })
      .eq("account_id", accountId)
      .eq("is_main", true);
    setBusy(null);
    if (cleared.error) return toast.error(t("errors.save"));
    await run("main", () => db.from("assistant_menus").update({ is_main: true }).eq("id", menu.id), t("saved"));
  }

  async function createMenu() {
    if (!accountId || !menus) return;
    const name = newMenu.name.trim();
    const intro = newMenu.intro.trim();
    if (!name || !intro) return toast.error(t("errors.intro"));
    const key = menuKeyFromName(name, menus.map((m) => m.key));
    setBusy("new-menu");
    const { data, error } = await createClient()
      .from("assistant_menus")
      .insert({ account_id: accountId, key, name, intro, is_main: menus.length === 0 })
      .select("id")
      .single();
    setBusy(null);
    if (error) return toast.error(t("errors.save"));
    setNewMenu({ name: "", intro: "" });
    setSelectedId(data.id);
    toast.success(t("created"));
    void load();
  }

  async function deleteMenu(menu: AssistantMenu) {
    if (menu.is_main) return toast.error(t("errors.deleteMain"));
    if (!window.confirm(t("confirmDelete", { name: menu.name }))) return;
    await run("menu", () => createClient().from("assistant_menus").delete().eq("id", menu.id));
  }

  async function saveOption(o: AssistantMenuOption) {
    const parsed = parseOption(optionDrafts[o.id]);
    if (!parsed.ok) return toast.error(t(`errors.${parsed.error}`));
    await run(o.id, () => createClient().from("assistant_menu_options").update(parsed.row).eq("id", o.id), t("saved"));
  }

  async function toggleOption(o: AssistantMenuOption, active: boolean) {
    await run(o.id, () =>
      createClient().from("assistant_menu_options").update({ active }).eq("id", o.id),
    );
  }

  async function moveOption(index: number, dir: -1 | 1) {
    const other = menuOptions[index + dir];
    const current = menuOptions[index];
    if (!other || !current) return;
    const db = createClient();
    // Positions may repeat after manual edits: rewrite the menu's order.
    const order = [...menuOptions];
    order[index] = other;
    order[index + dir] = current;
    setBusy(current.id);
    const results = await Promise.all(
      order.map((o, i) =>
        o.position === i + 1
          ? Promise.resolve({ error: null })
          : db.from("assistant_menu_options").update({ position: i + 1 }).eq("id", o.id),
      ),
    );
    setBusy(null);
    if (results.some((r) => r.error)) toast.error(t("errors.save"));
    void load();
  }

  async function deleteOption(o: AssistantMenuOption) {
    await run(o.id, () => createClient().from("assistant_menu_options").delete().eq("id", o.id));
  }

  async function addOption() {
    if (!accountId || !selected) return;
    const parsed = parseOption(newOption);
    if (!parsed.ok) return toast.error(t(`errors.${parsed.error}`));
    const position = Math.max(0, ...menuOptions.map((o) => o.position)) + 1;
    const ok = await run(
      "new-option",
      () =>
        createClient()
          .from("assistant_menu_options")
          .insert({ ...parsed.row, account_id: accountId, menu_id: selected.id, position }),
      t("created"),
    );
    if (ok) setNewOption(EMPTY_OPTION);
  }

  const optionFields = (d: OptionDraft, set: (d: OptionDraft) => void) => (
    <div className="grid gap-2 sm:grid-cols-4">
      <label className="space-y-1 sm:col-span-2">
        <span className="block text-[11px] text-muted-foreground">{t("option.label")}</span>
        <Input
          value={d.label}
          maxLength={72}
          disabled={!canEditSettings}
          onChange={(e) => set({ ...d, label: e.target.value })}
          className="h-8 text-sm"
        />
      </label>
      <label className="space-y-1">
        <span className="block text-[11px] text-muted-foreground">{t("option.action")}</span>
        <select
          value={d.action}
          disabled={!canEditSettings}
          onChange={(e) => set({ ...d, action: e.target.value as MenuAction })}
          className={cn(selectClass, "w-full")}
        >
          {MENU_ACTIONS.map((a) => (
            <option key={a} value={a}>
              {t(`actions.${a}`)}
            </option>
          ))}
        </select>
      </label>
      {d.action === "submenu" ? (
        <label className="space-y-1">
          <span className="block text-[11px] text-muted-foreground">{t("option.target")}</span>
          <select
            value={d.target_menu_id}
            disabled={!canEditSettings}
            onChange={(e) => set({ ...d, target_menu_id: e.target.value })}
            className={cn(selectClass, "w-full")}
          >
            <option value="">—</option>
            {(menus ?? [])
              .filter((m) => m.id !== selectedId)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
          </select>
        </label>
      ) : (
        <label className="space-y-1">
          <span className="block text-[11px] text-muted-foreground">{t("option.topic")}</span>
          <Input
            value={d.topic}
            disabled={!canEditSettings}
            onChange={(e) => set({ ...d, topic: e.target.value })}
            className="h-8 text-sm"
          />
        </label>
      )}
      <label className="space-y-1 sm:col-span-2">
        <span className="block text-[11px] text-muted-foreground">{t("option.description")}</span>
        <Input
          value={d.description}
          maxLength={72}
          disabled={!canEditSettings}
          onChange={(e) => set({ ...d, description: e.target.value })}
          className="h-8 text-sm"
        />
      </label>
      {(d.action === "text" || d.action === "human") && (
        <label className="space-y-1 sm:col-span-2">
          <span className="block text-[11px] text-muted-foreground">
            {d.action === "text" ? t("option.replyText") : t("option.replyTextOptional")}
          </span>
          <Input
            value={d.reply_text}
            disabled={!canEditSettings}
            onChange={(e) => set({ ...d, reply_text: e.target.value })}
            className="h-8 text-sm"
          />
        </label>
      )}
    </div>
  );

  return (
    <Card className="border-border bg-card">
      <CardHeader>
        <CardTitle className="text-foreground">{t("title")}</CardTitle>
        <CardDescription className="text-muted-foreground">{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {menus === null ? (
          <div className="flex justify-center py-6">
            <Loader2 className="size-5 animate-spin text-primary" />
          </div>
        ) : (
          <>
            {menus.length === 0 && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
            <div className="flex flex-wrap gap-2">
              {menus.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setSelectedId(m.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs",
                    m.id === selectedId
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {m.is_main && <Star className="size-3 fill-current" />}
                  {m.name}
                </button>
              ))}
            </div>

            {selected && draft && (
              <div className="space-y-4 rounded-xl border border-border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-foreground">{selected.name}</span>
                  {selected.is_main && <Pill tone="blue">{t("main")}</Pill>}
                  <span className="text-[11px] text-muted-foreground">{selected.key}</span>
                  {canEditSettings && !selected.is_main && (
                    <div className="ml-auto flex gap-1">
                      <Button size="sm" variant="outline" onClick={() => makeMain(selected)} disabled={busy !== null}>
                        <Star className="size-3.5" />
                        {t("makeMain")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("deleteMenu")}
                        onClick={() => deleteMenu(selected)}
                        disabled={busy !== null}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  )}
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="menu-name">{t("fields.name")}</Label>
                    <Input
                      id="menu-name"
                      value={draft.name}
                      disabled={!canEditSettings}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="menu-button">{t("fields.button_label")}</Label>
                    <Input
                      id="menu-button"
                      value={draft.button_label}
                      maxLength={20}
                      disabled={!canEditSettings}
                      onChange={(e) => setDraft({ ...draft, button_label: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="menu-intro">{t("fields.intro")}</Label>
                    <Textarea
                      id="menu-intro"
                      rows={2}
                      value={draft.intro}
                      disabled={!canEditSettings}
                      onChange={(e) => setDraft({ ...draft, intro: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="menu-footer">{t("fields.footer")}</Label>
                    <Input
                      id="menu-footer"
                      value={draft.footer}
                      disabled={!canEditSettings}
                      onChange={(e) => setDraft({ ...draft, footer: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="menu-rates">{t("fields.rate_source")}</Label>
                    <select
                      id="menu-rates"
                      value={draft.rate_source}
                      disabled={!canEditSettings}
                      onChange={(e) => setDraft({ ...draft, rate_source: e.target.value as MenuRateSource | "" })}
                      className={cn(selectClass, "h-9 w-full")}
                    >
                      <option value="">{t("rateSources.none")}</option>
                      {MENU_RATE_SOURCES.map((s) => (
                        <option key={s} value={s}>
                          {t(`rateSources.${s}`)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {canEditSettings && (
                  <Button size="sm" onClick={saveMenu} disabled={busy === "menu"}>
                    {busy === "menu" && <Loader2 className="size-3.5 animate-spin" />}
                    {t("saveMenu")}
                  </Button>
                )}

                <div className="space-y-2">
                  <h4 className="text-sm font-semibold text-foreground">{t("optionsTitle")}</h4>
                  {menuOptions.length === 0 && (
                    <p className="text-xs text-muted-foreground">{t("noOptions")}</p>
                  )}
                  {menuOptions.map((o, i) => {
                    const d = optionDrafts[o.id];
                    if (!d) return null;
                    return (
                      <div
                        key={o.id}
                        className={cn("space-y-2 rounded-lg border border-border p-2", !o.active && "opacity-60")}
                      >
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-muted-foreground">#{i + 1}</span>
                          {!o.active && <Pill tone="muted">{t("inactive")}</Pill>}
                          <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
                            <input
                              type="checkbox"
                              checked={o.active}
                              disabled={!canEditSettings || busy === o.id}
                              onChange={(e) => toggleOption(o, e.target.checked)}
                            />
                            {t("active")}
                          </label>
                        </div>
                        {optionFields(d, (next) => setOptionDrafts({ ...optionDrafts, [o.id]: next }))}
                        {canEditSettings && (
                          <div className="flex flex-wrap gap-1">
                            <Button size="sm" variant="outline" onClick={() => saveOption(o)} disabled={busy === o.id}>
                              {t("saveOption")}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={t("moveUp")}
                              onClick={() => moveOption(i, -1)}
                              disabled={i === 0 || busy !== null}
                            >
                              <ArrowUp className="size-3.5" />
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={t("moveDown")}
                              onClick={() => moveOption(i, 1)}
                              disabled={i === menuOptions.length - 1 || busy !== null}
                            >
                              <ArrowDown className="size-3.5" />
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="ml-auto text-muted-foreground"
                              aria-label={t("deleteOption")}
                              onClick={() => deleteOption(o)}
                              disabled={busy !== null}
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {canEditSettings && (
                    <div className="space-y-2 rounded-lg border border-dashed border-border p-2">
                      <span className="text-xs font-medium text-foreground">{t("newOption")}</span>
                      {optionFields(newOption, setNewOption)}
                      <Button size="sm" onClick={addOption} disabled={busy === "new-option"}>
                        <Plus className="size-3.5" />
                        {t("addOption")}
                      </Button>
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <h4 className="text-sm font-semibold text-foreground">{t("preview")}</h4>
                  {selected.rate_source && (
                    <p className="text-xs text-muted-foreground">{t("previewRates")}</p>
                  )}
                  <pre className="whitespace-pre-wrap rounded-lg bg-muted p-3 font-sans text-sm text-foreground">
                    {preview}
                  </pre>
                </div>
              </div>
            )}

            {canEditSettings && (
              <div className="grid gap-2 rounded-xl border border-dashed border-border p-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
                <label className="space-y-1">
                  <span className="block text-[11px] text-muted-foreground">{t("fields.name")}</span>
                  <Input
                    value={newMenu.name}
                    onChange={(e) => setNewMenu({ ...newMenu, name: e.target.value })}
                    className="h-8 text-sm"
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-[11px] text-muted-foreground">{t("fields.intro")}</span>
                  <Input
                    value={newMenu.intro}
                    onChange={(e) => setNewMenu({ ...newMenu, intro: e.target.value })}
                    className="h-8 text-sm"
                  />
                </label>
                <Button size="sm" onClick={createMenu} disabled={busy === "new-menu"}>
                  <Plus className="size-3.5" />
                  {t("addMenu")}
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
