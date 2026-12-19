import { createHash } from "node:crypto";
import { INGEST_COMMENT, QUERY_COMMENT, quote } from "./definitions.js";
import type { IndexManifest, IndexSnapshot, IndexSpec, RequiredIngestIndex } from "./definitions.js";
import { canonicalJson, selectQueryIndexes } from "./contract.js";

// Compare PostgreSQL's deparser output, not just names or column sets. Literal
// contents, ordered keys, DESC, opclasses and grouping remain significant.
export function normalizedSql(sql: string): string {
  const tokens = sql.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|::|>=|<=|<>|!=|[a-z_][a-z0-9_]*|\d+(?:\.\d+)?|[^\s]/gi) ?? [];
  const normalized = tokens.map((token) => {
    if (token.startsWith("'")) return token;
    if (token.startsWith('"')) {
      const identifier = token.slice(1, -1).replaceAll('""', '"');
      return /^[a-z_][a-z0-9_]*$/.test(identifier) ? identifier : token;
    }
    return token.toLowerCase();
  }).filter((token, i, all) => !((token === "::" && all[i - 1]?.startsWith("'") && all[i + 1] === "text") ||
    (token === "text" && all[i - 1] === "::" && all[i - 2]?.startsWith("'"))));
  const render = (parts: string[]): string => {
    while (parts[0] === "(" && parts.at(-1) === ")") {
      let depth = 0;
      const wrapsAll = parts.every((token, i) => {
        if (token === "(") depth++;
        if (token === ")") depth--;
        return depth !== 0 || i === parts.length - 1;
      });
      if (!wrapsAll) break;
      parts = parts.slice(1, -1);
    }
    // OR binds less tightly than AND. Split it first so flattening harmless
    // parentheses cannot equate `a OR b AND c` with `(a OR b) AND c`.
    let depth = 0;
    let booleanOperator = "and";
    for (const token of parts) {
      if (token === "(") depth++;
      if (token === ")") depth--;
      if (depth === 0 && token === "or") { booleanOperator = "or"; break; }
    }
    const terms: string[][] = [[]];
    depth = 0;
    for (const token of parts) {
      if (token === "(") depth++;
      if (token === ")") depth--;
      if (depth === 0 && token === booleanOperator) terms.push([]);
      else terms.at(-1)!.push(token);
    }
    if (terms.length > 1) return terms.map((term) => `(${render(term)})`).join(` ${booleanOperator} `);
    // pg_get_expr coerces a comparison's integer literal to NUMERIC when the
    // column is NUMERIC (e.g. > (0)::numeric). Erase only this bare exact-type
    // coercion on the entire right literal, never casts on columns, arithmetic
    // operands, quoted strings, precision-qualified types or chained casts.
    depth = 0;
    let comparison = -1;
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] === "(") depth++;
      else if (parts[i] === ")") depth--;
      else if (depth === 0 && [">", ">=", "<", "<=", "=", "<>", "!="].includes(parts[i])) {
        if (comparison !== -1) { comparison = -1; break; }
        comparison = i;
      } else if (depth === 0 && parts[i] === "or") {
        comparison = -1;
        break;
      }
    }
    if (comparison !== -1 && parts.at(-2) === "::" && parts.at(-1) === "numeric") {
      let literal = parts.slice(comparison + 1, -2);
      while (literal[0] === "(" && literal.at(-1) === ")") literal = literal.slice(1, -1);
      const digits = literal.length === 1 ? literal[0] : literal.length === 2 && ["+", "-"].includes(literal[0]) ? literal[1] : null;
      if (digits !== null && /^\d+(?:\.\d+)?$/.test(digits)) parts = [...parts.slice(0, comparison + 1), ...literal];
    }
    const result: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] !== "(") { result.push(parts[i]); continue; }
      let end = i + 1;
      let nested = 1;
      for (; end < parts.length; end++) {
        if (parts[end] === "(") nested++;
        if (parts[end] === ")" && --nested === 0) break;
      }
      let inner = parts.slice(i + 1, end);
      if (result.at(-1) === "trim" && inner[0] === "both" && inner[1] === "from") inner = inner.slice(2);
      result.push(`(${render(inner)})`);
      i = end;
    }
    return result.join(" ");
  };
  return render(normalized);
}

export function splitKeys(sql: string): string[] {
  const keys: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < sql.length; i++) {
    if (sql[i] === "(") depth++;
    if (sql[i] === ")") depth--;
    if (sql[i] === "," && depth === 0) { keys.push(sql.slice(start, i).trim()); start = i + 1; }
  }
  keys.push(sql.slice(start).trim());
  return keys;
}

export function keysFromDefinition(definition: string): string[] {
  // The column-number pg_get_indexdef overload deliberately omits DESC, NULLS,
  // opclasses and collations. Extract the first unquoted, balanced key list from
  // the full server-generated definition instead of silently ignoring those.
  let quoted: "'" | '"' | null = null;
  let depth = 0;
  let start = -1;
  for (let i = 0; i < definition.length; i++) {
    const char = definition[i];
    if (quoted) {
      if (char === quoted) {
        if (definition[i + 1] === quoted) i++;
        else quoted = null;
      }
      continue;
    }
    if (char === "'" || char === '"') { quoted = char; continue; }
    if (char === "(") {
      if (depth === 0) start = i + 1;
      depth++;
    } else if (char === ")" && --depth === 0 && start !== -1) {
      return splitKeys(definition.slice(start, i));
    }
  }
  throw new Error("Unable to inspect full PostgreSQL index definition");
}

export function indexDefinitionMatches(actual: IndexSnapshot, expected: IndexSpec, unique = false, nullsNotDistinct = false): boolean {
  return actual.table === expected.table && actual.valid && actual.ready && !actual.primary &&
    actual.method === "btree" && actual.constraintOid === null && actual.unique === unique && actual.nullsNotDistinct === nullsNotDistinct &&
    JSON.stringify(actual.keys.map(normalizedSql)) === JSON.stringify(splitKeys(expected.keys).map(normalizedSql)) &&
    JSON.stringify(actual.include.map(normalizedSql)) === JSON.stringify(expected.include.map(normalizedSql)) &&
    (actual.predicate === null ? expected.predicate === null : expected.predicate !== null && normalizedSql(actual.predicate) === normalizedSql(expected.predicate));
}

function ingestSpec(index: RequiredIngestIndex): IndexSpec {
  return {
    name: index.name, table: index.table,
    keys: index.identityKind === "child-expression"
      ? "COALESCE(ref_key, _parent_ref_key), COALESCE(line_number, _parent_line_index)"
      : index.columns.map(quote).join(", "),
    predicate: null, include: [], optional: false
  };
}

export function ingestIndexDefinitionMatches(actual: IndexSnapshot, required: RequiredIngestIndex): boolean {
  const expected = ingestSpec(required);
  if (required.identityKind === "child-expression") {
    // These are the actual pg_attribute base types, not guessed payload types.
    // PostgreSQL's numeric category chooses the widest common type. Render only
    // its required widening casts; never strip arbitrary casts from live keys.
    const types = actual.columnTypes;
    const rank: Record<string, number> = { smallint: 0, integer: 1, bigint: 2, numeric: 3 };
    const lineType = types?.line_number;
    const parentType = types?._parent_line_index;
    if (!types || types.ref_key !== "text" || types._parent_ref_key !== "text" ||
        !lineType || !parentType || !Object.hasOwn(rank, lineType) || !Object.hasOwn(rank, parentType)) return false;
    const commonType = rank[lineType] >= rank[parentType] ? lineType : parentType;
    const line = lineType === commonType ? "line_number" : `(line_number)::${commonType}`;
    const parentLine = parentType === commonType ? "_parent_line_index" : `(_parent_line_index)::${commonType}`;
    expected.keys = `COALESCE(ref_key, _parent_ref_key), COALESCE(${line}, ${parentLine})`;
  }
  return actual.comment === INGEST_COMMENT && indexDefinitionMatches(actual, expected, true, required.nullsNotDistinct);
}

export function assertIngestIndex(required: RequiredIngestIndex, snapshots: IndexSnapshot[]): void {
  const actual = snapshots.find((index) => index.name === required.name);
  if (!actual || !ingestIndexDefinitionMatches(actual, required)) {
    throw new Error(`Valid full canonical ingest identity required: ${required.table}.${required.name}; run the storage migration`);
  }
}

type Reconciliation = { kind: "keep" } | { kind: "create"; buildName: string } |
  { kind: "rename"; buildName: string } | { kind: "replace"; buildName: string; old: IndexSnapshot };

export function planIndexReconciliation(spec: IndexSpec, snapshots: IndexSnapshot[]): Reconciliation {
  const existing = snapshots.find((index) => index.name === spec.name);
  if (existing && (!existing.valid || !existing.ready)) throw new Error(`Index ${spec.name} is invalid; administrator repair is required before retrying`);
  if (existing && indexDefinitionMatches(existing, spec)) return { kind: "keep" };
  if (existing && (existing.table !== spec.table || existing.unique || existing.primary || existing.constraintOid !== null)) {
    throw new Error(`Index ownership/table/unique collision: ${spec.name}`);
  }
  if (existing?.comment && existing.comment !== QUERY_COMMENT) {
    throw new Error(`Index ownership collision: ${spec.name}`);
  }
  const hash = createHash("sha256").update(canonicalJson(spec)).digest("hex").slice(0, 12);
  const buildName = `${spec.name.slice(0, 43)}_v1_${hash}`;
  const replacement = snapshots.find((index) => index.name === buildName);
  if (replacement && (!replacement.valid || !replacement.ready)) throw new Error(`Replacement index ${buildName} is invalid; administrator repair is required`);
  if (replacement && (replacement.comment !== QUERY_COMMENT || !indexDefinitionMatches(replacement, spec))) {
    throw new Error(`Unrecorded replacement ownership/name collision: ${buildName}`);
  }
  if (!existing) return replacement ? { kind: "rename", buildName } : { kind: "create", buildName: spec.name };
  return { kind: "replace", buildName, old: existing };
}

export function retirementCandidates(manifest: IndexManifest, snapshots: IndexSnapshot[], turnoverOnly = false): IndexSnapshot[] {
  const selected = new Set(selectQueryIndexes(manifest, turnoverOnly).map((index) => index.table));
  const candidates: IndexSnapshot[] = [];
  for (const spec of manifest.retiredIndexes) {
    if (!manifest.retiredNames.includes(spec.name) || (turnoverOnly && !selected.has(spec.table))) continue;
    const actual = snapshots.find((index) => index.name === spec.name);
    if (!actual || actual.unique || actual.primary || actual.constraintOid !== null) continue;
    if (actual.comment && actual.comment !== QUERY_COMMENT) throw new Error(`Retired index ownership collision: ${spec.name}`);
    if (!actual.valid || !actual.ready) throw new Error(`Retired index ${spec.name} is invalid; administrator repair is required`);
    if (!indexDefinitionMatches(actual, spec)) throw new Error(`Unrecorded retired index definition: ${spec.name}`);
    const required = manifest.requiredIngestIndexes.find((index) => index.table === spec.table);
    if (!required) throw new Error(`Canonical identity specification missing: ${spec.table}`);
    assertIngestIndex(required, snapshots);
    candidates.push(actual);
  }
  return candidates;
}

export function assertCompactLayout(marker: { layoutVersion: number; contractSha256: string; ddlFrozen: boolean } | null, contractHash: string): void {
  if (!marker || marker.layoutVersion !== 1 || marker.contractSha256 !== contractHash) {
    throw new Error("Analytics storage migration required: compact layout v1; use compact_analytics_db.py");
  }
  if (marker.ddlFrozen) throw new Error("Storage compaction active; retry optimizer after maintenance");
}
