import { config } from "../../config.js";
import { prisma } from "../../prisma.js";
import { numericTypes, temporalTypes, DataGroupKey, DataGroup, SchemaColumn, dataGroupOrder, serviceColumns } from "./common.js";
import { getTables } from "./schema.js";
import { addEstimates, getStorageDiagnostics } from "./storage.js";

export async function getOverview() {
  const tables = await getTables();
  const columns = await prisma.$queryRaw<SchemaColumn[]>`
      select table_name, column_name, data_type
      from information_schema.columns
      where table_schema = (select nspname from pg_namespace where oid = to_regnamespace(${config.PGSCHEMA}))
    `;
  const diagnostics = await getStorageDiagnostics();

  const columnsByTable = new Map<string, SchemaColumn[]>();
  for (const column of columns) {
    const group = columnsByTable.get(column.table_name);
    if (group) {
      group.push(column);
    } else {
      columnsByTable.set(column.table_name, [column]);
    }
  }

  const groups = new Map<DataGroupKey, DataGroup>(
    dataGroupOrder.map((key) => [
      key,
      {
        key,
        tableCount: 0,
        estimatedRows: 0,
        totalBytes: 0,
        columnCount: 0,
        numericColumnCount: 0,
        temporalColumnCount: 0,
        sampleTables: []
      }
    ])
  );

  for (const table of tables) {
    const tableColumns = columnsByTable.get(table.name) ?? [];
    const columnNames = new Set(tableColumns.map((column) => column.column_name));
    const key = classifyDataGroup(table.name, columnNames);
    const group = groups.get(key);

    if (!group) {
      continue;
    }

    group.tableCount += 1;
    group.estimatedRows = addEstimates(group.estimatedRows, table.estimatedRows);
    group.totalBytes += table.totalBytes;
    group.columnCount += tableColumns.length;
    group.numericColumnCount += tableColumns.filter((column) =>
      numericTypes.has(column.data_type)
    ).length;
    group.temporalColumnCount += tableColumns.filter((column) =>
      temporalTypes.has(column.data_type)
    ).length;

    if (group.sampleTables.length < 6) {
      group.sampleTables.push(table.name);
    }
  }

  const serviceFieldCoverage = serviceColumns.map((name) => ({
    name,
    tableCount: columns.filter((column) => column.column_name === name).length
  }));

  return {
    schema: config.PGSCHEMA,
    tableCount: tables.length,
    estimatedRows: tables.reduce<number | null>((sum, table) => addEstimates(sum, table.estimatedRows), 0),
    totalBytes: tables.reduce((sum, table) => sum + table.totalBytes, 0),
    columnCount: columns.length,
    numericColumnCount: columns.filter((column) => numericTypes.has(column.data_type)).length,
    temporalColumnCount: columns.filter((column) =>
      temporalTypes.has(column.data_type)
    ).length,
    largestTables: tables.slice(0, 12),
    tables,
    dataGroups: dataGroupOrder
      .map((key) => groups.get(key))
      .filter((group): group is DataGroup => Boolean(group && group.tableCount > 0)),
    serviceFieldCoverage,
    ...diagnostics
  };
}

function classifyDataGroup(tableName: string, columnNames: Set<string>): DataGroupKey {
  if (tableName.endsWith("_balance") || tableName.includes("_balance_")) {
    return "balances";
  }

  if (columnNames.has("_parent_ref_key") || columnNames.has("_parent_line_index")) {
    return "documentLines";
  }

  if (tableName.startsWith("document_")) {
    return "documents";
  }

  if (tableName.startsWith("catalog_")) {
    return "catalogs";
  }

  return "other";
}
