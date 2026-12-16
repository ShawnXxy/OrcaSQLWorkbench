# Fixture inventory

## Server fixtures

| Fixture ID | Product | Auth | TLS | Purpose |
|---|---|---|---|---|
| `mysql8-system-ca-fast` | MySQL 8.x | `caching_sha2_password` fast | system-trusted CA | System trust and identity success |
| `mysql8-private-ca-fast` | MySQL 8.x | `caching_sha2_password` fast | private CA | Custom CA success |
| `mysql8-private-ca-full` | MySQL 8.x | `caching_sha2_password` full | private CA | Full auth inside TLS |
| `mysql8-host-mismatch` | MySQL 8.x | `caching_sha2_password` | private CA | Identity rejection |
| `mysql8-no-tls` | MySQL 8.x | supported test account | disabled | Required-mode rejection |
| `mysql57-native-tls` | MySQL 5.7 | `mysql_native_password` | TLS | Legacy server/auth success |
| `mysql8-mtls` | MySQL 8.x | supported test account | client certificate required | Optional client credential path |
| `mysql8-tls12` | MySQL 8.x | supported test account | TLS 1.2 only | Version restriction |
| `mysql8-tls13` | MySQL 8.x | supported test account | TLS 1.3 only | Version restriction |
| `mysql8-rsa-full` | MySQL 8.x | `caching_sha2_password` full | disabled | C10 RSA full-auth interoperability |
| `mariadb-tls` | MariaDB approved version | approved compatible plugin | TLS | C5 handshake, metadata, and cancellation |
| `mysql8-cancel` | MySQL 8.x | `caching_sha2_password` | TLS | C9 cancellation races and session reuse |

`mariadb-tls` keeps `ed25519` explicitly out of scope.

## Pending device fixture inventory

Provide sanitized device fixture IDs and these facts for each device row:

- form factor
- API level
- device-row status

If the operator has not supplied the row, keep it blocked.

## Required operator inputs

- physical device rows
- actual server versions
- proof that each auth/TLS mode is configured as labelled
- synthetic credentials
- CA/client certificate files
- the approved method for forcing caching-SHA2 full authentication

If any input is absent, retain the affected cases as `blocked`.

## Local file contract

`local.connector-fixtures.json` is operator-owned, untracked, and never an evidence artifact.

Use the operator's private `.git/info/exclude` for that file; do not use `.gitignore`.

The file may carry endpoint data, credential data, CA/client certificate data, and the approved full-auth forcing method. It must not be copied into `release/evidence/` or `docs/`.

Operator handoff:

```powershell
$gitCommonDir = (git rev-parse --git-common-dir)
Add-Content -Path (Join-Path $gitCommonDir 'info\exclude') -Value 'local.connector-fixtures.json'
git status --short --ignored -- local.connector-fixtures.json
```

Expected: `!! local.connector-fixtures.json`
