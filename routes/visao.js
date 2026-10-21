'use strict';

const express = require('express');
const router  = express.Router();
const db      = require('../config/db');

// lista de bancos com software
router.get('/bancos', async (req, res) => {
  try {
    const r = await db.execute(`
      SELECT
        b.cod_banco,
        b.nome_banco,
        b.db_unique_name,
        b.dbid,
        b.empresa,
        b.ambiente,
        b.characterset,
        b.cdb,
        b.storage,
        b.gb_disco,
        b.porta_listener,
        b.alias_dns,
        b.log_mode,
        sw.nome_software   AS software_nome
      FROM tb_banco b
      LEFT JOIN tb_software sw ON sw.cod_software = b.fk_cod_software
      WHERE b.data_desativacao IS NULL
      ORDER BY b.nome_banco, b.db_unique_name
    `);
    res.json(r.rows);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// instancias + servidores de um banco específico
router.get('/banco/:id/detalhe', async (req, res) => {
  try {
    const r = await db.execute(`
      SELECT
        i.cod_instancia,
        i.nome_instancia,
        i.string_conexao,
        i.observacao       AS obs_instancia,
        s.cod_servidor,
        s.nome_servidor,
        s.ip,
        s.site,
        s.cpu_cores,
        s.memoria_gb,
        s.nome_cmdb,
        r.nome_rac,
        sw.nome_software   AS so_nome
      FROM tb_instancia  i
      JOIN  tb_servidor  s   ON s.cod_servidor  = i.fk_cod_servidor
      LEFT JOIN tb_rac   r   ON r.cod_rac       = s.fk_cod_rac
      LEFT JOIN tb_software sw ON sw.cod_software = s.fk_cod_software
      WHERE i.fk_cod_banco = :1
        AND i.data_desativacao IS NULL
        AND s.data_desativacao IS NULL
      ORDER BY i.nome_instancia
    `, [req.params.id]);
    res.json(r.rows);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
