#!/usr/bin/env node
/**
 * ISCBC → INDEXUS audit: READ-ONLY schema discovery (CORPCRM01 only).
 *
 * Prints table/column/foreign-key structure relevant to the client audit cards
 * (Contract, Relatives & authorized persons, Documents, Services/prices/payments,
 * Collections/results, Invoices, Phone communication, Client/addresses) and, for
 * one test client, ONLY the NUMBER of linked rows per table. It never prints
 * names, contacts, notes or any other row values.
 *
 * Usage (on CORPCRM01, in /var/www/indexus-crm):
 *   set -a; . ./.env; set +a
 *   node script/iscbc/discover-audit-schema.cjs 11642 > ~/iscbc-audit-schema.txt
 *
 * Connection settings come from the environment only:
 *   ISCBC_DB_HOST (default 10.1.2.2), ISCBC_DB_PORT (1433), ISCBC_DB_NAME (CBC),
 *   ISCBC_DB_USER (cbcuser), ISCBC_DB_PASSWORD (or legacy CBC_DB_PASSWORD).
 * Requires the mssql package (one-off on the server: npm install mssql --no-save).
 */
let sql;
try { sql = require('mssql'); } catch {
  console.error('Missing package "mssql". On CORPCRM01 run once: npm install mssql --no-save');
  process.exit(2);
}

const clientId = String(process.argv[2] || '').trim();
if (clientId && !/^\d+$/.test(clientId)) { console.error('Client ID must be numeric'); process.exit(2); }
const password = process.env.ISCBC_DB_PASSWORD || process.env.CBC_DB_PASSWORD;
if (!password) { console.error('Set ISCBC_DB_PASSWORD (or CBC_DB_PASSWORD) in the environment'); process.exit(2); }

const config = {
  server: process.env.ISCBC_DB_HOST || '10.1.2.2',
  port: Number(process.env.ISCBC_DB_PORT || 1433),
  database: process.env.ISCBC_DB_NAME || 'CBC',
  user: process.env.ISCBC_DB_USER || 'cbcuser',
  password,
  options: { encrypt: false, trustServerCertificate: true, readOnlyIntent: true },
  connectionTimeout: 15000,
  requestTimeout: 60000,
};

// Name fragments of tables that can hold audit-card data.
const PATTERNS = ['Client', 'Contract', 'Person', 'Personal', 'Relative', 'Family', 'Authori', 'Document', 'Template',
  'Service', 'Price', 'Payment', 'Collection', 'Evaluation', 'Invoice', 'Phone', 'Remark', 'Note', 'Mail', 'Address',
  'Product', 'Market', 'Hospital', 'Representant', 'Saving', 'History', 'Reward', 'Marketing', 'Status', 'Repository', 'File'];

async function main() {
  const pool = await sql.connect(config);
  const q = async (text, params = {}) => {
    const request = pool.request();
    for (const [name, value] of Object.entries(params)) request.input(name, value);
    return (await request.query(text)).recordset;
  };
  console.log('# ISCBC audit schema discovery', new Date().toISOString());
  console.log('# database:', config.database, '\n');

  const tables = await q(`SELECT s.name AS sch, t.name AS tbl, SUM(p.rows) AS row_count
    FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id
    JOIN sys.partitions p ON p.object_id=t.object_id AND p.index_id IN (0,1)
    GROUP BY s.name, t.name ORDER BY t.name`);
  const relevant = tables.filter(t => PATTERNS.some(p => t.tbl.toLowerCase().includes(p.toLowerCase())));
  console.log('## Tables (all, with row counts)');
  for (const t of tables) console.log(`${t.sch}.${t.tbl}\t${t.row_count}`);

  console.log('\n## Foreign keys');
  const fks = await q(`SELECT tp.name AS parent_tbl, cp.name AS parent_col, tr.name AS ref_tbl, cr.name AS ref_col
    FROM sys.foreign_key_columns fkc
    JOIN sys.tables tp ON tp.object_id=fkc.parent_object_id
    JOIN sys.columns cp ON cp.object_id=fkc.parent_object_id AND cp.column_id=fkc.parent_column_id
    JOIN sys.tables tr ON tr.object_id=fkc.referenced_object_id
    JOIN sys.columns cr ON cr.object_id=fkc.referenced_object_id AND cr.column_id=fkc.referenced_column_id
    ORDER BY tp.name, cp.name`);
  for (const fk of fks) console.log(`${fk.parent_tbl}.${fk.parent_col} -> ${fk.ref_tbl}.${fk.ref_col}`);

  console.log('\n## Columns of relevant tables');
  const columns = await q(`SELECT t.name AS tbl, c.name AS col, ty.name AS type, c.max_length, c.is_nullable
    FROM sys.columns c JOIN sys.tables t ON t.object_id=c.object_id JOIN sys.types ty ON ty.user_type_id=c.user_type_id
    ORDER BY t.name, c.column_id`);
  const relevantNames = new Set(relevant.map(t => t.tbl));
  let current = '';
  for (const c of columns.filter(c => relevantNames.has(c.tbl))) {
    if (c.tbl !== current) { current = c.tbl; console.log(`\n[${c.tbl}]`); }
    console.log(`  ${c.col}\t${c.type}${c.max_length > 0 && /char|binary/.test(c.type) ? `(${c.max_length})` : ''}${c.is_nullable ? '' : ' NOT NULL'}`);
  }

  console.log('\n## Code/lookup tables (small, values are reference data, not personal data)');
  for (const t of relevant.filter(t => t.row_count > 0 && t.row_count <= 60 && /Status|Type|Result|Relation|Kind/i.test(t.tbl))) {
    const cols = columns.filter(c => c.tbl === t.tbl).map(c => c.col);
    const id = cols[0], code = cols.find(c => /_code$/i.test(c)), name = cols.find(c => /_default_name$|_name$/i.test(c));
    if (!code && !name) continue;
    const rows = await q(`SELECT ${[id, code, name].filter(Boolean).map(c => `[${c}]`).join(',')} FROM [${t.sch}].[${t.tbl}]`);
    console.log(`\n[${t.tbl}]`);
    for (const r of rows) console.log('  ' + Object.values(r).map(v => v == null ? '' : String(v)).join(' | '));
  }

  if (clientId) {
    console.log(`\n## Linked row COUNTS for test client (no values printed)`);
    const contracts = await q('SELECT con_id FROM Contracts WHERE cli_id=@cli', { cli: Number(clientId) });
    const conIds = contracts.map(r => Number(r.con_id)).filter(Number.isFinite);
    console.log(`client rows: ${(await q('SELECT COUNT(*) AS n FROM Clients WHERE cli_id=@cli', { cli: Number(clientId) }))[0].n}`);
    console.log(`contracts: ${conIds.length}`);
    const per = (await q(`SELECT per_id FROM Clients WHERE cli_id=@cli`, { cli: Number(clientId) }))[0]?.per_id;
    let scoIds = [];
    try {
      if (conIds.length) scoIds = (await q(`SELECT DISTINCT sco_id FROM ContractServices WHERE sco_id IS NOT NULL AND con_id IN (${conIds.join(',')})`)).map(r => Number(r.sco_id));
    } catch (error) { console.log('collections lookup unavailable:', error.message); }
    console.log(`collections (via ContractServices): ${scoIds.length}`);
    const keys = { cli_id: [Number(clientId)], con_id: conIds, per_id: per != null ? [Number(per)] : [], sco_id: scoIds };
    for (const t of relevant) {
      const cols = new Set(columns.filter(c => c.tbl === t.tbl).map(c => c.col.toLowerCase()));
      const parts = [];
      for (const [key, ids] of Object.entries(keys)) if (cols.has(key) && ids.length) parts.push(`${key}: ${(await q(
        `SELECT COUNT(*) AS n FROM [${t.sch}].[${t.tbl}] WHERE [${key}] IN (${ids.join(',')})`))[0].n}`);
      if (parts.length) console.log(`${t.tbl}\t${parts.join('\t')}`);
    }
  }
  await pool.close();
  console.log('\n# done (read-only)');
}

main().catch(error => { console.error('Discovery failed:', error.code || '', error.message); process.exit(1); });
