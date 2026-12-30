# docnum-forge · 文号分配系统（docnum-hub）

面向政府/事业单位内网环境的公文文号分配与发放管理平台。**单二进制交付、零外网依赖、纯内网离线可部署**，兼容 **Chrome 84 及以上**浏览器，支持浅色/深色双主题。

- 产品版本：`docnum-hub 1.0.0`
- 设计依据：`docs/文号分配系统-需求分析与项目执行计划书.md`（v2.2，实施过程中保持原文不改）
- 开工与排期记录：`docs/开工计划.md`

## 核心特性

- **严谨文号生命周期**：申请即预占号（`pending` / `reserved`）→ 审核通过转已分配（`approved` / `allocated`）或驳回/撤销回池（`available`，**最小可用号优先**）；仅超管可作废已批准文号（必填理由并回池）；支持自审标识与审计 `self_review` 标记；支持克隆跨年、模板归档隔离与断档占位保护。
- **防重与一致性**：取号在单一写事务内完成（`Idempotency-Key` 唯一约束 + 前端同步门闩与结果卡防穿透冷却）；启动时号池一致性自检；迁移前自动备份。
- **批量导入与断档补录**：用户 Excel 批量导入（预校验通过/警告/失败三级结果、批注示例行自动跳过、随机初始密码凭证 xlsx、整单全过或部分导入可选）；历史文号导入（稀疏断档只读占位防线上发号撞号、补录认领、游标自动推进）。
- **审计与运维闭环**：全关键动作审计留痕（详情 JSON 落库前对密码/哈希字段脱敏）、关键字下划线/百分号/反斜杠精确转义检索、审计导出与按保留天数归档清理、SQLite `VACUUM INTO` 在线一致性备份（手动 + 每日定时 + 保留份数滚动清理）。
- **内网兼容硬约束**：React 18 + TypeScript + Vite 5 + Tailwind CSS 3，构建目标 `chrome84` / `es2019`；CSS 自定义属性双主题换肤；运行时 Flexbox `gap` 兼容补丁；构建期 CSS AST / 选择器 / JS 语法 / 外链 / CSP 内联脚本五重门禁；`go:embed` 单文件内嵌，CSP `script-src 'self'`、`connect-src 'self'`。

## 技术栈与目录结构

- 后端：Go 1.27，`CGO_ENABLED=0` 纯 Go（`net/http` + 标准 `chi` 路由、`modernc.org/sqlite` 纯 Go SQLite、`bcrypt`、`excelize`、`slog`），无 CGO 交叉编译负担。
- 前端：`web/` 下 React 18 + TypeScript + Vite 5 + Tailwind CSS 3 + TanStack Query + Radix UI 原语。

```text
.
├── main.go                  # 程序入口：配置、日志、JWT 密钥、迁移、一致性自检、setup/init-admin、HTTP 服务与优雅停机
├── go.mod / go.sum
├── Makefile                 # dev / test / test-race / test-web / test-scripts / web / build / all / e2e / visual / clean
├── migrations/              # SQL 迁移（go:embed 内嵌，schema_migrations 记录版本）
├── internal/
│   ├── config/              # config.json 加载、默认值、校验与 JWT 密钥管理
│   ├── db/                  # SQLite 连接池、事务、迁移（含迁移前自动备份）、一致性检查、VACUUM INTO 备份
│   ├── model/               # 领域模型、状态机、模板块校验与纯拼接渲染、权限与校验
│   ├── repo/                # 参数化 SQL 仓储层（含 LIKE ESCAPE 转义、乐观并发状态迁移）
│   ├── service/             # 业务服务层（取号/审核/作废/回池、导入导出、备份、种子与防误删保护）
│   ├── httpapi/             # HTTP 路由（go-chi/chi/v5）、RBAC 中间件、安全响应头/CSP、CORS 白名单、健康检查与 REST API
│   ├── auth/                # JWT（含 token_version 吊销）、bcrypt、登录锁定
│   ├── audit/               # 审计动作常量与脱敏写入
│   └── excel/               # Excel 模板生成、示例行批注识别、预校验解析与流式导出
├── web/                     # 前端工程（src/、vite.config.ts、tailwind.config.*）
├── scripts/                 # 跨平台 Node 构建/测试/E2E/视觉/种子/初始化/dev 脚本
└── docs/                    # 计划书、手册、测试报告与 30 张双主题截图（screenshots/）
```

## 快速开始（开发与构建）

前置要求：Go 1.27、Node.js 18+；构建二进制不依赖 C 编译器（`CGO_ENABLED=0`）。

```bash
# 安装前后端依赖（内网环境需提前在内网 npm/GOPROXY 或离线缓存准备）
cd web && npm ci && cd ..
npm install

# 开发模式（同时启动 Go 后端 127.0.0.1:8080 --enable-seed 与 Vite 127.0.0.1:5173，/api 自动代理）
make dev

# 全量自检 + 构建（先测试、再构建前端嵌入 dist、再构建本机 GOOS/GOARCH 二进制）
make all

# 运行产物（Windows 为 bin\docnum-hub.exe）
./bin/docnum-hub --enable-seed   # 仅演示环境加 --enable-seed；正式环境不要加
```

首次启动空用户库时，控制台会打印带一次性 `[setup]` 令牌的初始化链接，浏览器打开完成超管创建；也可用命令行离线初始化：

```bash
./bin/docnum-hub init-admin --name admin --password '你的密码' --display-name '系统管理员'
```

### Makefile 目标一览

| 目标 | 作用 | 说明 |
| --- | --- | --- |
| `make dev` | 启动开发环境（后端 8080 + Vite 5173 热更新，开启测试数据开关） | 数据写入 `.dev-runtime/`（已 gitignore） |
| `make test` | 运行 Go 全量测试（含 T1–T10 并发/回池/崩溃恢复/隔离测试） | 本机无 C 编译器时自动跳过 `-race` 并在日志显式声明 |
| `make test-race` | 强制请求 `-race` 检测 | 需要本机安装 C 编译器与 CGO |
| `make test-web` | 运行前端 Vitest 单元测试 | 当前 26/26 通过 |
| `make test-scripts` | 实测 `init-admin`（PS 5.1/7/mjs）与 `seed-demo`（生成/清除/409）及 `dev.mjs` | 使用隔离临时数据目录，不污染仓库数据 |
| `make web` | 构建前端到 `dist/` 并执行 Chrome 84 AST/选择器门禁、外链扫描、CSP 门禁与体积统计 | 禁用内联脚本与外部 CDN |
| `make build` | 探测本机 `go env GOOS/GOARCH` 与 `CGO_ENABLED=0` 编译单二进制到 `bin/` | 只编译本机一个目标，不交叉编译 |
| `make all` | 串行执行 `test` → `web` → `build` | 确保最新前端嵌入二进制 |
| `make e2e` | 连接真实 Chrome 84（`84.0.4147.0`）执行 19 步端到端业务测试 | 自动隔离实例数据目录 |
| `make visual` | Chrome 84 下 15 页面 × 浅色/深色截图、对比度、主题持久化、令牌一致性与像素基线回归 | 截图输出到 `docs/screenshots/`，基线在 `tests/visual-baseline/`；首次运行自动建基线，显式更新用 `node scripts/visual-chrome84.mjs --update-baseline` |
| `make clean` | 清理 `bin/` 与 `artifacts/tmp-*` 临时产物 | 保留 `dist/` 避免 `go:embed` 失败，保留测试报告 |

> 若构建机未安装 `make`（例如 Windows 默认环境），上述目标均可直接用 `node scripts/<对应脚本>.mjs` 执行，效果完全等价。

## 文档导航

| 文档 | 读者 | 内容 |
| --- | --- | --- |
| [docs/部署手册.md](docs/部署手册.md) | 部署实施 / 运维 | 构建与离线分发、三种初始化方式、`config.json` 全字段、systemd/Windows 服务/Nginx 同源代理配置、上线检查清单 |
| [docs/用户使用手册.md](docs/用户使用手册.md) | 超级管理员 / 区管 / 普通成员 | 按角色与完整业务流程编写，内嵌 15 页浅色截图与深色效果示例，附权限矩阵与 FAQ |
| [docs/运维手册.md](docs/运维手册.md) | 运维值班 / DBA | 日常巡检、备份与恢复演练、迁移前备份、审计归档清理、故障排查、监控告警指标、数据安全注意事项 |
| [docs/测试报告.md](docs/测试报告.md) | 验收 / 研发 / 质量 | T1–T10、Go/Vitest、19 步真实 Chrome 84 E2E、15 页双主题视觉回归、脚本实测报告与测试期间发现并修复的真实缺陷清单 |

## 许可证与内部使用

本项目为内部业务系统源码工程，请按所在单位信息安全与内网发布管理规定分发与部署。严禁在公网直接暴露管理端口；生产环境严禁开启 `--enable-seed` / `app.enable_seed`。
