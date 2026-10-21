-- Avaliação de espaço por tablespace (permanentes)
-- Canal A (oracledb / SYSTEM) — somente leitura. Compatível 11g–19c.
-- Aliases sem palavras reservadas para uso via oracledb.
SELECT
  df.tablespace_name                                                    AS tablespace_name,
  ROUND(df.total_mb, 1)                                                 AS total_mb,
  ROUND(df.total_mb - NVL(fs.free_mb, 0), 1)                            AS usado_mb,
  ROUND(NVL(fs.free_mb, 0), 1)                                          AS livre_mb,
  ROUND((df.total_mb - NVL(fs.free_mb, 0)) / NULLIF(df.total_mb,0) * 100, 1) AS pct_usado,
  df.autoextensivel                                                     AS autoextensivel,
  ROUND(df.max_mb, 1)                                                   AS max_mb
FROM (
  SELECT tablespace_name,
         SUM(bytes)/1024/1024 AS total_mb,
         SUM(CASE WHEN autoextensible = 'YES' THEN maxbytes ELSE bytes END)/1024/1024 AS max_mb,
         MAX(autoextensible) AS autoextensivel
  FROM dba_data_files
  GROUP BY tablespace_name
) df
LEFT JOIN (
  SELECT tablespace_name, SUM(bytes)/1024/1024 AS free_mb
  FROM dba_free_space
  GROUP BY tablespace_name
) fs ON fs.tablespace_name = df.tablespace_name
ORDER BY pct_usado DESC
