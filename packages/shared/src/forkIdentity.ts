/**
 * Desktop identities of Zerobit Code, the hacker1db fork. The values live in `@t3tools/brand`;
 * this module adapts them to the shape the desktop app and build script read. Both channels are
 * isolated installs: neither opens stock T3 Code's `~/.t3`, userData, keychain item or scheme.
 * The build stamps the channel into package.json (`t3codeForkChannel`).
 */
import {
  brandChannelIdentity,
  DEFAULT_BRAND_CHANNEL,
  parseBrandChannel,
  type BrandChannel,
  type BrandChannelIdentity,
} from "@t3tools/brand";

export type DesktopForkChannel = BrandChannel;

/** Builds made without `T3CODE_FORK_CHANNEL` are the stable channel. */
export const DEFAULT_DESKTOP_FORK_CHANNEL: DesktopForkChannel = DEFAULT_BRAND_CHANNEL;

/** Build-time environment variable that selects the channel in scripts/build-desktop-artifact.ts. */
export const DESKTOP_FORK_CHANNEL_ENV = "T3CODE_FORK_CHANNEL";

/** package.json field the build script writes and the packaged app reads. */
export const DESKTOP_FORK_CHANNEL_PACKAGE_FIELD = "t3codeForkChannel";

export interface DesktopForkIdentity extends BrandChannelIdentity {
  /**
   * Electron userData folders of other apps whose Local Storage is imported once, on the first
   * launch of an empty profile. Empty: Zerobit Code never reads stock T3 Code's profiles.
   */
  readonly localStorageImportSources: ReadonlyArray<{
    readonly userDataName: string;
    readonly origin: string;
  }>;
}

/** A channel name from the environment or package.json; anything else is the default channel. */
export const parseDesktopForkChannel: (value: unknown) => DesktopForkChannel = parseBrandChannel;

export function desktopForkIdentity(channel: DesktopForkChannel): DesktopForkIdentity {
  return { ...brandChannelIdentity(channel), localStorageImportSources: [] };
}
