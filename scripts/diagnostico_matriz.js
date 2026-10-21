'use strict';

/**
 * Evidencia as diferenças entre os totais de Site e Empresa na matriz do Dashboard.
 *
 * Contexto: as queries de Site partem de tb_servidor e as de Empresa partem de
 * tb_banco, gerando contagens distintas. Este script mostra os registros responsáveis
 * pela divergência.
 */

const db = require('../config/db');

const SEP  = '─'.repeat(72);
const SEP2 = '═'.repeat(72);

function fmt(rows, cols) {
  if (!rows.length) { console.log('  (nenhum registro)\n'); return; }
  const widths = cols.map(c => Math.max(c.length, ...rows.map(r => String(r[c] ?? '').length)));
  const line   = cols.map((c, i) => c.padEnd(widths[i])).join('  ');
  console.log('  ' + line);
  console.log('  ' + widths.map(w => '─'.repeat(w)).join('  '));
  rows.forEach(r => console.log('  ' + cols.map((c, i) => String(r[c] ?? '').padEnd(widths[i])).join('  ')));
  console.log();
}

async function run() {
  console.log('\n' + SEP2);
  console.log('  DIAGNÓSTICO DE DIVERGÊNCIAS — MATRIZ DO DASHBOARD');
  console.log(SEP2);

  // ── 1. resumo dos totais divergentes ────────────────────────────────────
  const [rSite, rEmp] = await Promise.all([
    db.execute(`SELECT
        COUNT(DISTINCT s.cod_servidor) AS n_srv,
        COUNT(DISTINCT b.cod_banco)    AS n_banco
      FROM tb_servidor s
      LEFT JOIN tb_instancia i ON i.fk_cod_servidor = s.cod_servidor
      LEFT JOIN tb_banco     b ON b.cod_banco = i.fk_cod_banco
      WHERE s.site IS NOT NULL`),
    db.execute(`SELECT
        COUNT(DISTINCT s.cod_servidor) AS n_srv,
        COUNT(DISTINCT b.cod_banco)    AS n_banco
      FROM tb_banco b
      LEFT JOIN tb_instancia i ON i.fk_cod_banco   = b.cod_banco
      LEFT JOIN tb_servidor  s ON s.cod_servidor   = i.fk_cod_servidor
      WHERE b.empresa IS NOT NULL`)
  ]);

  const ts = rSite.rows[0], te = rEmp.rows[0];
  console.log(`\n${SEP}\n  RESUMO DOS TOTAIS\n${SEP}`);
  console.log(`  ${'Dimensão'.padEnd(12)} ${'Servidor'.padStart(10)} ${'Banco'.padStart(10)}`);
  console.log(`  ${'─'.repeat(12)} ${'─'.repeat(10)} ${'─'.repeat(10)}`);
  console.log(`  ${'Site'.padEnd(12)} ${String(ts.N_SRV).padStart(10)} ${String(ts.N_BANCO).padStart(10)}`);
  console.log(`  ${'Empresa'.padEnd(12)} ${String(te.N_SRV).padStart(10)} ${String(te.N_BANCO).padStart(10)}`);
  console.log(`  ${'Diferença'.padEnd(12)} ${String(ts.N_SRV - te.N_SRV).padStart(10)} ${String(ts.N_BANCO - te.N_BANCO).padStart(10)}\n`);

  // ── 2. servidores com site mas SEM nenhuma instância ────────────────────
  const r2 = await db.execute(`
    SELECT s.cod_servidor, s.nome_servidor, s.site, s.data_desativacao
    FROM tb_servidor s
    LEFT JOIN tb_instancia i ON i.fk_cod_servidor = s.cod_servidor
    WHERE s.site IS NOT NULL
    AND   i.cod_instancia IS NULL
    ORDER BY s.site, s.nome_servidor`);

  console.log(`${SEP}\n  [A] SERVIDORES COM SITE, SEM INSTÂNCIAS  (${r2.rows.length} registro(s))`);
  console.log(`  → Contam em "Site/Servidor" mas NÃO em "Empresa/Servidor"\n${SEP}`);
  fmt(r2.rows, ['COD_SERVIDOR','NOME_SERVIDOR','SITE','DATA_DESATIVACAO']);

  // ── 3. servidores sem site cadastrado ───────────────────────────────────
  const r3 = await db.execute(`
    SELECT s.cod_servidor, s.nome_servidor,
           COUNT(i.cod_instancia) AS n_instancias
    FROM tb_servidor s
    LEFT JOIN tb_instancia i ON i.fk_cod_servidor = s.cod_servidor
    WHERE s.site IS NULL
    GROUP BY s.cod_servidor, s.nome_servidor
    ORDER BY s.nome_servidor`);

  console.log(`${SEP}\n  [B] SERVIDORES SEM SITE  (${r3.rows.length} registro(s))`);
  console.log(`  → Não aparecem em nenhuma linha de "Site"\n${SEP}`);
  fmt(r3.rows, ['COD_SERVIDOR','NOME_SERVIDOR','N_INSTANCIAS']);

  // ── 4. bancos sem empresa cadastrada ────────────────────────────────────
  const r4 = await db.execute(`
    SELECT b.cod_banco, b.nome_banco, b.ambiente,
           COUNT(i.cod_instancia) AS n_instancias
    FROM tb_banco b
    LEFT JOIN tb_instancia i ON i.fk_cod_banco = b.cod_banco
    WHERE b.empresa IS NULL
    GROUP BY b.cod_banco, b.nome_banco, b.ambiente
    ORDER BY b.nome_banco`);

  console.log(`${SEP}\n  [C] BANCOS SEM EMPRESA  (${r4.rows.length} registro(s))`);
  console.log(`  → Contam em "Site/Banco" mas NÃO em "Empresa/Banco"\n${SEP}`);
  fmt(r4.rows, ['COD_BANCO','NOME_BANCO','AMBIENTE','N_INSTANCIAS']);

  // ── 5. bancos sem instâncias ─────────────────────────────────────────────
  const r5 = await db.execute(`
    SELECT b.cod_banco, b.nome_banco, b.empresa, b.ambiente, b.data_desativacao
    FROM tb_banco b
    LEFT JOIN tb_instancia i ON i.fk_cod_banco = b.cod_banco
    WHERE i.cod_instancia IS NULL
    ORDER BY b.empresa, b.nome_banco`);

  console.log(`${SEP}\n  [D] BANCOS SEM INSTÂNCIAS  (${r5.rows.length} registro(s))`);
  console.log(`  → Contam em "Empresa/Banco" mas NÃO em "Site/Banco"\n${SEP}`);
  fmt(r5.rows, ['COD_BANCO','NOME_BANCO','EMPRESA','AMBIENTE','DATA_DESATIVACAO']);

  // ── 6. bancos cujas instâncias estão em servidores sem site ──────────────
  const r6 = await db.execute(`
    SELECT DISTINCT b.cod_banco, b.nome_banco, b.empresa,
                    s.cod_servidor, s.nome_servidor
    FROM tb_banco b
    JOIN tb_instancia i ON i.fk_cod_banco   = b.cod_banco
    JOIN tb_servidor  s ON s.cod_servidor   = i.fk_cod_servidor
    WHERE s.site IS NULL
    ORDER BY b.nome_banco`);

  console.log(`${SEP}\n  [E] BANCOS COM INSTÂNCIAS EM SERVIDORES SEM SITE  (${r6.rows.length} registro(s))`);
  console.log(`  → Contam em "Empresa/Banco" mas NÃO em "Site/Banco"\n${SEP}`);
  fmt(r6.rows, ['COD_BANCO','NOME_BANCO','EMPRESA','COD_SERVIDOR','NOME_SERVIDOR']);

  // ── 7. bancos com instâncias em múltiplos sites (dupla contagem no total) ─
  const r7 = await db.execute(`
    SELECT cod_banco, nome_banco, empresa, n_sites,
           LISTAGG(site, ', ') WITHIN GROUP (ORDER BY site) AS sites
    FROM (
      SELECT DISTINCT b.cod_banco, b.nome_banco, b.empresa, s.site,
             COUNT(DISTINCT s.site) OVER (PARTITION BY b.cod_banco) AS n_sites
      FROM tb_banco b
      JOIN tb_instancia i ON i.fk_cod_banco = b.cod_banco
      JOIN tb_servidor  s ON s.cod_servidor = i.fk_cod_servidor
      WHERE s.site IS NOT NULL
    )
    GROUP BY cod_banco, nome_banco, empresa, n_sites
    HAVING n_sites > 1
    ORDER BY n_sites DESC, nome_banco`);

  const extraBancos = r7.rows.reduce((acc, r) => acc + (r.N_SITES - 1), 0);
  console.log(`${SEP}\n  [F] BANCOS PRESENTES EM MAIS DE UM SITE  (${r7.rows.length} registro(s))`);
  console.log(`  → Cada banco extra por site adiciona +1 à soma da coluna "Banco" em Site`);
  console.log(`  → Explica a diferença: soma por site = ${465 + extraBancos}, COUNT DISTINCT = 465\n${SEP}`);
  fmt(r7.rows, ['COD_BANCO','NOME_BANCO','EMPRESA','N_SITES','SITES']);

  console.log(SEP2 + '\n');
}

run().catch(e => { console.error('Erro:', e.message); process.exit(1); });
