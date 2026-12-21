import { prisma } from "../../prisma.js";
import { DbColumn, quoteIdent, qualifiedTable, assertTableExists } from "./common.js";
import { getTables, getColumns } from "./schema.js";
import { getRelationSources } from "./storage.js";

async function getSampleRows(tableName: string, columns: DbColumn[]) {
  return prisma.$queryRawUnsafe<Record<string, unknown>[]>(
    `select ${columns.map(column => quoteIdent(column.name)).join(", ")} from ${qualifiedTable(tableName)} limit 25`
  );
}

export async function getColumnSummaries(tableName: string, columns: DbColumn[]) {
  const numeric = columns.filter((column) => column.isNumeric).slice(0, 8);
  const temporal = columns.filter((column) => column.isTemporal).slice(0, 8);
  const targets = [...numeric, ...temporal];
  if (!targets.length) return { numericSummaries: [], temporalSummaries: [] };

  // All min/max/average/count metrics share one scan of the source table.
  const expressions = targets.flatMap((column, index) => {
    const name = quoteIdent(column.name);
    return [
      `min(${name})::text as "min_${index}"`,
      `max(${name})::text as "max_${index}"`,
      `count(${name}) as "filled_${index}"`,
      ...(index < numeric.length ? [`avg(${name})::float8 as "avg_${index}"`] : [])
    ];
  });
  const [row] = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(
    `select ${expressions.join(", ")} from ${qualifiedTable(tableName)}`
  );
  const summary = (column: DbColumn, index: number) => ({
    column: column.name,
    min: row?.[`min_${index}`] ?? null,
    max: row?.[`max_${index}`] ?? null,
    filled: Number(row?.[`filled_${index}`] ?? 0)
  });
  return {
    numericSummaries: numeric.map((column, index) => ({
      ...summary(column, index),
      avg: row?.[`avg_${index}`] ?? null
    })),
    temporalSummaries: temporal.map((column, index) => summary(column, numeric.length + index))
  };
}

async function getTopValues(tableName: string, columns: DbColumn[]) {
  const targets = columns.filter((column) => column.isText).slice(0, 4);

  return Promise.all(
    targets.map(async (column) => {
      const rows = await prisma.$queryRawUnsafe<
        Array<{ value: string | null; count: bigint | number }>
      >(
        `select ${quoteIdent(column.name)}::text as value, count(*) as count
         from ${qualifiedTable(tableName)}
         where ${quoteIdent(column.name)} is not null
         group by ${quoteIdent(column.name)}
         order by count(*) desc
         limit 8`
      );

      return {
        column: column.name,
        values: rows.map((row) => ({
          value: row.value,
          count: Number(row.count)
        }))
      };
    })
  );
}

export async function getTableProfile(tableName: string) {
  await assertTableExists(tableName);

  const [tables, columns] = await Promise.all([getTables(), getColumns(tableName)]);
  const meta = tables.find((table) => table.name === tableName);
  const [sampleRows, { numericSummaries, temporalSummaries }, topValues, sources] =
    await Promise.all([
      getSampleRows(tableName, columns),
      getColumnSummaries(tableName, columns),
      getTopValues(tableName, columns),
      getRelationSources(tableName)
    ]);

  return {
    table: meta,
    columns,
    sampleRows,
    numericSummaries,
    temporalSummaries,
    topValues,
    sources
  };
}

export async function getTimeSeries(
  tableName: string,
  dateColumn: string,
  metricColumn?: string
) {
  await assertTableExists(tableName);

  const columns = await getColumns(tableName);
  const date = columns.find((column) => column.name === dateColumn && column.isTemporal);
  const metric = metricColumn
    ? columns.find((column) => column.name === metricColumn && column.isNumeric)
    : undefined;

  if (!date || (metricColumn && !metric)) {
    throw Object.assign(new Error("Некорректные колонки для графика"), {
      statusCode: 400
    });
  }

  const metricSql = metric
    ? `sum(${quoteIdent(metric.name)})::float8 as metric`
    : `count(*)::float8 as metric`;

  const rows = await prisma.$queryRawUnsafe<
    Array<{ bucket: Date | string; metric: number }>
  >(
    `select date_trunc('day', ${quoteIdent(date.name)}) as bucket,
            ${metricSql}
     from ${qualifiedTable(tableName)}
     where ${quoteIdent(date.name)} is not null
     group by 1
     order by 1 desc
     limit 90`
  );

  return rows
    .reverse()
    .map((row) => ({
      bucket: row.bucket instanceof Date ? row.bucket.toISOString() : row.bucket,
      metric: Number(row.metric ?? 0)
    }));
}
