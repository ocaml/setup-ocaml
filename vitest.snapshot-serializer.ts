import type { SnapshotSerializer } from "vite-plus/test";

const isString = (value: unknown): value is string => typeof value === "string";

export default {
  serialize: (value, _config, _indentation, depth) =>
    depth === 0 ? String(value) : `"${String(value)}"`,
  test: isString,
} satisfies SnapshotSerializer;
