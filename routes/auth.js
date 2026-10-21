'use strict';

const express  = require('express');
const passport = require('passport');
const path     = require('path');
const fs       = require('fs');
const ldap     = require('ldapjs');
const logger   = require('../config/logger');

const router = express.Router();
const root   = path.join(__dirname, '..');

// ──────────────────────────────────────────────────────────────────
// Modo de autenticação
//   AD   → Active Directory via LDAP (ATIVO)
//   SAML → SSO NAM (LEGADO, desativado — mantido no código, reativável)
// Precedência: variável de ambiente AUTH_MODE > config/auth.json > 'AD'
// ──────────────────────────────────────────────────────────────────
let AUTH_MODE = String(process.env.AUTH_MODE || '').trim().toUpperCase();
if (!AUTH_MODE) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config/auth.json'), 'utf8'));
    AUTH_MODE = String(cfg.mode || 'AD').trim().toUpperCase();
  } catch (_) { AUTH_MODE = 'AD'; }
}
if (AUTH_MODE !== 'SAML' && AUTH_MODE !== 'AD') AUTH_MODE = 'AD';

// ── listas de perfil (compartilhadas por AD e SAML) ──────────────────
let admins = [];
let dbas   = [];
try {
  const listas = require('../config/listas.json');
  admins = (listas.Administrador || []).map(l => String(l).trim().toLowerCase());
  dbas   = (listas.DBA || []).map(l => String(l).trim().toLowerCase());
} catch (e) {
  logger.warn('auth', 'Não foi possível ler config/listas.json — ' + e.message);
}

// perfis: ADMIN (acesso total) > DBA (criar/editar/descoberta, sem excluir/senhas) > LEITURA
// aceita vários candidatos (ex.: e-mail e ID de rede) — basta um bater na lista
function resolverPerfil(candidatos) {
  const lista = (candidatos || []).filter(Boolean).map(c => String(c).trim().toLowerCase());
  if (lista.some(c => admins.includes(c))) return 'ADMIN';
  if (lista.some(c => dbas.includes(c)))   return 'DBA';
  return 'LEITURA';
}

function montarUsuario(login, usuario, nome) {
  const perfil = resolverPerfil([login, usuario]);
  return {
    login:   String(login || usuario || '').trim(),
    usuario: String(usuario || '').trim(),
    nome:    nome || null,
    isAdmin: perfil === 'ADMIN',
    isDBA:   perfil === 'DBA',
    perfil,
  };
}

// a sessão guarda o objeto de usuário inteiro (comum aos dois modos)
passport.serializeUser((user, done)   => done(null, user));
passport.deserializeUser((user, done) => done(null, user));

// ══════════════════════════════════════════════════════════════════
// MODO AD — autenticação via LDAP (Active Directory)
// ══════════════════════════════════════════════════════════════════
let adCfg = null;
try {
  adCfg = JSON.parse(fs.readFileSync(path.join(root, 'config/ad.json'), 'utf8'));
} catch (e) {
  logger.warn('auth', 'config/ad.json não carregado — ' + e.message);
}

// escapa caracteres especiais de filtro LDAP (defesa contra injeção)
function escapeFiltro(valor) {
  return String(valor).replace(/[*()\\]/g, c => '\\' + c.charCodeAt(0).toString(16).padStart(2, '0'));
}

function tlsOptionsDe(cfg) {
  if (!/^ldaps:/i.test(cfg.url)) return undefined;
  const opts = { rejectUnauthorized: cfg.tlsRejectUnauthorized !== false };
  // tlsSecurityLevel: baixa o security level do OpenSSL para aceitar certificados
  // de DC com chave fraca (ex.: RSA 1024 → "EE certificate key too weak").
  // 0 = sem restrição. Use apenas enquanto o certificado do DC não é reemitido ≥2048 bits.
  if (cfg.tlsSecurityLevel !== undefined && cfg.tlsSecurityLevel !== null) {
    opts.ciphers = 'DEFAULT@SECLEVEL=' + cfg.tlsSecurityLevel;
  }
  // caPath: PEM da CA interna que emitiu o certificado do DC (resolve
  // "unable to get local issuer certificate"). Pode conter a cadeia completa
  // (SubCA + Root) concatenada. Mantém rejectUnauthorized=true.
  if (cfg.caPath) {
    try {
      opts.ca = fs.readFileSync(path.join(root, cfg.caPath));
    } catch (e) {
      logger.warn('auth', 'CA do AD não lida (' + cfg.caPath + ') — ' + e.message);
    }
  }
  return opts;
}

function novoClienteAD() {
  return ldap.createClient({
    url:            adCfg.url,
    timeout:        adCfg.timeout || 10000,
    connectTimeout: adCfg.timeout || 10000,
    tlsOptions:     tlsOptionsDe(adCfg),
  });
}

// busca os atributos do usuário (e-mail, nome, grupos).
// Usa a conta de serviço (bindDN) se configurada; senão, a própria conexão já autenticada.
function buscarAtributosAD(clienteUsuario, usuario, cb) {
  const filtro = '(' + (adCfg.loginAttribute || 'sAMAccountName') + '=' + escapeFiltro(usuario) + ')';
  const opts = {
    scope: 'sub',
    filter: filtro,
    sizeLimit: 1,
    attributes: [
      adCfg.emailAttribute || 'mail',
      adCfg.nomeAttribute  || 'displayName',
      adCfg.grupoAttribute || 'memberOf',
      'sAMAccountName',
    ],
  };

  const executar = (cliente, aposUso) => {
    cliente.search(adCfg.searchBase, opts, (err, res) => {
      if (err) { aposUso(); return cb(err); }
      let obj = null;
      res.on('searchEntry', entry => { obj = entry.object || (entry.pojo || null); });
      res.on('error', e => { aposUso(); cb(e); });
      res.on('end',   () => { aposUso(); cb(null, obj); });
    });
  };

  if (adCfg.bindDN) {
    const svc = novoClienteAD();
    svc.on('error', e => cb(e));
    svc.bind(adCfg.bindDN, adCfg.bindPassword || '', e => {
      if (e) { try { svc.unbind(() => {}); } catch (_) {} return cb(e); }
      executar(svc, () => { try { svc.unbind(() => {}); } catch (_) {} });
    });
  } else {
    executar(clienteUsuario, () => {});
  }
}

// autentica usuário/senha no AD via bind LDAP; resolve com o objeto de usuário
function autenticarAD(usuario, senha) {
  return new Promise((resolve, reject) => {
    if (!adCfg || !adCfg.url || /ENDERECO_DO_AD/.test(adCfg.url)) {
      return reject(new Error('AD não configurado — preencha config/ad.json (endereço e porta)'));
    }
    const usuarioLimpo = String(usuario || '').trim();
    if (!usuarioLimpo || !senha) return reject(new Error('Informe usuário e senha'));

    const client = novoClienteAD();
    let finalizado = false;
    const finalizar = (err, user) => {
      if (finalizado) return;
      finalizado = true;
      try { client.unbind(() => {}); } catch (_) {}
      if (err) reject(err); else resolve(user);
    };

    client.on('error', err => finalizar(new Error('Falha de conexão com o AD: ' + err.message)));

    // monta o UPN (usuario@dominio) quando o usuário digita só o ID de rede;
    // formatos completos (user@dom ou DOMINIO\user) são usados como vieram
    const identidade = (usuarioLimpo.includes('@') || usuarioLimpo.includes('\\'))
      ? usuarioLimpo
      : usuarioLimpo + (adCfg.domainSuffix || '');

    client.bind(identidade, senha, errBind => {
      if (errBind) {
        logger.warn('auth', 'Bind AD recusado para ' + usuarioLimpo + ' — ' + errBind.message);
        return finalizar(new Error('Usuário ou senha inválidos'));
      }
      // autenticado — tenta enriquecer com atributos; se a busca falhar, autentica mesmo assim
      buscarAtributosAD(client, usuarioLimpo, (errSearch, attrs) => {
        if (errSearch || !attrs) {
          if (errSearch) logger.warn('auth', 'Atributos AD não obtidos para ' + usuarioLimpo + ' — ' + errSearch.message);
          return finalizar(null, montarUsuario(usuarioLimpo, usuarioLimpo, null));
        }
        const email = attrs[adCfg.emailAttribute || 'mail']   || '';
        const nome  = attrs[adCfg.nomeAttribute  || 'displayName'] || usuarioLimpo;
        finalizar(null, montarUsuario(email || usuarioLimpo, usuarioLimpo, nome));
      });
    });
  });
}

// POST /auth/login (modo AD) — recebe { usuario, senha } em JSON e cria a sessão
async function loginAD(req, res) {
  const usuario = req.body && (req.body.usuario || req.body.user);
  const senha   = req.body && (req.body.senha   || req.body.password);
  try {
    const user = await autenticarAD(usuario, senha);
    req.login(user, err => {
      if (err) {
        logger.error('auth', 'Falha ao criar sessão — ' + err.message);
        return res.status(500).json({ error: 'Falha ao criar sessão' });
      }
      logger.info('auth', 'Login AD: ' + user.login + ' (' + user.perfil + ')');
      res.json({ ok: true, login: user.login, perfil: user.perfil });
    });
  } catch (e) {
    res.status(401).json({ error: e.message || 'Falha na autenticação' });
  }
}

// ══════════════════════════════════════════════════════════════════
// MODO SAML — SSO NAM (LEGADO / DESATIVADO)
// Todo o código permanece intacto; só é ativado quando AUTH_MODE === 'SAML'.
// Para reativar: defina AUTH_MODE=SAML (ou "mode":"SAML" em config/auth.json)
// e garanta config/saml.json + certificados.
// ══════════════════════════════════════════════════════════════════
let samlStrategy = null;
let spCertPem    = null;

function configurarSAML() {
  const cfgPath = path.join(root, 'config/saml.json');
  const samlCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const { Strategy: SamlStrategy } = require('@node-saml/passport-saml');

  // certificado do IdP — extrai o bloco PEM do arquivo, ignorando texto extra
  let idpCert;
  if (samlCfg.certPath) {
    const raw = fs.readFileSync(path.join(root, samlCfg.certPath), 'utf8');
    const match = raw.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/);
    idpCert = match ? match[0] : raw.trim();
  } else {
    idpCert = (samlCfg.cert || '').replace(/\s/g, '');
  }

  // PEMs do SP — não obrigatórios; se ausentes, SSO funciona sem assinar os requests
  let spPrivateKey;
  try {
    if (samlCfg.spKeyPath)  spPrivateKey = fs.readFileSync(path.join(root, samlCfg.spKeyPath), 'utf8');
    if (samlCfg.spCertPath) spCertPem    = fs.readFileSync(path.join(root, samlCfg.spCertPath), 'utf8');
  } catch (_) { /* arquivos ainda não gerados — continua sem assinatura de request */ }

  const spCertB64 = spCertPem
    ? spCertPem.replace(/-----.*?-----/g, '').replace(/\s/g, '')
    : undefined;

  samlStrategy = new SamlStrategy(
    {
      entryPoint:              samlCfg.entryPoint,
      issuer:                  samlCfg.issuer,
      callbackUrl:             samlCfg.callbackUrl,
      cert:                    idpCert,
      forceAuthn:              true,    // força nova autenticação no NAM mesmo com sessão SSO ativa
      acceptedClockSkewMs:     300000,
      disableRequestedAuthnContext: true,
      ...(spPrivateKey ? { privateKey:  spPrivateKey } : {}),
      ...(spCertB64   ? { signingCert:  spCertB64   } : {}),
    },
    (profile, done) => {
      const atributo = samlCfg.loginAttribute || 'nameID';
      const login    = String(profile[atributo] || profile.nameID || '').trim();
      return done(null, montarUsuario(login, login, null));
    }
  );

  passport.use(samlStrategy);
}

// ══════════════════════════════════════════════════════════════════
// ROTAS
// ══════════════════════════════════════════════════════════════════

// POST /auth/login — comportamento depende do modo ativo
router.post('/login', (req, res, next) => {
  if (AUTH_MODE === 'AD') return loginAD(req, res);
  // modo SAML (legado): usa o usuário digitado como login_hint e inicia o SSO
  if (!samlStrategy) return res.redirect('/auth/saml');
  const hint = req.body && req.body.usuario ? String(req.body.usuario).trim() : undefined;
  passport.authenticate('saml', hint ? { additionalParams: { login_hint: hint } } : {})(req, res, next);
});

// GET /auth/logout — encerra a sessão local
router.get('/logout', (req, res, next) => {
  req.logout(err => { if (err) return next(err); res.redirect('/'); });
});

if (AUTH_MODE === 'SAML') {
  try {
    configurarSAML();

    router.get('/saml', passport.authenticate('saml'));

    router.post('/saml/callback',
      passport.authenticate('saml', { failureRedirect: '/?erro=login' }),
      (_req, res) => res.redirect('/')
    );

    // Metadata do SP — envie este XML ao administrador do NAM
    router.get('/saml/metadata', (_req, res) => {
      res.type('application/xml');
      res.send(samlStrategy.generateServiceProviderMetadata(spCertPem, spCertPem));
    });
  } catch (e) {
    logger.error('auth', 'Falha ao inicializar SAML — ' + e.message);
    router.get('/saml', (_req, res) =>
      res.status(503).send('Autenticação SAML não configurada — verifique config/saml.json<br>' + e.message)
    );
  }
} else {
  // SAML desativado — rotas mantidas respondendo 503 (reativável via AUTH_MODE=SAML)
  const samlDesativado = (_req, res) => res.status(503).type('text/plain').send(
    'SSO SAML/NAM desativado (modo atual: ' + AUTH_MODE + ').\n' +
    'Para reativar: defina AUTH_MODE=SAML (ou "mode":"SAML" em config/auth.json) e configure config/saml.json.'
  );
  router.get('/saml',           samlDesativado);
  router.post('/saml/callback', samlDesativado);
  router.get('/saml/metadata',  samlDesativado);
}

logger.info('auth', 'Modo de autenticação ativo: ' + AUTH_MODE);

module.exports = { router, passport, AUTH_MODE };
