'use strict';

const express = require('express');
const fs      = require('fs');
const path    = require('path');

// resolver site pelo IP consultando listas.json
function resolverSite(ip) {
  try {
    var cfg = JSON.parse(fs.readFileSync(path.join(__dirname,'../config/listas.json'),'utf8'));
    var sites = cfg.site || [];
    var partes = (ip || '').split('.');
    if (partes.length < 2) return '';
    for (var s = 0; s < sites.length; s++) {
      var nets = sites[s].networks || [];
      for (var n = 0; n < nets.length; n++) {
        // suporte /16: comparar os dois primeiros octetos
        var net = nets[n].split('/')[0].split('.');
        var mask = parseInt((nets[n].split('/')[1] || '16'));
        if (mask === 16 && partes[0] === net[0] && partes[1] === net[1]) return sites[s].nome;
        if (mask === 24 && partes[0] === net[0] && partes[1] === net[1] && partes[2] === net[2]) return sites[s].nome;
        if (mask === 8  && partes[0] === net[0]) return sites[s].nome;
      }
    }
  } catch(e) {}
  return '';
}
const router  = express.Router();
const Client  = require('ssh2').Client;
const SCRIPT  = path.join(__dirname, '../config/check_servidor.sh');

router.post('/check', (req, res) => {
  const { host, usuario, senha } = req.body;
  if (!host || !usuario) return res.status(400).json({ error: 'host e usuario são obrigatórios' });

  const conn = new Client();

  let privateKey;
  try { privateKey = fs.readFileSync('/home/oracle/.ssh/id_ed25519'); } catch(_) {}

  const connOpts = {
    host,
    port: 22,
    username: usuario,
    readyTimeout: 10000,
    ...(privateKey ? { privateKey } : {}),
    ...(senha      ? { password: senha } : {}),
    algorithms: {
      kex: [
        'curve25519-sha256','curve25519-sha256@libssh.org',
        'diffie-hellman-group14-sha256','diffie-hellman-group16-sha512',
        'diffie-hellman-group18-sha512','diffie-hellman-group-exchange-sha256',
        'ecdh-sha2-nistp256','ecdh-sha2-nistp384','ecdh-sha2-nistp521',
        'diffie-hellman-group1-sha1','diffie-hellman-group14-sha1',
        'diffie-hellman-group-exchange-sha1'
      ],
      // amplo (default OpenSSH); ed25519 necessário p/ Solaris 11.4 (ssh2 1.17 suporta)
      serverHostKey: ['ssh-ed25519','ecdsa-sha2-nistp256','ecdsa-sha2-nistp384','ecdsa-sha2-nistp521','rsa-sha2-512','rsa-sha2-256','ssh-rsa'],
      cipher: ['aes128-ctr','aes192-ctr','aes256-ctr','aes128-gcm','aes256-gcm','aes128-cbc','aes256-cbc']
    }
  };

  // ler o script a cada requisicao (e nao cachear no boot) para que edicoes em
  // check_servidor.sh valham sem reiniciar o processo — igual a descoberta.js.
  const scriptConteudo = fs.readFileSync(SCRIPT, 'utf8');
  const scriptRemoto   = '/tmp/dbo_check_servidor_' + Date.now() + '.sh';

  // Invocacao forcando um shell POSIX no inicio — o shell de LOGIN do usuario pode
  // ser CSH (comum em Solaris/AIX; ex.: 'oraerp' loga em '-csh'). O ssh2 'exec' roda
  // no shell de login, e o csh nao entende a sintaxe sh do script/comando. Antes o
  // script inteiro era passado direto ao csh (conn.exec do texto do .sh) e nem rodava.
  // Agora subimos o script via SFTP e o invocamos com '/bin/sh -c "..."' (comando
  // simples que o csh apenas executa).
  //  - PATH robusto (inclui /usr/xpg4/bin e /usr/ccs/bin do Solaris — sed/awk POSIX);
  //  - interpretador escolhido por '[ -x ]' + if/elif (portavel ate no Bourne sh
  //    legado do Solaris): bash preferido, ksh cobre AIX/Solaris.
  //
  // NAO carregamos /etc/profile nem $HOME/.profile aqui: o check_servidor.sh coleta
  // apenas dados de SO/hardware (uname/nslookup/free/proc) — nada do ambiente Oracle —
  // e o PATH explicito abaixo ja cobre tudo. Alem de inutil, carregar o profile era
  // ATIVAMENTE NOCIVO: em servidores cujo $HOME/.profile e ksh (ex.: brptlmdb03), um
  // erro de sintaxe/exit ao carrega-lo sob sh abortava a cadeia inteira antes do
  // 'exec', o script nunca rodava e o stdout voltava vazio -> "Saida invalida".
  const inner =
    'PATH=/usr/xpg4/bin:/usr/bin:/bin:/usr/ccs/bin:/usr/sbin:/sbin:/usr/local/bin:$PATH; export PATH; ' +
    'if [ -x /usr/bin/bash ]; then B=/usr/bin/bash; ' +
    'elif [ -x /bin/bash ]; then B=/bin/bash; ' +
    'elif [ -x /usr/bin/ksh ]; then B=/usr/bin/ksh; ' +
    'elif [ -x /bin/ksh ]; then B=/bin/ksh; ' +
    'else B=/bin/sh; fi; ' +
    'exec "$B" ' + scriptRemoto;
  const cmd = "/bin/sh -c '" + inner + "'";

  conn.on('ready', () => {
    // passo 1: enviar o script via SFTP (nao passar o texto direto ao shell de login)
    conn.sftp((err, sftp) => {
      if (err) { conn.end(); return res.status(500).json({ error: 'SFTP: ' + err.message }); }
      const stream = sftp.createWriteStream(scriptRemoto, { mode: '0700' });
      stream.write(scriptConteudo);
      stream.end();
      stream.on('error', e => { conn.end(); res.status(500).json({ error: 'Erro ao enviar script: ' + e.message }); });
      stream.on('close', () => {
        sftp.end();
        // passo 2: executar o script remoto com o wrapper csh-safe
        conn.exec(cmd, { pty: false }, (err2, execStream) => {
          if (err2) { conn.end(); return res.status(500).json({ error: err2.message }); }
          let out = '';
          execStream.on('data', d => out += d);
          execStream.stderr.on('data', () => {}); // ignorar stderr
          execStream.on('close', () => {
            conn.end();
            // Extrair o objeto JSON da saida (1o '{' ate o ultimo '}'). O wrapper
            // csh-safe carrega os profiles (. /etc/profile / . $HOME/.profile) e,
            // apesar do redirecionamento, alguns ambientes ainda vazam linhas no
            // stdout (aviso de locale, tput sem tty, banner). Fatiar o JSON torna o
            // parsing resiliente a esse ruido — mesma logica do parsearPower (operacao.js).
            const bruto = out || '';
            const ini = bruto.indexOf('{');
            const fim = bruto.lastIndexOf('}');
            const json = (ini >= 0 && fim > ini) ? bruto.slice(ini, fim + 1) : bruto.trim();
            try {
              const data = JSON.parse(json);
              data.site = resolverSite(data.ip || '');
              res.json(data);
            } catch(e) {
              res.status(500).json({ error: 'Saída inválida do script', raw: bruto });
            }
          });
        });
      });
    });
  }).on('error', err => {
    res.status(500).json({ error: err.message });
  }).connect(connOpts);
});

module.exports = router;
