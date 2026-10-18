# OrcaSQL Workbench

**鸿蒙原生数据库客户端 —— 用纯 ArkTS 实现的 MySQL 图形化工作台**

OrcaSQL Workbench 是一款面向 **HarmonyOS NEXT** 的原生数据库客户端，定位与 MySQL Workbench、
DBeaver、Navicat 相同：连接数据库、浏览对象、编写并执行 SQL、查看结果。它优先适配 **PC / 2in1**
形态，并自适应平板。v1 正式支持 **MySQL**；**MariaDB 兼容性为实验性**，不阻塞 MySQL v1。
MariaDB 的 `ed25519` 认证与服务器指标不受支持。完整验收契约见
[`docs/release/mysql-v1-acceptance.md`](docs/release/mysql-v1-acceptance.md)。

> 📖 English documentation index: [`docs/README.md`](docs/README.md)

---

## 为什么这个项目值得存在

HarmonyOS 上**没有**可用的网络型 MySQL 驱动。鸿蒙不是 Node.js —— 没有 `net`、`tls`、`crypto`、
`stream`、`Buffer`，也没有 npm 运行时解析；ArkTS 还禁止结构化类型、`any`、原型赋值、
`Function.call/apply/bind`、`globalThis` 和动态 `require`。这些限制由 Hvigor 编译器强制执行，
不是 lint 规则。

但鸿蒙**确实**提供了原始 TCP/TLS 套接字（`@ohos.net.socket`）和加密框架
（`@kit.CryptoArchitectureKit`）。因此本项目采取的路线是：

> 把 MIT 协议的 `mysql2` / `mysqljs` 驱动的**协议层移植**到纯 ArkTS，运行在 Worker 线程上。

这是**移植**，不是照着协议规范重写，也不是原样运行 JS。所以在协议代码里看到
「从零写不会这么写」的地方，通常正是移植在忠实于原实现——这是刻意的。

已评估并否决的替代方案（详见 [`docs/architecture.md`](docs/architecture.md) §3）：

| 方案 | 否决原因 |
|---|---|
| NDK + NAPI 封装 MariaDB Connector/C | ABI 维护成本高，且 LGPL 授权带来分发约束 |
| HTTP 代理网关 | 需要用户自建服务端，不是「数据库客户端」该有的形态 |

---

## 当前状态

| 里程碑 | 状态 |
|---|---|
| **M1 连接与浏览** | ✅ 已实现 —— 过往 API 24 真机验证为人工报告；可重复的仓库证据仍待完成 |
| **M2 执行 SQL 与查看结果** | ✅ 已实现 —— 流式结果、优雅取消、事务、多标签编辑器；编辑器状态、无障碍、大网格与 Worker/Web 恢复的可重复真机证据仍待完成 |
| **M3 生产就绪** | 🚧 进行中 —— TLS 已实现；真实 TLS 服务器矩阵、CI 编译 ArkTS、发布自动化待完成 |
| **M4 服务器指标** | 🚧 进行中 —— MySQL 5.7/8.x/9.x 源选择与确定性覆盖已实现；实时兼容性证据待完成；MariaDB 指标不受支持 |

> ⚠️ **TLS 代码路径已实现，但尚未完成真机与真实 TLS 服务器矩阵验证。**
> `SslMode` 会严格控制升级、证书链校验与主机名校验；投入生产前请在目标设备上通过
> **Test Connection** 验证实际服务器。详见 [路线图 C4](docs/roadmap.md#c4)。
>
> 仓库内的兼容性证据契约与 `npm run check:connector-evidence` 只校验证据文档结构、阻塞行脚手架、制品路径/SHA-256
> 规则与隐私约束，不等于兼容性结论。C4 / C5 / C9 / C10 的最终结论仍需在获批的 API 24 真机上，
> 走生产 `ConnectionDialog` → `EngineRpcClient` → Worker → `MySqlConnection` 路径，并配合经操作员
> 核验的隔离合成夹具；其中 C5 仅记录实验性 MariaDB 兼容性，不阻塞 MySQL v1。详见
> [`docs/connector/evidence/README.md`](docs/connector/evidence/README.md)。

完整的模块状态、待办事项与已知限制，以路线图为准：
**[`docs/roadmap.md`](docs/roadmap.md)**

---

## 架构概览

```mermaid
flowchart LR
    subgraph HAP["entry (HAP · ArkUI 应用)"]
        UI["UI 层<br/>Shell · 连接管理 · 对象浏览器 · SQL 编辑器"]
        RPC["EngineRpcClient"]
    end
    subgraph WORKER["Worker 线程"]
        W["engine.worker.ets"]
        REG["DriverRegistry"]
    end
    subgraph HAR["orcasql_core (HAR · @arkdb/mysql)"]
        CORE["core/<br/>数据库中立契约"]
        MYSQL["mysql/<br/>MySQL 协议实现"]
    end
    DB[("MySQL / MariaDB")]

    UI --> RPC
    RPC <-->|"@Sendable DTO"| W
    W --> REG
    REG --> CORE
    MYSQL -.->|"实现"| CORE
    MYSQL -->|"TCP"| DB
```

三条不可动摇的架构约束：

1. **所有套接字与网络工作都在 Worker 线程上**，UI 线程永不阻塞；跨越 Worker 边界的只能是扁平的
   `@Sendable` DTO。
2. **`orcasql_core` 不引用任何 UI 代码**，它使用稳定包名 `@arkdb/mysql` 并保持可独立发布，
   必须能原样抽离。`orcasql_core/Index.ets` 是它**唯一**的公开边界，深层导入会破坏这一契约。
3. **数据库中立**：UI 与 Worker 只依赖 `DbConnection` / `DbDriverFactory` / `MetadataProvider`
   与能力标志；`DriverRegistry.ets` 是全仓库唯一允许 import 具体驱动工厂的文件，代码中不允许出现
   `driverId === 'mysql'` 这类分支。

这些约束由 [`tools/check-architecture.mjs`](tools/check-architecture.mjs) 静态校验，每个 PR 都会跑。

完整的架构论证、ArkTS 语言限制、线程模型、可移植性契约与安全设计：
**[`docs/architecture.md`](docs/architecture.md)**

---

## 模块与设计文档

设计文档描述的是**已交付系统的实际工作方式**，可作为维护参考；它们不是计划文档，所有待办都在路线图里。

| 模块 | 代码位置 | 设计文档 |
|---|---|---|
| 连接器（MySQL 引擎 + 连接界面） | `orcasql_core/` | [`connector/design.md`](docs/connector/design.md) |
| 对象浏览器（导航树） | `entry/.../features/object-browser/` | [`object-browser/design.md`](docs/object-browser/design.md) |
| SQL 编辑器与结果网格 | `entry/.../features/sql-editor/` | [`sql-editor/design.md`](docs/sql-editor/design.md) |
| 服务器指标（只读监控） | `orcasql_core/.../metrics/` · `entry/.../features/server-metrics/` | [`server-metrics/design.md`](docs/server-metrics/design.md) |
| 日志与诊断 | `orcasql_core/.../core/diagnostics/` | [`logging/design.md`](docs/logging/design.md) |
| UI 外壳 | `entry/` | [`ui/design.md`](docs/ui/design.md) · [交互原型](docs/ui/mockup.html) |
| 构建与发布 | `.github/` · `tools/` · `release/` | [`release/design.md`](docs/release/design.md) |

---

## 快速开始

前置条件：**DevEco Studio**（含 HarmonyOS SDK，API 24 / 6.1.1）与 **Node.js ≥ 22.19.0**。

```powershell
# 静态检查（架构守卫 + web 侧编辑器构建产物检查）
npm run check:sql-editor

# 构建（PowerShell）
$env:DEVECO_SDK_HOME = "C:\Program Files\Huawei\DevEco Studio\sdk"
$env:PATH = "C:\Program Files\Huawei\DevEco Studio\tools\node;" + $env:PATH

& "C:\Program Files\Huawei\DevEco Studio\tools\hvigor\bin\hvigorw.bat" `
    --mode module -p module=entry@default -p product=default `
    assembleHap --no-daemon
```

完整的环境配置、构建/测试命令、代码约定与文档规范：
**[`docs/contributing.md`](docs/contributing.md)**

---

## 参与贡献

1. 先读 [`docs/contributing.md`](docs/contributing.md)（环境、命令、ArkTS 约定、文档规范）。
2. 从 [`docs/roadmap.md`](docs/roadmap.md) §4「待办清单」挑选任务 —— 每一条都带有代码引用，
   可以自行核实是否仍然成立。
3. 改动前先读对应模块的 `design.md`，改动后同步更新它。
4. 提交前跑 `npm run check:sql-editor`。

> **文档语言策略。** 只有本项目入口（本 README）提供中文。`docs/` 下的架构、路线图与各模块设计
> 文档**统一使用英文**：双语深度设计文档必然会失步，而过期的译文比没有译文更糟；何况其中的标识符、
> ArkTS/HarmonyOS API 名称与 MySQL 协议术语本身就是英文。

---

## 第三方组件

| 组件 | 用途 | 许可 |
|---|---|---|
| [`mysql2`](https://github.com/sidorares/node-mysql2) / [`mysqljs`](https://github.com/mysqljs/mysql) | MySQL 线协议实现的移植来源 | MIT |
| [CodeMirror 6](https://codemirror.net/) | SQL 编辑器（预构建产物置于 `entry/src/main/resources/rawfile/editor/`） | MIT |
| `@ohos/hypium` · `@ohos/hamock` | 单元测试框架 | 见各自仓库 |
