# DBO Inventory

Sistema web de inventário de ativos Oracle desenvolvido para DBAs.

## Stack

- **Backend:** Node.js 10+ / Express
- **Banco de dados:** Oracle Database 11g
- **Frontend:** HTML5 / CSS / JavaScript (SPA)
- **Autenticação:** LDAP / Active Directory

## Funcionalidades

- Inventário completo de bancos, servidores, instâncias, PDBs e RACs
- Visão consolidada banco → instância → servidor
- Descoberta automática de bancos via SSH + sqlplus
- Controle de acesso por perfil (Admin / DBA / Leitura)
- Dashboard com distribuição por ambiente, empresa e site
- Coleta automática de dados do servidor via SSH
- Operações DBA nível 1 (Admin e DBA): avaliação de espaço por tablespace (em GB) e gestão de tablespaces (resize, autoextend, add datafile)
- Análise de crescimento diário por tablespace via AWR — horizonte conforme a retenção do AWR configurada

## Pré-requisitos

- Node.js >= 10.24.1
- Oracle Instant Client 12.2
- Oracle Database 11g
- Oracle Linux 7.9

## Instalação

```bash
git clone https://github.com/SEU-USUARIO/DBO.git
cd DBO
npm install
export LD_LIBRARY_PATH=/usr/lib/oracle/12.2/client64/lib:$LD_LIBRARY_PATH
cp config/auth.json.example config/auth.json
# editar config/auth.json e config/db.js com suas credenciais
node server
```

Acesse: http://localhost:3000

## Perfis de acesso

| Perfil  | Ver | Criar | Editar | Excluir | Descoberta | Senhas |
|---------|-----|-------|--------|---------|------------|--------|
| Admin   | ✓   | ✓     | ✓      | ✓       | ✓          | ✓      |
| DBA     | ✓   | ✓     | ✓      | —       | ✓          | —      |
| Leitura | ✓   | —     | —      | —       | —          | —      |

## Licença

Uso interno — OI/VTAL/NIO.
