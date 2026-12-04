import path from "node:path";

/**
 * Converts a Windows path to the form MSYS2 passes to Unix tools.
 *
 * @param windowsPath - Absolute Windows path.
 * @returns The same path with a slash drive prefix and forward slashes.
 */
export const toMsysPath = (windowsPath: string) => {
  const { root } = path.win32.parse(windowsPath);

  return `/${root.charAt(0).toLowerCase()}/${windowsPath.slice(root.length).replaceAll("\\", "/")}`;
};

/**
 * Converts a Windows path to the Cygwin /cygdrive form.
 *
 * @param windowsPath - Absolute Windows path.
 * @returns The path under /cygdrive.
 */
export const toCygwinPath = (windowsPath: string) =>
  path.posix.join("/cygdrive", toMsysPath(windowsPath));
