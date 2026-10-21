'use strict';

const buildRouter = require('./crud');
const db = require('../config/db');

const rac = buildRouter({
  table: 'TB_RAC', pk: 'COD_RAC',
  columns: ['COD_RAC','NOME_RAC','SCAN_NAME','SCAN_PORT','DATA_CRIACAO','DATA_QUARENTENA','DATA_DESATIVACAO'],
  listSql: `SELECT * FROM TB_RAC WHERE DATA_DESATIVACAO IS NULL ORDER BY NOME_RAC`
});

const servidor = buildRouter({
  table: 'TB_SERVIDOR', pk: 'COD_SERVIDOR',
  columns: ['COD_SERVIDOR','NOME_SERVIDOR','DOMINIO','NOME_CMDB','IP','SITE','CPU_CORES','MEMORIA_GB','FK_COD_RAC','FK_COD_SOFTWARE','DATA_CRIACAO','DATA_QUARENTENA','DATA_DESATIVACAO'],
  listSql: `SELECT s.*, r.nome_rac, sw.nome_software AS software_nome
            FROM tb_servidor s
            LEFT JOIN tb_rac r ON r.cod_rac = s.fk_cod_rac
            LEFT JOIN tb_software sw ON sw.cod_software = s.fk_cod_software
            WHERE s.data_desativacao IS NULL
            ORDER BY s.cod_servidor DESC`,
  deleteFn: async (req, res) => {
    const id = req.params.id;
    const { cascade_rac, cascade_software } = req.body || {};
    try {
      let codRac = null, codSw = null;
      const rs = await db.execute('SELECT FK_COD_RAC, FK_COD_SOFTWARE FROM TB_SERVIDOR WHERE COD_SERVIDOR = :1', [id]);
      if (rs.rows.length) { codRac = rs.rows[0].FK_COD_RAC; codSw = rs.rows[0].FK_COD_SOFTWARE; }
      await db.execute('UPDATE TB_SERVIDOR SET DATA_DESATIVACAO = SYSDATE WHERE COD_SERVIDOR = :1', [id]);
      if (cascade_rac && codRac) {
        const r = await db.execute('SELECT COUNT(*) AS N FROM TB_SERVIDOR WHERE FK_COD_RAC = :1 AND DATA_DESATIVACAO IS NULL', [codRac]);
        if ((r.rows[0].N || 0) === 0)
          await db.execute('UPDATE TB_RAC SET DATA_DESATIVACAO = SYSDATE WHERE COD_RAC = :1', [codRac]);
      }
      if (cascade_software && codSw) {
        const r1 = await db.execute('SELECT COUNT(*) AS N FROM TB_SERVIDOR WHERE FK_COD_SOFTWARE = :1 AND DATA_DESATIVACAO IS NULL', [codSw]);
        const r2 = await db.execute('SELECT COUNT(*) AS N FROM TB_BANCO WHERE FK_COD_SOFTWARE = :1 AND DATA_DESATIVACAO IS NULL', [codSw]);
        if ((r1.rows[0].N || 0) + (r2.rows[0].N || 0) === 0)
          await db.execute('UPDATE TB_SOFTWARE SET DATA_DESATIVACAO = SYSDATE WHERE COD_SOFTWARE = :1', [codSw]);
      }
      res.json({ message: 'Excluído com sucesso' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  }
});

servidor.get('/:id/dependencias', async (req, res) => {
  try {
    const rs = await db.execute('SELECT FK_COD_RAC, FK_COD_SOFTWARE FROM TB_SERVIDOR WHERE COD_SERVIDOR = :1', [req.params.id]);
    if (!rs.rows.length) return res.json({ rac: null, software: null });
    const codRac = rs.rows[0].FK_COD_RAC;
    const codSw = rs.rows[0].FK_COD_SOFTWARE;
    let rac = null, software = null;
    if (codRac) {
      const r = await db.execute('SELECT COUNT(*) AS N FROM TB_SERVIDOR WHERE FK_COD_RAC = :1 AND DATA_DESATIVACAO IS NULL', [codRac]);
      if ((r.rows[0].N || 0) === 1) {
        const rr = await db.execute('SELECT COD_RAC, NOME_RAC FROM TB_RAC WHERE COD_RAC = :1', [codRac]);
        if (rr.rows.length) rac = rr.rows[0];
      }
    }
    if (codSw) {
      const r1 = await db.execute('SELECT COUNT(*) AS N FROM TB_SERVIDOR WHERE FK_COD_SOFTWARE = :1 AND DATA_DESATIVACAO IS NULL', [codSw]);
      const r2 = await db.execute('SELECT COUNT(*) AS N FROM TB_BANCO WHERE FK_COD_SOFTWARE = :1 AND DATA_DESATIVACAO IS NULL', [codSw]);
      if ((r1.rows[0].N || 0) + (r2.rows[0].N || 0) === 1) {
        const rsw = await db.execute('SELECT COD_SOFTWARE, NOME_SOFTWARE FROM TB_SOFTWARE WHERE COD_SOFTWARE = :1', [codSw]);
        if (rsw.rows.length) software = rsw.rows[0];
      }
    }
    res.json({ rac, software });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

const banco = buildRouter({
  table: 'TB_BANCO', pk: 'COD_BANCO',
  columns: ['COD_BANCO','NOME_BANCO','DB_UNIQUE_NAME','DBID','ALIAS_DNS','CDB','STORAGE','AMBIENTE','LOG_MODE','ORACLE_HOME','PORTA_LISTENER','CHARACTERSET','EMPRESA','FK_COD_SOFTWARE','FK_COD_SENHA','OBSERVACAO','DATA_CRIACAO','DATA_QUARENTENA','DATA_DESATIVACAO'],
  listSql: `SELECT b.*, sw.nome_software AS software_nome, sn.nome_senha
            FROM tb_banco b
            LEFT JOIN tb_software sw ON sw.cod_software = b.fk_cod_software
            LEFT JOIN tb_senha sn ON sn.cod_senha = b.fk_cod_senha
            WHERE b.data_desativacao IS NULL
            ORDER BY b.cod_banco DESC`,
  deleteFn: async (req, res) => {
    const id = req.params.id;
    const { cascade_instancias, cascade_software, cascade_senha } = req.body || {};
    try {
      let codSw = null, codSenha = null;
      const rb = await db.execute('SELECT FK_COD_SOFTWARE, FK_COD_SENHA FROM TB_BANCO WHERE COD_BANCO = :1', [id]);
      if (rb.rows.length) { codSw = rb.rows[0].FK_COD_SOFTWARE; codSenha = rb.rows[0].FK_COD_SENHA; }
      if (cascade_instancias) {
        await db.execute(
          'UPDATE TB_INSTANCIA SET DATA_DESATIVACAO = SYSDATE WHERE FK_COD_BANCO = :1 AND DATA_DESATIVACAO IS NULL',
          [id]
        );
      }
      await db.execute('UPDATE TB_BANCO SET DATA_DESATIVACAO = SYSDATE WHERE COD_BANCO = :1', [id]);
      if (cascade_software && codSw) {
        const r1 = await db.execute('SELECT COUNT(*) AS N FROM TB_SERVIDOR WHERE FK_COD_SOFTWARE = :1 AND DATA_DESATIVACAO IS NULL', [codSw]);
        const r2 = await db.execute('SELECT COUNT(*) AS N FROM TB_BANCO WHERE FK_COD_SOFTWARE = :1 AND DATA_DESATIVACAO IS NULL', [codSw]);
        if ((r1.rows[0].N || 0) + (r2.rows[0].N || 0) === 0)
          await db.execute('UPDATE TB_SOFTWARE SET DATA_DESATIVACAO = SYSDATE WHERE COD_SOFTWARE = :1', [codSw]);
      }
      if (cascade_senha && codSenha) {
        const r1 = await db.execute('SELECT COUNT(*) AS N FROM TB_BANCO WHERE FK_COD_SENHA = :1 AND DATA_DESATIVACAO IS NULL', [codSenha]);
        const r2 = await db.execute('SELECT COUNT(*) AS N FROM TB_ACESSO WHERE FK_COD_SENHA = :1 AND DATA_DESATIVACAO IS NULL', [codSenha]);
        if ((r1.rows[0].N || 0) + (r2.rows[0].N || 0) === 0)
          await db.execute('UPDATE TB_SENHA SET DATA_DESATIVACAO = SYSDATE WHERE COD_SENHA = :1', [codSenha]);
      }
      res.json({ message: 'Excluído com sucesso' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  }
});

banco.get('/:id/dependencias', async (req, res) => {
  try {
    const ri = await db.execute(
      'SELECT COD_INSTANCIA, NOME_INSTANCIA FROM TB_INSTANCIA WHERE FK_COD_BANCO = :1 AND DATA_DESATIVACAO IS NULL ORDER BY NOME_INSTANCIA',
      [req.params.id]
    );
    const rb = await db.execute('SELECT FK_COD_SOFTWARE, FK_COD_SENHA FROM TB_BANCO WHERE COD_BANCO = :1', [req.params.id]);
    let software = null, senha = null;
    if (rb.rows.length) {
      const codSw = rb.rows[0].FK_COD_SOFTWARE;
      const codSenha = rb.rows[0].FK_COD_SENHA;
      if (codSw) {
        const r1 = await db.execute('SELECT COUNT(*) AS N FROM TB_SERVIDOR WHERE FK_COD_SOFTWARE = :1 AND DATA_DESATIVACAO IS NULL', [codSw]);
        const r2 = await db.execute('SELECT COUNT(*) AS N FROM TB_BANCO WHERE FK_COD_SOFTWARE = :1 AND DATA_DESATIVACAO IS NULL', [codSw]);
        if ((r1.rows[0].N || 0) + (r2.rows[0].N || 0) === 1) {
          const rsw = await db.execute('SELECT COD_SOFTWARE, NOME_SOFTWARE FROM TB_SOFTWARE WHERE COD_SOFTWARE = :1', [codSw]);
          if (rsw.rows.length) software = rsw.rows[0];
        }
      }
      if (codSenha) {
        const r1 = await db.execute('SELECT COUNT(*) AS N FROM TB_BANCO WHERE FK_COD_SENHA = :1 AND DATA_DESATIVACAO IS NULL', [codSenha]);
        const r2 = await db.execute('SELECT COUNT(*) AS N FROM TB_ACESSO WHERE FK_COD_SENHA = :1 AND DATA_DESATIVACAO IS NULL', [codSenha]);
        if ((r1.rows[0].N || 0) + (r2.rows[0].N || 0) === 1) {
          const rs = await db.execute('SELECT COD_SENHA, NOME_SENHA FROM TB_SENHA WHERE COD_SENHA = :1', [codSenha]);
          if (rs.rows.length) senha = rs.rows[0];
        }
      }
    }
    res.json({ instancias: ri.rows, software, senha });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Instâncias ativas do banco COM o nome do servidor — usado pelo Re-Check da tela
// Bancos para saber a qual servidor conectar via SSH (o /:id/dependencias não traz servidor).
banco.get('/:id/instancias', async (req, res) => {
  try {
    const r = await db.execute(
      'SELECT i.cod_instancia, i.nome_instancia, i.fk_cod_servidor, s.nome_servidor' +
      ' FROM tb_instancia i JOIN tb_servidor s ON s.cod_servidor = i.fk_cod_servidor' +
      ' WHERE i.fk_cod_banco = :1 AND i.data_desativacao IS NULL AND s.data_desativacao IS NULL' +
      ' ORDER BY s.nome_servidor, i.nome_instancia',
      [req.params.id]
    );
    res.json(r.rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

const instancia = buildRouter({
  table: 'TB_INSTANCIA', pk: 'COD_INSTANCIA',
  columns: ['COD_INSTANCIA','NOME_INSTANCIA','FK_COD_BANCO','FK_COD_SERVIDOR','FK_COD_ACESSO','STRING_CONEXAO','OBSERVACAO','DATA_CRIACAO','DATA_QUARENTENA','DATA_DESATIVACAO','PROPAGA_SCRIPT'],
  listSql: `SELECT i.*, b.nome_banco, b.dbid AS banco_dbid, s.nome_servidor, u.nome_usuario AS nome_acesso
            FROM tb_instancia i
            LEFT JOIN tb_banco b ON b.cod_banco = i.fk_cod_banco
            LEFT JOIN tb_servidor s ON s.cod_servidor = i.fk_cod_servidor
            LEFT JOIN tb_acesso a ON a.cod_acesso = i.fk_cod_acesso
            LEFT JOIN tb_usuario u ON u.cod_usuario = a.fk_cod_usuario
            WHERE i.data_desativacao IS NULL
            ORDER BY s.nome_servidor, i.nome_instancia, b.nome_banco`
});

const pdb = buildRouter({
  table: 'TB_PDB', pk: 'COD_PDB',
  columns: ['COD_PDB','FK_COD_BANCO','NOME_PDB','CHARACTERSET','CPU_CORES','GB_DISCO','GB_MEMORIA','ALIAS_DNS','STRING_CONEXAO','OBSERVACAO','DATA_CRIACAO','DATA_QUARENTENA','DATA_DESATIVACAO'],
  listSql: `SELECT p.*, b.nome_banco
            FROM tb_pdb p
            LEFT JOIN tb_banco b ON b.cod_banco = p.fk_cod_banco
            WHERE p.data_desativacao IS NULL
            ORDER BY p.cod_pdb DESC`
});

const senha = buildRouter({
  table: 'TB_SENHA', pk: 'COD_SENHA',
  columns: ['COD_SENHA','NOME_SENHA','SENHA_ENCRIPTADA','DATA_CRIACAO','DATA_QUARENTENA','DATA_DESATIVACAO'],
  listSql: `SELECT * FROM TB_SENHA WHERE DATA_DESATIVACAO IS NULL ORDER BY COD_SENHA DESC`
});

const usuario = buildRouter({
  table: 'TB_USUARIO', pk: 'COD_USUARIO',
  columns: ['COD_USUARIO','NOME_USUARIO','TIPO','DATA_CRIACAO','DATA_QUARENTENA','DATA_DESATIVACAO'],
  listSql: `SELECT * FROM TB_USUARIO WHERE DATA_DESATIVACAO IS NULL ORDER BY NOME_USUARIO`
});

const software = buildRouter({
  table: 'TB_SOFTWARE', pk: 'COD_SOFTWARE',
  columns: ['COD_SOFTWARE','NOME_SOFTWARE','PLATAFORMA','TIPO_SOFTWARE','DATA_CRIACAO','DATA_QUARENTENA','DATA_DESATIVACAO'],
  listSql: `SELECT * FROM TB_SOFTWARE WHERE DATA_DESATIVACAO IS NULL ORDER BY NOME_SOFTWARE`
});

const acesso = buildRouter({
  table: 'TB_ACESSO', pk: 'COD_ACESSO',
  columns: ['COD_ACESSO','FK_COD_BANCO','FK_COD_SERVIDOR','FK_COD_SENHA','FK_COD_USUARIO','OBSERVACAO','DATA_CRIACAO','DATA_QUARENTENA','DATA_DESATIVACAO'],
  listSql: `SELECT a.*, b.nome_banco, s.nome_servidor, sn.nome_senha, u.nome_usuario
            FROM tb_acesso a
            LEFT JOIN tb_banco b ON b.cod_banco = a.fk_cod_banco
            LEFT JOIN tb_servidor s ON s.cod_servidor = a.fk_cod_servidor
            LEFT JOIN tb_senha sn ON sn.cod_senha = a.fk_cod_senha
            LEFT JOIN tb_usuario u ON u.cod_usuario = a.fk_cod_usuario
            WHERE a.data_desativacao IS NULL
            ORDER BY s.nome_servidor, u.nome_usuario, b.nome_banco`,
  deleteFn: async (req, res) => {
    const id = req.params.id;
    const { cascade_instancias, cascade_senha, cascade_usuario } = req.body || {};
    try {
      let codSenha = null, codUsuario = null;
      const ra = await db.execute('SELECT FK_COD_SENHA, FK_COD_USUARIO FROM TB_ACESSO WHERE COD_ACESSO = :1', [id]);
      if (ra.rows.length) { codSenha = ra.rows[0].FK_COD_SENHA; codUsuario = ra.rows[0].FK_COD_USUARIO; }
      if (cascade_instancias) {
        await db.execute(
          'UPDATE TB_INSTANCIA SET DATA_DESATIVACAO = SYSDATE WHERE FK_COD_ACESSO = :1 AND DATA_DESATIVACAO IS NULL',
          [id]
        );
      }
      await db.execute('UPDATE TB_ACESSO SET DATA_DESATIVACAO = SYSDATE WHERE COD_ACESSO = :1', [id]);
      if (cascade_senha && codSenha) {
        const r1 = await db.execute(
          'SELECT COUNT(*) AS N FROM TB_ACESSO WHERE FK_COD_SENHA = :1 AND DATA_DESATIVACAO IS NULL', [codSenha]
        );
        const r2 = await db.execute(
          'SELECT COUNT(*) AS N FROM TB_BANCO WHERE FK_COD_SENHA = :1 AND DATA_DESATIVACAO IS NULL', [codSenha]
        );
        if ((r1.rows[0].N || 0) + (r2.rows[0].N || 0) === 0) {
          await db.execute('UPDATE TB_SENHA SET DATA_DESATIVACAO = SYSDATE WHERE COD_SENHA = :1', [codSenha]);
        }
      }
      if (cascade_usuario && codUsuario) {
        const r = await db.execute('SELECT COUNT(*) AS N FROM TB_ACESSO WHERE FK_COD_USUARIO = :1 AND DATA_DESATIVACAO IS NULL', [codUsuario]);
        if ((r.rows[0].N || 0) === 0)
          await db.execute('UPDATE TB_USUARIO SET DATA_DESATIVACAO = SYSDATE WHERE COD_USUARIO = :1', [codUsuario]);
      }
      res.json({ message: 'Excluído com sucesso' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  }
});

acesso.get('/:id/dependencias', async (req, res) => {
  try {
    const inst = await db.execute(
      'SELECT COD_INSTANCIA, NOME_INSTANCIA FROM TB_INSTANCIA WHERE FK_COD_ACESSO = :1 AND DATA_DESATIVACAO IS NULL ORDER BY NOME_INSTANCIA',
      [req.params.id]
    );
    const ra = await db.execute('SELECT FK_COD_SENHA, FK_COD_USUARIO FROM TB_ACESSO WHERE COD_ACESSO = :1', [req.params.id]);
    let senha = null, usuario = null;
    if (ra.rows.length) {
      const codSenha = ra.rows[0].FK_COD_SENHA;
      const codUsuario = ra.rows[0].FK_COD_USUARIO;
      if (codSenha) {
        const r1 = await db.execute(
          'SELECT COUNT(*) AS N FROM TB_ACESSO WHERE FK_COD_SENHA = :1 AND DATA_DESATIVACAO IS NULL', [codSenha]
        );
        const r2 = await db.execute(
          'SELECT COUNT(*) AS N FROM TB_BANCO WHERE FK_COD_SENHA = :1 AND DATA_DESATIVACAO IS NULL', [codSenha]
        );
        if ((r1.rows[0].N || 0) + (r2.rows[0].N || 0) === 1) {
          const rs = await db.execute('SELECT COD_SENHA, NOME_SENHA FROM TB_SENHA WHERE COD_SENHA = :1', [codSenha]);
          if (rs.rows.length) senha = rs.rows[0];
        }
      }
      if (codUsuario) {
        const r = await db.execute('SELECT COUNT(*) AS N FROM TB_ACESSO WHERE FK_COD_USUARIO = :1 AND DATA_DESATIVACAO IS NULL', [codUsuario]);
        if ((r.rows[0].N || 0) === 1) {
          const ru = await db.execute('SELECT COD_USUARIO, NOME_USUARIO FROM TB_USUARIO WHERE COD_USUARIO = :1', [codUsuario]);
          if (ru.rows.length) usuario = ru.rows[0];
        }
      }
    }
    res.json({ instancias: inst.rows, senha, usuario });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = { rac, servidor, banco, instancia, pdb, senha, usuario, software, acesso };
