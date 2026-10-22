'use strict';

// deve ser definido antes de qualquer require que carregue o Oracle client
// para que o sqlnet.ora com TCP.CONNECT_TIMEOUT e SQLNET.OUTBOUND_CONNECT_TIMEOUT seja lido
const path   = require('path');
process.env.TNS_ADMIN = path.join(__dirname, 'config');

const fs       = require('fs');
const http     = require('http');
const https    = require('https');
const logger   = require('./config/logger');
const express  = require('express');
const session  = require('express-session');
const { router: authRouter, passport, AUTH_MODE } = require('./routes/auth');
const app      = express();

process.on('uncaughtException', function(err) {
  logger.error('processo', 'Exceção não capturada — ' + err.message, {
    Stack: err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : undefined
  });
});

process.on('unhandledRejection', function(reason) {
  var msg = (reason instanceof Error) ? reason.message : String(reason);
  logger.error('processo', 'Promise rejeitada sem tratamento — ' + msg);
});

const keyPath  = path.join(__dirname, 'config/server.key');
const certPath = path.join(__dirname, 'config/server.crt');
const httpsAtivo = fs.existsSync(keyPath) && fs.existsSync(certPath);

app.use(express.json());
app.use(express.urlencoded({ extended: false })); // necessário para o callback SAML (POST)

app.use(session({
  secret: process.env.SESSION_SECRET || 'dbo-inv-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 8 * 60 * 60 * 1000, secure: httpsAtivo } // secure apenas com HTTPS ativo
}));
app.use(passport.initialize());
app.use(passport.session());

app.use(express.static(path.join(__dirname, 'public')));

// autenticação SAML
app.use('/auth', authRouter);

// sessão do usuário atual (rota pública — reporta se há login ativo)
app.get('/api/me', (req, res) => {
  if (req.isAuthenticated && req.isAuthenticated()) {
    res.json({ autenticado: true, login: req.user.login, nome: req.user.nome, isAdmin: req.user.isAdmin, isDBA: req.user.isDBA, perfil: req.user.perfil, authMode: AUTH_MODE });
  } else {
    res.json({ autenticado: false, authMode: AUTH_MODE });
  }
});

// a partir daqui, toda rota /api exige autenticação — nenhuma informação
// é servida antes do login (nem por chamada direta à API)
app.use('/api', function(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated()) return next();
  res.status(401).json({ error: 'Não autenticado' });
});

// guard extra: rotas de operação (start/stop, tablespace, espaço) — admin ou DBA
function requireOperacao(req, res, next) {
  if (req.user && (req.user.isAdmin || req.user.isDBA)) return next();
  res.status(403).json({ error: 'Acesso restrito a administradores ou DBAs' });
}

// rotas base
app.use('/api',             require('./routes/base'));
app.use('/api/visao',       require('./routes/visao'));
app.use('/api/monitoracao', require('./routes/monitoracao'));

// chat (LLM local): isolado — se faltar dependência (openai/zod) ou houver erro de
// carga, apenas a rota de chat é desativada; o restante do inventário continua no ar.
try {
  app.use('/api/chat', require('./routes/chat'));
} catch (e) {
  logger.error('startup', 'Rota /api/chat desativada — ' + e.message, {
    Dica: 'rodar `npm install` para instalar openai e zod'
  });
}

// rotas CRUD
const ent = require('./routes/entities');
app.use('/api/racs',            ent.rac);
app.use('/api/servidores',      ent.servidor);
app.use('/api/bancos',          ent.banco);
app.use('/api/instancias',      ent.instancia);
app.use('/api/pdbs',            ent.pdb);
app.use('/api/senhas',          ent.senha);
app.use('/api/usuarios',        ent.usuario);
app.use('/api/softwares',       ent.software);
app.use('/api/acessos',         ent.acesso);

// rotas especiais
app.use('/api/ssh',        require('./routes/ssh'));
app.use('/api/descoberta', require('./routes/descoberta'));
app.use('/api/operacao',   requireOperacao, require('./routes/operacao'));

// SPA fallback
app.get('*', function(req, res) {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// middleware de erro Express — captura erros lançados com next(err) ou throw em rotas async
app.use(function(err, req, res, next) {
  logger.error('HTTP', err.message, {
    'Rota':  req.method + ' ' + req.path,
    'Stack': err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : undefined
  });
  if (!res.headersSent) res.status(500).json({ error: err.message });
});

if (httpsAtivo) {
  // HTTPS principal
  var HTTPS_PORT = process.env.HTTPS_PORT || 443;
  https.createServer({
    key:  fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
  }, app).listen(HTTPS_PORT, function() {
    logger.info('startup', 'DBO Inventory HTTPS iniciado', { 'Porta': HTTPS_PORT, 'Log': logger.LOG_FILE });
    console.log('DBO Inventory HTTPS rodando na porta ' + HTTPS_PORT);
  });

  // HTTP redireciona para HTTPS
  var PORT = process.env.PORT || 80;
  http.createServer(function(req, res) {
    res.writeHead(301, { Location: 'https://' + req.headers.host.replace(/:.*/, '') + req.url });
    res.end();
  }).listen(PORT, function() {
    logger.info('startup', 'HTTP redirect ativo', { 'Porta': PORT });
  });
} else {
  // sem cert: HTTP simples (desenvolvimento)
  var PORT = process.env.PORT || 3000;
  app.listen(PORT, function() {
    logger.info('startup', 'DBO Inventory iniciado', { 'Porta': PORT, 'Log': logger.LOG_FILE });
    console.log('DBO Inventory rodando na porta ' + PORT);
  });
}
