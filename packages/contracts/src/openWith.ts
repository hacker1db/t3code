import * as Schema from "effect/Schema";

/** Reverse-DNS bundle identifiers only; the first character keeps it from reading as a flag. */
const OPEN_WITH_BUNDLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
export const OPEN_WITH_RECENT_LIMIT = 8;

export const isOpenWithBundleId = (value: string): boolean =>
  value.length <= 255 && OPEN_WITH_BUNDLE_ID_PATTERN.test(value);

export const OpenWithBundleId = Schema.String.check(
  Schema.isMaxLength(255),
  Schema.isPattern(OPEN_WITH_BUNDLE_ID_PATTERN),
);

const NonEmptyPath = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(4096));

/** An application the user picked in an Open with menu. macOS keeps both; Linux has only a path. */
export const OpenWithApplication = Schema.Struct({
  name: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(256)),
  path: Schema.optionalKey(NonEmptyPath),
  bundleId: Schema.optionalKey(OpenWithBundleId),
});
export type OpenWithApplication = typeof OpenWithApplication.Type;

/** An application the desktop found for one file, from Launch Services on macOS. */
export const DiscoveredOpenWithApplication = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  bundleId: Schema.NullOr(Schema.String),
  isDefault: Schema.Boolean,
  /** PNG data URL of the app icon at menu size, when the desktop could read one. */
  iconDataUrl: Schema.NullOr(Schema.String),
});
export type DiscoveredOpenWithApplication = typeof DiscoveredOpenWithApplication.Type;

export const ListOpenWithApplicationsInput = Schema.Struct({ path: NonEmptyPath });
export const ListOpenWithApplicationsResult = Schema.Array(DiscoveredOpenWithApplication);

export const OpenWithApplicationTarget = Schema.Struct({
  path: Schema.optionalKey(NonEmptyPath),
  bundleId: Schema.optionalKey(OpenWithBundleId),
});
export type OpenWithApplicationTarget = typeof OpenWithApplicationTarget.Type;

/** A null application opens the path with its default application. */
export const OpenPathWithApplicationInput = Schema.Struct({
  path: NonEmptyPath,
  application: Schema.NullOr(OpenWithApplicationTarget),
});
export type OpenPathWithApplicationInput = typeof OpenPathWithApplicationInput.Type;

export const ChooseOpenWithApplicationInput = Schema.Struct({ path: NonEmptyPath });

const sameOpenWithApplication = (a: OpenWithApplication, b: OpenWithApplication): boolean =>
  (a.bundleId !== undefined && a.bundleId === b.bundleId) ||
  (a.path !== undefined && a.path === b.path);

/** Moves `application` to the front of the remembered list, without duplicates, capped. */
export const rememberOpenWithApplication = (
  recent: ReadonlyArray<OpenWithApplication>,
  application: OpenWithApplication,
): ReadonlyArray<OpenWithApplication> => [
  application,
  ...recent
    .filter((entry) => !sameOpenWithApplication(entry, application))
    .slice(0, OPEN_WITH_RECENT_LIMIT - 1),
];

export const isSameOpenWithApplication = sameOpenWithApplication;
