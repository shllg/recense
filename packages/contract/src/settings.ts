import { z } from "zod";
import { LIMITS } from "./limits.ts";

export const MAX_APPROVED_ACTIVE_HOURS = 720;
export const ApprovedActiveHours = z.int().min(0).max(MAX_APPROVED_ACTIVE_HOURS);
export type ApprovedActiveHours = z.infer<typeof ApprovedActiveHours>;

export const MAX_APPROVED_ACTIVE_LIMIT = LIMITS.inboxItems;
export const ApprovedActiveLimit = z.int().min(0).max(MAX_APPROVED_ACTIVE_LIMIT);
export type ApprovedActiveLimit = z.infer<typeof ApprovedActiveLimit>;

export const MAX_DONE_DAYS = 365;
export const DoneDays = z.int().min(0).max(MAX_DONE_DAYS);
export type DoneDays = z.infer<typeof DoneDays>;

export const SettingSource = z.enum(["default", "file", "override"]);
export type SettingSource = z.infer<typeof SettingSource>;

export const SHORTCUT_DEFAULTS = {
  "inbox.next": "j",
  "inbox.previous": "k",
  "inbox.filter": "f",
  "inbox.search": "/",
  "inbox.back": "u",
  "inbox.jump1": "alt+1",
  "inbox.jump2": "alt+2",
  "inbox.jump3": "alt+3",
  "inbox.jump4": "alt+4",
  "inbox.jump5": "alt+5",
  "inbox.jump6": "alt+6",
  "inbox.jump7": "alt+7",
  "inbox.jump8": "alt+8",
  "inbox.jump9": "alt+9",
  "inbox.jump10": "alt+0",
  "tab.writeup": "1",
  "tab.files": "2",
  "tab.docs": "3",
  "tab.questions": "q",
  "tab.comments": "4",
  "tab.diff": "5",
  "file.next": "n",
  "file.previous": "p",
  "file.toggleViewed": "v",
  "thread.next": ".",
  "thread.previous": ",",
  "thread.comment": "c",
  "thread.resolve": "r",
  "review.instructions": "s",
  "review.approve": "shift+a",
  "review.snooze": "z",
  "review.pin": "shift+p",
  "shortcuts.show": "?",
  "palette.open": "mod+shift+p",
} as const;

export const ShortcutCommand = z.enum([
  "inbox.next",
  "inbox.previous",
  "inbox.filter",
  "inbox.search",
  "inbox.back",
  "inbox.jump1",
  "inbox.jump2",
  "inbox.jump3",
  "inbox.jump4",
  "inbox.jump5",
  "inbox.jump6",
  "inbox.jump7",
  "inbox.jump8",
  "inbox.jump9",
  "inbox.jump10",
  "tab.writeup",
  "tab.files",
  "tab.docs",
  "tab.questions",
  "tab.comments",
  "tab.diff",
  "file.next",
  "file.previous",
  "file.toggleViewed",
  "thread.next",
  "thread.previous",
  "thread.comment",
  "thread.resolve",
  "review.instructions",
  "review.approve",
  "review.snooze",
  "review.pin",
  "shortcuts.show",
  "palette.open",
]);
export type ShortcutCommand = z.infer<typeof ShortcutCommand>;

export const ShortcutKey = z
  .string()
  .refine(
    (key) =>
      (key.length === 1 && key >= "!" && key <= "~" && !/[A-Z]/.test(key)) ||
      (key.length === 5 && /^(alt|mod)\+[0-9]$/.test(key)) ||
      (key.length === 7 && /^shift\+[a-z]$/.test(key)) ||
      ((key.length === 5 || key.length === 11) && /^mod\+(shift\+)?[a-z]$/.test(key)),
    "Invalid shortcut key",
  );
export type ShortcutKey = z.infer<typeof ShortcutKey>;

export function normalizeShortcutKey(input: unknown): ShortcutKey | undefined {
  const parsed = ShortcutKey.safeParse(input);
  if (parsed.success) return parsed.data;
  if (typeof input !== "string") return undefined;
  if (input.length === 1 && /^[A-Z]$/.test(input)) return `shift+${input.toLowerCase()}`;
  if (input.length === 5 && /^(alt|mod)\+[0-9]$/i.test(input)) return input.toLowerCase();
  if (input.length === 7 && /^shift\+[a-z]$/i.test(input)) return input.toLowerCase();
  if ((input.length === 5 || input.length === 11) && /^mod\+(shift\+)?[a-z]$/i.test(input)) return input.toLowerCase();
  return undefined;
}

export const KeyBinding = ShortcutKey.nullable();
export type KeyBinding = z.infer<typeof KeyBinding>;

export const KeySetting = z.object({
  value: KeyBinding,
  source: SettingSource,
  default: ShortcutKey,
  file: KeyBinding.optional(),
  override: KeyBinding.optional(),
  fileError: z.boolean(),
  clashWith: z
    .string()
    .transform((command) => ShortcutCommand.safeParse(command).data ?? null)
    .nullable(),
});
export type KeySetting = z.infer<typeof KeySetting>;

// A response can come from a server with a different set of shortcuts. Parse only the
// commands this client understands, with a binding for each one even on older servers.
const commandSettings = Object.fromEntries(
  ShortcutCommand.options.map((command) => {
    const key = SHORTCUT_DEFAULTS[command];
    return [
      command,
      KeySetting.default({ value: key, source: "default", default: key, fileError: false, clashWith: null }),
    ];
  }),
) as Record<ShortcutCommand, z.ZodDefault<typeof KeySetting>>;
export const KeysSetting = z.object({ commands: z.object(commandSettings), fileError: z.boolean() });
export type KeysSetting = z.infer<typeof KeysSetting>;

export const HoursSetting = z.object({
  value: ApprovedActiveHours,
  source: SettingSource,
  default: ApprovedActiveHours,
  file: ApprovedActiveHours.nullable(),
  override: ApprovedActiveHours.nullable(),
  fileError: z.boolean(),
});
export type HoursSetting = z.infer<typeof HoursSetting>;

export const LimitSetting = z.object({
  value: ApprovedActiveLimit,
  source: SettingSource,
  default: ApprovedActiveLimit,
  file: ApprovedActiveLimit.nullable(),
  override: ApprovedActiveLimit.nullable(),
  fileError: z.boolean(),
});
export type LimitSetting = z.infer<typeof LimitSetting>;

export const DaysSetting = z.object({
  value: DoneDays,
  source: SettingSource,
  default: DoneDays,
  file: DoneDays.nullable(),
  override: DoneDays.nullable(),
  fileError: z.boolean(),
});
export type DaysSetting = z.infer<typeof DaysSetting>;

export const SettingsView = z.object({
  publicOrigin: z
    .url({ protocol: /^https$/ })
    .refine((value) => {
      try {
        return new URL(value).origin === value;
      } catch {
        return false;
      }
    })
    .optional(),
  approvedActiveHours: HoursSetting,
  approvedActiveLimit: LimitSetting,
  doneDays: DaysSetting,
  keys: KeysSetting,
  serverTime: z.iso.datetime(),
});
export type SettingsView = z.infer<typeof SettingsView>;

export const SettingsUpdate = z.strictObject({
  approvedActiveHours: ApprovedActiveHours.nullable().optional(),
  approvedActiveLimit: ApprovedActiveLimit.nullable().optional(),
  doneDays: DoneDays.nullable().optional(),
  keys: z.partialRecord(ShortcutCommand, z.strictObject({ key: KeyBinding }).nullable()).optional(),
});
export type SettingsUpdate = z.infer<typeof SettingsUpdate>;
