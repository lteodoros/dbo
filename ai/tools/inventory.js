'use strict';

// Ferramentas de inventario (somente leitura) sobre as tabelas reais do DBO:
// TB_BANCO, TB_SERVIDOR, TB_INSTANCIA, TB_RAC, TB_SOFTWARE.
// Todas usam binds nomeados — nenhum valor e concatenado em SQL.
//
// Duas ferramentas expostas ao LLM:
//   - inventory_find           : localiza UM alvo (banco OU servidor) e devolve a GRADE
//                                completa (servidor, banco, instancia, RDBMS, cluster),
//                                incluindo todos os nos quando o banco esta em cluster.
//   - inventory_list_databases : lista VARIOS bancos com filtros.
//
// Cada retorno traz um campo "tabela" ja formatado (colunas alinhadas, monoespaco):
// o LLM deve apenas repeti-lo, em vez de montar a tabela sozinho.
const { z } = require('zod');
const db = require('../../config/db');

const AMBIENTES = ['PRD', 'HML', 'DEV', 'QA', 'TST'];
const MAX_ROWS = Number(process.env.MCP_MAX_ROWS || 200);

async function q(sql, binds) {
  const r = await db.execute(sql, binds || {});
  return r.rows || [];
}

const ambienteSchema = z
  .preprocess((v) => (typeof v === 'string' ? v.trim().toUpperCase() : v), z.enum(AMBIENTES))
  .optional();

const limitSchema = z.coerce.number().int().positive().max(MAX_ROWS).optional();

// Deriva o tipo de RDBMS a partir do nome do software do banco.
function tipoRdbms(sw) {
  const u = String(sw || '').toUpperCase();
  if (u.indexOf('ORACLE') >= 0) return 'Oracle';
  if (u.indexOf('SQL SERVER') >= 0 || u.indexOf('SQLSERVER') >= 0 || u.indexOf('MSSQL') >= 0) return 'SQL Server';
  if (u.indexOf('POSTGRE') >= 0) return 'PostgreSQL';
  if (u.indexOf('MYSQL') >= 0) return 'MySQL';
  if (u.indexOf('DB2') >= 0) return 'Db2';
  return sw || 'N/D';
}

// Monta uma tabela de texto com colunas alinhadas (monoespaco).
function formatarTabela(cols, rows) {
  if (!rows.length) return '';
  const larg = cols.map((c) =>
    Math.max(c.h.length, ...rows.map((r) => String(r[c.k] == null ? '' : r[c.k]).length))
  );
  const linha = (vals) => vals.map((v, i) => String(v == null ? '' : v).padEnd(larg[i])).join('  ');
  const sep = larg.map((n) => '-'.repeat(n)).join('  ');
  return [linha(cols.map((c) => c.h)), sep].concat(rows.map((r) => linha(cols.map((c) => r[c.k])))).join('\n');
}

// Retorna a grade (uma linha por instancia) de um conjunto de bancos. O flag de
// cluster vem da associacao do SERVIDOR ao RAC (tb_servidor.fk_cod_rac), nao da
// contagem de instancias. Quando o banco roda em um servidor de RAC, a grade
// inclui TODOS os servidores do cluster — inclusive os nos que nao tem instancia
// desse banco cadastrada (marcados como "(sem instancia)").
async function gradePorBancos(codBancos) {
  if (!codBancos.length) return [];
  const binds = {};
  const ph = codBancos
    .map((c, i) => {
      binds['c' + i] = c;
      return ':c' + i;
    })
    .join(',');

  const raw = await q(
    `SELECT b.nome_banco, i.nome_instancia,
            s.cod_servidor, s.nome_servidor,
            r.cod_rac, r.nome_rac,
            sw.nome_software AS rdbms_sw
       FROM tb_banco b
       JOIN tb_instancia i ON i.fk_cod_banco = b.cod_banco AND i.data_desativacao IS NULL
       JOIN tb_servidor s ON s.cod_servidor = i.fk_cod_servidor AND s.data_desativacao IS NULL
       LEFT JOIN tb_rac r ON r.cod_rac = s.fk_cod_rac
       LEFT JOIN tb_software sw ON sw.cod_software = b.fk_cod_software
      WHERE b.cod_banco IN (${ph}) AND b.data_desativacao IS NULL
      ORDER BY b.nome_banco, s.nome_servidor, i.nome_instancia`,
    binds
  );

  // agrupa por banco; guarda o RAC (se houver) e os servidores ja presentes
  const porBanco = new Map();
  for (const r of raw) {
    let g = porBanco.get(r.NOME_BANCO);
    if (!g) {
      g = { rdbms: tipoRdbms(r.RDBMS_SW), racCod: null, racNome: null, servidores: new Set(), rows: [] };
      porBanco.set(r.NOME_BANCO, g);
    }
    if (r.COD_RAC != null) { g.racCod = r.COD_RAC; g.racNome = r.NOME_RAC; }
    g.servidores.add(r.COD_SERVIDOR);
    g.rows.push({
      servidor: r.NOME_SERVIDOR,
      banco: r.NOME_BANCO,
      instancia: r.NOME_INSTANCIA,
      emCluster: r.COD_RAC != null,
      racNome: r.NOME_RAC
    });
  }

  // bancos em cluster: acrescenta os demais servidores do RAC (nos sem instancia deste banco)
  for (const [nomeBanco, g] of porBanco) {
    if (g.racCod == null) continue;
    const membros = await q(
      `SELECT cod_servidor, nome_servidor FROM tb_servidor
        WHERE fk_cod_rac = :rac AND data_desativacao IS NULL
        ORDER BY nome_servidor`,
      { rac: g.racCod }
    );
    for (const m of membros) {
      if (g.servidores.has(m.COD_SERVIDOR)) continue;
      g.servidores.add(m.COD_SERVIDOR);
      g.rows.push({
        servidor: m.NOME_SERVIDOR,
        banco: nomeBanco,
        instancia: '(sem instancia)',
        emCluster: true,
        racNome: g.racNome
      });
    }
  }

  // saida final: coluna Cluster textual; ordena por servidor dentro de cada banco
  const out = [];
  for (const [, g] of porBanco) {
    g.rows.sort((a, b) => String(a.servidor).localeCompare(String(b.servidor)));
    for (const row of g.rows) {
      out.push({
        servidor: row.servidor,
        banco: row.banco,
        instancia: row.instancia,
        rdbms: g.rdbms,
        cluster: row.emCluster ? ('Sim' + (row.racNome ? ' (' + row.racNome + ')' : '')) : 'Nao'
      });
    }
  }
  return out;
}

async function bancosDoServidor(cod) {
  const rows = await q(
    `SELECT DISTINCT i.fk_cod_banco AS cod
       FROM tb_instancia i
       JOIN tb_banco b ON b.cod_banco = i.fk_cod_banco AND b.data_desativacao IS NULL
      WHERE i.fk_cod_servidor = :cod AND i.data_desativacao IS NULL`,
    { cod }
  );
  return rows.map((r) => r.COD);
}

const COLS_GRADE = [
  { k: 'servidor', h: 'Servidor' },
  { k: 'banco', h: 'Banco' },
  { k: 'instancia', h: 'Instancia' },
  { k: 'cluster', h: 'Cluster' },
  { k: 'rdbms', h: 'Tipo' }
];

// Monta o retorno padrao de inventory_find a partir das linhas da grade.
function resultadoGrade(kind, alvo, rows) {
  if (!rows.length) {
    return {
      kind,
      alvo,
      rows: [],
      message:
        kind === 'server'
          ? 'Servidor encontrado, mas sem bancos/instancias cadastrados.'
          : 'Banco encontrado, mas sem instancias cadastradas.'
    };
  }
  return {
    kind,
    alvo,
    emCluster: rows.some((r) => r.cluster.indexOf('Sim') === 0),
    rows,
    tabela: formatarTabela(COLS_GRADE, rows)
  };
}

// Busca aproximada (LIKE) em bancos e servidores.
async function candidatos(termo) {
  const bancos = await q(
    `SELECT cod_banco, nome_banco, ambiente, empresa FROM tb_banco
      WHERE data_desativacao IS NULL AND UPPER(nome_banco) LIKE '%' || UPPER(:t) || '%'
      ORDER BY nome_banco FETCH FIRST 10 ROWS ONLY`,
    { t: termo }
  );
  const servs = await q(
    `SELECT cod_servidor, nome_servidor, site FROM tb_servidor
      WHERE data_desativacao IS NULL AND UPPER(nome_servidor) LIKE '%' || UPPER(:t) || '%'
      ORDER BY nome_servidor FETCH FIRST 10 ROWS ONLY`,
    { t: termo }
  );
  return [].concat(
    bancos.map((b) => ({ type: 'database', id: b.COD_BANCO, name: b.NOME_BANCO, environment: b.AMBIENTE, empresa: b.EMPRESA })),
    servs.map((s) => ({ type: 'server', id: s.COD_SERVIDOR, name: s.NOME_SERVIDOR, site: s.SITE }))
  );
}

// --- inventory_find --------------------------------------------------------

const find = {
  name: 'inventory_find',
  description:
    'Localiza UM alvo pelo nome (banco OU servidor; descobre sozinho qual e) e retorna uma GRADE com ' +
    'colunas Servidor, Banco, Instancia, Cluster e Tipo (Oracle/SQL Server/etc.). Quando o alvo esta em ' +
    'cluster (RAC), inclui TODOS os servidores do cluster — inclusive nos sem instancia desse banco. ' +
    'Retorna kind "database"/"server" (ambos com os campos "rows" e "tabela" ja formatada), "ambiguous" ou ' +
    '"not_found". Use para "onde esta o X", "em qual servidor roda o X", "detalhes do X", "bancos do servidor Y".',
  parameters: {
    type: 'object',
    properties: {
      termo: { type: 'string', description: 'Nome do banco ou do servidor informado pelo usuario' }
    },
    required: ['termo'],
    additionalProperties: false
  },
  schema: z.object({ termo: z.string().min(1) }).strict(),
  async handler({ termo }) {
    // 1. match exato em banco
    const bancos = await q(
      `SELECT cod_banco, nome_banco FROM tb_banco
        WHERE data_desativacao IS NULL
          AND ( UPPER(nome_banco) = UPPER(:t) OR UPPER(db_unique_name) = UPPER(:t) OR UPPER(alias_dns) = UPPER(:t) )`,
      { t: termo }
    );
    // 2. match exato em servidor
    const servs = await q(
      `SELECT cod_servidor, nome_servidor FROM tb_servidor
        WHERE data_desativacao IS NULL
          AND ( UPPER(nome_servidor) = UPPER(:t) OR UPPER(nome_cmdb) = UPPER(:t) OR ip = :t )`,
      { t: termo }
    );

    if (bancos.length + servs.length === 1) {
      if (bancos.length === 1) {
        const rows = await gradePorBancos([bancos[0].COD_BANCO]);
        return resultadoGrade('database', bancos[0].NOME_BANCO, rows);
      }
      const codBancos = await bancosDoServidor(servs[0].COD_SERVIDOR);
      const rows = await gradePorBancos(codBancos);
      return resultadoGrade('server', servs[0].NOME_SERVIDOR, rows);
    }

    // sem exato (ou mais de um) → busca aproximada
    const cands = await candidatos(termo);
    if (cands.length === 0) return { kind: 'not_found', termo };
    if (cands.length === 1) {
      const c = cands[0];
      if (c.type === 'database') {
        const rows = await gradePorBancos([c.id]);
        return resultadoGrade('database', c.name, rows);
      }
      const codBancos = await bancosDoServidor(c.id);
      const rows = await gradePorBancos(codBancos);
      return resultadoGrade('server', c.name, rows);
    }
    return {
      kind: 'ambiguous',
      termo,
      candidates: cands.map((c) => {
        const out = { type: c.type, name: c.name };
        if (c.type === 'database') { out.environment = c.environment; out.empresa = c.empresa; }
        else { out.site = c.site; }
        return out;
      })
    };
  }
};

// --- inventory_list_databases ----------------------------------------------

const COLS_LISTA = [
  { k: 'database', h: 'Banco' },
  { k: 'environment', h: 'Ambiente' },
  { k: 'empresa', h: 'Empresa' }
];

const listDatabases = {
  name: 'inventory_list_databases',
  description:
    'Lista VARIOS bancos aplicando filtros opcionais e um limite. SEMPRE preencha TODOS os filtros que o ' +
    'usuario mencionar: ambiente (PRD/HML/DEV/QA/TST) e/ou empresa (ex.: "Light SESA") e/ou servidor. ' +
    'Retorna o campo "tabela" ja formatado.',
  parameters: {
    type: 'object',
    properties: {
      ambiente: { type: 'string', enum: AMBIENTES, description: 'Filtra por ambiente' },
      empresa: { type: 'string', description: 'Filtra por empresa (ex.: Light SESA)' },
      servidor: { type: 'string', description: 'Filtra pelos bancos de um servidor' },
      limit: { type: 'integer', description: `Maximo de linhas (ate ${MAX_ROWS})` }
    },
    required: [],
    additionalProperties: false
  },
  schema: z
    .object({
      ambiente: ambienteSchema,
      empresa: z.string().min(1).optional(),
      servidor: z.string().min(1).optional(),
      limit: limitSchema
    })
    .strict(),
  async handler({ ambiente, empresa, servidor, limit }) {
    const binds = { lim: limit || 50 };
    const where = ['b.data_desativacao IS NULL'];
    let join = '';

    if (ambiente) { where.push('UPPER(b.ambiente) = :ambiente'); binds.ambiente = ambiente; }
    if (empresa) { where.push('UPPER(b.empresa) = UPPER(:empresa)'); binds.empresa = empresa; }
    if (servidor) {
      join =
        'JOIN tb_instancia i ON i.fk_cod_banco = b.cod_banco AND i.data_desativacao IS NULL ' +
        'JOIN tb_servidor  s ON s.cod_servidor = i.fk_cod_servidor AND s.data_desativacao IS NULL';
      where.push('UPPER(s.nome_servidor) = UPPER(:servidor)');
      binds.servidor = servidor;
    }

    const raw = await q(
      `SELECT DISTINCT b.cod_banco, b.nome_banco, b.ambiente, b.empresa
         FROM tb_banco b ${join}
        WHERE ${where.join(' AND ')}
        ORDER BY b.nome_banco
        FETCH FIRST :lim ROWS ONLY`,
      binds
    );

    const databases = raw.map((r) => ({
      databaseId: r.COD_BANCO,
      database: r.NOME_BANCO,
      environment: r.AMBIENTE,
      empresa: r.EMPRESA
    }));

    return {
      count: databases.length,
      limit: binds.lim,
      filtros: { ambiente: ambiente || null, empresa: empresa || null, servidor: servidor || null },
      databases,
      tabela: formatarTabela(COLS_LISTA, databases)
    };
  }
};

module.exports = [find, listDatabases];
