import path from "node:path";

/**
 * Converts a Windows path to the form MSYS2 passes to Unix tools.
 *
 * @param winPath - Absolute Windows path.
 * @returns The same path with a slash drive prefix and forward slashes.
 */
export const toMsys = (winPath: string) => {
  const { root } = path.win32.parse(winPath);

  return `/${root.charAt(0).toLowerCase()}/${winPath.slice(root.length).replaceAll("\\", "/")}`;
};

/**
 * Converts a Windows path to the Cygwin /cygdrive form.
 *
 * @param winPath - Absolute Windows path.
 * @returns The path under /cygdrive.
 */
export const toCygwin = (winPath: string) =>
  path.posix.join("/cygdrive", toMsys(winPath));
