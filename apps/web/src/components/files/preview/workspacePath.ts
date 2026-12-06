/** A workspace file's absolute path, in the separator style its root already uses. */
export function joinWorkspacePath(cwd: string, relativePath: string): string {
  const separator = cwd.includes("\\") && !cwd.includes("/") ? "\\" : "/";
  const base = cwd.replace(/[\\/]+$/, "");
  const rest = relativePath.replace(/^[\\/]+/, "").replace(/[\\/]/g, separator);
  return `${base}${separator}${rest}`;
}
