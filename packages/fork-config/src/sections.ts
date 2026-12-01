import {
  ClientSettingsSchema,
  EditorId,
  EnvironmentThemeFile,
  EnvironmentThemeId,
  KeybindingCommand,
  KeybindingsConfig,
  KeybindingValue,
  KeybindingWhen,
  ProjectSettingsOverrides,
  ProviderInstanceConfigMap,
  ServerSettings,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const KeybindingsSection = Schema.Union([
  KeybindingsConfig,
  Schema.Struct({
    mode: Schema.optionalKey(Schema.Literals(["merge", "replace"])),
    rules: Schema.optionalKey(KeybindingsConfig),
    unbind: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          key: Schema.optionalKey(KeybindingValue),
          command: KeybindingCommand,
          when: Schema.optionalKey(KeybindingWhen),
        }),
      ),
    ),
  }),
]);
export type KeybindingsSection = typeof KeybindingsSection.Type;

export const ThemeAppearanceSetting = Schema.Literals(["dark", "light", "system"]);

export const EditorSection = Schema.Struct({
  default: Schema.optionalKey(EditorId),
  fallback: Schema.optionalKey(Schema.Array(EditorId)),
});

export const MetaSection = Schema.Struct({
  /** `readonly` locks every section against UI writes, as `zerobit.lock` does for one value. */
  uiWrites: Schema.optionalKey(Schema.Literals(["overrides", "readonly"])),
});

/** The desktop shell validates these keys with its own settings document. */
export const DesktopSection = Schema.Record(Schema.String, Schema.Unknown);

export interface ConfigSectionDefinition {
  readonly schema: Schema.Top;
  readonly description: string;
  /** Whether UI writes may land in overrides.lua for this section. */
  readonly writable: boolean;
}

/**
 * Every top-level key `init.lua` may return. Each value decodes through the schema the rest of
 * the app already uses, so a field upstream adds to those schemas reaches Lua without edits here.
 * A new feature (a future `chiefOfStaff`) only adds an entry.
 */
export const CONFIG_SECTIONS = {
  server: {
    schema: ServerSettings,
    description: "Server settings (settings.json).",
    writable: true,
  },
  providers: {
    schema: ProviderInstanceConfigMap,
    description: "Provider instances by id; merged into server.providerInstances.",
    writable: false,
  },
  client: {
    schema: ClientSettingsSchema,
    description: "Client preferences (client-settings.json).",
    writable: true,
  },
  keybindings: {
    schema: KeybindingsSection,
    description: "Keybinding rules layered over the defaults (or replacing them).",
    writable: false,
  },
  theme: {
    schema: Schema.String,
    description: "Active theme id: a built-in theme or a key of `themes`.",
    writable: true,
  },
  appearance: {
    schema: ThemeAppearanceSetting,
    description: "Light, dark, or follow the system.",
    writable: true,
  },
  themes: {
    schema: Schema.Record(EnvironmentThemeId, EnvironmentThemeFile),
    description: "Theme definitions by id.",
    writable: false,
  },
  editor: {
    schema: EditorSection,
    description: "Preferred editor for Open in editor.",
    writable: false,
  },
  projects: {
    schema: Schema.Record(Schema.String, ProjectSettingsOverrides),
    description: "Project overrides keyed by path or glob (~/Developer/*).",
    writable: false,
  },
  desktop: {
    schema: DesktopSection,
    description: "Desktop app preferences (desktop-settings.json).",
    writable: true,
  },
  meta: {
    schema: MetaSection,
    description: "How the app treats this config.",
    writable: false,
  },
} satisfies Record<string, ConfigSectionDefinition>;

export type ConfigSectionName = keyof typeof CONFIG_SECTIONS;
export const CONFIG_SECTION_NAMES = Object.keys(CONFIG_SECTIONS) as ConfigSectionName[];

export const isConfigSectionName = (name: string): name is ConfigSectionName =>
  Object.hasOwn(CONFIG_SECTIONS, name);

export type DecodedSections = {
  readonly [K in ConfigSectionName]?: (typeof CONFIG_SECTIONS)[K]["schema"]["Type"];
};
