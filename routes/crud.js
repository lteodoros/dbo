'use strict';

const express = require('express');
const db = require('../config/db');

// colunas que nunca devem ser enviadas no INSERT/UPDATE
// o Oracle aplica o DEFAULT automaticamente
const AUTO_COLS = ['DATA_CRIACAO'];

function buildRouter(cfg) {
  const router = express.Router();
  const { table, pk, columns, listSql, getSql } = cfg;

  // LIST
  router.get('/', async (req, res) => {
    try {
      const r = await db.execute(listSql || `SELECT * FROM ${table} WHERE DATA_DESATIVACAO IS NULL ORDER BY ${pk} DESC`);
      res.json(r.rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // GET by id
  router.get('/:id', async (req, res) => {
    try {
      const sql = getSql || `SELECT * FROM ${table} WHERE ${pk} = :1`;
      const r = await db.execute(sql, [req.params.id]);
      if (!r.rows.length) return res.status(404).json({ error: 'Not found' });
      res.json(r.rows[0]);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // CREATE — exclui colunas AUTO e pk da lista de inserção
  router.post('/', async (req, res) => {
    try {
      const seq = await db.execute(`SELECT SEQ_${table.replace(/^TB_/, '')}.NEXTVAL AS id FROM DUAL`);
      const id = seq.rows[0].ID;
      const cols = columns.filter(c => c !== pk && !AUTO_COLS.includes(c));
      const vals = cols.map((_, i) => `:${i + 1}`);
      const binds = cols.map(c => {
        const val = req.body[c.toLowerCase()];
        return (val === undefined || val === '') ? null : val;
      });
      const sql = `INSERT INTO ${table} (${pk}, ${cols.join(', ')}) VALUES (${id}, ${vals.join(', ')})`;
      await db.execute(sql, binds);
      res.json({ id, message: 'Criado com sucesso' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // UPDATE — exclui colunas AUTO e pk da lista de atualização
  router.put('/:id', async (req, res) => {
    try {
      const cols = columns.filter(c => c !== pk && !AUTO_COLS.includes(c));
      const sets = cols.map((c, i) => `${c} = :${i + 1}`);
      const binds = cols.map(c => {
        const val = req.body[c.toLowerCase()];
        return (val === undefined || val === '') ? null : val;
      });
      binds.push(req.params.id);
      const sql = `UPDATE ${table} SET ${sets.join(', ')} WHERE ${pk} = :${binds.length}`;
      await db.execute(sql, binds);
      res.json({ message: 'Atualizado com sucesso' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // DELETE
  router.delete('/:id', async (req, res) => {
    if (cfg.deleteFn) return cfg.deleteFn(req, res);
    try {
      await db.execute(`UPDATE ${table} SET DATA_DESATIVACAO = SYSDATE WHERE ${pk} = :1`, [req.params.id]);
      res.json({ message: 'Excluído com sucesso' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return router;
}

module.exports = buildRouter;
