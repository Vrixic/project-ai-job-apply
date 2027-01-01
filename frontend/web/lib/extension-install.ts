import { nativeExtensionId, nativeExtensionMessenger } from "./native-extension-transfer";

/**
 * Whether the extension that fills in employer forms is missing from this browser. Chrome gives a
 * site `runtime.sendMessage` only when an extension that may talk to it is installed. When the
 * feature itself is off there is nothing to install, so nothing is missing.
 */
export function extensionMissing(): boolean {
  return nativeExtensionId() !== undefined && nativeExtensionMessenger() === undefined;
}

/** Where to get the extension: its public page once there is one, otherwise the help page. */
export function extensionInstallUrl(): string {
  const value = process.env.NEXT_PUBLIC_EXTENSION_INSTALL_URL;
  try {
    const url = value ? new URL(value) : undefined;
    if (url?.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    // An unreadable address is treated as none.
  }
  return "/extension-support";
}

/** A phone or tablet, where Chrome has no extensions. iPadOS calls itself a Mac with a touch screen. */
export function onPhone(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /Android|iPhone|iPad|iPod|Mobile/iu.test(navigator.userAgent) ||
    (/Macintosh/u.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  );
}
