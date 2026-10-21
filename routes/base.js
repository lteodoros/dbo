'use strict';

const express = require('express');
const router = express.Router();
const db = require('../config/db');
const listas = require('../config/listas.json');

// listas estáticas
router.get('/listas', (req, res) => res.json(listas));

// dashboard – contagens
router.get('/dashboard', async (req, res) => {
  try {
    const queries = [
      db.execute('SELECT COUNT(*) AS n FROM tb_banco WHERE data_desativacao IS NULL'),
      db.execute('SELECT COUNT(*) AS n FROM tb_servidor WHERE data_desativacao IS NULL'),
      db.execute('SELECT COUNT(*) AS n FROM tb_instancia WHERE data_desativacao IS NULL'),
      db.execute('SELECT COUNT(*) AS n FROM tb_pdb WHERE data_desativacao IS NULL'),
      db.execute('SELECT COUNT(*) AS n FROM tb_rac WHERE data_desativacao IS NULL'),
      db.execute('SELECT COUNT(*) AS n FROM tb_usuario WHERE data_desativacao IS NULL'),
      db.execute('SELECT COUNT(*) AS n FROM tb_senha WHERE data_desativacao IS NULL'),
      db.execute('SELECT COUNT(*) AS n FROM tb_software WHERE data_desativacao IS NULL'),
      db.execute('SELECT COUNT(*) AS n FROM tb_banco WHERE data_desativacao IS NULL'),
      db.execute('SELECT COUNT(*) AS n FROM tb_servidor WHERE data_desativacao IS NULL'),
      db.execute('SELECT ambiente, COUNT(*) AS n FROM tb_banco WHERE data_desativacao IS NULL GROUP BY ambiente'),
      db.execute('SELECT empresa, COUNT(*) AS n FROM tb_banco WHERE data_desativacao IS NULL GROUP BY empresa'),
      db.execute('SELECT site, COUNT(*) AS n FROM tb_servidor WHERE site IS NOT NULL AND data_desativacao IS NULL GROUP BY site ORDER BY site'),
      db.execute('SELECT s.site, COUNT(*) AS n FROM tb_banco b JOIN tb_instancia i ON i.fk_cod_banco = b.cod_banco JOIN tb_servidor s ON s.cod_servidor = i.fk_cod_servidor WHERE s.site IS NOT NULL AND b.data_desativacao IS NULL AND i.data_desativacao IS NULL AND s.data_desativacao IS NULL GROUP BY s.site ORDER BY s.site'),
      // matriz: por site
      db.execute(`SELECT s.site AS dim,
        COUNT(DISTINCT s.fk_cod_rac)    AS n_rac,
        COUNT(DISTINCT s.cod_servidor)  AS n_srv,
        COUNT(DISTINCT i.cod_instancia) AS n_inst,
        COUNT(DISTINCT b.cod_banco)     AS n_banco,
        COUNT(DISTINCT p.cod_pdb)       AS n_pdb
        FROM tb_servidor s
        LEFT JOIN tb_instancia i ON i.fk_cod_servidor = s.cod_servidor AND i.data_desativacao IS NULL
        LEFT JOIN tb_banco     b ON b.cod_banco = i.fk_cod_banco AND b.data_desativacao IS NULL
        LEFT JOIN tb_pdb       p ON p.fk_cod_banco = b.cod_banco AND p.data_desativacao IS NULL
        WHERE s.site IS NOT NULL AND s.data_desativacao IS NULL
        GROUP BY s.site ORDER BY s.site`),
      // matriz: por ambiente
      db.execute(`SELECT b.ambiente AS dim,
        COUNT(DISTINCT s.fk_cod_rac)    AS n_rac,
        COUNT(DISTINCT s.cod_servidor)  AS n_srv,
        COUNT(DISTINCT i.cod_instancia) AS n_inst,
        COUNT(DISTINCT b.cod_banco)     AS n_banco,
        COUNT(DISTINCT p.cod_pdb)       AS n_pdb
        FROM tb_banco b
        LEFT JOIN tb_instancia i ON i.fk_cod_banco = b.cod_banco AND i.data_desativacao IS NULL
        LEFT JOIN tb_servidor  s ON s.cod_servidor = i.fk_cod_servidor AND s.data_desativacao IS NULL
        LEFT JOIN tb_pdb       p ON p.fk_cod_banco = b.cod_banco AND p.data_desativacao IS NULL
        WHERE b.ambiente IS NOT NULL AND b.data_desativacao IS NULL
        GROUP BY b.ambiente ORDER BY b.ambiente`),
      // matriz: por empresa
      db.execute(`SELECT b.empresa AS dim,
        COUNT(DISTINCT s.fk_cod_rac)    AS n_rac,
        COUNT(DISTINCT s.cod_servidor)  AS n_srv,
        COUNT(DISTINCT i.cod_instancia) AS n_inst,
        COUNT(DISTINCT b.cod_banco)     AS n_banco,
        COUNT(DISTINCT p.cod_pdb)       AS n_pdb
        FROM tb_banco b
        LEFT JOIN tb_instancia i ON i.fk_cod_banco = b.cod_banco AND i.data_desativacao IS NULL
        LEFT JOIN tb_servidor  s ON s.cod_servidor = i.fk_cod_servidor AND s.data_desativacao IS NULL
        LEFT JOIN tb_pdb       p ON p.fk_cod_banco = b.cod_banco AND p.data_desativacao IS NULL
        WHERE b.empresa IS NOT NULL AND b.data_desativacao IS NULL
        GROUP BY b.empresa ORDER BY b.empresa`),
      // matriz: por família de SO (via servidor)
      db.execute(`SELECT
          CASE
            WHEN UPPER(sw.nome_software) LIKE 'AIX%'     THEN 'AIX'
            WHEN UPPER(sw.nome_software) LIKE 'HP-UX%'   THEN 'HP-UX'
            WHEN UPPER(sw.nome_software) LIKE '%LINUX%'  THEN 'LINUX'
            WHEN UPPER(sw.nome_software) LIKE 'SUNOS%'
              OR UPPER(sw.nome_software) LIKE 'SOLARIS%' THEN 'SOLARIS'
            WHEN UPPER(sw.nome_software) LIKE '%WINDOWS%' THEN 'WINDOWS'
            ELSE sw.nome_software
          END AS dim,
          COUNT(DISTINCT s.fk_cod_rac)    AS n_rac,
          COUNT(DISTINCT s.cod_servidor)  AS n_srv,
          COUNT(DISTINCT i.cod_instancia) AS n_inst,
          COUNT(DISTINCT b.cod_banco)     AS n_banco,
          COUNT(DISTINCT p.cod_pdb)       AS n_pdb
        FROM tb_software sw
        JOIN  tb_servidor  s ON s.fk_cod_software = sw.cod_software AND s.data_desativacao IS NULL
        LEFT JOIN tb_instancia i ON i.fk_cod_servidor = s.cod_servidor AND i.data_desativacao IS NULL
        LEFT JOIN tb_banco     b ON b.cod_banco = i.fk_cod_banco AND b.data_desativacao IS NULL
        LEFT JOIN tb_pdb       p ON p.fk_cod_banco = b.cod_banco AND p.data_desativacao IS NULL
        WHERE sw.tipo_software = 'SISTEMA OPERACIONAL' AND sw.data_desativacao IS NULL
        GROUP BY
          CASE
            WHEN UPPER(sw.nome_software) LIKE 'AIX%'     THEN 'AIX'
            WHEN UPPER(sw.nome_software) LIKE 'HP-UX%'   THEN 'HP-UX'
            WHEN UPPER(sw.nome_software) LIKE '%LINUX%'  THEN 'LINUX'
            WHEN UPPER(sw.nome_software) LIKE 'SUNOS%'
              OR UPPER(sw.nome_software) LIKE 'SOLARIS%' THEN 'SOLARIS'
            WHEN UPPER(sw.nome_software) LIKE '%WINDOWS%' THEN 'WINDOWS'
            ELSE sw.nome_software
          END
        ORDER BY 1`),
      // matriz: por versão DB (major version extraída do nome do software)
      db.execute(`SELECT REGEXP_SUBSTR(sw.nome_software, '[[:digit:]]{1,2}', 1, 1) AS dim,
        COUNT(DISTINCT s.fk_cod_rac)    AS n_rac,
        COUNT(DISTINCT s.cod_servidor)  AS n_srv,
        COUNT(DISTINCT i.cod_instancia) AS n_inst,
        COUNT(DISTINCT b.cod_banco)     AS n_banco,
        COUNT(DISTINCT p.cod_pdb)       AS n_pdb
        FROM tb_software sw
        JOIN  tb_banco     b ON b.fk_cod_software = sw.cod_software AND b.data_desativacao IS NULL
        LEFT JOIN tb_instancia i ON i.fk_cod_banco = b.cod_banco AND i.data_desativacao IS NULL
        LEFT JOIN tb_servidor  s ON s.cod_servidor = i.fk_cod_servidor AND s.data_desativacao IS NULL
        LEFT JOIN tb_pdb       p ON p.fk_cod_banco = b.cod_banco AND p.data_desativacao IS NULL
        WHERE sw.tipo_software = 'BANCO DE DADOS' AND sw.data_desativacao IS NULL
        AND   REGEXP_SUBSTR(sw.nome_software, '[[:digit:]]{1,2}', 1, 1) IS NOT NULL
        GROUP BY REGEXP_SUBSTR(sw.nome_software, '[[:digit:]]{1,2}', 1, 1)
        ORDER BY TO_NUMBER(REGEXP_SUBSTR(sw.nome_software, '[[:digit:]]{1,2}', 1, 1))`)
    ];
    const results = await Promise.all(queries);
    res.json({
      bancos:           results[0].rows[0].N,
      servidores:       results[1].rows[0].N,
      instancias:       results[2].rows[0].N,
      pdbs:             results[3].rows[0].N,
      racs:             results[4].rows[0].N,
      usuarios:         results[5].rows[0].N,
      senhas:           results[6].rows[0].N,
      softwares:        results[7].rows[0].N,
      bancosAtivos:     results[8].rows[0].N,
      servidoresAtivos: results[9].rows[0].N,
      porAmbiente:      results[10].rows,
      porEmpresa:       results[11].rows,
      porSiteServidor:  results[12].rows,
      porSiteBanco:     results[13].rows,
      matrizSite:       results[14].rows,
      matrizAmbiente:   results[15].rows,
      matrizEmpresa:    results[16].rows,
      matrizSoftwareSO: results[17].rows,
      matrizVersaoDB:   results[18].rows
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// diagnóstico de divergências da matriz
router.get('/diagnostico', async (req, res) => {
  try {
    const queries = [
      // resumo site
      db.execute(`SELECT COUNT(DISTINCT s.cod_servidor) AS site_srv,
                         COUNT(DISTINCT b.cod_banco)    AS site_banco
                  FROM tb_servidor s
                  LEFT JOIN tb_instancia i ON i.fk_cod_servidor = s.cod_servidor AND i.data_desativacao IS NULL
                  LEFT JOIN tb_banco     b ON b.cod_banco = i.fk_cod_banco AND b.data_desativacao IS NULL
                  WHERE s.site IS NOT NULL AND s.data_desativacao IS NULL`),
      // resumo empresa
      db.execute(`SELECT COUNT(DISTINCT s.cod_servidor) AS emp_srv,
                         COUNT(DISTINCT b.cod_banco)    AS emp_banco
                  FROM tb_banco b
                  LEFT JOIN tb_instancia i ON i.fk_cod_banco  = b.cod_banco AND i.data_desativacao IS NULL
                  LEFT JOIN tb_servidor  s ON s.cod_servidor  = i.fk_cod_servidor AND s.data_desativacao IS NULL
                  WHERE b.empresa IS NOT NULL AND b.data_desativacao IS NULL`),
      // [A] servidores com site sem instâncias
      db.execute(`SELECT s.cod_servidor, s.nome_servidor, s.site,
                         TO_CHAR(s.data_desativacao,'DD/MM/YYYY') AS data_desativacao
                  FROM tb_servidor s
                  LEFT JOIN tb_instancia i ON i.fk_cod_servidor = s.cod_servidor AND i.data_desativacao IS NULL
                  WHERE s.site IS NOT NULL AND s.data_desativacao IS NULL AND i.cod_instancia IS NULL
                  ORDER BY s.site, s.nome_servidor`),
      // [B] servidores sem site
      db.execute(`SELECT s.cod_servidor, s.nome_servidor,
                         COUNT(i.cod_instancia) AS n_instancias
                  FROM tb_servidor s
                  LEFT JOIN tb_instancia i ON i.fk_cod_servidor = s.cod_servidor AND i.data_desativacao IS NULL
                  WHERE s.site IS NULL AND s.data_desativacao IS NULL
                  GROUP BY s.cod_servidor, s.nome_servidor
                  ORDER BY s.nome_servidor`),
      // [C] bancos sem empresa
      db.execute(`SELECT b.cod_banco, b.nome_banco, b.ambiente,
                         COUNT(i.cod_instancia) AS n_instancias
                  FROM tb_banco b
                  LEFT JOIN tb_instancia i ON i.fk_cod_banco = b.cod_banco AND i.data_desativacao IS NULL
                  WHERE b.empresa IS NULL AND b.data_desativacao IS NULL
                  GROUP BY b.cod_banco, b.nome_banco, b.ambiente
                  ORDER BY b.nome_banco`),
      // [D] bancos sem instâncias
      db.execute(`SELECT b.cod_banco, b.nome_banco, b.empresa, b.ambiente,
                         TO_CHAR(b.data_desativacao,'DD/MM/YYYY') AS data_desativacao
                  FROM tb_banco b
                  LEFT JOIN tb_instancia i ON i.fk_cod_banco = b.cod_banco AND i.data_desativacao IS NULL
                  WHERE i.cod_instancia IS NULL AND b.data_desativacao IS NULL
                  ORDER BY b.empresa, b.nome_banco`),
      // [E] bancos com instâncias em servidores sem site
      db.execute(`SELECT DISTINCT b.cod_banco, b.nome_banco, b.empresa,
                         s.cod_servidor, s.nome_servidor
                  FROM tb_banco b
                  JOIN tb_instancia i ON i.fk_cod_banco  = b.cod_banco AND i.data_desativacao IS NULL
                  JOIN tb_servidor  s ON s.cod_servidor  = i.fk_cod_servidor AND s.data_desativacao IS NULL
                  WHERE s.site IS NULL AND b.data_desativacao IS NULL
                  ORDER BY b.nome_banco`),
      // [F] bancos em mais de um site
      db.execute(`SELECT cod_banco, nome_banco, empresa, n_sites,
                         LISTAGG(site,', ') WITHIN GROUP (ORDER BY site) AS sites
                  FROM (SELECT DISTINCT b.cod_banco, b.nome_banco, b.empresa, s.site,
                               COUNT(DISTINCT s.site) OVER (PARTITION BY b.cod_banco) AS n_sites
                        FROM tb_banco b
                        JOIN tb_instancia i ON i.fk_cod_banco = b.cod_banco AND i.data_desativacao IS NULL
                        JOIN tb_servidor  s ON s.cod_servidor = i.fk_cod_servidor AND s.data_desativacao IS NULL
                        WHERE s.site IS NOT NULL AND b.data_desativacao IS NULL)
                  GROUP BY cod_banco, nome_banco, empresa, n_sites
                  HAVING n_sites > 1
                  ORDER BY n_sites DESC, nome_banco`),
      // [G] usuários sem nenhum acesso ativo (exclui COLABORADOR e TERCEIRO)
      db.execute(`SELECT u.cod_usuario, u.nome_usuario, u.tipo
                  FROM tb_usuario u
                  LEFT JOIN tb_acesso a ON a.fk_cod_usuario = u.cod_usuario AND a.data_desativacao IS NULL
                  WHERE u.data_desativacao IS NULL AND a.cod_acesso IS NULL
                    AND u.tipo NOT IN ('COLABORADOR','TERCEIRO')
                  ORDER BY u.nome_usuario`),
      // [H] softwares sem referência em servidor ou banco
      db.execute(`SELECT sw.cod_software, sw.nome_software, sw.tipo_software
                  FROM tb_software sw
                  LEFT JOIN tb_servidor s ON s.fk_cod_software = sw.cod_software AND s.data_desativacao IS NULL
                  LEFT JOIN tb_banco    b ON b.fk_cod_software = sw.cod_software AND b.data_desativacao IS NULL
                  WHERE sw.data_desativacao IS NULL AND s.cod_servidor IS NULL AND b.cod_banco IS NULL
                  ORDER BY sw.nome_software`),
      // [I] senhas sem referência em acesso ou banco
      db.execute(`SELECT sn.cod_senha, sn.nome_senha
                  FROM tb_senha sn
                  LEFT JOIN tb_acesso a ON a.fk_cod_senha = sn.cod_senha AND a.data_desativacao IS NULL
                  LEFT JOIN tb_banco  b ON b.fk_cod_senha = sn.cod_senha AND b.data_desativacao IS NULL
                  WHERE sn.data_desativacao IS NULL AND a.cod_acesso IS NULL AND b.cod_banco IS NULL
                  ORDER BY sn.nome_senha`),
      // [J] acessos sem nenhuma instância ativa
      db.execute(`SELECT a.cod_acesso, b.nome_banco, s.nome_servidor, u.nome_usuario
                  FROM tb_acesso a
                  LEFT JOIN tb_instancia i ON i.fk_cod_acesso  = a.cod_acesso    AND i.data_desativacao IS NULL
                  LEFT JOIN tb_banco     b ON b.cod_banco       = a.fk_cod_banco  AND b.data_desativacao IS NULL
                  LEFT JOIN tb_servidor  s ON s.cod_servidor    = a.fk_cod_servidor AND s.data_desativacao IS NULL
                  LEFT JOIN tb_usuario   u ON u.cod_usuario     = a.fk_cod_usuario AND u.data_desativacao IS NULL
                  WHERE a.data_desativacao IS NULL AND i.cod_instancia IS NULL
                  ORDER BY b.nome_banco, u.nome_usuario`),
      // [K] RACs sem nenhum servidor ativo
      db.execute(`SELECT r.cod_rac, r.nome_rac, r.scan_name
                  FROM tb_rac r
                  LEFT JOIN tb_servidor s ON s.fk_cod_rac = r.cod_rac AND s.data_desativacao IS NULL
                  WHERE r.data_desativacao IS NULL AND s.cod_servidor IS NULL
                  ORDER BY r.nome_rac`)
    ];
    const r = await Promise.all(queries);
    const rs = r[0].rows[0], re = r[1].rows[0];
    res.json({
      resumo: {
        siteSrv: rs.SITE_SRV, siteBanco: rs.SITE_BANCO,
        empSrv:  re.EMP_SRV,  empBanco:  re.EMP_BANCO
      },
      srvSemInstancia: r[2].rows,
      srvSemSite:      r[3].rows,
      bancoSemEmpresa: r[4].rows,
      bancoSemInst:    r[5].rows,
      bancoSrvSemSite: r[6].rows,
      bancoMultiSite:  r[7].rows,
      usuarioSemAcesso:  r[8].rows,
      softwareSemRef:    r[9].rows,
      senhaSemRef:       r[10].rows,
      acessoSemInstancia: r[11].rows,
      racSemServidor:    r[12].rows
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// lookups para FK selects
router.get('/lookup/usuarios', async (req, res) => {
  try {
    const tipo = req.query.tipo;
    let sql, binds = [];
    if (tipo) {
      sql = 'SELECT cod_usuario AS id, nome_usuario AS nome, tipo FROM tb_usuario WHERE tipo = :1 AND data_desativacao IS NULL';
      binds = [tipo];
    } else {
      sql = 'SELECT cod_usuario AS id, nome_usuario AS nome, tipo FROM tb_usuario WHERE data_desativacao IS NULL';
    }
    const r = await db.execute(sql, binds);
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/lookup/softwares', async (req, res) => {
  try {
    const r = await db.execute("SELECT cod_software AS id, nome_software AS nome FROM tb_software WHERE data_desativacao IS NULL ORDER BY nome_software");
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/lookup/softwares-so', async (req, res) => {
  try {
    const r = await db.execute("SELECT cod_software AS id, nome_software AS nome FROM tb_software WHERE tipo_software = 'SISTEMA OPERACIONAL' AND data_desativacao IS NULL ORDER BY nome_software");
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/lookup/softwares-bd', async (req, res) => {
  try {
    const r = await db.execute("SELECT cod_software AS id, nome_software AS nome FROM tb_software WHERE tipo_software = 'BANCO DE DADOS' AND data_desativacao IS NULL ORDER BY nome_software");
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/lookup/bancos', async (req, res) => {
  try {
    const r = await db.execute("SELECT cod_banco AS id, nome_banco || ' (DBID: ' || dbid || ')' AS nome FROM tb_banco WHERE data_desativacao IS NULL ORDER BY nome_banco");
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/lookup/servidores', async (req, res) => {
  try {
    const r = await db.execute('SELECT cod_servidor AS id, nome_servidor AS nome FROM tb_servidor WHERE data_desativacao IS NULL ORDER BY nome_servidor');
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/lookup/racs', async (req, res) => {
  try {
    const r = await db.execute('SELECT cod_rac AS id, nome_rac AS nome FROM tb_rac WHERE data_desativacao IS NULL ORDER BY nome_rac');
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/lookup/senhas', async (req, res) => {
  try {
    const r = await db.execute('SELECT cod_senha AS id, nome_senha AS nome FROM tb_senha WHERE data_desativacao IS NULL ORDER BY nome_senha');
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/lookup/acessos-por-servidor', async (req, res) => {
  try {
    const srvId = req.query.fk_cod_servidor;
    if (!srvId) return res.json([]);
    const r = await db.execute(
      `SELECT a.cod_acesso AS id, u.nome_usuario AS nome
       FROM tb_acesso a
       JOIN tb_usuario u ON u.cod_usuario = a.fk_cod_usuario
       WHERE a.fk_cod_servidor = :1
         AND a.data_desativacao IS NULL
       ORDER BY u.nome_usuario`,
      [Number(srvId)]
    );
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// auditoria — log de operações DBA (TB_OPERACAO_LOG). Somente leitura.
// Junta com tb_instancia (outer) para exibir o nome da instância; a instância
// pode ter sido desativada, por isso o (+). Se a tabela de log ainda não existir
// (ORA-00942 — a gravação a tolera), devolve lista vazia em vez de erro.
router.get('/auditoria', async (req, res) => {
  try {
    const r = await db.execute(
      `SELECT l.cod_log,
              TO_CHAR(l.data_execucao, 'DD/MM/YYYY HH24:MI:SS') AS data_execucao,
              l.login_usuario,
              l.cod_instancia,
              i.nome_instancia,
              l.operacao,
              l.parametros,
              l.resultado,
              l.mensagem
         FROM tb_operacao_log l,
              tb_instancia i
        WHERE l.cod_instancia = i.cod_instancia(+)
        ORDER BY l.data_execucao DESC, l.cod_log DESC`
    );
    res.json(r.rows);
  } catch (e) {
    if (/ORA-00942/.test(e.message || '')) return res.json([]);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;

// check servidor por nome (para botao Check no form)
router.get('/servidor/check/:nome', async (req, res) => {
  try {
    const r = await db.execute(
      `SELECT s.*, r.nome_rac, sw.nome_software AS software_nome
       FROM tb_servidor s
       LEFT JOIN tb_rac r ON r.cod_rac = s.fk_cod_rac
       LEFT JOIN tb_software sw ON sw.cod_software = s.fk_cod_software
       WHERE UPPER(s.nome_servidor) = UPPER(:1)
       AND s.data_desativacao IS NULL`,
      [req.params.nome]
    );
    if (r.rows.length) {
      res.json({ existe: true, servidor: r.rows[0] });
    } else {
      res.json({ existe: false });
    }
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// buscar primeiro usuario de acesso do servidor (ordem alfabetica)
router.get('/servidor/usuario/:nome', async (req, res) => {
  try {
    const r = await db.execute(
      `SELECT nome_usuario FROM (
         SELECT u.nome_usuario
         FROM tb_acesso a
         JOIN tb_servidor s ON s.cod_servidor = a.fk_cod_servidor
         JOIN tb_usuario u  ON u.cod_usuario  = a.fk_cod_usuario
         WHERE UPPER(s.nome_servidor) = UPPER(:1)
         AND a.data_desativacao IS NULL
         ORDER BY u.nome_usuario
       ) WHERE ROWNUM = 1`,
      [req.params.nome]
    );
    res.json({ usuario: r.rows.length ? r.rows[0].NOME_USUARIO : null });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// inventario completo
router.get('/inventario', async (req, res) => {
  try {
    const r = await db.execute(
      `SELECT
         r.nome_rac,
         s.nome_servidor,
         s.ip,
         s.site,
         ss.nome_software       AS software_so,
         i.nome_instancia,
         b.nome_banco,
         b.dbid,
         b.characterset         AS characterset_db,
         b.storage,
         b.log_mode,
         sb.nome_software       AS software_db,
         b.ambiente,
         b.empresa,
         p.nome_pdb,
         p.characterset         AS characterset_pdb
       FROM tb_instancia i,
            tb_banco b,
            tb_servidor s,
            tb_rac r,
            tb_pdb p,
            tb_software sb,
            tb_software ss
       WHERE i.fk_cod_banco    = b.cod_banco
         AND i.fk_cod_servidor = s.cod_servidor
         AND s.fk_cod_rac      = r.cod_rac(+)
         AND p.fk_cod_banco(+) = b.cod_banco
         AND b.fk_cod_software(+) = sb.cod_software
         AND s.fk_cod_software(+) = ss.cod_software
         AND b.data_desativacao IS NULL
         AND i.data_desativacao IS NULL
         AND s.data_desativacao IS NULL
       ORDER BY s.nome_servidor, i.nome_instancia, b.nome_banco, p.nome_pdb`
    );
    res.json(r.rows);
  } catch(e) { res.status(500).json({ error: e.message }); }
});
