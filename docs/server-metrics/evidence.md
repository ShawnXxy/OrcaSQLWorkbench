# Server metrics live compatibility evidence

## Status

MySQL 5.7/8.x/9.x source selection and deterministic mapping coverage are implemented. Execution
did not occur because no approved physical API-24 device or operator-verified isolated
MySQL/MariaDB fixture is available in this session. Server metrics live compatibility remains
unverified.

MariaDB is runtime unsupported by the current adapter. It is not recorded as a compatible live row
in this evidence set.

## Required prerequisites

Live execution is blocked because these prerequisites are absent:

- approved physical API-24 device and OS build;
- production HAP revision;
- approved install and run commands;
- operator-verified isolated synthetic server fixtures for each selected MySQL source variant;
- restricted and permission-denied accounts;
- empty and multi-channel replication fixtures;
- controlled counter and reset activity;
- disconnect, reconnect, and stale-response injection;
- sanitized log capture.

The selected MySQL source variants are MySQL 5.7.x, MySQL 8.0.0-8.0.21, MySQL 8.0.22 and later
8.x, and MySQL 9.x, as defined in `docs/server-metrics/design.md`. MySQL 9.x reuses the existing
fixed global-status and process sources and selects `SHOW REPLICA STATUS`. MariaDB remains a
runtime unsupported state for every category in the current adapter.

The MySQL v1 acceptance matrix requires MySQL 9.x. Deterministic tests now establish its strict
source selection and provider mapping, but no MySQL 9.x row has executed. Those physical rows remain
blocked until the live prerequisites above are approved and available.

## Source-level deterministic coverage

Deterministic source coverage is separate from live evidence. These code paths and tests cover local
mapping, encoding, state, and bounds only:

- Provider source selection, category mapping, permission-denied mapping, process caps, replication
  source selection, empty replication, and MariaDB unsupported handling:
  `orcasql_core/src/main/ets/mysql/metrics/MySqlServerMetricsProvider.ets`,
  `orcasql_core/src/main/ets/mysql/metrics/MySqlMetricsSql.ets`, and
  `orcasql_core/src/test/mysql/metrics/MySqlServerMetricsProvider.test.ets:26`,
  `orcasql_core/src/test/mysql/metrics/MySqlServerMetricsProvider.test.ets:51`,
  `orcasql_core/src/test/mysql/metrics/MySqlServerMetricsProvider.test.ets:82`,
  `orcasql_core/src/test/mysql/metrics/MySqlServerMetricsProvider.test.ets:344`,
  `orcasql_core/src/test/mysql/metrics/MySqlServerMetricsProvider.test.ets:376`,
  `orcasql_core/src/test/mysql/metrics/MySqlServerMetricsProvider.test.ets:454`,
  `orcasql_core/src/test/mysql/metrics/MySqlServerMetricsProvider.test.ets:509`.
- RPC envelope bounds, unsigned counter encoding, category availability encoding, empty and disabled
  category shape, and raw-error omission:
  `entry/src/main/ets/infrastructure/metrics/ServerMetricsRpcCodec.ets` and
  `entry/src/test/infrastructure/metrics/ServerMetricsRpcCodec.test.ets:19`,
  `entry/src/test/infrastructure/metrics/ServerMetricsRpcCodec.test.ets:52`,
  `entry/src/test/infrastructure/metrics/ServerMetricsRpcCodec.test.ets:73`,
  `entry/src/test/infrastructure/metrics/ServerMetricsRpcCodec.test.ets:120`,
  `entry/src/test/infrastructure/metrics/ServerMetricsRpcCodec.test.ets:146`,
  `entry/src/test/infrastructure/metrics/ServerMetricsRpcCodec.test.ets:167`,
  `entry/src/test/infrastructure/metrics/ServerMetricsRpcCodec.test.ets:225`.
- View-model polling, stale response rejection, disconnect handling, retained stale state, truncation
  projection, and rate/reset projection:
  `entry/src/main/ets/features/server-metrics/services/ServerMetricsViewModel.ets` and
  `entry/src/test/server-metrics/ServerMetricsViewModel.test.ets:258`,
  `entry/src/test/server-metrics/ServerMetricsViewModel.test.ets:277`,
  `entry/src/test/server-metrics/ServerMetricsViewModel.test.ets:427`,
  `entry/src/test/server-metrics/ServerMetricsViewModel.test.ets:476`,
  `entry/src/test/server-metrics/ServerMetricsViewModel.test.ets:628`,
  `entry/src/test/server-metrics/ServerMetricsViewModel.test.ets:656`,
  `entry/src/test/server-metrics/ServerMetricsViewModel.test.ets:758`,
  `entry/src/test/server-metrics/ServerMetricsViewModel.test.ets:778`.
- Registered application test layout for server metrics:
  `tools/check-ohos-test-layout.test.mjs:57`.

No unit, build, structural, or documentation-only coverage in this section establishes live
compatibility.

## Blocked live evidence matrix

Every row is blocked and contains no live artifact reference, digest, measured value, process
detail, connection location, credential, schema, replication source detail, or customer identifier.

| Scenario | Scope | Status | Evidence record |
|---|---|---|---|
| Connections and processes metric area | overview metrics and process summary | blocked | Execution did not occur. |
| InnoDB metric area | buffer-pool and row-operation metrics | blocked | Execution did not occur. |
| Query activity metric area | statement and slow-query counters | blocked | Execution did not occur. |
| Replication metric area | selected MySQL replication source variant | blocked | Execution did not occur. |
| Empty or disabled replication | no-channel and disabled-replication fixtures | blocked | Execution did not occur. |
| Permission denial | restricted account responses across selected sources | blocked | Execution did not occur. |
| Process row cap | process-list truncation boundary | blocked | Execution did not occur. |
| Polling pause and resume | refresh control and retained in-memory sample | blocked | Execution did not occur. |
| Disconnect and reconnect | metrics-session lifecycle | blocked | Execution did not occur. |
| Stale response handling | superseded and disposed refresh responses | blocked | Execution did not occur. |
| Counter units, rates, and reset | documented units, per-second display rate, and counter decrease state | blocked | Execution did not occur. |
| No-sensitive-log audit | sanitized device log capture | blocked | Execution did not occur. |

## Executed-row evidence rules

Any executed row requires sanitized UTF-8 artifacts referenced by relative path and lowercase
SHA-256 only after privacy review, following `docs/connector/evidence/README.md` and
`docs/sql-editor/device-evidence/README.md`.

Accepted artifacts contain no metric values, process details, connection locations, credentials,
schemas, replication source details, or customer identifiers. Executed-row artifacts stay separate
from deterministic source coverage.

<!-- mysql-v1-evidence-projection:start -->
## Unified MySQL v1 campaign projection

Generated from `docs/release/mysql-v1-evidence/campaign.json`.
The summary intentionally excludes observations, artifact text, device models, server versions,
authentication profiles, TLS profiles, endpoints, and process or metric values.

| Scenario | Coverage | Requirements | Status |
|---|---|---|---|
| server-metrics-overview-processes | tablet / mysql-5.7 | M4 | blocked |
| server-metrics-innodb | tablet / mysql-5.7 | M4 | blocked |
| server-metrics-query-activity | tablet / mysql-5.7 | M4 | blocked |
| server-metrics-replication | tablet / mysql-5.7 | M4 | blocked |
| server-metrics-overview-processes | tablet / mysql-8.0-pre-8.0.22 | M4 | blocked |
| server-metrics-innodb | tablet / mysql-8.0-pre-8.0.22 | M4 | blocked |
| server-metrics-query-activity | tablet / mysql-8.0-pre-8.0.22 | M4 | blocked |
| server-metrics-replication | tablet / mysql-8.0-pre-8.0.22 | M4 | blocked |
| server-metrics-overview-processes | tablet / mysql-8.0.22-plus | M4 | blocked |
| server-metrics-innodb | tablet / mysql-8.0.22-plus | M4 | blocked |
| server-metrics-query-activity | tablet / mysql-8.0.22-plus | M4 | blocked |
| server-metrics-replication | tablet / mysql-8.0.22-plus | M4 | blocked |
| server-metrics-overview-processes | tablet / mysql-8.4 | M4 | blocked |
| server-metrics-innodb | tablet / mysql-8.4 | M4 | blocked |
| server-metrics-query-activity | tablet / mysql-8.4 | M4 | blocked |
| server-metrics-replication | tablet / mysql-8.4 | M4 | blocked |
| server-metrics-overview-processes | tablet / mysql-9 | M4 | blocked |
| server-metrics-innodb | tablet / mysql-9 | M4 | blocked |
| server-metrics-query-activity | tablet / mysql-9 | M4 | blocked |
| server-metrics-replication | tablet / mysql-9 | M4 | blocked |
| server-metrics-lifecycle | tablet / mysql-8.4 | M4 | blocked |
| server-metrics-lifecycle | 2in1 / mysql-8.4 | M4 | blocked |
<!-- mysql-v1-evidence-projection:end -->
